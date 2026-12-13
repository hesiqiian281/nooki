'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const api = require('./model-read-private-transport');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const canonical = v => v && typeof v === 'object' ? Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function own(t, { fixtureCase = 'normal', deny = null, holdStage = null } = {}) {
  const state = { frame: {}, backend: {}, revision: 'revision1', enabled: true, visible: true, locked: false }, listeners = new Set(), projections = [], waits = [];
  const port = api.createPrivateReadTransportForTest({ enabled: true, fixtureCase, lifetimeMs: 60000,
    host: { context: () => state, subscribeSafety: fn => { listeners.add(fn); return () => listeners.delete(fn); },
      confirm: p => { projections.push(p); if (p.stage === holdStage) { const d = deferred(); waits.push(d); return d.promise; } return Promise.resolve({ approved: p.stage !== deny }); } } });
  t.after(async () => { for (const d of waits) d.resolve({ approved: false }); await port.close(); });
  return { port, state, projections, waits, listeners, fire: reason => { for (const fn of [...listeners]) fn(reason); },
    ready: async (until = 'forward') => {
      for (const stage of ['source', 'metadata', 'body', 'forward']) { const r = await port.confirm(stage); if (!r.ok || stage === until) return r; }
    } };
}
function record(label, s) {
  const r = s.remote;
  console.log('MR8_CASE ' + JSON.stringify({ label, pid: s.pid, childClosed: s.childClosed, exitCode: s.childExitCode,
    stdoutEnded: s.stdoutEnded, stderrEnded: s.stderrEnded, closeAcknowledged: s.closeAcknowledged,
    cleanup: s.cleanup, forced: s.forced, code: s.code, failureCode: s.failureCode, workSettlementObserved: s.workSettlementObserved,
    workObservationFailed: s.workObservationFailed, originalWorkPromisePending: s.originalWorkPromisePending,
    remote: r ? { budgetOwnerRef: r.budgetOwnerRef, originalBudgetIdentityVerified: r.originalBudgetIdentityVerified,
      requests: r.budget.modelRequestsReserved, total: r.budget.reportedTotalTokensLowerBound,
      outstanding: r.budget.modelCallsOutstanding, calls: r.modelCallsStarted, reservation: r.reservation,
      dataReleased: r.dataReleased, formatterPid: r.formatterPid, formatterExited: r.formatterExited,
      formatterExitCode: r.formatterExitCode, operation: r.operation, sharedLockHeld: r.sharedLockHeld, closed: r.closed,
      inputReaderJoined: r.inputReaderJoined } : null }));
}

test('MR8 default-off ignores host, executable and files without starting anything', () => {
  assert.deepEqual(api.createPrivateReadTransportForTest({ get host() { throw Error('touched'); }, get executable() { throw Error('touched'); } }), { enabled: false, code: 'disabled' });
  assert.throws(() => api.createPrivateReadTransportForTest({ enabled: 1 }), /enablement_invalid/);
  assert.throws(() => api.createPrivateReadTransportForTest({ enabled: true, executable: 'anything' }), /transport_ports_invalid/);
});
test('MR8 reply parser never relaxes exact PID, nonce, owner, sequence, generation or canonical bounds', () => {
  const binding = { ownerRef: 'a'.repeat(48), runId: 'b'.repeat(48), nonce: 'c'.repeat(48) };
  const base = { protocol: api.PROTOCOL, ...binding, generation: 1, sequence: 2, pid: 7, ok: true, code: 'state', payload: {} };
  const line = v => Buffer.from(canonical(v) + '\n');
  assert.equal(api.validatePrivateReplyForTest(line(base), binding, 7, 2).pid, 7);
  for (const change of [{ pid: 8 }, { pid: '7' }, { sequence: true }, { sequence: 1 }, { generation: true }, { nonce: 'd'.repeat(48) },
    { runId: 'd'.repeat(48) }, { ownerRef: 'd'.repeat(48) }, { protocol: 'old-pipe' }, { extra: true }]) {
    assert.throws(() => api.validatePrivateReplyForTest(line({ ...base, ...change }), binding, 7, 2), /reply_invalid/);
  }
  for (const raw of [Buffer.from('{"x":1,"x":1}\n'), Buffer.alloc(32769), Buffer.from(' ' + canonical(base) + '\n')]) {
    assert.throws(() => api.validatePrivateReplyForTest(raw, binding, 7, 2), /reply_invalid/);
  }
  const badUtf8 = line({ ...base, payload: { note: 'x' } });
  badUtf8[badUtf8.indexOf(Buffer.from('"x"')) + 1] = 255;
  assert.throws(() => api.validatePrivateReplyForTest(badUtf8, binding, 7, 2), /reply_invalid/);
});
test('MR8 actual own worker pays the original Python ledger and settles the original Node Promise', async t => {
  const h = own(t); assert.equal((await h.port.begin()).ok, true);
  const originalRef = h.port.status().remote.budgetOwnerRef;
  assert.equal(h.port.status().remote.budget.modelRequestsReserved, 1);
  await h.ready();
  const projection = h.projections.at(-1), raw = Buffer.from(projection.requestPreview);
  assert.equal(createHash('sha256').update(raw).digest('hex'), projection.requestHash);
  const body = JSON.parse(projection.requestPreview);
  assert(Array.isArray(body.messages)); assert.equal(body.max_tokens, 128); assert.equal(body.thinking.type, 'disabled');
  assert.equal((await h.port.dispatch()).ok, true);
  const original = h.port.whenWorkSettled(); assert.strictEqual(original, h.port.whenWorkSettled());
  const settled = await original; assert.equal(settled.operation, 'preview_verified');
  assert.equal(settled.originalBudgetIdentityVerified, true); assert.equal(settled.budgetOwnerRef, originalRef);
  const s = await h.port.close();
  assert.equal(s.cleanup, 'complete'); assert.equal(s.childExitCode, 0); assert.equal(s.remote.budget.modelRequestsReserved, 2);
  assert.equal(s.remote.budget.reportedTotalTokensLowerBound, 15); assert.equal(s.remote.budget.modelCallsOutstanding, 0);
  assert.equal(s.remote.formatterExited, true); assert.equal(s.remote.formatterExitCode, 0);
  assert.equal(s.remote.dataReleased, true); assert.equal(s.remote.sharedLockHeld, false);
  assert.equal(s.workSettlementObserved, true); assert.equal(s.originalWorkPromisePending, false);
  assert.equal(h.listeners.size, 0); assert.equal(s.productionReady, false); assert.equal(s.auditBound, false);
  assert.equal((await h.port.begin()).code, 'parent_reused');
  record('normal', s);
});
for (const stage of ['source', 'metadata', 'body', 'forward']) test('MR8 actual own worker refuses ' + stage + ' with zero new calls', async t => {
  const h = own(t, { deny: stage }); assert.equal((await h.port.begin()).ok, true);
  assert.equal((await h.ready(stage)).code, stage + '_denied');
  const s = await h.port.close(); assert.equal(s.cleanup, 'complete'); assert.equal(s.childExitCode, 0);
  assert.equal(s.remote.budget.modelRequestsReserved, 1); assert.equal(s.remote.modelCallsStarted, 0);
  record(stage + '-denied', s);
});
test('MR8 actual pending model survives cancel until same worker settlement, then records late usage', async t => {
  const h = own(t, { fixtureCase: 'hold' }); assert((await h.port.begin()).ok); await h.ready(); await h.port.dispatch();
  const original = h.port.whenWorkSettled(); let settled = false; original.then(() => { settled = true; });
  for (let i = 0; i < 20 && h.port.status().remote.modelCallsStarted === 0; i++) { await pause(10); await h.port.refresh(); }
  assert.equal(h.port.status().remote.modelCallsStarted, 1);
  await h.port.cancel(); await pause(30); await h.port.refresh();
  assert.equal(settled, false); assert.equal(h.port.status().originalWorkPromisePending, true);
  assert.equal(h.port.status().remote.budget.modelCallsOutstanding, 1); assert.equal(h.port.status().remote.sharedLockHeld, true);
  await h.port.releaseForTest(); await original;
  const s = await h.port.close(); assert.equal(s.cleanup, 'complete'); assert.equal(s.code, 'cancelled');
  assert.equal(s.remote.budget.reportedTotalTokensLowerBound, 15); assert.equal(s.remote.budget.modelRequestsReserved, 2);
  record('cancel-late-usage', s);
});
test('MR8 actual dispatch reply loss never retries or creates a fresh parent budget', async t => {
  const h = own(t, { fixtureCase: 'drop-dispatch-reply' }); assert((await h.port.begin()).ok); await h.ready();
  const r = await h.port.dispatch(); assert.equal(r.ok, false); assert.equal(r.code, 'rpc_timeout');
  const s = await h.port.close(); assert.equal(s.code, 'rpc_timeout'); assert.equal(s.failed, true);
  assert.equal(s.cleanup, 'complete'); assert.equal(s.remote.modelCallsStarted, 1); assert.equal(s.remote.budget.modelRequestsReserved, 2);
  assert.equal(s.remote.budget.reportedTotalTokensLowerBound, 15); record('dispatch-reply-lost', s);
});
test('MR8 actual close ACK loss is a failure despite physical worker exit and EOF', async t => {
  const h = own(t, { fixtureCase: 'close-ack-missing' }); assert((await h.port.begin()).ok); const s = await h.port.close();
  assert.equal(s.physicalCleanupComplete, true); assert.equal(s.childExitCode, 1); assert.equal(s.closeAcknowledged, false);
  assert.equal(s.cleanup, 'failed'); record('close-ack-missing', s);
});
test('MR8 actual close ACK with nonzero exit never becomes complete', async t => {
  const h = own(t, { fixtureCase: 'exit-after-close-ack' }); assert((await h.port.begin()).ok); const s = await h.port.close();
  assert.equal(s.physicalCleanupComplete, true); assert.equal(s.childExitCode, 1); assert.equal(s.closeAcknowledged, true);
  assert.equal(s.failed, true); assert.equal(s.cleanup, 'failed'); record('nonzero-after-close-ack', s);
});
test('MR8 actual unknown response preserves original reservation without false known usage', async t => {
  const h = own(t, { fixtureCase: 'unknown' }); assert((await h.port.begin()).ok); await h.ready(); await h.port.dispatch();
  const settled = await h.port.whenWorkSettled(); assert.equal(settled.modelOutcomeUnknown, true);
  const s = await h.port.close(); assert.equal(s.cleanup, 'complete'); assert.equal(s.remote.budget.modelRequestsReserved, 2);
  assert.equal(s.remote.budget.reportedTotalTokensLowerBound, 3); assert.equal(s.remote.modelCallsStarted, 1); record('unknown-response', s);
});
test('MR8 actual unexpected own worker exit rejects rather than resolves the original work Promise', async t => {
  const h = own(t, { fixtureCase: 'exit-during-held' }); assert((await h.port.begin()).ok); await h.ready();
  await h.port.dispatch(); const original = h.port.whenWorkSettled();
  await assert.rejects(original, /work_settlement_unknown/);
  const s = await h.port.close(); assert.equal(s.childExitCode, 7); assert.equal(s.physicalCleanupComplete, true);
  assert.equal(s.cleanup, 'failed'); assert.equal(s.workSettlementObserved, false); assert.equal(s.workObservationFailed, true);
  assert.equal(s.remote.budget.modelRequestsReserved, 2); assert.equal(s.remote.budget.modelCallsOutstanding, 1);
  assert.equal(s.code, 'worker_exit_unknown'); record('unexpected-worker-exit', s);
});
test('MR8 actual host revocation during forward confirmation cannot reuse a late approval', async t => {
  const h = own(t, { holdStage: 'forward' }); assert((await h.port.begin()).ok); await h.ready('body');
  const confirm = h.port.confirm('forward'); assert.equal(h.waits.length, 1); h.fire('frame_changed');
  const r = await confirm; assert.equal(r.code, 'frame_changed');
  const before = await h.port.close(); assert.equal(before.cleanup, 'pending'); assert.equal(before.confirmationsPending, 1);
  h.waits[0].resolve({ approved: true }); await pause(0);
  const s = await h.port.close(); assert.equal(s.cleanup, 'complete'); assert.equal(s.code, 'frame_changed');
  assert.equal(s.remote.modelCallsStarted, 0); assert.equal(s.remote.budget.modelRequestsReserved, 1); record('late-forward-approval', s);
});
