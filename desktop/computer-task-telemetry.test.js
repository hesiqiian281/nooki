'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerTaskTelemetry, STAGES, ENTRY_STAGES, OUTCOME } = require('./computer-task-telemetry');
const { computerTaskDiagnostics } = require('./computer-task-protocol');
function fixture() {
  let clock = 0;
  const registry = createComputerTaskTelemetry({ now: () => clock });
  return { registry, tick: value => { clock = value; } };
}
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

test('B6j kinds have fixed separate allowlists and cannot accept arbitrary user/model timing keys', async () => {
  assert.throws(() => createComputerTaskTelemetry({ kind: 'private title' }), /invalid telemetry kind/);
  const entry = createComputerTaskTelemetry({ kind: 'entry' }).begin(), window = createComputerTaskTelemetry().begin();
  await assert.rejects(entry.measure('firstFrameMs', () => true), /invalid telemetry stage/);
  await assert.rejects(window.measure('resourcePickerMs', () => true), /invalid telemetry stage/);
  assert.equal(Object.keys(entry.snapshot()).length, ENTRY_STAGES.length * 2 + 5);
  assert.equal(Object.keys(window.snapshot()).length, STAGES.length * 2 + 5);
});

test('B6j entry and window registries may overlap but elapsed clocks and ended receipts never replace each other', async () => {
  let clock = 0;
  const entry = createComputerTaskTelemetry({ kind: 'entry', now: () => clock }), window = createComputerTaskTelemetry({ now: () => clock });
  const task = entry.begin(); clock = 10; const session = window.begin(); clock = 30; session.finish({ ok: true });
  const endedWindow = window.snapshot(); clock = 50; task.finish({ ok: true });
  assert.equal(entry.snapshot().lastRun.elapsedMs, 50); assert.equal(window.snapshot().lastRun.elapsedMs, 20);
  assert.deepEqual(window.snapshot(), endedWindow); assert.equal(entry.snapshot().lastRun.firstFrameMs, undefined);
});

test('B6j entry terminal choice/timeout codes are explicit and snapshots remain bounded numeric without request identities', async () => {
  const registry = createComputerTaskTelemetry({ kind: 'entry' });
  for (const [result, expected] of [[{ code: 'ambiguous_app', choices: [{ title: 'secret' }] }, 5],
    [{ code: 'ambiguous_target' }, 5], [{ code: 'time_limit' }, 6], [{ code: 'unknown-private' }, 2]]) {
    registry.begin().finish(result); const row = registry.snapshot().lastRun;
    assert.equal(row.outcomeCode, expected); assert.ok(Object.values(row).every(value => value === null || Number.isSafeInteger(value)));
    assert.doesNotMatch(JSON.stringify(row), /secret|unknown-private/); assert.ok(JSON.stringify(row).length < 2000);
  }
});

test('B6j trusted diagnostics filter entry fields and inherit old input/resource limits without authorizing operations', () => {
  const before = computerTaskDiagnostics({ implementationStage: 'B6i-host-timing' });
  const after = computerTaskDiagnostics({ implementationStage: 'B6j-entry-timing', runtimeResources: {
    entryTiming: { activeRuns: 0, elapsedMs: 200, resourcePickerMs: 0, title: 'secret', executionMs: 'secret' } } });
  assert.equal(after.capabilities.entryStageTiming, true);
  for (const [key, value] of Object.entries(before.capabilities)) if (key !== 'entryStageTiming') assert.equal(after.capabilities[key], value, key);
  assert.deepEqual(after.limits, before.limits); assert.equal(after.canStart, false);
  assert.equal(after.runtimeResources.entryTiming.resourcePickerMs, 0); assert.equal(after.runtimeResources.entryTiming.executionMs, null);
  assert.doesNotMatch(JSON.stringify(after), /secret/);
});

test('B6i unavailable stages are null, reported zero remains zero, and receipts are numeric frozen copies', async () => {
  const { registry } = fixture(); assert.equal(registry.snapshot().lastRun, null);
  const run = registry.begin(); await run.measure('firstFrameMs', () => ({ ok: true, dataUrl: 'secret' }));
  const snapshot = registry.snapshot().lastRun;
  assert.equal(snapshot.firstFrameMs, 0); assert.equal(snapshot.focusMs, null); assert.equal(snapshot.firstFrameMsCalls, 1);
  assert.ok(Object.isFrozen(snapshot)); assert.ok(Object.isFrozen(registry.snapshot()));
  assert.ok(Object.values(snapshot).every(value => value === null || Number.isSafeInteger(value)));
  assert.doesNotMatch(JSON.stringify(snapshot), /secret|dataUrl|imagePath|windowTitle/);
});

test('B6i elapsed and nested stage intervals are independent, not summed into end-to-end latency', async () => {
  const { registry, tick } = fixture(), run = registry.begin();
  await run.measure('backendRequestMs', async () => {
    tick(10); await run.measure('toolMs', async () => {
      tick(20); await run.measure('nativeInputMs', () => { tick(30); return { ok: true }; }); tick(40);
    }); tick(50);
  }); tick(60); run.finish({ ok: true });
  const row = registry.snapshot().lastRun;
  assert.equal(row.elapsedMs, 60); assert.equal(row.backendRequestMs, 50); assert.equal(row.toolMs, 30); assert.equal(row.nativeInputMs, 10);
  assert.equal(row.outcomeCode, OUTCOME.completed);
});

test('B6i repeated stages accumulate and known failures only publish their stable stage index', async () => {
  const { registry, tick } = fixture(), run = registry.begin();
  await run.measure('leaseMs', () => { tick(15); return false; });
  const error = Error('private-title private-task private-path');
  await assert.rejects(run.measure('leaseMs', () => { tick(30); throw error; }), value => value === error);
  run.finish({ ok: false, error: error.message, task: 'secret' });
  const row = registry.snapshot().lastRun;
  assert.equal(row.leaseMs, 30); assert.equal(row.leaseMsCalls, 2);
  assert.equal(row.failedStageCode, STAGES.indexOf('leaseMs') + 1); assert.equal(row.outcomeCode, OUTCOME.failed);
  assert.doesNotMatch(JSON.stringify(row), /private|secret/);
});

test('B6i unknown model outcome and forged labels cannot reclassify host outcome or leak error text', () => {
  for (const result of [null, { error: 'private', risk: 'safe', outcomeCode: 1 }, { ok: false, status: 'success' }]) {
    const { registry } = fixture(); registry.begin().finish(result);
    assert.equal(registry.snapshot().lastRun.outcomeCode, OUTCOME.failed);
  }
});

test('B6i cancellation and uncertainty outrank apparent success; terminal classification is idempotent', () => {
  for (const [result, expected] of [[{ ok: true, cancelled: true }, OUTCOME.cancelled],
    [{ ok: true, cancelled: true, uncertain: true }, OUTCOME.uncertain],
    [{ status: 'preparation_uncertain' }, OUTCOME.uncertain]]) {
    const { registry, tick } = fixture(), run = registry.begin(); tick(23); run.finish(result);
    tick(100); run.finish({ ok: true }); const row = registry.snapshot().lastRun;
    assert.equal(row.elapsedMs, 23); assert.equal(row.outcomeCode, expected);
  }
});

test('B6i unfinished host calls remain counted after logical cancel and late settlement cannot revive or overwrite successor', async () => {
  const { registry, tick } = fixture(), run = registry.begin(), old = deferred();
  const wait = run.measure('nativeInputMs', () => old.promise);
  tick(12); run.finish({ cancelled: true, uncertain: true });
  assert.equal(run.snapshot().pendingStages, 1); assert.equal(run.snapshot().nativeInputMs, null);
  const next = registry.begin(); tick(20); next.finish({ ok: true }); const before = registry.snapshot();
  old.resolve({ ok: true, private: 'secret' }); await wait;
  assert.equal(run.snapshot().pendingStages, 0); assert.equal(run.snapshot().elapsedMs, 12);
  assert.equal(run.snapshot().nativeInputMs, null); assert.equal(run.snapshot().outcomeCode, OUTCOME.uncertain);
  assert.deepEqual(registry.snapshot(), before);
});

test('B6i a late exception is propagated unchanged while finished metrics and newer receipt stay frozen', async () => {
  const { registry } = fixture(), run = registry.begin(), late = deferred(), error = Error('secret');
  const wait = run.measure('firstFrameMs', () => late.promise); run.finish({ cancelled: true });
  registry.begin().finish({ ok: true }); const before = registry.snapshot();
  late.reject(error); await assert.rejects(wait, value => value === error);
  assert.equal(run.snapshot().failedStageCode, 0); assert.deepEqual(registry.snapshot(), before);
});

test('B6i concurrent begin never replaces active receipt; it is not an authorization or busy gate', () => {
  const { registry } = fixture(), original = registry.begin();
  for (let i = 0; i < 1000; i++) assert.equal(registry.begin(), null);
  assert.equal(registry.snapshot().activeRuns, 1); original.finish({ ok: true }); assert.ok(registry.begin());
});

test('B6i unknown stages reject before invoking providers and cannot create arbitrary diagnostic fields', async () => {
  const { registry } = fixture(), run = registry.begin(); let invoked = 0;
  for (const stage of ['private task', '__proto__', 'windowTitle', null])
    await assert.rejects(run.measure(stage, () => invoked++), /invalid telemetry stage/);
  assert.equal(invoked, 0); assert.equal(run.snapshot().pendingStages, 0);
});

test('B6i monotonic clock rollback and large durations are explicitly clamped', async () => {
  const { registry, tick } = fixture(), run = registry.begin();
  await run.measure('focusMs', () => { tick(100); return { ok: true }; });
  tick(50); assert.equal(run.snapshot().elapsedMs, 100); assert.equal(run.snapshot().timingClamped, 1);
  tick(900000); run.finish({ ok: true }); assert.equal(run.snapshot().elapsedMs, 620000);
  assert.equal(run.snapshot().timingClamped, 1);
});

test('B6i repeated receipts retain only one active and one previous result, without identities or growing history', () => {
  const { registry } = fixture();
  for (let i = 0; i < 10000; i++) registry.begin().finish({ ok: true, task: `private${i}` });
  assert.equal(Object.keys(registry.snapshot()).length, 2);
  assert.ok(JSON.stringify(registry.snapshot()).length < 1000); assert.doesNotMatch(JSON.stringify(registry.snapshot()), /private/);
});

test('B6i trusted diagnostic protocol advertises timing only, preserves limits and filters arbitrary fields', () => {
  const before = computerTaskDiagnostics({ implementationStage: 'B6h-model-usage' });
  const after = computerTaskDiagnostics({ implementationStage: 'B6i-host-timing', runtimeResources: {
    taskTiming: { activeRuns: 0, elapsedMs: 123, outcomeCode: 4, firstFrameMs: 'private', task: 'private' } } });
  assert.equal(after.capabilities.hostStageTiming, true);
  for (const [key, value] of Object.entries(before.capabilities))
    if (key !== 'hostStageTiming') assert.equal(after.capabilities[key], value, key);
  assert.deepEqual(after.limits, before.limits); assert.equal(after.canStart, false);
  assert.equal(after.runtimeResources.taskTiming.firstFrameMs, null); assert.equal(after.runtimeResources.taskTiming.elapsedMs, 123);
  assert.doesNotMatch(JSON.stringify(after), /private/);
});
