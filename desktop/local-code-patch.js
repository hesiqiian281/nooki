'use strict';

// CA3 complete-text proposals -> immutable, full multi-file artifact. Never applies source.
const crypto = require('node:crypto');
const memory = require('./local-code-snapshot');
const artifacts = require('./local-code-artifact');
const { completeReplacementDiff: diffOf } = require('./local-code-diff');
const VERSION = 'local-code-patch-v1', MAX_BYTES = 2097152;
const ID = /^[a-f0-9]{48}$/, SHA = /^[a-f0-9]{64}$/;
const CANDIDATES = new WeakMap(), PREPARED = new WeakMap();
const KEYS = ['runId', 'parentRef', 'rootRef', 'rootVersion', 'recipientVersion', 'generation'];
const clone = value => JSON.parse(JSON.stringify(value));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const exact = (v, keys) => memory.dataObject(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const binding = v => exact(v, KEYS) && ['runId', 'parentRef', 'rootRef'].every(k => typeof v[k] === 'string' && ID.test(v[k]))
  && ['rootVersion', 'recipientVersion'].every(k => typeof v[k] === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(v[k]))
  && Number.isSafeInteger(v.generation) && v.generation >= 0 && v.generation <= 1000000;
const CODES = new Set(['patch_invalid', 'scope_invalid', 'closed', 'cancelled', 'expired', 'clock_invalid',
  'scope_changed', 'baseline_conflict', 'candidate_invalid', 'candidate_limit', 'request_replayed',
  'artifact_unknown', 'source_unavailable', 'busy', 'limit_exhausted']);
class PatchError extends Error {
  constructor(code) { const safe = CODES.has(code) ? code : 'patch_invalid'; super(safe); this.code = safe; }
}
function fail(code) { throw new PatchError(code); }
function fullText(snapshot, ref, size) {
  const pieces = [];
  for (let offset = 0; offset < size;) {
    const chunk = memory.readSlice(snapshot, ref, offset, 16384);
    pieces.push(chunk.text); offset = chunk.nextOffset;
  }
  return Buffer.from(pieces.join(''), 'utf8');
}
function createSyntheticPatchSessionForTest({ enabled = false, snapshot, binding: input, current, store,
  deadline, expiresAtMs, clock = () => performance.now() / 1000, wall = () => Date.now() / 1000 } = {}) {
  if (typeof enabled !== 'boolean') fail('scope_invalid');
  if (!enabled) return null;
  const info = memory.snapshotInfo(snapshot);
  if (!binding(input) || !artifacts.isOwnedStore(store) || typeof current !== 'function'
      || typeof clock !== 'function' || typeof wall !== 'function' || !Number.isFinite(deadline)
      || !Number.isSafeInteger(expiresAtMs) || expiresAtMs < 1) fail('scope_invalid');
  const bound = Object.freeze(clone(input)), rows = new Map(), usedIds = new Set();
  let mono = clock(), epoch = wall(), stopped = null, closed = false, busy = false, calls = 0;
  if (!Number.isFinite(mono) || !Number.isFinite(epoch)) fail('clock_invalid');
  const end = Math.min(deadline, mono + 120);
  const guard = () => {
    try {
    if (closed) fail('closed');
    if (stopped) fail(stopped);
    const a = clock(), b = wall();
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < mono || b < epoch) fail('clock_invalid');
    mono = a; epoch = b;
    if (a >= end || b * 1000 >= expiresAtMs) fail('expired');
    const now = current();
    if (!exact(now, ['snapshot', 'binding']) || !binding(now.binding)
        || KEYS.some(k => now.binding[k] !== bound[k])) fail('scope_changed');
    if (now.snapshot !== snapshot) fail('baseline_conflict');
    const c = clock(), d = wall();
    if (!Number.isFinite(c) || !Number.isFinite(d) || c < mono || d < epoch) fail('clock_invalid');
    mono = c; epoch = d;
    if (c >= end || d * 1000 >= expiresAtMs) fail('expired');
    if (closed) fail('closed');
    if (stopped) fail(stopped);
    } catch (error) {
      const code = error instanceof PatchError && CODES.has(error.code) ? error.code : 'source_unavailable';
      if (['expired', 'clock_invalid', 'scope_changed', 'baseline_conflict', 'source_unavailable'].includes(code)) stopped = code;
      throw new PatchError(code);
    }
  };
  const guarded = (fn, onPublicationFailure) => {
    if (busy) fail('busy');
    busy = true;
    try {
      guard(); if (calls >= 30) fail('limit_exhausted'); calls++;
      const value = fn();
      try { guard(); } catch (error) { onPublicationFailure?.(); throw error; }
      return value;
    }
    catch (error) {
      const code = error instanceof PatchError && CODES.has(error.code) ? error.code : 'source_unavailable';
      if (['expired', 'clock_invalid', 'scope_changed', 'baseline_conflict', 'source_unavailable'].includes(code)) stopped = code;
      throw new PatchError(code);
    } finally { busy = false; }
  };
  const tree = new Map();
  const addDir = (ref, name) => {
    tree.set(name, { kind: 'directory', ref });
    for (const row of memory.entriesFor(snapshot, ref)) {
      tree.set(row.relativePath, row);
      if (row.kind === 'directory') addDir(row.ref, row.relativePath);
    }
  };
  addDir(info.rootDirRef, '');
  const own = cap => { const row = CANDIDATES.get(cap); if (!row || row.owner !== api) fail('candidate_invalid'); return row; };
  const api = Object.freeze({
    propose(dto) {
      return guarded(() => {
        if (rows.size >= 16) fail('candidate_limit');
        if (!exact(dto, ['version', 'baseSnapshotRef', 'files']) || dto.version !== VERSION
            || dto.baseSnapshotRef !== info.snapshotRef || !Array.isArray(dto.files)
            || dto.files.length < 1 || dto.files.length > 8 || Reflect.ownKeys(dto.files).length !== dto.files.length + 1
            || !Array.from({ length: dto.files.length }, (_, i) => Object.getOwnPropertyDescriptor(dto.files, String(i)))
              .every(d => d && d.enumerable && Object.hasOwn(d, 'value'))) fail('patch_invalid');
        const seen = new Set(), output = []; let total = 0, diff = '';
        for (const item of dto.files) {
          guard();
          if (!exact(item, ['operation', 'relativePath', 'base', 'afterText'])
              || !['create', 'modify'].includes(item.operation) || typeof item.relativePath !== 'string'
              || typeof item.afterText !== 'string' || !item.afterText.isWellFormed()) fail('patch_invalid');
          const key = item.relativePath.normalize('NFC').toLowerCase();
          if (seen.has(key)) fail('patch_invalid'); seen.add(key);
          const after = Buffer.from(item.afterText, 'utf8');
          // Reuse the exact CA2 name/content policy, not a second weaker path filter.
          try { memory.createSyntheticSnapshotForTest({ enabled: true, entries: [{ path: item.relativePath, kind: 'file', bytes: after }] }); }
          catch { fail('patch_invalid'); }
          const original = tree.get(item.relativePath);
          let before = Buffer.alloc(0), base;
          if (item.operation === 'modify') {
            if (!original || original.kind !== 'file' || !exact(item.base, ['identityRef', 'sha256'])
                || item.base.identityRef !== original.identityRef || typeof item.base.sha256 !== 'string'
                || !SHA.test(item.base.sha256) || item.base.sha256 !== original.sha256) fail('baseline_conflict');
            before = fullText(snapshot, original.ref, original.byteCount);
            if (hash(before) !== original.sha256) fail('baseline_conflict');
            base = { identityRef: original.identityRef, sha256: original.sha256 };
          } else {
            const parent = tree.get(item.relativePath.split('/').slice(0, -1).join('/'));
            if (original || [...tree.keys()].some(p => p.normalize('NFC').toLowerCase() === key)
                || !parent || parent.kind !== 'directory' || !exact(item.base, ['expectedAbsent', 'parentRef'])
                || item.base.expectedAbsent !== true || item.base.parentRef !== parent.ref) fail('baseline_conflict');
            if (!after.length || after.length > 65536) fail('candidate_limit');
            base = { expectedAbsent: true, parentRef: parent.ref };
          }
          if (item.operation === 'modify' && before.equals(after)) fail('patch_invalid');
          total += before.length + after.length;
          if (total > 524288) fail('candidate_limit');
          output.push({ operation: item.operation, relativePath: item.relativePath, base,
            before: { sha256: hash(before), byteCount: before.length, base64: before.toString('base64') },
            after: { sha256: hash(after), byteCount: after.length, base64: after.toString('base64') } });
          diff += diffOf(item, before, after);
        }
        const ref = crypto.randomBytes(24).toString('hex');
        const body = { version: VERSION, candidateRef: ref, baseSnapshotRef: info.snapshotRef,
          files: output, diff, diffSha256: hash(Buffer.from(diff)), sourceModified: false, testsExecuted: false,
          delivery: 'synthetic-local-only' };
        const bytes = Buffer.from(JSON.stringify(body), 'utf8');
        if (bytes.length > MAX_BYTES) fail('candidate_limit');
        const cap = Object.freeze({ source: 'synthetic-patch-candidate' });
        const row = { owner: api, ref, bytes, sha256: hash(bytes), state: 'proposed', exported: false };
        CANDIDATES.set(cap, row); rows.set(ref, row); return cap;
      });
    },
    preview(cap) { return guarded(() => { const row = own(cap); return { artifact: JSON.parse(row.bytes.toString('utf8')),
      sha256: row.sha256, byteCount: row.bytes.length }; }); },
    prepare(cap) { return guarded(() => {
      const row = own(cap); if (row.state !== 'proposed') fail('candidate_invalid');
      row.state = 'prepared'; const prepared = Object.freeze({ source: 'synthetic-prepared-patch' });
      PREPARED.set(prepared, row); return prepared;
    }); },
    export(prepared, requestId) {
      return guarded(() => {
        const row = PREPARED.get(prepared);
        if (!row || row.owner !== api || row.state !== 'prepared' || row.exported) fail('candidate_invalid');
        if (typeof requestId !== 'string' || !ID.test(requestId)) fail('patch_invalid');
        if (usedIds.has(requestId)) fail('request_replayed');
        usedIds.add(requestId); row.exported = true; row.state = 'exporting';
        try {
          const receipt = store.writeOnce(requestId, Buffer.from(row.bytes), guard);
          guard();
          if (!artifacts.verifyReceipt(store, receipt, { requestId, sha256: row.sha256, byteCount: row.bytes.length })) fail('artifact_unknown');
          row.state = 'patch_export_verified';
          return Object.freeze({ code: row.state, artifactRef: receipt.artifactRef, sha256: row.sha256,
            byteCount: row.bytes.length, goalVerified: false, appliedVerified: false, testsExecuted: false });
        } catch { row.state = 'artifact_unknown'; fail('artifact_unknown'); }
      }, () => {
        const row = PREPARED.get(prepared);
        if (row?.owner === api && row.state === 'patch_export_verified') row.state = 'artifact_unknown';
      });
    },
    status() { return { candidates: [...rows.values()].map(r => ({ candidateRef: r.ref, state: r.state })),
      calls, closed, stopReason: stopped, cleanup: store.status().cleanup, productionReady: false, runtimeAuthorizationIssued: false }; },
    cancel() { stopped = stopped || 'cancelled'; },
    close() { closed = true; return api.status(); },
  });
  return api;
}
module.exports = Object.freeze({ createSyntheticPatchSessionForTest, VERSION, PatchError });
