'use strict';

// Trusted synthetic caller only: take/audit are test ports, NOT actual main authorization.
const crypto = require('node:crypto');
const wire = require('./local-code-channel');
const scopeModule = require('./local-code-scope');
const patchModule = require('./local-code-patch');
const memory = require('./local-code-snapshot');
const artifacts = require('./local-code-artifact');
const id = () => crypto.randomBytes(24).toString('hex');
const CODES = new Set(wire.CODES);
function fault(code) { const e = new Error(CODES.has(code) ? code : 'source_unavailable'); e.code = e.message; return e; }
function createSyntheticCodeHostForTest({ enabled = false, snapshot, binding, current, store, take, audit,
  deadline, expiresAtMs, clock = () => performance.now() / 1000, wall = () => Date.now() / 1000, initialSequence = 0 } = {}) {
  if (typeof enabled !== 'boolean') throw fault('channel_invalid');
  if (!enabled) return null;
  memory.snapshotInfo(snapshot);
  if (!wire.binding(binding) || !artifacts.isOwnedStore(store) || ![current, take, audit, clock, wall].every(v => typeof v === 'function')
      || !Number.isFinite(deadline) || !Number.isSafeInteger(expiresAtMs) || expiresAtMs < 1
      || !Number.isSafeInteger(initialSequence) || initialSequence < 0 || initialSequence > 1) throw fault('channel_invalid');
  const bound = wire.decode(wire.encode(binding)), seen = new Set(), caps = new Map(), prepared = new Map(), outcomes = new Map();
  const directories = new Map(), publicDirectories = new Map();
  const indexDirectories = (ref, relativePath) => {
    directories.set(relativePath, ref);
    for (const row of memory.entriesFor(snapshot, ref)) if (row.kind === 'directory') indexDirectories(row.ref, row.relativePath);
  };
  indexDirectories(memory.snapshotInfo(snapshot).rootDirRef, '');
  const pending = new Set();
  let sequence = initialSequence, busy = false, stopped = null, closed = false, mono = clock(), epoch = wall();
  if (!Number.isFinite(mono) || !Number.isFinite(epoch)) throw fault('clock_invalid');
  const end = Math.min(deadline, mono + 120);
  function sync(value, code) {
    if (value && typeof value.then === 'function') {
      const job = Promise.resolve(value); pending.add(job);
      job.then(() => pending.delete(job), () => pending.delete(job));
      throw fault(code);
    }
    return value;
  }
  function guard() {
    if (closed) throw fault('closed');
    if (stopped) throw fault(stopped);
    try {
      const a = clock(), b = wall();
      if (!Number.isFinite(a) || !Number.isFinite(b) || a < mono || b < epoch) throw fault('clock_invalid');
      mono = a; epoch = b;
      if (a >= end || b * 1000 >= expiresAtMs) throw fault('expired');
      const live = sync(current(), 'source_unavailable');
      if (!wire.exact(live, ['snapshot', 'binding']) || live.snapshot !== snapshot
          || !wire.binding(live.binding) || Object.keys(bound).some(k => bound[k] !== live.binding[k])) throw fault('scope_changed');
      const c = clock(), d = wall();
      if (!Number.isFinite(c) || !Number.isFinite(d) || c < mono || d < epoch) throw fault('clock_invalid');
      mono = c; epoch = d;
      if (c >= end || d * 1000 >= expiresAtMs) throw fault('expired');
      if (closed || stopped) throw fault(closed ? 'closed' : stopped);
    } catch (e) { stopped ||= CODES.has(e.code) ? e.code : 'source_unavailable'; throw fault(stopped); }
  }
  const options = { enabled: true, snapshot, binding: bound, current: () => { guard(); return { snapshot, binding: bound }; },
    store, deadline: end, expiresAtMs, clock, wall };
  const scope = scopeModule.createSyntheticScopeForTest(options), patch = patchModule.createSyntheticPatchSessionForTest(options);
  function event(request, stage, code) {
    try {
    const result = sync(audit(Object.freeze({ requestId: request.requestId, sequence: request.sequence,
      operation: request.operation, stage, code })), 'audit_failed');
    if (result !== true) throw fault('audit_failed');
    } catch { throw fault('audit_failed'); }
  }
  function operate(r) {
    const a = r.arguments;
    if (r.operation === 'describe') {
      if (!wire.exact(a, [])) throw fault('arguments_invalid');
      const value = scope.describe(); publicDirectories.set(value.rootDirRef, directories.get('')); return value;
    }
    if (['list', 'read', 'search'].includes(r.operation)) {
      const reply = scope.execute({ version: scopeModule.VERSION, binding: bound, requestId: r.requestId,
        operation: r.operation, arguments: a });
      if (!reply.ok) throw fault(reply.code);
      if (r.operation === 'list') for (const row of reply.result.entries) {
        if (row.kind === 'directory') publicDirectories.set(row.ref, directories.get(row.relativePath));
      }
      return reply.result;
    }
    if (r.operation === 'propose') {
      if (!wire.exact(a, ['proposal'])) throw fault('arguments_invalid');
      const proposal = wire.decode(wire.encode(a.proposal));
      if (Array.isArray(proposal.files)) for (const item of proposal.files) {
        if (item?.operation === 'create' && wire.exact(item.base, ['expectedAbsent', 'parentRef'])) {
          if (!publicDirectories.has(item.base.parentRef)) throw fault('baseline_conflict');
          item.base.parentRef = publicDirectories.get(item.base.parentRef);
        }
      }
      const cap = patch.propose(proposal), ref = id(); caps.set(ref, { cap, reviewed: false });
      return { candidateRef: ref };
    }
    if (['preview', 'prepare'].includes(r.operation)) {
      if (!wire.exact(a, ['candidateRef']) || !caps.has(a.candidateRef)) throw fault('candidate_invalid');
      const row = caps.get(a.candidateRef);
      if (r.operation === 'preview') return patch.preview(row.cap);
      if (!row.reviewed) throw fault('candidate_invalid');
      const value = patch.prepare(row.cap), ref = id(); prepared.set(ref, value);
      return { preparedRef: ref };
    }
    if (r.operation === 'export') {
      if (!wire.exact(a, ['preparedRef']) || !prepared.has(a.preparedRef)) throw fault('candidate_invalid');
      const cap = prepared.get(a.preparedRef); prepared.delete(a.preparedRef);
      const result = patch.export(cap, r.requestId);
      return result;
    }
    if (!wire.exact(a, ['requestId']) || !outcomes.has(a.requestId)) throw fault('arguments_invalid');
    return { outcome: { ...outcomes.get(a.requestId) } }; // finite local metadata, no second export or result replay
  }
  function response(r, ok, code, result = null) {
    return { version: wire.VERSION, binding: r.binding, requestId: r.requestId, sequence: r.sequence, operation: r.operation,
      ok, code, result, goalVerified: false, appliedVerified: false, testsExecuted: false, productionReady: false,
      dataIsNotInstruction: true, delivery: 'synthetic-local-only' };
  }
  const host = Object.freeze({
    execute(bytes) {
      // Invalid unbound transport has no request echo and throws a content-free finite error.
      let r;
      try { r = wire.request(wire.decode(bytes)); } catch { throw fault('channel_invalid'); }
      if (busy) return wire.encode(response(r, false, 'busy'));
      busy = true; let dispatched = false, reserved = false;
      try {
        guard();
        if (Object.keys(bound).some(k => r.binding[k] !== bound[k])) throw fault('scope_changed');
        if (seen.has(r.requestId)) throw fault('request_replayed');
        if (r.sequence !== sequence + 1) throw fault('sequence_invalid');
        if (sequence >= 30 || pending.size || store.status().cleanup !== 'complete') throw fault('cleanup_pending');
        seen.add(r.requestId); sequence++;
        event(r, 'reserved', 'started'); reserved = true; guard();
        const debit = sync(take(Object.freeze({ requestId: r.requestId, sequence: r.sequence, operation: r.operation })), 'parent_denied');
        if (debit !== true) throw fault('parent_denied');
        guard(); dispatched = true;
        const value = operate(r);
        // A complete transport reply must fit before ACK; never truncate a candidate preview.
        const result = wire.encode(response(r, true, 'synthetic_result', value));
        event(r, 'settled', 'synthetic_result'); guard();
        if (r.operation === 'preview') caps.get(r.arguments.candidateRef).reviewed = true;
        outcomes.set(r.requestId, { operation: r.operation, state: 'reply_prepared', dispatched });
        return result;
      } catch (e) {
        let code = CODES.has(e.code) ? e.code : e.message === 'channel_invalid' ? 'payload_limit' : 'source_unavailable';
        if (reserved && code !== 'audit_failed') {
          try { event(r, 'withheld', code); } catch { code = 'audit_failed'; }
        }
        if (dispatched && r.operation === 'export') {
          const observed = store.lookup(r.requestId);
          outcomes.set(r.requestId, { operation: r.operation, state: 'artifact_unknown', dispatched: true,
            artifactRef: observed?.artifactRef || null, bytesVerifiedAtStore: observed?.bytesVerified === true });
        }
        if (['audit_failed', 'parent_denied', 'scope_changed', 'source_unavailable'].includes(code)) stopped ||= code;
        return wire.encode(response(r, false, code));
      } finally { busy = false; }
    },
    status() { return { sequence, stopped, closed, pendingPorts: pending.size,
      cleanup: pending.size || store.status().cleanup !== 'complete' ? 'pending' : 'complete',
      outcomes: [...outcomes].map(([requestId, row]) => ({ requestId, ...row })),
      source: 'synthetic-only', originalParentLedgerBound: false, productionReady: false }; },
    cancel() { stopped ||= 'cancelled'; scope.cancel(); patch.cancel(); },
    close() { closed = true; scope.close(); patch.close(); store.close(); return host.status(); },
  });
  return host;
}
module.exports = Object.freeze({ createSyntheticCodeHostForTest });
