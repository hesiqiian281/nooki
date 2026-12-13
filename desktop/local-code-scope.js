'use strict';

// Pure scope over immutable memory snapshots. No app, IPC, filesystem or permission issuer.
const crypto = require('node:crypto');
const memory = require('./local-code-snapshot');
const VERSION = 'local-code-snapshot-v1';
const ID = /^[a-f0-9]{48}$/;
const LIMITS = Object.freeze({ calls: 30, visitedEntries: 2048, readBytes: 1048576,
  scanBytes: 1048576, returnedTextBytes: 131072, replyBytes: 65536 });
const BINDING = ['runId', 'parentRef', 'rootRef', 'rootVersion', 'recipientVersion', 'generation'];
const clone = value => JSON.parse(JSON.stringify(value));
const exact = (value, keys) => memory.dataObject(value) && Object.keys(value).length === keys.length
  && keys.every(k => Object.hasOwn(value, k));
const int = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
function binding(value) {
  return exact(value, BINDING) && ['runId', 'parentRef', 'rootRef'].every(k => typeof value[k] === 'string' && ID.test(value[k]))
    && ['rootVersion', 'recipientVersion'].every(k => typeof value[k] === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(value[k]))
    && int(value.generation, 0, 1000000);
}
function fail(code) { throw new memory.SnapshotError(code); }
function sameBinding(a, b) { return binding(a) && BINDING.every(k => a[k] === b[k]); }

function createSyntheticScopeForTest({ enabled = false, snapshot, binding: original, current,
  deadline, expiresAtMs, clock = () => performance.now() / 1000, wall = () => Date.now() / 1000,
  limits = {} } = {}) {
  if (typeof enabled !== 'boolean') fail('enablement_invalid');
  if (!enabled) return null;
  return buildScope({snapshot,binding:original,current,deadline,expiresAtMs,clock,wall,limits});
}
function buildScope({snapshot,binding:original,current,deadline,expiresAtMs,clock,wall,limits, captured=false}) {
  const info = memory.snapshotInfo(snapshot); // copied JSON cannot fabricate a snapshot handle
  if (!binding(original) || typeof current !== 'function' || typeof clock !== 'function' || typeof wall !== 'function'
      || !Number.isFinite(deadline) || !int(expiresAtMs, 1, Number.MAX_SAFE_INTEGER)
      || !memory.dataObject(limits) || Object.keys(limits).some(k => !Object.hasOwn(LIMITS, k))) fail('scope_invalid');
  const budget = Object.freeze({ ...LIMITS, ...limits });
  if (Object.keys(budget).some(k => !int(budget[k], k === 'replyBytes' ? 1024 : 1, LIMITS[k]))) fail('scope_invalid');
  const bound = Object.freeze(clone(original)), seen = new Set(), cursors = new Map();
  const outgoingRefs = new Map(), incomingRefs = new Map();
  const outwardRef = ref => {
    if (!outgoingRefs.has(ref)) {
      const token = crypto.randomBytes(24).toString('hex');
      outgoingRefs.set(ref, token); incomingRefs.set(token, ref);
    }
    return outgoingRefs.get(ref);
  };
  const inwardRef = ref => {
    if (typeof ref !== 'string' || !ID.test(ref) || !incomingRefs.has(ref)) fail('ref_invalid');
    return incomingRefs.get(ref);
  };
  const publicRow = row => ({ ...row, ref: outwardRef(row.ref) });
  const rootDirRef = outwardRef(info.rootDirRef);
  const used = { calls: 0, visitedEntries: 0, readBytes: 0, scanBytes: 0, returnedTextBytes: 0 };
  let mono = clock(), epoch = wall(), cancelled = false, closed = false, busy = false;
  let stopped = null, activeCursors = null;
  if (!Number.isFinite(mono) || !Number.isFinite(epoch)) fail('clock_invalid');
  const end = Math.min(deadline, mono + 120);
  const guard = () => {
    if (closed) fail('closed');
    if (cancelled) fail('cancelled');
    if (stopped) fail(stopped);
    const a = clock(), b = wall();
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < mono || b < epoch) fail('clock_invalid');
    mono = a; epoch = b;
    if (a >= end || b * 1000 >= expiresAtMs) fail('expired');
    const value = current();
    if (!exact(value, ['snapshot', 'binding']) || value.snapshot !== snapshot || !sameBinding(value.binding, bound)) fail('scope_changed');
    const c = clock(), d = wall();
    if (!Number.isFinite(c) || !Number.isFinite(d) || c < mono || d < epoch) fail('clock_invalid');
    mono = c; epoch = d;
    if (c >= end || d * 1000 >= expiresAtMs) fail('expired');
    if (closed) fail('closed');
    if (cancelled) fail('cancelled');
  };
  const charge = (key, count) => {
    if (!int(count, 0, Number.MAX_SAFE_INTEGER) || used[key] + count > budget[key]) fail('limit_exhausted');
    used[key] += count;
  };
  const cursor = row => {
    const ref = crypto.randomBytes(24).toString('hex');
    cursors.set(ref, row);
    activeCursors?.push(ref);
    return ref;
  };
  const resume = (ref, operation, signature) => {
    if (ref === null) return null;
    if (typeof ref !== 'string' || !ID.test(ref)) fail('cursor_invalid');
    const row = cursors.get(ref);
    if (!row || row.operation !== operation || row.signature !== signature) fail('cursor_invalid');
    cursors.delete(ref); // one use, even when a later limit or guard fails
    return row;
  };
  const list = args => {
    if (!exact(args, ['dirRef', 'pageSize', 'cursor']) || !int(args.pageSize, 1, 64)) fail('arguments_invalid');
    const rows = memory.entriesFor(snapshot, inwardRef(args.dirRef));
    const signature = JSON.stringify([args.dirRef, args.pageSize]);
    const prior = resume(args.cursor, 'list', signature), start = prior?.index || 0;
    const batch = rows.slice(start, start + args.pageSize);
    charge('visitedEntries', batch.length);
    const next = start + batch.length;
    return { entries: batch.map(publicRow), truncated: next < rows.length,
      nextCursor: next < rows.length ? cursor({ operation: 'list', signature, index: next }) : null };
  };
  const read = args => {
    if (!exact(args, ['fileRef', 'offset', 'maxBytes'])) fail('arguments_invalid');
    const value = memory.readSlice(snapshot, inwardRef(args.fileRef), args.offset, args.maxBytes);
    charge('readBytes', value.byteCount); charge('returnedTextBytes', Buffer.byteLength(value.text));
    return publicRow(value);
  };
  const search = args => {
    if (!exact(args, ['dirRef', 'query', 'maxMatches', 'cursor']) || !int(args.maxMatches, 1, 32)
        || typeof args.query !== 'string' || !args.query.isWellFormed() || !args.query
        || Buffer.byteLength(args.query) > 256 || /[\x00-\x1f\x7f]/u.test(args.query)) fail('arguments_invalid');
    const files = memory.entriesFor(snapshot, inwardRef(args.dirRef), { recursiveFiles: true });
    const signature = JSON.stringify([args.dirRef, args.query, args.maxMatches]);
    const prior = resume(args.cursor, 'search', signature);
    let index = prior?.index || 0, offset = prior?.offset || 0;
    const matches = [];
    while (index < files.length) {
      guard();
      charge('visitedEntries', 1); charge('scanBytes', files[index].byteCount);
      const page = memory.searchFile(snapshot, files[index].ref, args.query,
        { offset, limit: args.maxMatches - matches.length });
      for (const hit of page.hits) {
        guard(); charge('returnedTextBytes', Buffer.byteLength(args.query));
        matches.push(publicRow(hit));
      }
      if (page.done) { index++; offset = 0; } else offset = page.nextOffset;
      if (matches.length === args.maxMatches) break;
    }
    const more = index < files.length;
    return { matches, truncated: more, nextCursor: more ? cursor({ operation: 'search', signature, index, offset }) : null };
  };
  const scope = Object.freeze({
    describe() { return clone({ version: VERSION, ...info, rootDirRef, tools: ['list', 'read', 'search'], source: info.source }); },
    status() { return clone({ used, limits: budget, cancelled, closed, stopReason: stopped, pendingJobs: 0,
      cleanup: 'complete', cursors: cursors.size, source: info.source,
      physicalFilesystemVerified: false, productionReady: false, runtimeAuthorizationIssued: false }); },
    cancel() { cancelled = true; cursors.clear(); outgoingRefs.clear(); incomingRefs.clear(); },
    close() { closed = true; cursors.clear(); outgoingRefs.clear(); incomingRefs.clear(); },
    execute(request) {
      const header = { version: VERSION, requestId: null };
      if (busy) return { ...header, ok: false, code: 'busy' };
      busy = true;
      activeCursors = [];
      try {
        guard();
        if (!exact(request, ['version', 'binding', 'requestId', 'operation', 'arguments']) || request.version !== VERSION
            || !sameBinding(request.binding, bound) || typeof request.requestId !== 'string' || !ID.test(request.requestId)
            || !['list', 'read', 'search'].includes(request.operation)) fail('request_invalid');
        header.requestId = request.requestId;
        if (seen.has(request.requestId)) fail('request_replayed');
        charge('calls', 1); seen.add(request.requestId);
        const result = ({ list, read, search })[request.operation](request.arguments);
        const reply = { ...header, binding: bound, operation: request.operation, ok: true, code: captured?'memory_read_verified':'synthetic_read_verified',
          result, dataIsNotInstruction: true, delivery: captured?'unverified-memory-only':'synthetic-local-only', goalVerified: false };
        if (Buffer.byteLength(JSON.stringify(reply)) > budget.replyBytes) fail('payload_limit');
        guard();
        return clone(reply);
      } catch (error) {
        const code = memory.failureCode(error);
        for (const ref of activeCursors) cursors.delete(ref);
        if (['scope_changed', 'clock_invalid', 'expired', 'source_unavailable'].includes(code)) {
          stopped = code; cursors.clear(); outgoingRefs.clear(); incomingRefs.clear();
        }
        return { ...header, ok: false, code };
      } finally { activeCursors = null; busy = false; }
    },
  });
  return scope;
}

function createMemoryScope({enabled=false,snapshot,binding:original,current,deadline,expiresAtMs,
  clock=()=>performance.now()/1000,wall=()=>Date.now()/1000,limits={}}={}) {
  if(typeof enabled!=='boolean')fail('enablement_invalid');if(!enabled)return null;
  return buildScope({snapshot,binding:original,current,deadline,expiresAtMs,clock,wall,limits,captured:true});
}
module.exports = Object.freeze({ createSyntheticScopeForTest,createMemoryScope, VERSION, LIMITS });
