'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const crypto = require('node:crypto'), path = require('node:path');
const { createComputerTaskApps } = require('./computer-task-apps');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const { windowKey } = require('./computer-window-lease');

// 判据类断言（不是 ok/cancel 布尔）：这里钉的是「发布出去的状态字」「核验函数被调用的次数与实参」
// 和「abort / 被否之后不再有任何后续调用」。
// 每一次 await 都套硬预算 —— 判据改坏时要在一个明确命名的失败上红，不允许挂住 300 秒。
async function budgeted(promise, label, ms = 2000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' exceeded ' + ms + 'ms')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// ── openComputerWebPage：:113 发布的三个状态字 ───────────────────────────────
function webPageDeps(result, published) {
  return {
    activeComputerWebTask: null, computerNativeDialogDepth: 0,
    computerBrowserIsolation: { status: () => ({ available: true }), preparePage: async scope => scope },
    createComputerBrowserWorkflow: () => async () => result,
    publishComputerAssistStatus: (status, message) => published.push({ status, message }),
    encodeComputerObservation: () => '',
    nativeImage: { createFromBuffer: () => ({}) },
    computerTaskPreview: { issue: () => ({ active: true }), clear() {} },
    dialog: { showMessageBox: async () => ({ response: 0 }), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    mainWindow: {}, requestApi: async () => ({ ok: true }),
  };
}
const pageTask = () => ({ current: { title: 'fixture' }, request: { maxSteps: 3, maxDurationSeconds: 60, task: '看一页' },
  expiresAtMs: Date.now() + 60000, consumeStep: () => true });

test('openComputerWebPage publishes exactly completed / stopped / failed, each with its own message', async () => {
  const cases = [
    ['completed', { ok: true, text: 'answer text' }, 'answer text'],
    ['stopped', { ok: false, cancelled: true, error: '用户取消' }, '用户取消'],
    ['failed', { ok: false, error: '模型失败' }, '模型失败'],
  ];
  for (const [word, result, message] of cases) {
    const published = [], deps = webPageDeps(result, published);
    const returned = await budgeted(createComputerTaskApps(deps).openComputerWebPage(pageTask()), 'web page ' + word);
    assert.equal(returned, result, word);
    // 一次任务只发布一个终态；状态字与文案都是判据（改坏 completed->failed 或 stopped/failed 对调都红）。
    assert.deepEqual(published, [{ status: word, message }], word);
    assert.equal(deps.activeComputerWebTask, null, word);
  }
});

test('openComputerWebPage refuses before any workflow work when browser isolation is unavailable', async () => {
  const published = [];
  let workflows = 0, steps = 0;
  const deps = webPageDeps({ ok: true, text: '不该跑到这里' }, published);
  deps.computerBrowserIsolation = { status: () => ({ available: false, message: '独立只读页在这台机器上不可用' }) };
  deps.createComputerBrowserWorkflow = () => { workflows++; return async () => ({ ok: true, text: 'x' }); };
  const task = { ...pageTask(), consumeStep: () => { steps++; return true; } };
  const returned = await budgeted(createComputerTaskApps(deps).openComputerWebPage(task), 'web page unavailable');
  assert.deepEqual(returned, { ok: false, code: 'browser_unavailable', error: '独立只读页在这台机器上不可用' },
    '拒绝回执把 isolation 的原文带回去，不是一句通用失败');
  assert.equal(workflows, 0, '工作流一次都不许构造');
  assert.equal(steps, 0, '也不许消耗任务的步数预算');
  assert.deepEqual(published, [], '一步都没跑就不许发布任何终态');
  assert.equal(deps.activeComputerWebTask, null, '拒绝路径不占网页任务槽');
});

test('openComputerWebPage counts a step into the live progress card only while the task has budget', async () => {
  const published = [];
  const deps = webPageDeps({ ok: true, text: 'done' }, published);
  let budget = 2;
  const seen = [];
  deps.createComputerBrowserWorkflow = () => async (scope) => {
    // 状态区在运行中读到的就是这张进度单：只有真的占了一步才加一，预算用尽那一步不加。
    seen.push(deps.activeComputerWebTask.progress.steps);
    seen.push(scope.consumeStep(), deps.activeComputerWebTask.progress.steps);
    seen.push(scope.consumeStep(), deps.activeComputerWebTask.progress.steps);
    seen.push(scope.consumeStep(), deps.activeComputerWebTask.progress.steps);
    return { ok: true, text: 'done' };
  };
  const task = { ...pageTask(), consumeStep: () => budget-- > 0 };
  const returned = await budgeted(createComputerTaskApps(deps).openComputerWebPage(task), 'web page steps');
  assert.equal(returned.ok, true, 'step');
  assert.deepEqual(seen, [0, true, 1, true, 2, false, 2], '每占一步进度加一；没有预算那一步返回 false 且不计数');
  assert.equal(deps.activeComputerWebTask, null, '收尾把槽还回去');
});

test('openComputerWebPage only clears the web task slot it filled itself', async () => {
  const published = [];
  const deps = webPageDeps({ ok: true, text: 'done' }, published);
  const successor = { current: null, progress: { steps: 0 } };
  deps.createComputerBrowserWorkflow = () => async () => {
    // 运行期间槽被后来的网页任务接走：收尾时不许替别人清空。
    deps.activeComputerWebTask = successor;
    return { ok: true, text: 'done' };
  };
  const returned = await budgeted(createComputerTaskApps(deps).openComputerWebPage(pageTask()), 'web page slot');
  assert.equal(returned.ok, true, 'step');
  assert.equal(deps.activeComputerWebTask, successor, '收尾只清自己那张进度单，不碰后继任务的槽');
  assert.deepEqual(published, [{ status: 'completed', message: 'done' }], '发布行为不受影响');
});

// ── openLocalComputerText：activate 的 !signal.aborted 判据 ──────────────────
function textOpenDeps() {
  const calls = { activate: [] };
  let workflow;
  const deps = {
    computerNativeDialogDepth: 0,
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showMessageBox: async () => ({ response: 0 }) },
    mainWindow: {}, helperPath: name => name,
    preferences: { screenBlockedWindowKeywords: [] }, findBlockedWindowSource: () => null,
    parseWindowSourceHandle: id => id.split(':')[1],
    readWindowAppIdentity: async () => ({}), readWindowLease: async () => ({ ok: false }), readWindowsDocument: async () => ({ ok: false }),
    publishComputerAssistStatus: () => {},
    computerAppHost: async (mode, payload, signal) => { calls.activate.push({ mode, payload, signal }); return { ok: true }; },
    createComputerTextOpenWorkflow: config => { workflow = config; return async () => ({ ok: true }); },
  };
  return { deps, calls, workflow: () => workflow };
}

test('openLocalComputerText activates once, only with a live signal and a current task', async () => {
  const h = textOpenDeps();
  const returned = await budgeted(createComputerTaskApps(h.deps).openLocalComputerText(
    { request: { resource: 'text-file-observe', task: '看文本', maxSteps: 4, maxDurationSeconds: 60 } }), 'text open');
  assert.deepEqual(returned, { ok: true });
  const config = h.workflow();
  assert.equal(config.publish, h.deps.publishComputerAssistStatus);
  const selected = { window: { id: 'window:7:0' }, identity: { processId: 7 } };
  const live = new AbortController().signal;
  assert.deepEqual(await budgeted(config.activate(selected, live, () => true), 'activate live'), { ok: true });
  assert.equal(h.calls.activate.length, 1);
  assert.equal(h.calls.activate[0].mode, 'activate');
  assert.deepEqual(h.calls.activate[0].payload, { sourceId: 'window:7:0', identity: selected.identity });
  assert.equal(h.calls.activate[0].signal, live);
  // abort 之后不许再发出任何一次置前 helper 调用。
  const aborted = new AbortController(); aborted.abort();
  assert.deepEqual(await budgeted(config.activate(selected, aborted.signal, () => true), 'activate aborted'), { ok: false });
  assert.equal(h.calls.activate.length, 1);
  // 任务已经不是那一个（current() 为假）同样不许发。
  assert.deepEqual(await budgeted(config.activate(selected, live, () => false), 'activate stale'), { ok: false });
  assert.equal(h.calls.activate.length, 1);
});

// ── startAuthorizedComputerTask：首帧重试判据 + 回传前的 grant 判据 ──────────
const SELECTED = { window: { id: 'window:1:0', name: 'Fixture' },
  identity: { processId: 1, imagePath: 'C:\\fixtures\\editor.exe', imageSha256: 'a'.repeat(64), processStarted: '133000000000000000' },
  app: { name: 'Fixture' } };
const goodFrame = () => ({ ok: true, binding: { sourceId: 'window:1:0', handle: '1' },
  observation: { dataUrl: 'data:image/jpeg;base64,frame' } });

function startTaskDeps({ firstFrameWaitMs = 30, frames = [goodFrame], sameApp = null, verifyGrant = null } = {}) {
  const controller = new AbortController();
  const grant = { signal: controller.signal, expiresAtMs: Date.now() + 60000 };
  const calls = { captures: 0, published: [], logs: [], verifyGrant: 0, isGrantCurrent: 0, cleared: [], start: [], identity: 0 };
  let stale = false;
  const deps = {
    createComputerResourceLifecycle,
    computerV2Entry: {
      isGrantCurrent: () => { calls.isGrantCurrent += 1; return !stale; },
      verifyGrant: async () => { calls.verifyGrant += 1; return verifyGrant ? verifyGrant(() => { stale = true; }) : !stale; },
    },
    systemScreenLocked: false, quitting: false, FIRST_FRAME_WAIT_MS: firstFrameWaitMs,
    waitForComputerState: () => new Promise(resolve => setTimeout(resolve, 1)),
    captureComputerWindowObservation: async () => { const frame = frames[Math.min(calls.captures, frames.length - 1)]();
      calls.captures += 1; return frame; },
    publishComputerAssistStatus: (status, message) => calls.published.push({ status, message }),
    log: (topic, detail) => calls.logs.push([topic, detail]),
    readWindowAppIdentity: async () => { calls.identity += 1; return SELECTED.identity; },
    sameAppIdentity: sameApp || (() => true),
    clearActiveComputerTargetCapture: token => { calls.cleared.push(token); },
    activeComputerTargetCapture: null, crypto, app: { isPackaged: false }, path,
    startComputerAssist: async (args, g) => { calls.start.push({ args, grant: g }); return { ok: true }; },
  };
  return { deps, grant, calls, controller, stale: () => { stale = true; } };
}

test('capture_failed is retryable: it re-captures and publishes the not-ready text each attempt', async () => {
  const frames = [() => ({ ok: false, status: 'capture_failed' }), () => ({ ok: false, status: 'capture_failed' }), goodFrame];
  const h = startTaskDeps({ frames });
  const frame = goodFrame();
  frames[2] = () => frame;
  const returned = await budgeted(createComputerTaskApps(h.deps).startAuthorizedComputerTask(
    { task: 't', maxSteps: 3 }, SELECTED, h.grant), 'capture_failed retry');
  assert.deepEqual(returned, { ok: true });
  assert.equal(h.calls.captures, 3);
  assert.equal(h.calls.published.length, 2);
  for (const row of h.calls.published) {
    assert.equal(row.status, 'resume_pending');
    assert.match(row.message, /^「Fixture」的画面还没有就绪（窗口不要最小化）：正在等待重新取景（最多 \d+ 秒）。$/u);
  }
  assert.equal(h.calls.start.length, 1);
  assert.equal(frame.observation.dataUrl, '');
  assert.deepEqual(h.calls.cleared.map(row => row && row.captureId ? 'token' : 'slot'), ['slot', 'token']);
});

test('target_not_foreground retries inside the deadline, then returns the status and logs attempts', async () => {
  const h = startTaskDeps({ firstFrameWaitMs: 150, frames: [() => ({ ok: false, status: 'target_not_foreground' })] });
  const returned = await budgeted(createComputerTaskApps(h.deps).startAuthorizedComputerTask(
    { task: 't', maxSteps: 3 }, SELECTED, h.grant), 'first frame deadline');
  assert.deepEqual(returned, { ok: false, status: 'target_not_foreground' });
  assert.ok(h.calls.captures >= 2, 'the loop must retry, captures=' + h.calls.captures);
  // 一次 publish 之后必然跟着一次重新取景：published = captures - 1（首帧那次没有提示）。
  assert.equal(h.calls.published.length, h.calls.captures - 1, 'captures=' + h.calls.captures);
  for (const row of h.calls.published) {
    assert.equal(row.status, 'resume_pending');
    assert.match(row.message, /^请切换到「Fixture」窗口并保持在前台；正在等待重新取景（最多 \d+ 秒）。$/u);
  }
  assert.equal(h.calls.logs.length, 1);
  assert.equal(h.calls.logs[0][0], 'Computer first frame unavailable');
  assert.match(h.calls.logs[0][1], /^status=target_not_foreground; attempts=\d+; windowTitle=Fixture$/u);
  assert.equal(h.calls.start.length, 0);
});

test('a non-retryable first-frame status is never retried and publishes nothing', async () => {
  const h = startTaskDeps({ frames: [() => ({ ok: false, status: 'window_gone' })] });
  const returned = await budgeted(createComputerTaskApps(h.deps).startAuthorizedComputerTask(
    { task: 't', maxSteps: 3 }, SELECTED, h.grant), 'non-retryable');
  assert.deepEqual(returned, { ok: false, status: 'window_gone' });
  assert.equal(h.calls.captures, 1);
  assert.deepEqual(h.calls.published, []);
  assert.deepEqual(h.calls.logs, []);
});

test('a grant revoked after the identity comparison discards the frame and never starts the task', async () => {
  const h = startTaskDeps();
  const frame = goodFrame();
  h.deps.captureComputerWindowObservation = async () => { h.calls.captures += 1; return frame; };
  // 真实竞态窗口：身份比对通过、但回传前后台授权已失效（这里用比对函数的副作用把它翻掉）。
  h.deps.sameAppIdentity = () => { h.stale(); return true; };
  const returned = await budgeted(createComputerTaskApps(h.deps).startAuthorizedComputerTask(
    { task: 't', maxSteps: 3 }, SELECTED, h.grant), 'grant revoked');
  assert.deepEqual(returned, { ok: false, error: '实际应用身份已变化，没有开始任务。' });
  assert.equal(frame.observation.dataUrl, '');
  assert.equal(h.calls.start.length, 0);
  assert.deepEqual(h.calls.cleared, []);
  assert.equal(h.deps.activeComputerTargetCapture, null);
});

test('an aborted grant captures nothing and starts nothing', async () => {
  const h = startTaskDeps();
  h.controller.abort();
  const returned = await budgeted(createComputerTaskApps(h.deps).startAuthorizedComputerTask(
    { task: 't', maxSteps: 3 }, SELECTED, h.grant), 'aborted grant');
  assert.deepEqual(returned, { ok: false, cancelled: true, error: '任务准备已停止或到期；没有继续截图或请求模型。' });
  assert.equal(h.calls.captures, 0);
  assert.equal(h.calls.identity, 0);
  assert.equal(h.calls.start.length, 0);
  assert.deepEqual(h.calls.published, []);
});

// ── switchComputerApplication：current() 的锁屏判据、windowKey 判据、abort 出口 ──
const IDENTITIES = [1, 2].map(id => ({ imagePath: 'C:\\fixtures\\editor' + id + '.exe', imageSha256: String(id).repeat(64),
  processId: id, processStarted: '133000000000000000' }));
const ROOTS = IDENTITIES.map((identity, i) => ({ handle: String(i + 1), processId: identity.processId, runtimeId: [42, i + 1],
  title: 'Fixture ' + (i + 1), className: 'Fixture', dpi: 96, visible: true, enabled: true, foreground: true,
  windowRect: { x: i * 400, y: 0, width: 400, height: 400 }, clientRect: { x: i * 400, y: 20, width: 400, height: 380 } }));

function switchDeps({ systemScreenLocked = false, rootHandle = null, abortOnVerify = false } = {}) {
  const calls = { activate: [], lease: [], identity: [], api: [], published: [], stop: [], cancel: [],
    dispose: 0, verifyGrant: 0, isGrantCurrent: 0, capture: 0, pause: [] };
  const controller = new AbortController();
  const grant = { signal: controller.signal, expiresAtMs: Date.now() + 60000 };
  const state = { generation: 1, status: 'resume_pending', expiresAtMs: Date.now() + 60000 };
  const session = { beginResume: () => true, get: () => state, resume: () => true };
  const leaseA = { root: ROOTS[0], live: () => true };
  const leaseB = { root: ROOTS[1], live: () => true, commit: () => ({ ok: true }) };
  const scopes = new Map([
    ['a', { ref: 'a', app: { name: 'Fixture 1' }, window: { id: 'window:1:0', name: 'Fixture 1' }, identity: IDENTITIES[0], lease: leaseA, watch: null }],
    ['b', { ref: 'b', app: { name: 'Fixture 2' }, window: { id: 'window:2:0', name: 'Fixture 2' }, identity: IDENTITIES[1], lease: leaseB, watch: null }],
  ]);
  const context = { applicationScopes: scopes, currentAppRef: 'a', leaseRenewing: false, manualPause: false,
    cancelled: false, authorization: grant, session, observation: { dataUrl: 'data:image/jpeg;base64,old' },
    mapping: {}, uiaSnapshotToken: 'token', binding: { ...ROOTS[0], sourceId: 'window:1:0' } };
  const deps = {
    activeComputerAssist: context,
    pauseComputerAssist: async reason => { calls.pause.push(reason); return { ok: true }; },
    createComputerResumeWait: () => ({
      wait: async operation => { const value = await operation(grant.signal); if (controller.signal.aborted) throw Error('cancelled'); return value; },
      track: () => {}, dispose: () => { calls.dispose += 1; },
    }),
    systemScreenLocked, quitting: false,
    computerV2Entry: {
      isGrantCurrent: () => { calls.isGrantCurrent += 1; return !controller.signal.aborted; },
      verifyGrant: async () => { calls.verifyGrant += 1; if (abortOnVerify) controller.abort(); return true; },
    },
    readWindowLease: async (handle, processId, options) => {
      calls.lease.push({ handle, processId, options });
      const root = { ...ROOTS[1], handle: rootHandle || handle };
      return { ok: true, root, target: { ...ROOTS[1], handle, enabled: true }, ownerChain: [], labels: [], password: false, truncated: false };
    },
    windowKey, classifyComputerTarget: () => 'allowed',
    readWindowAppIdentity: async (id, options) => { calls.identity.push({ id, options }); return IDENTITIES[1]; },
    sameAppIdentity: () => true,
    computerOverlay: { dispose() {}, phase() {}, start: async () => true },
    computerTaskPreview: { clear() {} }, desktopToolSnapshots: { clear() {} },
    publishComputerAssistStatus: (status, message) => calls.published.push({ status, message }),
    computerAppHost: async (mode, payload, signal) => { calls.activate.push({ mode, payload, signal }); return { ok: true }; },
    captureComputerWindowObservation: async (id, options) => { calls.capture += 1;
      return { ok: true, binding: { ...options.leaseBinding }, mapping: { fresh: id }, observation: { dataUrl: 'data:image/jpeg;base64,new' } }; },
    inspectComputerTargetBinding: async () => ({ ok: true }),
    requestApi: async (route, options) => { calls.api.push({ route, body: JSON.parse(options.body), timeoutMs: options.timeoutMs }); return { ok: true }; },
    crypto, recordComputerTextObservation: () => true, publishComputerTaskPreview: () => {},
    stopComputerSessionForSafety: (_context, reason, message) => { calls.stop.push({ reason, message }); },
    cancelComputerAssist: async reason => { calls.cancel.push(reason); },
    app: { isPackaged: false }, path,
  };
  return { deps, calls, context, grant, controller, leaseB };
}

test('switchComputerApplication reaches paused only through activate -> resume, with exact args and status words', async () => {
  const h = switchDeps();
  const returned = await budgeted(createComputerTaskApps(h.deps).switchComputerApplication(h.context, 'b'), 'switch happy');
  assert.deepEqual(returned, { ok: false, status: 'paused', stepConsumed: true });
  assert.deepEqual(h.calls.pause, ['application_switch']);
  assert.equal(h.calls.activate.length, 1);
  assert.equal(h.calls.activate[0].mode, 'activate');
  assert.deepEqual(h.calls.activate[0].payload, { sourceId: 'window:2:0', identity: IDENTITIES[1] });
  assert.equal(h.calls.activate[0].signal, h.grant.signal);
  assert.deepEqual(h.calls.lease.map(row => row.handle), ['2', '2']);
  assert.equal(h.calls.identity.length, 1);
  assert.equal(h.calls.api.length, 1);
  assert.equal(h.calls.api[0].route, '/app/api/computer/control');
  assert.equal(h.calls.api[0].body.operation, 'resume');
  assert.equal(h.calls.api[0].body.reason, 'application_switch');
  assert.equal(h.calls.api[0].body.app_ref, 'b');
  assert.equal(h.calls.api[0].body.generation, 1);
  assert.equal(h.calls.api[0].body.observation, 'data:image/jpeg;base64,new');
  assert.equal(h.calls.api[0].timeoutMs, 5000);
  assert.deepEqual(h.calls.published.map(row => row.status), ['resume_pending', 'running']);
  assert.match(h.calls.published[0].message, /^正在切换已批准应用：Fixture 2；旧坐标已作废。$/u);
  assert.equal(h.context.currentAppRef, 'b');
  assert.equal(h.context.windowLease, h.leaseB);
  assert.equal(h.context.requiresFreshInputInspection, false);
  assert.equal(h.calls.dispose, 1);
  assert.deepEqual(h.calls.stop, []);
  assert.deepEqual(h.calls.cancel, []);
});

test('a changed root window key blocks the switch before identity, activation or model call', async () => {
  const h = switchDeps({ rootHandle: '9' });
  const returned = await budgeted(createComputerTaskApps(h.deps).switchComputerApplication(h.context, 'b'), 'switch windowKey');
  assert.deepEqual(returned, { ok: false, status: 'blocked', uncertain: false, error: '切换无法核实，已停止且不会重试。' });
  assert.equal(h.calls.identity.length, 0);
  assert.equal(h.calls.activate.length, 0);
  assert.equal(h.calls.api.length, 0);
  assert.deepEqual(h.calls.published, []);
  assert.deepEqual(h.calls.stop.map(row => row.reason), ['application_switch_rejected']);
  assert.deepEqual(h.calls.cancel, ['application_switch_failed']);
  assert.equal(h.context.currentAppRef, 'a');
  assert.equal(h.context.leaseRenewing, false);
});

test('a locked screen rejects the switch before any verifier, helper or model call', async () => {
  const h = switchDeps({ systemScreenLocked: true });
  const returned = await budgeted(createComputerTaskApps(h.deps).switchComputerApplication(h.context, 'b'), 'switch locked');
  assert.deepEqual(returned, { ok: false, status: 'blocked', uncertain: false, error: '切换无法核实，已停止且不会重试。' });
  assert.deepEqual(h.calls.pause, ['application_switch']);
  assert.equal(h.calls.verifyGrant, 0);
  assert.equal(h.calls.lease.length, 0);
  assert.equal(h.calls.identity.length, 0);
  assert.equal(h.calls.activate.length, 0);
  assert.equal(h.calls.capture, 0);
  assert.equal(h.calls.api.length, 0);
  assert.deepEqual(h.calls.stop.map(row => row.reason), ['application_switch_rejected']);
  assert.deepEqual(h.calls.cancel, ['application_switch_failed']);
  assert.equal(h.context.leaseRenewing, false);
});

test('an abort during the grant re-check stops the switch with no further calls', async () => {
  const h = switchDeps({ abortOnVerify: true });
  const returned = await budgeted(createComputerTaskApps(h.deps).switchComputerApplication(h.context, 'b'), 'switch abort');
  assert.deepEqual(returned, { ok: false, status: 'blocked', uncertain: false, error: '切换无法核实，已停止且不会重试。' });
  assert.equal(h.calls.verifyGrant, 1);
  assert.equal(h.calls.lease.length, 0);
  assert.equal(h.calls.identity.length, 0);
  assert.equal(h.calls.activate.length, 0);
  assert.equal(h.calls.capture, 0);
  assert.equal(h.calls.api.length, 0);
  assert.deepEqual(h.calls.stop.map(row => row.reason), ['application_switch_rejected']);
  assert.equal(h.context.currentAppRef, 'a');
  assert.equal(h.context.leaseRenewing, false);
});
