'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const { getEventListeners } = require('node:events');
const { createComputerAssistProgress } = require('./computer-assist-progress');
const { createComputerTaskPreview } = require('./computer-task-preview');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const { computerRuntimeResourceSnapshot } = require('./computer-runtime-resources');
const { computerTaskDiagnostics } = require('./computer-task-protocol');
const { installComputerPreviewUI } = require('../ui/computer-preview-ui');
const { readComputerAssistStatus } = require('./computer-assist-progress');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const { createComputerAssistObserve } = require('./computer-assist-observe');

test('actual status IPC keeps ownerless failure available on every poll and converges ghost execution', () => {
  const progress = createComputerAssistProgress();
  let owned = false;
  const handlers = new Map();
  const context = vm.createContext({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    isTrustedMainFrame: event => event === 'trusted', activeComputerAssist: null, activeComputerWebTask: null,
    computerV2Entry: { isBusy: () => owned, intentProgress: () => null },
    computerProgressSession: () => null, computerAssistProgress: progress, readComputerAssistStatus });
  require('./ipc-computer').registerComputerIpc(context.ipcMain, context);
  const handler = handlers.get('computer:status');
  progress.publish('failed', '事务准备未完成', { steps: 3, maxSteps: 40, createdAtMs: Date.now(), expiresAtMs: Date.now() + 400000 });
  for (let i = 0; i < 4; i++) {
    assert.equal(handler('trusted').status, 'failed'); assert.equal(handler('trusted').step, 3);
    assert.equal(handler('trusted').message, '事务准备未完成');
  }
  assert.equal(handler('untrusted').ok, false);
  progress.publish('running', 'live');
  assert.equal(handler('trusted').status, 'stopped');
  owned = true; assert.equal(handler('trusted').status, 'running');
});

// Synthetic frames, clocks and adapters only: no Electron capture, network or input.
const observation = { dataUrl: 'data:image/jpeg;base64,/9gBAgP/2Q==', imageWidth: 20, imageHeight: 20 };
const session = { steps: 3, maxSteps: 10, createdAtMs: 1000, expiresAtMs: 10000, targetDisplayName: 'previous target' };
function timerPool() {
  let serial = 0; const active = new Map();
  return { active, setTimer(fn) { const handle = ++serial; active.set(handle, fn); return handle; },
    clearTimer(handle) { active.delete(handle); } };
}
function elements() {
  const rows = new Map();
  return id => {
    if (!rows.has(id)) rows.set(id, { open: true, dataset: {}, value: '', textContent: '',
      addEventListener() {}, removeAttribute(key) { delete this[key]; },
      replaceChildren(...children) { this.children = children; } });
    return rows.get(id);
  };
}

test('B6k production stage advances without granting additional resources, budgets or start authority', () => {
  const before = computerTaskDiagnostics({ implementationStage: 'B6j-entry-timing' });
  const after = computerTaskDiagnostics({ implementationStage: 'B6k-progress-lifecycle' });
  assert.equal(after.implementationStage, 'B6k-progress-lifecycle');
  assert.deepEqual(after.capabilities, before.capabilities); assert.deepEqual(after.limits, before.limits);
  assert.equal(after.canStart, false); assert.equal(after.capabilities.resourceOpening, false);
  const computerIpc = fs.readFileSync(require.resolve('./ipc-computer'), 'utf8');
  const productionStage = computerIpc.match(/return deps\.computerTaskDiagnostics\(\{ preferences: deps\.preferences, implementationStage: '([^']+)'/)[1];
  assert.deepEqual(computerTaskDiagnostics({ implementationStage: productionStage }).capabilities, after.capabilities);
});

test('B6k each terminal-to-live transition resets old target and step metadata, including direct legacy start', () => {
  for (const terminal of ['completed', 'business_verified', 'search_results', 'cancelled', 'failed', 'stopped', 'expired', 'uncertain', 'blocked', 'partial', 'needs_user']) {
    for (const start of ['resolving', 'running']) {
      const progress = createComputerAssistProgress({ now: () => 2000 });
      progress.publish('running', 'old message', session);
      const ended = progress.publish(terminal, 'ended', session);
      assert.equal(ended.targetDisplayName, 'previous target', 'terminal result retains its own target');
      const row = progress.publish(start, 'new task');
      assert.equal(row.targetDisplayName, ''); assert.equal(row.step, 0); assert.equal(row.maxSteps, 0);
      assert.equal(row.elapsedMs, 0); assert.equal(row.remainingSeconds, 0);
      assert.equal(row.events.length, 1); assert.equal(row.events[0].message, 'new task');
    }
  }
});

test('B6k live notifications keep current metadata, explicit successor session supplies only new metadata', () => {
  const progress = createComputerAssistProgress({ now: () => 2000 });
  progress.publish('running', '', session);
  for (const status of ['pause_requested', 'paused', 'resume_pending', 'running', 'stopping']) {
    const row = progress.publish(status, 'current');
    assert.equal(row.targetDisplayName, session.targetDisplayName); assert.equal(row.step, 3); assert.equal(row.maxSteps, 10);
  }
  progress.publish('stopped', '', session);
  const row = progress.publish('running', '', { ...session, steps: 0, maxSteps: 4, targetDisplayName: 'new target' });
  assert.equal(row.targetDisplayName, 'new target'); assert.equal(row.step, 0); assert.equal(row.maxSteps, 4);
});

test('B6k 3000 synthetic task cycles bound summaries and copies never mutate retained history', () => {
  const progress = createComputerAssistProgress({ now: () => 2000 });
  for (let run = 0; run < 3000; run++) {
    const first = progress.publish('resolving', 'prepare');
    assert.equal(first.step, 0); assert.equal(first.targetDisplayName, '');
    for (let step = 0; step < 55; step++) progress.publish('running', 'x'.repeat(800), { ...session, steps: step % 41 });
    const row = progress.get();
    assert.equal(row.events.length, 50); assert.equal(row.message.length, 500);
    assert.ok(JSON.stringify(row).length < 50000);
    row.events.length = 0; assert.equal(progress.get().events.length, 50);
    const ended = progress.publish('completed', 'done', session);
    ended.events.push({ message: 'external mutation' });
    assert.equal(progress.get().events.length, 0);
  }
});

test('B6k actual main publication clears previous metadata during entry preparation', () => {
  const sent = [], notifications = [];
  const progress = createComputerAssistProgress({ now: () => 2000 });
  progress.publish('running', '', session); progress.publish('completed', '', session);
  const context = vm.createContext({ activeComputerAssist: null, activeComputerWebTask: null,
    computerProgressSession: value => value, computerAssistProgress: progress,
    syncComputerNotification: (...args) => notifications.push(args),
    computerTaskPreview: { clear() {} }, computerOverlay: { dispose() {}, phase() {} },
    mainWindow: { isDestroyed: () => false, webContents: { send: (_channel, payload) => sent.push(payload) } }, tray: null });
  // 状态发布已搬进 desktop/computer-assist-observe.js，切片不再包含它；
  // 用同一个 deps 视图把函数装回这个 vm 上（属性在同一 realm 的上下文对象上）。
  Object.assign(context, createComputerAssistObserve(context));
  context.publishComputerAssistStatus('resolving', 'new prepare');
  assert.equal(sent.length, 1); assert.equal(sent[0].targetDisplayName, ''); assert.equal(sent[0].maxSteps, 0);
  assert.equal(notifications.length, 1); assert.equal(notifications[0][0], 'resolving');
});

test('stop gives visible feedback even when nothing is running (regression: silent return left a stale card)', async () => {
  const source = fs.readFileSync(require.resolve('../ui/app.js'), 'utf8'), updates = [];
  const context = vm.createContext({
    state: { computerRunning: false, computerStatus: 'idle' },
    computerTaskUI: { invalidateQuestions() {}, active: null },
    setComputerAssistStatus: (status, message) => updates.push([status, message]),
    syncComputerAssistStatus: async () => { updates.push(['synced']); },
    window: { whaleApp: { stopComputerAssist: async () => { updates.push(['ipc-stop']); } } },
  });
  vm.runInContext(sliceBetween(source, 'async function stopComputerAssist(', 'async function syncComputerAssistStatus('), context);
  assert.equal(typeof context.stopComputerAssist, 'function');
  await context.stopComputerAssist();
  // 先给"正在急停"，随后必须给出终止反馈——绝不静默返回。
  assert.equal(updates[0][0], 'stopping');
  assert.ok(updates.some(row => row[0] === 'ipc-stop'));
  assert.ok(updates.some(row => row[0] === 'synced'));
  const terminal = updates.filter(row => row[0] === 'stopped');
  assert.equal(terminal.length, 1);
  assert.match(terminal[0][1], /没有正在运行的任务/);
});

test('B6k actual renderer replaces stale heading/count/history and rejects older status sequence', () => {
  const source = fs.readFileSync(require.resolve('../ui/app.js'), 'utf8'), element = elements();
  const progress = createComputerAssistProgress({ now: () => 2000 });
  const context = vm.createContext({ $: element, state: { computerSeq: 0 }, computerPreviewUI: { status() {} },
    clearComputerPreview() {}, showToast() {}, window: { whaleComputerWorkspace: require('../ui/computer-workspace-ui') },
    document: { getElementById: element, createElement: () => ({ textContent: '' }) } });
  vm.runInContext(sliceBetween(source, 'function setComputerAssistStatus(', 'function clearComputerPreview('), context);
  for (const status of ['running', 'completed', 'resolving', 'launching', 'activating']) {
    const row = progress.publish(status, status, ['running', 'completed'].includes(status) ? session : undefined);
    context.setComputerAssistStatus(status, row.message, row);
  }
  assert.equal(element('computer-task-title').textContent, '电脑协助');
  assert.equal(element('computer-task-count').textContent, '');
  assert.equal(element('computer-task-events').children.length, 3);
  context.setComputerAssistStatus('completed', 'stale', { seq: 2, ...session });
  assert.equal(context.state.computerStatus, 'activating');
  assert.equal(element('computer-assist-status-text').textContent, 'activating');
});

test('actual renderer and ownerless polling retain business verification and reject stale status updates', () => {
  const source = fs.readFileSync(require.resolve('../ui/app.js'), 'utf8'), element = elements();
  const progress = createComputerAssistProgress({ now: () => 2000 });
  const context = vm.createContext({ $: element, state: { computerSeq: 0 }, computerPreviewUI: { status() {} },
    clearComputerPreview() {}, showToast() {}, window: { whaleComputerWorkspace: require('../ui/computer-workspace-ui') },
    document: { getElementById: element, createElement: () => ({ textContent: '' }) } });
  vm.runInContext(sliceBetween(source, 'function setComputerAssistStatus(', 'function clearComputerPreview('), context);
  const row = progress.publish('business_verified', '本次业务已核验', { ...session, steps: 8, maxSteps: 40, targetDisplayName: '本次提交已核验' });
  for (let i = 0; i < 3; i++) {
    const snapshot = readComputerAssistStatus(progress, null, false);
    context.setComputerAssistStatus(snapshot.status, snapshot.message, snapshot);
    assert.equal(context.state.computerStatus, 'business_verified'); assert.equal(context.state.computerRunning, false);
    assert.equal(element('computer-assist-status').dataset.phase, 'success');
    assert.equal(element('computer-work-phase').textContent, '本次提交已核验');
    assert.equal(element('computer-task-title').textContent, '电脑协助 · 本次提交已核验');
    assert.equal(element('computer-task-count').textContent, '8/40 步 · 本次任务已结束');
    assert.equal(element('stop-computer-assist').hidden, true);
  }
  context.setComputerAssistStatus('partial', '旧结果', { seq: row.seq - 0.5 });
  assert.equal(element('computer-work-phase').textContent, '本次提交已核验');
  context.setComputerAssistStatus('resolving', '', { seq: row.seq + 1 });
  assert.equal(element('computer-task-title').textContent, '电脑协助');
});

test('R1/R2 actual renderer renders unverified outcomes as neutral terminal, not success or ongoing work', () => {
  const source = fs.readFileSync(require.resolve('../ui/app.js'), 'utf8'), element = elements();
  const context = vm.createContext({ $: element, state: { computerSeq: 0 }, computerPreviewUI: { status() {} },
    clearComputerPreview() {}, showToast() {}, window: { whaleComputerWorkspace: require('../ui/computer-workspace-ui') },
    document: { getElementById: element, createElement: () => ({ textContent: '' }) } });
  vm.runInContext(sliceBetween(source, 'function setComputerAssistStatus(', 'function clearComputerPreview('), context);
  for (const [index, status] of ['open_requested', 'partial', 'needs_user', 'search_results', 'cancelled'].entries()) {
    context.setComputerAssistStatus(status, '实际目标未核实。', { seq: index + 1, events: [] });
    assert.equal(context.state.computerStatus, status); assert.equal(context.state.computerRunning, false);
    assert.equal(element('computer-assist-status').dataset.phase, 'neutral');
    assert.equal(element('computer-assist-status-text').textContent, '实际目标未核实。');
    assert.equal(element('stop-computer-assist').hidden, true);
  }
});

test('R5 the stop control stays visible for the whole live task, including while awaiting permission', () => {
  const source = fs.readFileSync(require.resolve('../ui/app.js'), 'utf8'), element = elements();
  const context = vm.createContext({ $: element, state: { computerSeq: 0 }, computerPreviewUI: { status() {} },
    clearComputerPreview() {}, showToast() {}, window: { whaleComputerWorkspace: require('../ui/computer-workspace-ui') },
    document: { getElementById: element, createElement: () => ({ textContent: '' }) } });
  vm.runInContext(sliceBetween(source, 'function setComputerAssistStatus(', 'function clearComputerPreview('), context);
  // A task that is still live must always offer a way to stop it.
  context.state.computerRunning = true;
  for (const status of ['authorizing', 'running', 'paused', 'stopping', 'resume_pending']) {
    context.setComputerAssistStatus(status, '进行中', { seq: 1, events: [] });
    assert.equal(element('stop-computer-assist').hidden, false, 'stop control must stay visible while ' + status);
  }
  // Awaiting the user's permission is still a live task: the stop control must remain reachable.
  context.state.computerRunning = false;
  context.setComputerAssistStatus('needs_permission', '等待你的确认', { seq: 2, events: [] });
  assert.equal(element('stop-computer-assist').hidden, false, 'stop control must stay visible while awaiting permission');
  for (const name of ['独立受控浏览器（受限文档）', '后台受控浏览器（静态只读）']) {
    context.setComputerAssistStatus('running', '进行中', { seq: 3, targetDisplayName: name, events: [] });
    assert.equal(element('pause-computer-assist').hidden, true, 'read-only browser has no native focus pause capability');
    assert.equal(element('stop-computer-assist').hidden, false);
  }
});

test('B6k 3000 preview replacements remain bounded in host and renderer; stale callbacks cannot erase successor', () => {
  const hostTimers = timerPool(), uiTimers = timerPool(), element = elements();
  let time = 1000;
  const ui = installComputerPreviewUI({ api: {}, element, now: () => time, ...uiTimers });
  const store = createComputerTaskPreview({ now: () => time, publish: ui.accept, ...hostTimers });
  ui.status('running');
  for (let i = 0; i < 3000; i++) {
    const oldHost = [...hostTimers.active.values()][0], oldUI = [...uiTimers.active.values()][0];
    store.issue(observation, { expiresAtMs: time + 10000, step: i % 41 });
    oldHost?.(); oldUI?.();
    assert.equal(hostTimers.active.size, 1); assert.equal(uiTimers.active.size, 1);
    const counters = computerRuntimeResourceSnapshot({ preview: store.diagnostics() }).preview;
    assert.equal(counters.frames, 1); assert.equal(counters.timers, 1);
    assert.equal(counters.retainedDataUrlChars, observation.dataUrl.length);
    assert.equal(element('computer-observation-image').src, observation.dataUrl);
    if (i % 3 === 0) {
      ui.status('paused'); store.clear();
      assert.equal(hostTimers.active.size, 0); assert.equal(uiTimers.active.size, 0);
      assert.equal(element('computer-observation-image').src, undefined);
      ui.status('running');
    }
    time++;
  }
  time += 16000; assert.equal(store.get().active, false);
  assert.deepEqual(store.diagnostics(), { frames: 0, timers: 0, retainedDataUrlChars: 0 });
  assert.equal(hostTimers.active.size, 0); assert.equal(uiTimers.active.size, 0);
  assert.equal(element('computer-observation-image').src, undefined);
});

test('B6k invalid host observation after valid frame releases both copies and both timers', () => {
  const hostTimers = timerPool(), uiTimers = timerPool(), element = elements();
  const ui = installComputerPreviewUI({ api: {}, element, now: () => 1000, ...uiTimers });
  const store = createComputerTaskPreview({ now: () => 1000, publish: ui.accept, ...hostTimers }); ui.status('running');
  for (const malformed of [{ ...observation, imageWidth: 0 }, { ...observation, dataUrl: 'private' },
    { ...observation, dataUrl: 'data:image/jpeg;base64,YWJjZA==' }]) {
    store.issue(observation, { expiresAtMs: 5000 }); store.issue(malformed, { expiresAtMs: 5000 });
    assert.equal(store.diagnostics().frames, 0); assert.equal(hostTimers.active.size, 0); assert.equal(uiTimers.active.size, 0);
    assert.equal(element('computer-observation-image').src, undefined);
  }
});

test('B6k 10000 entry/window receipts preserve bounded numeric-only production diagnostic shape', async () => {
  let time = 0;
  const window = createComputerTaskTelemetry({ now: () => time });
  const entry = createComputerTaskTelemetry({ now: () => time, kind: 'entry' });
  for (let i = 0; i < 10000; i++) {
    const e = entry.begin(), w = window.begin();
    await e.measure('executionMs', () => w.measure('firstFrameMs', () => { time++; return { ok: true, dataUrl: 'private' }; }));
    const result = i % 2 ? { ok: true } : { uncertain: true, error: 'private' }; w.finish(result); e.finish(result);
    const diagnostics = computerRuntimeResourceSnapshot({ taskTiming: { ...w.snapshot(), activeRuns: window.snapshot().activeRuns },
      entryTiming: { ...e.snapshot(), activeRuns: entry.snapshot().activeRuns } });
    assert.equal(diagnostics.taskTiming.activeRuns, 0); assert.equal(diagnostics.entryTiming.pendingStages, 0);
    assert.equal(diagnostics.entryTiming.executionMsCalls, 1); assert.equal(diagnostics.entryTiming.executionMs, 1);
    assert.equal(diagnostics.taskTiming.outcomeCode, diagnostics.entryTiming.outcomeCode);
    assert.ok(JSON.stringify(diagnostics).length < 4000); assert.doesNotMatch(JSON.stringify(diagnostics), /private/);
  }
});

test('B6k repeated cancelled resource waits release listeners/timers and late owned values without changing successor receipt', async () => {
  const timers = timerPool(), parent = new AbortController();
  const registry = createComputerTaskTelemetry({ kind: 'entry', now: () => 1000 });
  for (let i = 0; i < 300; i++) {
    let resolve, releases = 0;
    const fence = createComputerResourceLifecycle({ signal: parent.signal, expiresAtMs: 5000,
      current: () => true, now: () => 1000, ...timers });
    const run = registry.begin();
    const pending = run.measure('resourceOpenMs', () => fence.wait(() => new Promise(done => { resolve = done; }),
      value => { assert.equal(value.owned, i); releases++; }));
    const rejected = assert.rejects(pending, /cancelled/); await Promise.resolve(); fence.dispose(); await rejected;
    run.finish({ cancelled: true });
    const next = registry.begin(); next.finish({ ok: true }); const before = registry.snapshot();
    resolve({ owned: i }); await new Promise(done => setImmediate(done));
    assert.equal(releases, 1); assert.equal(timers.active.size, 0);
    assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
    assert.equal(getEventListeners(fence.signal, 'abort').length, 0);
    assert.deepEqual(registry.snapshot(), before);
  }
});
test('the resume control is offered whenever the run waits for the user to continue', () => {
  const source = fs.readFileSync(require.resolve('../ui/app.js'), 'utf8'), element = elements();
  const context = vm.createContext({ $: element, state: { computerSeq: 0 }, computerPreviewUI: { status() {} },
    clearComputerPreview() {}, showToast() {}, window: { whaleComputerWorkspace: require('../ui/computer-workspace-ui') },
    document: { getElementById: element, createElement: () => ({ textContent: '' }) } });
  vm.runInContext(sliceBetween(source, 'function setComputerAssistStatus(', 'function clearComputerPreview('), context);
  context.state.computerRunning = true;
  for (const status of ['paused', 'resume_pending']) {
    context.setComputerAssistStatus(status, '等待恢复', { seq: 1, events: [] });
    assert.equal(element('resume-computer-assist').hidden, false, 'resume control must stay visible while ' + status);
  }
  for (const status of ['running', 'stopping', 'completed']) {
    context.setComputerAssistStatus(status, '进行中', { seq: 1, events: [] });
    assert.equal(element('resume-computer-assist').hidden, true, 'resume control must stay hidden while ' + status);
  }
});
