'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
function slice(startText, endText) {
  const from = source.indexOf(startText), to = source.indexOf(endText, from);
  assert.ok(from >= 0 && to > from, 'source anchors moved: ' + startText);
  return source.slice(from, to);
}

// These five exits used to carry no test at all: a helper crash, a stray search window and a
// lease-recovery rejection were only ever exercised by hand on the real machine.
const pieces = [
  slice('async function rejectComputerLeaseRecovery(', 'function observeComputerInputSource('),
  slice('async function clearComputerStrayWindow(', 'function rollbackComputerStep('),
  slice('function nativeCallRefusal(', '// Recover a native probe'),
  slice('function recoverNativeProbe(', '// The receipt for a thrown native probe'),
  slice('function computerNativeThrowReceipt(', 'function computerTaskAbortResult('),
].join('\n');

function sandbox(overrides = {}) {
  const calls = { logs: [], stops: [], cancels: [], native: [], rollbacks: 0 };
  const scope = {
    activeComputerAssist: overrides.active || null,
    log: (name, detail) => calls.logs.push([name, String(detail)]),
    logComputerDiagnostic: () => {},
    runWindowsInputScript: async (...args) => { calls.native.push(args); if (overrides.nativeThrows) throw new Error('helper down'); return overrides.nativeResult ?? { ok: false }; },
    stopComputerSessionForSafety: (context, status, message) => calls.stops.push([status, message]),
    cancelComputerAssist: async reason => calls.cancels.push(reason),
    rollbackComputerStep: () => { calls.rollbacks += 1; return overrides.rollback ?? null; },
  };
  vm.runInNewContext(pieces, scope);
  return { scope, calls };
}

test('a native helper crash becomes a named zero-input refusal, never an exception', () => {
  const { scope, calls } = sandbox();
  const refused = scope.nativeCallRefusal({}, 'probe', new Error('helper exploded'));
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 'probe_failed');
  assert.match(refused.error, /helper exploded/);
  assert.match(refused.error, /没有发出任何输入/);
  assert.equal(scope.nativeCallRefusal({}, 'probe', undefined).status, 'probe_failed');
  assert.match(scope.nativeCallRefusal({}, null, '').error, /unknown/);
  assert.match(calls.logs[0][1], /step=probe_failed/);
});

test('a probe rejection is recorded on the failure object and never escapes', async () => {
  const { scope } = sandbox();
  const failure = {};
  const error = new Error('probe refused');
  assert.equal(scope.recoverNativeProbe(failure, () => { throw error; }), null);
  assert.equal(failure.error, error);
  const pending = scope.recoverNativeProbe(failure, async () => { throw error; });
  assert.equal(await pending, null);
  assert.equal(failure.error, error);
  assert.equal(await scope.recoverNativeProbe({}, async () => 42), 42);
});

test('a thrown native probe hands the step back while the rollback budget lasts', () => {
  const receipt = { ok: false, status: 'retry_after_rollback', stepConsumed: false, error: 'rolled back' };
  const fresh = sandbox({ rollback: receipt });
  assert.equal(fresh.scope.computerNativeThrowReceipt({}, 'click', new Error('boom')), receipt);
  assert.equal(fresh.calls.stops.length, 0, 'a rolled-back step must not stop the run');
  assert.equal(fresh.calls.rollbacks, 1);
  const spent = sandbox();
  const context = {};
  const out = spent.scope.computerNativeThrowReceipt(context, 'click', new Error('boom'));
  assert.equal(out.ok, false);
  assert.equal(out.stepConsumed, false);
  assert.equal(spent.calls.stops.length, 1);
  assert.equal(spent.calls.stops[0][0], 'click_failed');
  const finished = sandbox();
  finished.scope.computerNativeThrowReceipt({ terminalStatus: 'uncertain' }, 'click', new Error('boom'));
  assert.equal(finished.calls.stops.length, 0, 'a terminal verdict must not be overwritten');
});

test('the stray search window is only closed after a live binding and a real close', async () => {
  const context = { binding: { handle: 'window:7:0', processId: 7, title: 'WeChat' } };
  for (const guarded of [{}, { binding: context.binding, cancelled: true }, { binding: context.binding, terminalStatus: 'blocked' }]) {
    const { scope, calls } = sandbox();
    assert.equal(await scope.clearComputerStrayWindow(guarded), false);
    assert.equal(calls.native.length, 0, 'a finished run never runs the helper');
  }
  const thrown = sandbox({ nativeThrows: true });
  assert.equal(await thrown.scope.clearComputerStrayWindow(context), false);
  assert.match(thrown.calls.logs.at(-1)[1], /helper down/);
  const closed = sandbox({ nativeResult: { ok: true, closed: true, reason: 'closed', title: '搜索聊天记录' } });
  assert.equal(await closed.scope.clearComputerStrayWindow(context), true);
  assert.equal(closed.calls.native[0][0], 'stray');
  assert.equal(closed.calls.native[0][1].handle, 'window:7:0');
  const refused = sandbox({ nativeResult: { ok: false, closed: false } });
  assert.equal(await refused.scope.clearComputerStrayWindow(context), false);
});

test('a rejected lease recovery keeps uncertainty when an input is still in flight', async () => {
  const idle = sandbox({ active: { id: 'c' } });
  await idle.scope.rejectComputerLeaseRecovery({ id: 'other' });
  assert.deepEqual(idle.calls.cancels, [], 'an unrelated context is left alone');
  const context = { id: 'c', inputInFlight: true };
  const flying = sandbox({ active: context });
  await flying.scope.rejectComputerLeaseRecovery(context);
  assert.deepEqual(flying.calls.stops.map(row => row[0]), ['post_action_observation_failed']);
  assert.deepEqual(flying.calls.cancels, ['lease_refresh_rejected']);
  const sameContext = { id: 'c' };
  const idleContext = sandbox({ active: sameContext });
  await idleContext.scope.rejectComputerLeaseRecovery(sameContext);
  assert.deepEqual(idleContext.calls.stops, []);
  assert.deepEqual(idleContext.calls.cancels, ['lease_refresh_rejected']);
});