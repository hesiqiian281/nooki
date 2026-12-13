'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { createComputerTaskEntry } = require('./computer-task-entry');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const policyIO = require('./computer-authorization-policy');
const { normalizeAppIdentity, canApproveApplication, sameAppIdentity } = require('./windows-app-identity');
const intent = extra => ({ protocolVersion: 2, mode: 'operate', task: '在记事本输入你好，不保存', ...extra });
const identity = { imagePath: 'C:\\Windows\\notepad.exe', imageSha256: 'a'.repeat(64), processId: 23, processStarted: '133000000000000000' };
const recipient = { configured: true, recipient: 'https://model.example', model: 'test-vision', revision: 'b'.repeat(64) };
function host() {
  let time = 1000, policy = { version: 1, revision: 'c'.repeat(48), recipientRevision: recipient.revision,
    apps: [policyIO.appRecord(identity)] }, cancelled = false, enabled = true;
  const calls = [], windows = [{ id: 'window:23:0', name: '私有文档标题' }];
  const deps = {
    now: () => time, enabled: () => enabled, unavailable: () => cancelled, busy: () => false,
    readPolicy: () => policy, record: policyIO.appRecord,
    listWindows: async () => { calls.push('list'); return windows; },
    identity: async () => { calls.push('identity'); return identity; },
    modelStatus: async () => { calls.push('model-status'); return recipient; },
    confirm: async () => { calls.push('confirm'); return true; },
    approve: () => { calls.push('approve'); }, revoke: () => { calls.push('revoke'); policy = policyIO.emptyPolicy(); enabled = false; },
    publish: () => {}, execute: async (request, selected, grant) => {
      calls.push('execute'); assert.equal(selected.window.id, 'window:23:0');
      assert.equal(entry.isGrantCurrent(grant), true); return { ok: true, text: '模拟完成' };
    },
  };
  const entry = createComputerTaskEntry(deps);
  return { entry, deps, calls, windows, setPolicy: value => { policy = value; }, policy: () => policy,
    tick: value => { time = value; }, disable: () => { enabled = false; }, lock: () => { cancelled = true; } };
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; }

test('B6j entry receipt covers recipient resolve and execution, never adds grants or retains private request fields', async () => {
  const h = host(); h.deps.telemetry = createComputerTaskTelemetry({ kind: 'entry' }); let passed;
  const execute = h.deps.execute;
  h.deps.execute = (...args) => { passed = args[3]; return execute(...args); };
  assert.equal((await h.entry.start(intent())).ok, true);
  const row = h.deps.telemetry.snapshot().lastRun;
  assert.equal(row.outcomeCode, 1); assert.equal(row.pendingStages, 0);
  assert.equal(row.recipientMsCalls, 2); assert.equal(row.resolveMsCalls, 1); assert.equal(row.executionMsCalls, 1);
  assert.equal(row.launchMs, null); assert.equal(row.webResourceMs, null); assert.ok(passed);
  assert.doesNotMatch(JSON.stringify(row), /私有|模拟|model\.example|notepad|sessionId|dataUrl|imagePath/);
});

test('B6j invalid intent and busy rejection do not allocate or replace an accepted entry receipt', async () => {
  const h = host(); h.deps.telemetry = createComputerTaskTelemetry({ kind: 'entry' });
  assert.equal((await h.entry.start(intent({ telemetry: 'forged' }))).ok, false);
  assert.equal(h.deps.telemetry.snapshot().lastRun, null);
  const wait = deferred(); h.deps.modelStatus = () => wait.promise;
  const running = h.entry.start(intent()); await preparationTurn();
  assert.equal((await h.entry.start(intent())).code, 'busy');
  assert.equal(h.deps.telemetry.snapshot().activeRuns, 1); h.entry.cancel();
  assert.equal((await running).cancelled, true); const row = h.deps.telemetry.snapshot();
  assert.equal(row.lastRun.outcomeCode, 3); wait.resolve(recipient); await preparationTurn();
  assert.deepEqual(h.deps.telemetry.snapshot(), row); assert.equal(h.calls.includes('execute'), false);
});

test('B6j original preparation deadline has a stable timeout code without model/error text', async () => {
  const h = host(), timers = [], pending = deferred(); h.deps.telemetry = createComputerTaskTelemetry({ kind: 'entry' });
  h.deps.preparationClock = { setTimer: fn => { timers.push(fn); return { unref() {} }; }, clearTimer() {} };
  h.deps.modelStatus = () => pending.promise;
  const running = h.entry.start(intent()); await preparationTurn(); h.tick(121000); timers[0]();
  assert.equal((await running).code, 'time_limit'); const row = h.deps.telemetry.snapshot().lastRun;
  assert.equal(row.outcomeCode, 6); assert.equal(row.failedStageCode, 1); assert.equal(row.pendingStages, 0);
  assert.equal(h.calls.includes('execute'), false); pending.resolve(recipient);
});

test('B6j disambiguation is not a failed input; resumed one-shot choice uses a new receipt without renewing original budget', async () => {
  const h = host(); h.deps.telemetry = createComputerTaskTelemetry({ kind: 'entry' });
  h.windows.push({ id: 'window:24:0', name: 'private second' });
  const selected = await h.entry.start(intent()); assert.equal(selected.code, 'ambiguous_target');
  assert.equal(h.deps.telemetry.snapshot().lastRun.outcomeCode, 5);
  let expires; h.deps.execute = async (_request, _selected, grant) => { expires = grant.expiresAtMs; return { ok: true }; };
  h.tick(5000); assert.equal((await h.entry.start(intent({ choiceRef: selected.choices[0].ref }))).ok, true);
  assert.equal(expires, 121000); assert.equal(h.deps.telemetry.snapshot().lastRun.outcomeCode, 1);
  assert.doesNotMatch(JSON.stringify(h.deps.telemetry.snapshot()), /private second|私有文档/);
});

test('B6j thrown preparation dependency freezes failure and permits fresh receipt after original cleanup', async () => {
  const h = host(); h.deps.telemetry = createComputerTaskTelemetry({ kind: 'entry' });
  const failure = Error('secret-path'); h.deps.listWindows = async () => { throw failure; };
  await assert.rejects(h.entry.start(intent()), value => value === failure);
  assert.equal(h.deps.telemetry.snapshot().lastRun.outcomeCode, 2);
  assert.equal(h.deps.telemetry.snapshot().lastRun.failedStageCode, 2); assert.equal(h.entry.isBusy(), false);
  h.deps.listWindows = async () => h.windows; assert.equal((await h.entry.start(intent())).ok, true);
  assert.equal(h.deps.telemetry.snapshot().lastRun.outcomeCode, 1);
});

test('B6j delegated web/text resources receive a private measurement object, not an added renderer/model grant', async () => {
  for (const resource of ['web-page-observe', 'text-file', 'text-file-observe']) {
    const h = host(); h.deps.telemetry = createComputerTaskTelemetry({ kind: 'entry' }); let privateTask;
    if (resource !== 'web-page-observe') h.setPolicy({ ...h.policy(), apps: [policyIO.appRecord({ ...identity, imagePath: 'D:\\fixtures\\notepad++.exe' })] });
    h.deps.openWebResource = h.deps.openTextResource = async task => {
      privateTask = task; assert.equal(task.request.telemetry, undefined);
      await task.telemetry.measure('resourcePickerMs', () => ({ ok: true, secret: 'private' }));
      return { ok: true, localOnly: resource === 'text-file' };
    };
    assert.equal((await h.entry.start(intent({ task: '解释内容', resource,
      ...(resource === 'web-page-observe' ? { url: 'https://www.microsoft.com/' } : {}) }))).ok, true);
    assert.ok(privateTask.telemetry); const row = h.deps.telemetry.snapshot().lastRun;
    assert.equal(row.resourcePickerMsCalls, 1); assert.equal(row[resource === 'web-page-observe' ? 'webResourceMsCalls' : 'textResourceMsCalls'], 1);
    assert.equal(row.executionMs, null); assert.doesNotMatch(JSON.stringify(row), /private|microsoft|notepad/);
  }
});

const preparationTurn = () => new Promise(resolve => setImmediate(resolve));
test('B6a stuck initial recipient check cancels all entry kinds before enumeration or resource delegation', async () => {
  for (const extra of [{}, { resource: 'text-file' }, { resource: 'web-page-observe', url: 'https://www.microsoft.com/' }]) {
    const h = host(), late = deferred(); let signal;
    h.deps.modelStatus = value => { signal = value; return late.promise; };
    h.deps.openTextResource = h.deps.openWebResource = async () => { h.calls.push('resource'); return { ok: true }; };
    const pending = h.entry.start(intent(extra)); await preparationTurn();
    assert.equal(signal.aborted, false); h.entry.cancel();
    assert.equal((await pending).code, 'cancelled'); assert.equal(signal.aborted, true);
    assert.equal(h.entry.isBusy(), false);
    late.resolve(recipient); await preparationTurn();
    assert.equal(h.calls.some(value => ['list', 'execute', 'resource'].includes(value)), false);
    h.deps.modelStatus = async () => recipient;
    assert.equal((await h.entry.start(intent())).ok, true);
  }
});
test('B6a hung window list and identity cannot retain the task slot or scan more identities after cancellation', async () => {
  for (const stage of ['listWindows', 'identity']) {
    const h = host(), late = deferred(); let signal;
    h.deps[stage] = (...args) => { signal = stage === 'listWindows' ? args[0] : args[1]; return late.promise; };
    const pending = h.entry.start(intent()); await preparationTurn(); h.entry.cancel();
    assert.equal((await pending).code, 'cancelled'); assert.equal(signal.aborted, true);
    late.resolve(stage === 'identity' ? identity : h.windows); await preparationTurn();
    assert.equal(h.calls.includes('execute'), false); assert.equal(h.entry.isBusy(), false);
    if (stage === 'listWindows') assert.equal(h.calls.includes('identity'), false);
  }
});
test('B6a original task deadline ends hung preparation and publishes no executor grant', async () => {
  const h = host(), timers = [], late = deferred(); let signal;
  h.deps.preparationClock = { setTimer: (callback, ms) => { const timer = { callback, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer() {} };
  h.deps.modelStatus = value => { signal = value; return late.promise; };
  const pending = h.entry.start(intent()); await preparationTurn(); assert.equal(timers[0].ms, 120000);
  h.tick(121000); timers[0].callback(); assert.equal((await pending).code, 'time_limit');
  assert.equal(signal.aborted, true); late.resolve(recipient); await preparationTurn();
  assert.equal(h.calls.includes('list'), false); assert.equal(h.entry.isBusy(), false);
});
test('B6a resumed choices apply original deadline before a slow backend query and remain one-shot', async () => {
  const h = host(); h.windows.push({ id: 'window:24:0', name: 'second' });
  const task = intent({ maxDurationSeconds: 20 }); const choice = (await h.entry.start(task)).choices[0].ref;
  h.tick(6000); const timers = []; h.deps.preparationClock = {
    setTimer: (callback, ms) => { const timer = { callback, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer() {} };
  h.deps.modelStatus = () => new Promise(() => {});
  const pending = h.entry.start({ ...task, choiceRef: choice }); await preparationTurn();
  assert.equal(timers[0].ms, 15000); h.tick(21000); timers[0].callback();
  assert.equal((await pending).code, 'time_limit'); assert.equal(h.calls.includes('execute'), false);
  assert.equal((await h.entry.start({ ...task, choiceRef: choice })).code, 'expired_choice');
});
test('B6a a late result from the old task cannot replace a newly prepared grant', async () => {
  const h = host(), old = deferred(), fresh = deferred(); let grant;
  h.deps.modelStatus = () => old.promise; const cancelled = h.entry.start(intent());
  await preparationTurn(); h.entry.cancel(); await cancelled;
  h.deps.modelStatus = async () => recipient;
  h.deps.execute = async (_request, _selected, value) => { grant = value; return fresh.promise; };
  const next = h.entry.start(intent()); await preparationTurn(); assert.ok(grant);
  old.resolve(recipient); await preparationTurn(); assert.equal(h.entry.isGrantCurrent(grant), true);
  assert.equal(h.entry.isBusy(), true); fresh.resolve({ ok: true }); assert.equal((await next).ok, true);
  assert.equal(h.entry.isGrantCurrent(grant), false);
});
test('B6a recipient revalidation cannot hang a canceling executor; stale grants stay revoked', async () => {
  const h = host(), late = deferred(); let signal, grant;
  h.deps.execute = async (_request, _selected, value) => {
    grant = value; h.deps.modelStatus = supplied => { signal = supplied; return late.promise; };
    return { ok: await h.entry.verifyGrant(value) };
  };
  const pending = h.entry.start(intent()); await preparationTurn(); h.entry.cancel();
  assert.equal((await pending).ok, false); assert.equal(signal.aborted, true);
  late.resolve(recipient); await preparationTurn(); assert.equal(h.entry.isGrantCurrent(grant), false);
  assert.equal(await h.entry.verifyGrant(grant), false);
});
test('web entry carries original deadline/budget and separate recipient without ordinary app grant', async () => {
  const h = host(); h.setPolicy({ ...h.policy(), apps: [], recipientRevision: 'f'.repeat(64) }); let retained;
  h.deps.openWebResource = async value => {
    retained = value; assert.equal(value.recipient.revision, recipient.revision); assert.equal(value.expiresAtMs, 121000);
    assert.equal(await value.verifyTask(), true); assert.equal(value.current(), true);
    for (let i = 0; i < 3; i++) assert.equal(value.consumeStep(), true);
    assert.equal(value.consumeStep(), false); return { ok: true };
  };
  assert.equal((await h.entry.start(intent({ resource: 'web-page-observe', url: 'https://www.microsoft.com/', maxSteps: 3 }))).ok, true);
  assert.deepEqual(h.calls, ['model-status', 'model-status']); assert.equal(retained.current(), false);
  assert.equal(h.entry.isGrantCurrent(retained), false); assert.equal(h.entry.isBusy(), false);
});
test('web entry revalidates cancellation, policy, expiry and model recipient without enumerating apps', async () => {
  for (const mode of ['cancel', 'policy', 'expired', 'model']) {
    const h = host(); h.deps.openWebResource = async value => {
      if (mode === 'cancel') h.entry.cancel();
      if (mode === 'policy') h.setPolicy({ ...h.policy(), revision: 'f'.repeat(48) });
      if (mode === 'expired') h.tick(122000);
      if (mode === 'model') h.deps.modelStatus = async () => ({ ...recipient, revision: 'f'.repeat(64) });
      assert.equal(await value.verifyTask(), false); return { ok: false };
    };
    assert.equal((await h.entry.start(intent({ resource: 'web-page-observe', url: 'https://www.microsoft.com/' }))).ok, false);
    assert.equal(h.calls.includes('list'), false); assert.equal(h.calls.includes('execute'), false);
  }
});
test('B5b2e continuation has one private grant and only original remaining steps/deadline', async () => {
  const h = host(), app = policyIO.appRecord({ ...identity, imagePath: 'D:\\fixtures\\notepad++.exe' });
  h.setPolicy({ ...h.policy(), apps: [app] }); let retained, captured;
  const documentScope = { kind: 'text-observe', live: () => true, check: async () => true,
    permitsTool: name => ['computer_screenshot', 'computer_wait'].includes(name) };
  const selected = { app, identity: { ...app, processId: 52, processStarted: identity.processStarted }, window: { id: 'window:52:0' } };
  h.deps.execute = async (request, target, grant) => {
    captured = grant; h.calls.push('execute'); assert.equal(request.maxSteps, 7); assert.equal(grant.schedulingSteps, 3);
    assert.equal(grant.expiresAtMs, 121000); assert.equal(grant.createdAtMs, 1000); assert.equal(grant.documentScope, documentScope);
    assert.equal(target, selected); assert.equal(h.entry.isGrantCurrent(grant), true); return { ok: true };
  };
  h.deps.openTextResource = async value => {
    retained = value; for (let i = 0; i < 3; i++) assert.equal(value.consumeStep(), true);
    h.tick(11000); const outcome = await value.continueObservation({ selected, documentScope });
    assert.equal((await value.continueObservation({ selected, documentScope })).ok, false); return outcome;
  };
  assert.equal((await h.entry.start(intent({ resource: 'text-file-observe' }))).ok, true);
  assert.equal(h.calls.filter(x => x === 'execute').length, 1); assert.equal(h.calls.includes('list'), false);
  assert.equal(h.entry.isGrantCurrent(captured), false);
  assert.equal((await retained.continueObservation({ selected, documentScope })).ok, false);
});

test('B5b2e stale original scope, depleted budget or invalid document proof cannot reach executor', async () => {
  for (const mode of ['cancel', 'expired', 'provider', 'document', 'budget', 'wrong-app', 'three-steps']) {
    const h = host(), app = policyIO.appRecord({ ...identity, imagePath: 'D:\\fixtures\\notepad++.exe' });
    h.setPolicy({ ...h.policy(), apps: [app] });
    h.deps.openTextResource = async value => {
      const documentScope = { kind: 'text-observe', live: () => true, check: async () => mode !== 'document', permitsTool: () => false };
      if (mode === 'cancel') h.entry.cancel();
      if (mode === 'expired') h.tick(122000);
      if (mode === 'provider') h.deps.modelStatus = async () => ({ ...recipient, revision: 'f'.repeat(64) });
      if (mode === 'budget') for (let i = 0; i < 10; i++) value.consumeStep();
      return value.continueObservation({ selected: { app: mode === 'wrong-app' ? { ...app, id: 'wrong' } : app,
        identity: { ...app, processId: 52, processStarted: identity.processStarted }, window: { id: 'window:52:0' } }, documentScope });
    };
    assert.equal((await h.entry.start(intent({ resource: 'text-file-observe', ...(mode === 'three-steps' ? { maxSteps: 3 } : {}) }))).ok, false, mode);
    assert.equal(h.calls.includes('execute'), false, mode);
  }
});

test('B5b2c local text entry uses original task budget, private app scope and no ordinary model grant', async () => {
  const h = host(), app = policyIO.appRecord({ ...identity, imagePath: 'D:\\fixtures\\notepad++.exe' });
  h.setPolicy({ ...h.policy(), apps: [app] }); let retained;
  h.deps.openTextResource = async value => {
    retained = value; assert.equal(value.application.id, app.id); assert.equal(value.expiresAtMs, 121000);
    assert.equal(value.signal.aborted, false); assert.equal(await value.verifyTask(value.application), true);
    assert.equal(await value.verifyTask({ ...value.application, imagePath: 'D:\\other.exe' }), false);
    for (let index = 0; index < 10; index++) assert.equal(value.consumeStep(), true);
    assert.equal(value.consumeStep(), false); return { ok: true, localOnly: true };
  };
  assert.equal((await h.entry.start(intent({ resource: 'text-file', task: '本地打开选定文本' }))).localOnly, true);
  assert.equal(h.calls.includes('list'), false); assert.equal(h.calls.includes('execute'), false);
  assert.equal(h.entry.isGrantCurrent(retained), false); assert.equal(retained.current(), false);
});
test('B5b2c no application guessing or extra-budget text fallback when unavailable or ambiguous', async () => {
  for (const mode of ['wrong-app', 'two-notepad', 'missing-host', 'one-step', 'other-named']) {
    const h = host(), app = policyIO.appRecord({ ...identity, imagePath: 'D:\\fixtures\\notepad++.exe' });
    h.setPolicy({ ...h.policy(), apps: mode === 'wrong-app' ? [policyIO.appRecord(identity)]
      : mode === 'two-notepad' ? [app, policyIO.appRecord({ ...identity, imagePath: 'D:\\other\\notepad++.exe' })]
        : mode === 'other-named' ? [app, policyIO.appRecord(identity)] : [app] });
    h.deps.openTextResource = async () => { h.calls.push('open-text'); return { ok: true }; };
    if (mode === 'missing-host') delete h.deps.openTextResource;
    const result = await h.entry.start(intent({ resource: 'text-file', task: mode === 'other-named' ? '用记事本本地打开' : '本地打开选定文本', maxSteps: mode === 'one-step' ? 1 : 2 }));
    assert.equal(result.ok, false, mode); assert.equal(h.calls.includes('open-text'), false); assert.equal(h.calls.includes('list'), false); assert.equal(h.calls.includes('execute'), false);
  }
});
test('B5b2c cancel, lock, policy/provider changes and native-dialog elapsed time revoke local scope', async () => {
  for (const mode of ['cancel', 'lock', 'disable', 'policy', 'provider', 'deadline']) {
    const h = host(); h.setPolicy({ ...h.policy(), apps: [policyIO.appRecord({ ...identity, imagePath: 'D:\\fixtures\\notepad++.exe' })] });
    h.deps.openTextResource = async value => {
      assert.equal(await value.verifyTask(value.application), true);
      if (mode === 'cancel') h.entry.cancel();
      if (mode === 'lock') h.lock();
      if (mode === 'disable') h.disable();
      if (mode === 'policy') h.setPolicy({ ...h.policy(), revision: 'f'.repeat(48) });
      if (mode === 'provider') h.deps.modelStatus = async () => ({ ...recipient, revision: 'f'.repeat(64) });
      if (mode === 'deadline') h.tick(121000);
      assert.equal(await value.verifyTask(value.application), false, mode);
      if (mode !== 'provider') { assert.equal(value.consumeStep(), false); assert.equal(value.current(), false); }
      return { ok: false };
    };
    assert.equal((await h.entry.start(intent({ resource: 'text-file', task: '本地打开文本' }))).ok, false);
    assert.equal(h.calls.includes('execute'), false); assert.equal(h.entry.isBusy(), false);
  }
});
test('B5b2c native picker occupies the sole task slot; cancel revokes pending local budget until dialog settles', async () => {
  const h = host(), wait = deferred(); h.setPolicy({ ...h.policy(), apps: [policyIO.appRecord({ ...identity, imagePath: 'D:\\fixtures\\notepad++.exe' })] });
  let retained;
  h.deps.openTextResource = async value => { retained = value; await wait.promise; assert.equal(value.current(), false); assert.equal(value.consumeStep(), false); return { ok: false, cancelled: true }; };
  const pending = h.entry.start(intent({ resource: 'text-file', task: '本地打开' }));
  await new Promise(resolve => setImmediate(resolve)); assert.ok(retained);
  assert.equal((await h.entry.start(intent())).code, 'busy'); h.entry.cancel();
  assert.equal((await h.entry.start(intent())).code, 'busy');
  wait.resolve(); await pending; assert.equal(h.entry.isBusy(), false); assert.equal(h.calls.includes('execute'), false);
});

function twoApplicationHost() {
  const h = host();
  const second = { ...identity, processId: 24, imagePath: 'C:\\fixtures\\editor.exe', imageSha256: 'd'.repeat(64) };
  h.setPolicy({ ...h.policy(), apps: [...h.policy().apps, policyIO.appRecord(second)] });
  h.windows.push({ id: 'window:24:0', name: '无害编辑器' });
  h.deps.identity = async id => id === 'window:23:0' ? identity : second;
  h.deps.confirmTaskScope = async value => { h.calls.push('scope-confirm'); assert.equal(value.members.length, 2); return value.members[0].app.id; };
  return h;
}

test('B6a pending two-app confirmation receives original scope and signal; late approval grants nothing', async () => {
  const h = twoApplicationHost(), late = deferred(); let scope;
  h.deps.confirmTaskScope = value => { scope = value; return late.promise; };
  const pending = h.entry.start(intent({ task: '在记事本和 editor 中整理文字' }));
  await preparationTurn(); assert.equal(scope.expiresAtMs, 121000); assert.equal(scope.signal.aborted, false);
  h.entry.cancel(); assert.equal((await pending).code, 'cancelled'); assert.equal(scope.signal.aborted, true);
  late.resolve(scope.members[0].app.id); await preparationTurn();
  assert.equal(h.calls.includes('execute'), false); assert.equal(h.entry.isBusy(), false);
});

test('B5a two named apps require native task confirmation and immutable ephemeral scope before execution', async () => {
  const h = twoApplicationHost(); let grant;
  h.deps.execute = async (_request, selected, value) => {
    h.calls.push('execute'); grant = value;
    assert.equal(selected.window.id, 'window:23:0'); assert.equal(value.taskApplications.length, 2);
    assert.equal(Object.isFrozen(value.taskApplications), true);
    for (const row of value.taskApplications) { assert.equal(Object.isFrozen(row), true); assert.match(row.ref, /^[a-f0-9]{48}$/); }
    assert.equal(value.activeAppRef, value.taskApplications[0].ref); return { ok: true };
  };
  assert.equal((await h.entry.start(intent({ task: '在记事本和 editor 中整理文字' }))).ok, true);
  assert.deepEqual(h.calls.filter(c => ['scope-confirm', 'execute'].includes(c)), ['scope-confirm', 'execute']);
  assert.equal(h.entry.isGrantCurrent(grant), false);
});

test('B5a denial, cancel, provider/policy/instance changes and missing/ambiguous second app never activate or execute', async () => {
  for (const mode of ['deny', 'cancel', 'recipient', 'policy', 'instance', 'missing', 'ambiguous', 'no-native-confirm']) {
    const h = twoApplicationHost();
    h.deps.activate = async () => { h.calls.push('activate'); return { ok: true }; };
    const confirm = h.deps.confirmTaskScope;
    h.deps.confirmTaskScope = async value => {
      const result = await confirm(value);
      if (mode === 'deny') return null;
      if (mode === 'cancel') h.entry.cancel();
      if (mode === 'recipient') h.deps.modelStatus = async () => ({ ...recipient, revision: 'e'.repeat(64) });
      if (mode === 'policy') h.setPolicy({ ...h.policy(), revision: 'f'.repeat(48) });
      if (mode === 'instance') { const previous = h.deps.identity; h.deps.identity = async id => ({ ...await previous(id), processStarted: '134000000000000000' }); }
      return result;
    };
    if (mode === 'missing') h.windows.pop();
    if (mode === 'ambiguous') h.windows.push({ id: 'window:25:0', name: '第二编辑器' });
    if (mode === 'no-native-confirm') delete h.deps.confirmTaskScope;
    assert.equal((await h.entry.start(intent({ task: '在记事本和 editor 中整理文字' }))).ok, false, mode);
    assert.equal(h.calls.includes('execute'), false, mode); assert.equal(h.calls.includes('activate'), false, mode);
  }
});

test('native identities require concrete absolute exe, hash and process instance; titles are not identity', () => {
  const raw = { ok: true, processId: identity.processId, processStarted: identity.processStarted,
    imagePathBase64: Buffer.from(identity.imagePath).toString('base64'), imageSha256: identity.imageSha256 };
  assert.deepEqual(normalizeAppIdentity(raw), identity);
  for (const imagePath of ['relative.exe', '\\\\server\\remote.exe', 'C:\\a.ps1', 'C:\\bad\u0000.exe']) {
    assert.equal(normalizeAppIdentity({ ...raw, imagePathBase64: Buffer.from(imagePath).toString('base64') }), null);
  }
  assert.equal(normalizeAppIdentity({ ...raw, processStarted: 'guess' }), null);
  assert.equal(sameAppIdentity(identity, { ...identity, processStarted: '134000000000000000' }), false);
  for (const name of ['cmd.exe', 'powershell.exe', 'explorer.exe', 'chrome.exe', 'msedge.exe']) {
    assert.equal(canApproveApplication({ ...identity, imagePath: 'C:\\Windows\\' + name }), false);
  }
});

test('authorization policy stores only approved file scope and invalidates app list when recipient changes', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-b1-policy-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'computer-authorization-policy.json');
  assert.equal(policyIO.readAuthorizationPolicy(file).apps.length, 0);
  policyIO.approveApplication(file, identity, policyIO.normalizeRecipient(recipient));
  const saved = policyIO.readAuthorizationPolicy(file); assert.equal(saved.apps.length, 1);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /processStarted|processId|screenshot|grant|token/);
  policyIO.approveApplication(file, { ...identity, imagePath: 'C:\\Test\\editor.exe' }, policyIO.normalizeRecipient({ ...recipient, revision: 'd'.repeat(64) }));
  assert.equal(policyIO.readAuthorizationPolicy(file).apps.length, 1);
  fs.writeFileSync(file, '{invalid'); assert.equal(policyIO.readAuthorizationPolicy(file).apps.length, 0);
  assert.equal(policyIO.appRecord({ imagePath: 'C:\\x.exe', imageSha256: 'invalid' }), null);
  for (const url of ['https://user:password@example.com', 'https://example.com/?token=x', 'file:///x']) {
    assert.equal(policyIO.normalizeRecipient({ ...recipient, recipient: url }), null);
  }
});

test('ordinary chat, extra grants and disabled mode produce no discovery, capture or input', async () => {
  const { entry, calls, disable } = host();
  assert.equal((await entry.start(intent({ mode: 'chat' }))).ok, false);
  assert.equal((await entry.start(intent({ grant: 'fake' }))).ok, false); disable();
  assert.equal((await entry.start(intent())).ok, false); assert.equal(calls.length, 0);
});

test('unique approved running app starts without an extra task confirmation and grant expires after return', async () => {
  const { entry, deps, calls } = host(); let grant;
  deps.execute = async (request, selected, value) => { calls.push('execute'); grant = value;
    assert.equal(request.task, intent().task); assert.equal(selected.identity, identity);
    assert.equal(await entry.verifyGrant(grant), true); return { ok: true }; };
  assert.equal((await entry.start(intent())).ok, true);
  assert.equal(calls.filter(value => value === 'execute').length, 1);
  assert.equal(calls.includes('confirm'), false); assert.equal(entry.isGrantCurrent(grant), false);
  assert.equal(entry.isGrantCurrent({ ...grant }), false);
});
test('bounded enumeration cannot mistake a truncated list for a unique authorized target', async () => {
  const { entry, windows, calls } = host();
  for (let i = 0; i < 20; i++) windows.push({ id: `window:${i + 100}:0`, name: 'another window' });
  assert.equal((await entry.start(intent())).code, 'too_many_windows');
  assert.equal(calls.includes('identity'), false); assert.equal(calls.includes('execute'), false);
});

test('first application configuration revalidates process and provider after native confirmation', async () => {
  const { entry, calls } = host();
  const discovered = await entry.discover(); assert.equal(discovered.candidates.length, 1);
  assert.doesNotMatch(JSON.stringify(discovered), /imageSha256|imagePath|processStarted/);
  assert.equal((await entry.configure(discovered.candidates[0].ref)).ok, true);
  assert.equal(calls.filter(value => value === 'confirm').length, 1);
  assert.equal(calls.filter(value => value === 'approve').length, 1);
  assert.equal((await entry.configure(discovered.candidates[0].ref)).ok, false);
});

test('cancellation or recipient change during native approval saves no authority', async () => {
  for (const changed of ['cancel', 'recipient']) {
    const { entry, deps, calls } = host(); const pause = deferred();
    deps.confirm = () => pause.promise;
    const ref = (await entry.discover()).candidates[0].ref;
    const configuring = entry.configure(ref); await new Promise(done => setImmediate(done));
    if (changed === 'cancel') entry.cancel();
    else deps.modelStatus = async () => ({ ...recipient, revision: 'd'.repeat(64) });
    pause.resolve(true); assert.equal((await configuring).ok, false); assert.equal(calls.includes('approve'), false);
  }
});

test('cancel during identity discovery reserves one task slot and never calls the executor', async () => {
  const { entry, deps, calls } = host(); const wait = deferred(); deps.identity = () => wait.promise;
  const task = entry.start(intent()); await new Promise(done => setImmediate(done));
  assert.equal((await entry.start(intent())).code, 'busy'); entry.cancel(); wait.resolve(identity);
  assert.equal((await task).ok, false); assert.equal(calls.includes('execute'), false);
  assert.equal(entry.isBusy(), false);
});

test('expired prep, changed binary, missing process and unauthorized launch never reach capture/executor', async () => {
  for (const change of ['timeout', 'file', 'closed', 'unknown-app']) {
    const { entry, deps, tick, windows, calls } = host();
    if (change === 'timeout') deps.identity = async () => { tick(122000); return identity; };
    if (change === 'file') deps.identity = async () => ({ ...identity, imageSha256: 'e'.repeat(64) });
    if (change === 'closed') windows.length = 0;
    const result = await entry.start(intent(change === 'unknown-app' ? { task: '打开微信发送消息' } : {}));
    assert.equal(result.ok, false, change); assert.equal(calls.includes('execute'), false, change);
  }
});

test('multiple windows require a one-time choice bound to exact task, policy and process instance', async () => {
  const { entry, windows, calls } = host(); windows.push({ id: 'window:24:0', name: '另一个文档' });
  const result = await entry.start(intent()); assert.equal(result.code, 'ambiguous_target');
  assert.equal(calls.includes('execute'), false); assert.equal(result.choices.length, 2);
  const ref = result.choices[0].ref;
  assert.equal((await entry.start(intent({ choiceRef: ref }))).ok, true);
  assert.equal((await entry.start(intent({ choiceRef: ref }))).code, 'expired_choice');
  const second = await entry.start(intent());
  assert.equal((await entry.start(intent({ task: '在记事本改成不同任务', choiceRef: second.choices[0].ref }))).code, 'expired_choice');
});

test('scope revocation and provider change invalidate a live private grant', async () => {
  const { entry, deps, setPolicy, policy } = host();
  deps.execute = async (_request, _selected, grant) => {
    assert.equal(await entry.verifyGrant(grant), true);
    deps.modelStatus = async () => ({ ...recipient, revision: 'e'.repeat(64) });
    assert.equal(await entry.verifyGrant(grant), false);
    setPolicy({ ...policy(), revision: 'd'.repeat(48) });
    assert.equal(entry.isGrantCurrent(grant), false); return { ok: false };
  };
  assert.equal((await entry.start(intent())).ok, false);
});

test('v2 IPCs reject every untrusted frame before settings reads or task/configuration side effects', async () => {
  const handlers = new Map(), calls = [], publications = [];
  const entry = Object.fromEntries(['discover', 'configure', 'registerFile', 'revoke', 'start', 'prepareTask', 'answerPreparation', 'cancelPreparation'].map(name => [name, async () => { calls.push(name); return { ok: true }; }]));
  const context = vm.createContext({
    logComputerDiagnostic: () => {}, computerOwnedDraftHost: { invalidate() {} }, ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    isTrustedMainFrame: event => event.trusted === true, isTrustedPetFrame: () => false, computerV2Entry: entry,
    computerSemanticHost: { publicState: () => { calls.push('web-task-view'); return null; } },
    computerClarifications: { state: () => { calls.push('question-state'); return null; }, answer: value => { calls.push('answer-question'); return { ok: true }; } },
    computerActionReviews: { state: () => { calls.push('review-state'); return null; }, acknowledge: value => { calls.push('ack-review'); return { ok: true }; } },
    // C3b2 adds one read-only evidence channel to this slice; it must stay absent
    // for untrusted frames and carries nothing while no review is pending.
    pendingSubmitEvidence: null,
    computerAuthorization: { readAuthorizationPolicy: () => { calls.push('policy'); return { apps: [] }; }, normalizeRecipient: () => null },
    computerAuthorizationPath: () => 'fixed-host-path', preferences: {}, activeComputerAssist: null,
    requestApi: async () => { calls.push('api'); return {}; }, cancelComputerAssist: async () => { calls.push('cancel'); },
    publishComputerAssistStatus: (...args) => publications.push(args) });
  require('./ipc-computer').registerComputerIpc(context.ipcMain, context);
  assert.equal(handlers.size, 27);
  for (const fn of handlers.values()) {
    const refused = await fn({ trusted: false }, 'private-ref');
    assert.ok(refused === false || refused.ok === false, 'every computer IPC must refuse an untrusted frame');
  }
  assert.equal(calls.length, 0);
  assert.equal((await handlers.get('computer:web-task-view')({ trusted: true })).view, null);
  assert.equal((await handlers.get('computer:question-state')({ trusted: true })).question, null);
  assert.equal((await handlers.get('computer:answer-question')({ trusted: true }, {})).ok, true);
  assert.equal((await handlers.get('computer:action-review-state')({ trusted: true })).review, null);
  assert.equal((await handlers.get('computer:action-review-evidence-state')({ trusted: true })).evidence, null);
  assert.equal((await handlers.get('computer:ack-action-review')({ trusted: true }, {})).ok, false);
  assert.deepEqual(calls, ['web-task-view', 'question-state', 'answer-question', 'review-state', 'review-state']); calls.length = 0;
  for (const field of ['path', 'args', 'command', 'grant']) {
    assert.equal((await handlers.get('computer:v2-register-file')({ trusted: true }, { [field]: 'injected' })).ok, false);
    assert.equal((await handlers.get('computer:v2-configure')({ trusted: true }, { ref: 'a'.repeat(48), allowLaunch: true, [field]: 'injected' })).ok, false);
  }
  assert.equal(calls.length, 0);
  assert.equal((await handlers.get('computer:v2-start')({ trusted: true }, intent())).ok, true);
  assert.deepEqual(calls, ['start']);
  entry.start = async () => ({ ok: true, localOnly: true, text: '交给用户' });
  await handlers.get('computer:v2-start')({ trusted: true }, intent());
  assert.equal(publications.at(-1)[0], 'completed');
  entry.start = async () => ({ ok: false, uncertain: true, error: '不确定，不重试' });
  await handlers.get('computer:v2-start')({ trusted: true }, intent());
  assert.equal(publications.at(-1)[0], 'uncertain');
  calls.length = 0;
  assert.equal((await handlers.get('computer:v2-cancel-preparation')({ trusted: true }, 'invalid')).ok, false);
  assert.equal(calls.length, 0);
  const original = { requestId: 'a'.repeat(48), request: intent() };
  entry.prepareTask = async payload => { assert.equal(payload, original); calls.push('prepare'); return { ok: true }; };
  await handlers.get('computer:v2-prepare-task')({ trusted: true }, original);
  assert.deepEqual(calls, ['prepare']);
  for (const [channel, method] of [['computer:v2-prepare-task', 'prepareTask'], ['computer:v2-answer-preparation', 'answerPreparation']]) {
    entry[method] = async () => { throw Error('private dependency'); };
    const result = await handlers.get(channel)({ trusted: true }, original);
    assert.equal(result.uncertain, true); assert.equal(publications.at(-1)[0], 'uncertain');
    assert.doesNotMatch(result.error, /private dependency/);
  }
});
