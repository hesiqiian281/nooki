'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto'), path = require('node:path');
const { createComputerAssistSession } = require('./computer-assist-session');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const { createComputerWindowLease, windowKey } = require('./computer-window-lease');
const { createComputerTextFlow } = require('./computer-text-flow');
const { createComputerClarifications } = require('./computer-clarification');
const fieldScopes = require('./computer-field-scopes');
const computerAudit = require('./computer-audit');
const { actionReviewKey } = require('./computer-action-review');
const { classifyCommit, collectSubmitEvidence, submitEvidenceBinding, submitEvidenceSummary } = require('./computer-submit-evidence');
const { selectSubmitAdapter, adapterCapability } = require('./computer-submit-adapters');
const { buildGeometryDiagnostics, describeGeometryDiagnostics } = require('./computer-geometry-diagnostics');
const { isWindowControlPoint, pointerIssuedDiagnostic, observationFailureDiagnostic } = require('./computer-pointer-safety');
const { formatComputerDiagnostic } = require('./computer-diagnostics');
const { createComputerConfirmAction } = require('./computer-confirm-action');
const { createComputerToolRequest } = require('./computer-tool-request');
const { createComputerToolRouter } = require('./computer-tool-router');
const { createComputerTargetBinding: createComputerTargetBindingModule } = require('./computer-target-binding');
const { createComputerAssistControl } = require('./computer-assist-control');
const { createComputerLeaseRebuild } = require('./computer-lease-rebuild');
const { createComputerInputJudgements } = require('./computer-input-judgements');
const { createComputerSessionResources } = require('./computer-session-resources');
const { createComputerAssistObserve } = require('./computer-assist-observe');
const { createComputerInputSupport } = require('./computer-input-support');
const { sameAppIdentity } = require('./windows-app-identity');
const { sameWindowTitle } = require('./computer-window-target');
const { ACTION_LABELS, createComputerAssistProgress, computerProgressSession } = require('./computer-assist-progress');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const source = fs.readFileSync(require.resolve('./main'), 'utf8');
const appsSource = fs.readFileSync(require.resolve('./computer-task-apps'), 'utf8').replace(/^module\.exports = .*;\r?$/mu, '');
const functions = sliceBetween(source, 'function publishComputerTaskPreview', 'function registerIpc');
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
// 夹具里每一次「等桩被推进」都必须有硬预算：判据改坏时要在一个命名失败上红，不许挂住整轮测试（300 秒上限杀掉且没有任何测试名）。
function settle(promise, label, ms = 3000) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(label + ' fixture wait exceeded ' + ms + 'ms')), ms); })])
    .finally(() => clearTimeout(timer));
}
function host() {
  const refs = ['d'.repeat(48), 'e'.repeat(48)], calls = [], watches = [];
  let foreground = '1';
  const identities = [1, 2].map(id => ({ imagePath: `C:\\fixtures\\editor${id}.exe`, imageSha256: String(id).repeat(64), processId: id, processStarted: '133000000000000000' }));
  const rows = identities.map((identity, i) => ({ handle: String(i + 1), processId: identity.processId, runtimeId: [42, i + 1],
    title: `Fixture ${i + 1}`, className: 'Fixture', dpi: 96, visible: true, enabled: true,
    windowRect: { x: i * 400, y: 0, width: 400, height: 400 }, clientRect: { x: i * 400, y: 20, width: 400, height: 380 } }));
  const members = rows.map((row, i) => ({ ref: refs[i], identity: identities[i], app: { name: row.title }, window: { id: `window:${row.handle}:0`, name: row.title } }));
  const grant = { taskApplications: members, activeAppRef: refs[0], signal: new AbortController().signal, expiresAtMs: Date.now() + 60000 };
  const sessionId = 'a'.repeat(48), session = createComputerAssistSession({ sessionId, targetWindowId: 'window:1:0', maxSteps: 8,
    maxDurationSeconds: 60, observationToken: 'b'.repeat(48) });
  const binding = { ...rows[0], sourceId: 'window:1:0', v2Identity: identities[0], v2Grant: grant };
  const context = { sessionId, session, authorization: grant, binding, observation: { dataUrl: 'data:image/jpeg;base64,initial' },
    observationToken: 'b'.repeat(48), mapping: {}, activeGeneration: 0, cancelled: false, inputInFlight: false, pausePromise: null, pauseAcknowledged: false };
  context.abortController = new AbortController();
  const sandbox = { ...require('./computer-format'), ...require('./computer-window-rules'), ...require('./computer-observation-tools'), ...fieldScopes, ...computerAudit, computerOwnedDraftHost: { isBusy: () => false, cancel: () => false }, activeComputerAssist: context, activeDesktopToolRequest: null, computerNativeDialogDepth: 0,
    computerClarifications: createComputerClarifications(),
    showComputerNativeConfirmation: ({ showMessageBox }, options) => showMessageBox(null, options),
    computerActionReviews: { preview: async () => ({}), isCurrent: () => true, consume: () => true, cancel() {} }, actionReviewKey,
    classifyCommit, collectSubmitEvidence, submitEvidenceBinding, submitEvidenceSummary,
    selectSubmitAdapter, adapterCapability, submitEvidenceReads: Object.freeze({}), pendingSubmitEvidence: null,
    buildGeometryDiagnostics, describeGeometryDiagnostics,
    isWindowControlPoint, pointerIssuedDiagnostic, observationFailureDiagnostic,
    formatComputerDiagnostic,
    systemScreenLocked: false, quitting: false, mainWindow: null, tray: null, backendReady: true, appToken: 'test',
    crypto, path, Map, __dirname: __dirname, app: { isPackaged: false }, createComputerTextFlow, createComputerWindowLease, windowKey, sameAppIdentity, sameWindowTitle,
    createComputerAssistSession, ACTION_LABELS, createComputerAssistProgress, computerProgressSession,
    FIRST_FRAME_WAIT_MS: 20000, LEASE_AUTO_RELOCK_WAIT_MS: 15000,
    computerAssistProgress: createComputerAssistProgress(), computerV2Entry: { isGrantCurrent: g => g === grant && !context.cancelled,
      verifyGrant: async g => g === grant && !context.cancelled, cancel: () => false },
    computerOverlay: { dispose() { calls.push('overlay-dispose'); }, phase() {}, start: async () => true },
    computerTaskPreview: { clear() {}, issue() {} }, desktopToolSnapshots: { clear() {}, peek() {} }, desktopToolTargets: { clear() {} },
    clearActiveComputerTargetCapture() {}, clearComputerSelectableWindows() {}, cancelActiveDesktopToolRequest() {}, log() {},
    publishComputerAssistStatus() {}, parseWindowSourceHandle: id => id.split(':')[1], classifyComputerTarget: () => 'allowed',
    // Kept consistent with the classifyComputerTarget stub above: this fixture drives the
    // tier through classifyComputerTarget, and the default must therefore report the
    // irreversible tier so a stubbed 'blocked' keeps its "cannot be confirmed away"
    // meaning. Tests that need the sensitive tier override this explicitly.
    computerTargetRiskReason: () => 'irreversible',
    isUnlabelledEditTarget: () => false,
    readWindowAppIdentity: async id => identities[Number(id.split(':')[1]) - 1],
    readWindowLease: async handle => { const row = { ...rows[Number(handle) - 1], foreground: foreground === handle };
      return { ok: true, root: row, target: row, ownerChain: [], labels: [], password: false, truncated: false }; },
    watchOverlayTarget: (_binding, _deadline, options) => { const w = { options, ready: Promise.resolve(true), stopped: false, stop() { this.stopped = true; } }; watches.push(w); return w; },
    computerAppHost: async (mode, payload) => { assert.equal(mode, 'activate'); calls.push('activate'); foreground = payload.sourceId.split(':')[1]; return { ok: true }; },
    captureComputerWindowObservation: async (id, options) => { calls.push('capture'); const row = rows[Number(id.split(':')[1]) - 1];
      return { ok: true, binding: { ...options.leaseBinding, ...row, sourceId: id }, mapping: { fresh: id }, observation: { dataUrl: `data:image/jpeg;base64,frame${row.handle}` } }; },
    inspectComputerTargetBinding: async () => ({ ok: true }),
    requestApi: async (_route, options) => { calls.push(JSON.parse(options.body)); return { ok: true }; },
    setTimeout, clearTimeout, Buffer, AbortController, createComputerResourceLifecycle,
  };
  vm.createContext(sandbox); vm.runInContext(functions, sandbox);
  // 切进 vm 的 const/let 只活在全局词法环境里，不会成为 sandbox 的属性；电脑工具请求搬出切片后
  // 是经 deps 读这些常量的，所以必须显式取出来写进沙箱，否则读到的是 undefined。
  const lexicalConstants = ['FRESH_INSPECTION_REFUSAL_LIMIT', 'NAMED_REPROVE_LIMIT', 'NAMED_SCROLL_PLAN',
    'NAMED_SEARCH_SETTLE_MS', 'VALUE_WRITE_CONSENT_MS', 'ZERO_INPUT_REFUSALS',
    // 电脑工具路由搬出切片后要经 deps 读这两个切片内 const，否则回滚集合与续跑等待都是 undefined。
    'ZERO_INPUT_ROLLBACK_TOOLS', 'RESUME_PENDING_WAIT_MS',
    // 输入是否已发出的判据搬进 desktop/computer-assist-observe.js 后也经 deps 读这个切片内 Set，
    // 不装进沙箱就是 undefined，deps.STEP_ROLLBACK_ISSUED_STATUSES.has 直接抛 TypeError。
    'STEP_ROLLBACK_ISSUED_STATUSES'];
  for (const name of lexicalConstants) sandbox[name] = vm.runInContext(name, sandbox);
  sandbox.executeComputerToolRequest = createComputerToolRequest(sandbox).executeComputerToolRequest;
  sandbox.confirmComputerAction = createComputerConfirmAction(sandbox).confirmComputerAction;
  // 电脑工具路由整段（handleComputerToolRequest 等 11 个函数）已搬进 desktop/computer-tool-router.js，
  // 切片不再包含它们；用同一个 deps 视图把整组名字装回沙箱。
  Object.assign(sandbox, createComputerToolRouter(sandbox));
  // 电脑协助的任务生命周期控制（pauseComputerAssist / cancelComputerAssist）也搬走了
  // （desktop/computer-assist-control.js），同样用这个 deps 视图把这两个名字装回沙箱。
  Object.assign(sandbox, createComputerAssistControl(sandbox));
  // 改绑函数搬进 desktop/computer-target-binding.js，只装这一个（沙箱里的 inspectComputerTargetBinding 是桩）。
  // REBIND_* 五个 const 还留在切片里，先取进沙箱，否则 deps.REBIND_ROUNDS 是 undefined，重试轮一次都不跑。
  for (const name of ['REBIND_CANDIDATE_LIMIT', 'REBIND_ROUNDS', 'REBIND_ROUND_DELAY_MS',
    'REBINDABLE_STATUSES', 'REBIND_DEFERRED_STATUSES']) sandbox[name] = vm.runInContext(name, sandbox);
  sandbox.rebindComputerApplicationWindow = createComputerTargetBindingModule(sandbox).rebindComputerApplicationWindow;
  // 窗口租约族（release / recover / adoptMoved / initialize / refresh / adoptRebuilt / awaitStartupSettle）
  // 也整段搬走了（desktop/computer-lease-rebuild.js），用同一个 deps 视图把这 7 个名字装回沙箱。
  // AUTO_RESUME_FIRST_DELAY_MS 与 REBUILT_WINDOW_CANDIDATE_LIMIT 还留在切片里，先取进沙箱，
  // 否则 deps 读到的是 undefined（租约丢失后的定时自恢复、重建窗口的候选上限都会静默失效）。
  for (const name of ['AUTO_RESUME_FIRST_DELAY_MS', 'REBUILT_WINDOW_CANDIDATE_LIMIT']) sandbox[name] = vm.runInContext(name, sandbox);
  Object.assign(sandbox, createComputerLeaseRebuild(sandbox));
  // 电脑输入判据与收尾族六个函数（旧边界确认 / 瞄准目标 / 提交证据 / 安全收尾 / 零输入判定 / 步骤结算）
  // 已搬进 desktop/computer-input-judgements.js，切片不再包含它们；用同一个 deps 视图把这六个名字装回沙箱。
  Object.assign(sandbox, createComputerInputJudgements(sandbox));
  // 会话资源与观察轮转族四段（租约观察 / 释放会话资源 / 零输入已消耗步 / 复拍轮转）已搬进
  // desktop/computer-session-resources.js，切片不再包含它们；用同一个 deps 视图把四个名字装回沙箱。
  // 租约观察的两个恢复预算常量还留在切片里（只活在 vm 的全局词法环境），先取进沙箱，否则
  // deps.WATCH_RECOVERY_LIMIT 是 undefined，「观察器反复死掉仍会在预算用尽后结束」那条用例会静默失效。
  for (const name of ['WATCH_RECOVERY_LIMIT', 'WATCH_RECOVERY_WINDOW_MS']) sandbox[name] = vm.runInContext(name, sandbox);
  Object.assign(sandbox, createComputerSessionResources(sandbox));
  // 电脑协助观测与状态发布族五段（状态发布 / 应用租约观察 / 准备期续等 / 输入已发出 / 输入后延时观察）
  // 已搬进 desktop/computer-assist-observe.js，切片不再包含它们的声明；用同一个 deps 视图把五个名字装回沙箱。
  Object.assign(sandbox, createComputerAssistObserve(sandbox));
  // 输入支撑五段（可检窗口源 / 释放输入助手 / 助手结果归一 / 取点 / 陈旧引用身份）已搬进
  // desktop/computer-input-support.js，切片不再包含它们的声明；用同一个 deps 视图装回沙箱。
  Object.assign(sandbox, createComputerInputSupport(sandbox));
  // 电脑任务启动 / 应用族五段（含 initializeComputerTaskApplications / switchComputerApplication）也整段搬走了
  // （desktop/computer-task-apps.js），用同一个 deps 视图装回沙箱；模块源码也切进这个 vm，函数仍在同一个 realm 里。
  vm.runInContext(appsSource, sandbox);
  Object.assign(sandbox, sandbox.createComputerTaskApps(sandbox));
  sandbox.publishComputerAssistStatus = () => {};
  context.windowLease = createComputerWindowLease({ root: { ...rows[0], foreground: true }, identity: identities[0], expiresAtMs: grant.expiresAtMs, allowPopups: true });
  context.binding = { ...binding, v2Lease: context.windowLease }; context.leaseReady = true;
  context.leaseWatch = sandbox.watchComputerApplicationLease(context, context.windowLease, context.binding);
  const propose = (ref, extra = {}) => {
    const request = { requestId: 'c'.repeat(48), runId: sessionId, generation: session.get().generation, toolName: 'computer_switch_app', ...extra };
    sandbox.activeDesktopToolRequest = { ...request, expiresAtMs: Date.now() + 60000 };
    return sandbox.handleComputerToolRequest({ app_ref: ref }, request);
  };
  return { sandbox, context, grant, refs, rows, identities, calls, watches, propose };
}

test('B5a two leases initialized before model and A/B/A switches retain budget/deadline with fresh generation/frame', async () => {
  const h = host(); assert.equal(await h.sandbox.initializeComputerTaskApplications(h.context), true);
  assert.equal(h.watches.length, 2); assert.equal(h.calls.includes('capture'), false);
  const deadline = h.context.session.get().expiresAtMs;
  for (const [i, ref] of [h.refs[1], h.refs[0]].entries()) {
    const old = h.context.observation;
    assert.equal((await h.propose(ref)).status, 'paused');
    assert.equal(old.dataUrl, ''); assert.equal(h.context.currentAppRef, ref);
    assert.equal(h.context.session.get().generation, i + 1); assert.equal(h.context.session.get().steps, i + 1);
    assert.equal(h.context.session.get().expiresAtMs, deadline); assert.equal(h.context.session.get().status, 'active');
    const resume = h.calls.filter(row => row.operation === 'resume').at(-1);
    assert.equal(resume.reason, 'application_switch'); assert.equal(resume.app_ref, ref);
    // 回归：切换收尾必须清掉 pause 'application_switch' 置的恢复门闩，否则切一次之后
    // 任何非只读工具都会被 fresh_inspection_required 停掉（2026-10-17 全量回归抓到的事故）。
    // UIA 动作仍由 uiaSnapshotToken 把关（切换时已清空），这里只放开新帧上的输入。
    assert.equal(h.context.requiresFreshInputInspection, false);
  }
  assert.equal(h.calls.filter(c => c === 'activate').length, 2);
  const stale = await h.propose(h.refs[1], { generation: 0 }); assert.equal(stale.stepConsumed, false);
  h.sandbox.releaseComputerWindowLease(h.context); assert.equal(h.watches.every(w => w.stopped), true);
});

test('B6d two-app switch fences readonly waits and ignores late replies after cancellation', async () => {
  for (const stage of ['grant', 'before', 'identity', 'after', 'capture', 'overlay', 'inspection', 'ack']) {
    const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
    const pending = deferred(), entered = deferred(), deadline = h.context.session.get().expiresAtMs;
    const hook = () => { entered.resolve(); return pending.promise; };
    if (stage === 'grant') h.sandbox.computerV2Entry.verifyGrant = hook;
    if (stage === 'identity') h.sandbox.readWindowAppIdentity = hook;
    if (['before', 'after'].includes(stage)) {
      let reads = 0; const read = h.sandbox.readWindowLease;
      h.sandbox.readWindowLease = (...args) => ++reads === (stage === 'before' ? 1 : 2) ? hook() : read(...args);
    }
    if (stage === 'capture') h.sandbox.captureComputerWindowObservation = hook;
    if (stage === 'overlay') h.sandbox.computerOverlay.start = hook;
    if (stage === 'inspection') {
      let reads = 0; h.sandbox.inspectComputerTargetBinding = () => ++reads === 1 ? { ok: true } : hook();
    }
    if (stage === 'ack') h.sandbox.requestApi = (_route, options) => JSON.parse(options.body).operation === 'resume' ? hook() : { ok: true };
    let timer;
    const bounded = promise => Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('switch fixture wait exceeded 3 seconds')), 3000);
    })]).finally(() => clearTimeout(timer));
    const running = h.propose(h.refs[1]); await bounded(entered.promise);
    await bounded(h.sandbox.cancelComputerAssist()); assert.equal((await bounded(running)).ok, false);
    const image = { dataUrl: 'late app-switch image' }; pending.resolve({ ok: true, observation: image });
    await new Promise(resolve => setImmediate(resolve)); if (stage === 'capture') assert.equal(image.dataUrl, '');
    assert.equal(h.context.session.get().expiresAtMs, deadline); assert.equal(h.context.currentAppRef, h.refs[0]);
    assert.equal(h.sandbox.activeComputerAssist, null);
  }
});

test('B6d cancellation after activation but before new frame is verified publishes uncertain, not clean stopped', async () => {
  const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
  const pending = deferred(), entered = deferred(), statuses = [];
  h.sandbox.publishComputerAssistStatus = status => statuses.push(status);
  h.sandbox.captureComputerWindowObservation = () => { entered.resolve(); return pending.promise; };
  const running = h.propose(h.refs[1]); await settle(entered.promise, 'B6d entered');
  await settle(h.sandbox.cancelComputerAssist(), 'B6d cancel');
  assert.equal(statuses.at(-1), 'uncertain'); assert.equal(h.context.terminalStatus, 'uncertain');
  assert.equal((await settle(running, 'B6d running')).uncertain, true); pending.resolve({ ok: false });
});

test('B5a unknown/current refs and v1 tasks cannot activate or capture another app', async () => {
  for (const mode of ['unknown', 'same', 'v1']) {
    const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
    if (mode === 'v1') { delete h.context.applicationScopes; delete h.context.authorization; }
    assert.equal((await h.propose(mode === 'same' ? h.refs[0] : mode === 'unknown' ? 'f'.repeat(48) : h.refs[1])).status, 'denied');
    assert.equal(h.calls.includes('activate'), false); assert.equal(h.calls.includes('capture'), false);
  }
});

test('B5a changed inactive root runtime, process/file identity, hidden/disabled targets block before activation/capture', async () => {
  for (const mode of ['runtime', 'process', 'file', 'hidden', 'disabled']) {
    const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
    if (mode === 'runtime') h.rows[1].runtimeId = [42, 999];
    if (mode === 'process') h.identities[1] = { ...h.identities[1], processStarted: '134000000000000000' };
    if (mode === 'file') h.identities[1] = { ...h.identities[1], imageSha256: 'f'.repeat(64) };
    if (mode === 'hidden') h.rows[1].visible = false;
    if (mode === 'disabled') h.rows[1].enabled = false;
    assert.equal((await h.propose(h.refs[1])).status, 'blocked', mode);
    assert.equal(h.calls.includes('activate'), false, mode); assert.equal(h.calls.includes('capture'), false, mode);
  }
});

test('B5a inactive root destruction revokes both leases; no follow to a replacement HWND', async () => {
  const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
  const scope = h.context.applicationScopes.get(h.refs[1]);
  h.sandbox.observeComputerApplicationLease(h.context, scope.lease, { alive: false, locked: false, events: [] });
  await new Promise(r => setImmediate(r));
  assert.equal(h.context.cancelled, true); assert.equal(h.watches.every(w => w.stopped), true);
  assert.equal((await h.propose(h.refs[1])).status, 'cancelled'); assert.equal(h.calls.includes('activate'), false);
});

test('B5a cancel during activation drains once; late helper cannot capture/resume or deadlock cancellation', async () => {
  const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
  const wait = deferred(), started = deferred();
  h.sandbox.computerAppHost = async () => { h.calls.push('activate'); started.resolve(); return wait.promise; };
  const task = h.propose(h.refs[1]); await settle(started.promise, 'B5a started');
  const cancelled = h.sandbox.cancelComputerAssist(); assert.equal(h.sandbox.activeComputerAssist, h.context);
  wait.resolve({ ok: true }); assert.equal((await settle(task, 'B5a task')).uncertain, true); await settle(cancelled, 'B5a cancel');
  assert.equal(h.sandbox.activeComputerAssist, null); assert.equal(h.calls.includes('capture'), false);
  assert.equal(h.calls.filter(c => c === 'activate').length, 1);
});

test('B5a manual pause during capture or resume ACK cannot resurrect a switched generation', async () => {
  for (const phase of ['capture', 'ack']) {
    const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
    let captured;
    const originalCapture = h.sandbox.captureComputerWindowObservation;
    h.sandbox.captureComputerWindowObservation = async (...args) => {
      captured = await originalCapture(...args);
      if (phase === 'capture') await h.sandbox.pauseComputerAssist('user_paused');
      return captured;
    };
    const originalApi = h.sandbox.requestApi;
    h.sandbox.requestApi = async (...args) => {
      if (phase === 'ack' && JSON.parse(args[1].body).operation === 'resume') await h.sandbox.pauseComputerAssist('user_paused');
      return originalApi(...args);
    };
    assert.equal((await h.propose(h.refs[1])).uncertain, true, phase);
    await new Promise(resolve => setImmediate(resolve)); // Ignoring-abort fixture releases its late frame asynchronously.
    assert.equal(captured.observation.dataUrl, ''); assert.equal(h.context.cancelled, true);
    assert.notEqual(h.context.session.get().status, 'active');
  }
});

test('B5a clipboard hotkeys in two-app scope are refused with zero input, not a stop', async () => {
  for (const combo of ['CTRL+C', 'CTRL+V']) {
    const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
    const req = { requestId: 'c'.repeat(48), runId: h.context.sessionId, generation: 0, toolName: 'computer_hotkey' };
    h.sandbox.activeDesktopToolRequest = { ...req, expiresAtMs: Date.now() + 60000 };
    const result = await h.sandbox.handleComputerToolRequest({ combo }, req);
    // 零输入的策略拒绝：说清楚为什么、把这一步还回去，会话继续。以前这里直接
    // stopComputerSessionForSafety，把一次可重来的参数错误升级成整轮终止。
    assert.equal(result.status, 'clipboard_scope_required');
    assert.equal(result.ok, false);
    assert.equal(result.stepConsumed, false);
    assert.match(result.error, /没有发出任何输入/);
    assert.equal(h.context.terminalStatus, undefined);
    assert.ok(!h.context.cancelled, "the run is not cancelled by a refusal");
    assert.equal(h.calls.includes('activate'), false); assert.equal(h.calls.includes('capture'), false);
  }
});

test('B5a both UIA and pixel text require content confirmation; high-risk refusal cannot be confirmed away', async () => {
  for (const tool of ['computer_set_text', 'computer_type_text']) for (const mode of ['deny', 'allow', 'blocked']) {
    const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
    const req = { requestId: 'c'.repeat(48), runId: h.context.sessionId, generation: 0, toolName: tool };
    h.sandbox.activeDesktopToolRequest = { ...req, expiresAtMs: Date.now() + 60000 };
    let confirmations = 0, writes = 0;
    h.context.uiaSnapshotToken = 's';
    h.sandbox.desktopToolSnapshots.peek = () => ({ sourceId: h.context.binding.sourceId, elements: new Map([[1, { controlType: 'Edit', name: 'Test input' }]]) });
    h.sandbox.classifyComputerTarget = () => mode === 'blocked' ? 'blocked' : 'allowed';
    h.sandbox.requiresComputerActionConfirmation = () => false;
    h.sandbox.confirmComputerAction = async (context, text, target) => {
      confirmations++; assert.match(text, /approved text/);
      if (mode === 'allow' && target.restoreTextFocus) {
        context.confirmedTextFocus = true; context.approvedFocusProof = target.focusRestoreProof;
        context.confirmedFocusExpiresAtMs = Date.now() + 5000;
      }
      return mode === 'allow';
    };
    h.sandbox.computerOverlay.prepare = async () => true; h.sandbox.computerOverlay.issued = async () => {};
    h.sandbox.handleDesktopToolAction = async (_args, _kind, _request, options) => { options.onInputIssued(); writes++; return { ok: true }; };
    h.sandbox.mapComputerInputAction = () => ({ point: { screenX: 10, screenY: 30 }, text: 'approved text' });
    h.sandbox.computerNativeTarget = () => ({});
    h.sandbox.readComputerHitMetadata = () => ({ controlType: 'Edit', label: 'Test input' });
    h.sandbox.runWindowsInputScript = async (inputMode, _target, options) => {
      if (inputMode === 'execute') {
        writes++;
        assert.equal(options.action.useConfirmedFocus, true);
        assert.equal(options.action.expectedTargets.length, 1);
      }
      return { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
        isPassword: false, controlTypeBase64: Buffer.from('ControlType.Edit').toString('base64'),
        labelBase64: '', runtimeId: [42, 1], processId: 1 };
    };
    h.sandbox.captureComputerAssistNextObservation = async () => ({ ok: true, observation: 'data:image/jpeg;base64,fresh' });
    // One aim per step: a UIA set_text names the snapshot element, a pixel type_text carries the
    // point. Passing both is now a named conflict, not an inert extra key.
    const aim = tool === 'computer_set_text' ? { ref: 1, text: 'approved text' } : { x: 25, y: 50, text: 'approved text' };
    const result = await h.sandbox.handleComputerToolRequest(aim, req);
    assert.equal(confirmations, mode === 'blocked' ? 0 : 1, `${tool}/${mode}`);
    assert.equal(writes, mode === 'allow' ? 1 : 0, `${tool}/${mode}`);
    assert.equal(result.ok, mode === 'allow', `${tool}/${mode}`);
  }
});

test('B5a GUI clipboard controls cannot bypass hotkey scope; single-window policy stays unchanged', async () => {
  const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context);
  for (const label of ['Copy', 'Paste', 'Cut selection', 'Clipboard', '复制', '粘贴', '剪切']) {
    assert.equal(h.sandbox.computerApplicationTargetRisk(h.context, { label }), 'blocked');
  }
  delete h.context.applicationScopes;
  assert.equal(h.sandbox.computerApplicationTargetRisk(h.context, { label: 'Copy' }), 'allowed');
});

test('B5a native confirmation focus loss is waitable, not authorization for background input or foreign identity', async () => {
  const h = host();
  // 目标核验已搬进 desktop/computer-target-binding.js，改用沙箱这份 deps 视图；它内部读租约走
  // deps.readWindowLease（不再是 readComputerWindowLease），桩必须打在这个名字上。
  h.sandbox.sameDisplayFingerprint = () => true; h.sandbox.getComputerDisplaySnapshot = () => []; h.sandbox.screenCaptureEpoch = 0;
  h.sandbox.readWindowLease = async () => { const row = { ...h.rows[0], foreground: false };
    return { ok: true, root: row, target: row, ownerChain: [], labels: [] }; };
  h.sandbox.inspectComputerTargetBinding = createComputerTargetBindingModule(h.sandbox).inspectComputerTargetBinding;
  assert.equal((await h.sandbox.inspectComputerTargetBinding(h.context.binding)).status, 'target_not_foreground');
  h.sandbox.readWindowAppIdentity = async () => ({ ...h.identities[0], processStarted: '134000000000000000' });
  assert.equal((await h.sandbox.inspectComputerTargetBinding(h.context.binding)).status, 'target_changed');
});

test('B5b1 actual main transfer confirms both apps/content and issues one UIA setValue, never clipboard or pixel fallback', async () => {
  const h = host(); assert.equal(await h.sandbox.initializeComputerTaskApplications(h.context), true);
  await h.propose(h.refs[1]);
  h.context.uiaSnapshotToken = 'f'.repeat(48);
  h.sandbox.desktopToolSnapshots.peek = () => ({ sourceId: h.context.binding.sourceId, elements: new Map([[1, { name: 'Note', controlType: 'ControlType.Edit' }]]) });
  h.sandbox.readComputerWindowLease = async binding => h.sandbox.readWindowLease(binding.handle);
  let confirmations = 0, writes = 0;
  h.sandbox.confirmComputerAction = async (_context, action, metadata, transfer) => {
    confirmations++; assert.equal(action, '输入文本：source transcription'); assert.equal(metadata.label, 'Note');
    assert.equal(transfer.source.app.name, 'Fixture 1'); assert.equal(transfer.destination.app.name, 'Fixture 2');
    assert.equal(transfer.receipt.binding.sourceId, 'window:1:0'); return true;
  };
  h.sandbox.computerOverlay.prepare = async () => true; h.sandbox.computerOverlay.issued = async () => {};
  h.sandbox.handleDesktopToolAction = async (args, kind, _id, options) => { assert.equal(kind, 'setValue'); assert.equal(args.text, 'source transcription');
    assert.equal(options.mayExecute(), true); options.onInputIssued(); writes++; return { ok: true }; };
  h.sandbox.captureComputerAssistNextObservation = async () => ({ ok: true, observation: 'data:image/jpeg;base64,fresh' });
  const req = { runId: h.context.sessionId, requestId: 'c'.repeat(48), generation: 1, toolName: 'computer_transfer_text' };
  h.sandbox.activeDesktopToolRequest = { ...req, expiresAtMs: Date.now() + 60000 };
  assert.equal((await h.sandbox.handleComputerToolRequest({ source_app_ref: h.refs[0], ref: 1, text: 'source transcription' }, req)).ok, true);
  assert.equal(confirmations, 1); assert.equal(writes, 1); assert.equal(h.context.session.get().steps, 2);
});

test('B5b1 source/ref/text mutations, refusal and pause during confirmation prevent UIA or any fallback', async () => {
  for (const mode of ['source-changed', 'field-changed', 'text-changed', 'deny', 'pause', 'unknown-source', 'password-target', 'v1']) {
    const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context); await h.propose(h.refs[1]);
    h.context.uiaSnapshotToken = 'f'.repeat(48);
    const args = { source_app_ref: mode === 'unknown-source' ? '9'.repeat(48) : h.refs[0], ref: 1, text: 'transcription' };
    h.sandbox.desktopToolSnapshots.peek = () => ({ sourceId: h.context.binding.sourceId, elements: new Map([[1, { name: 'Note', isPassword: mode === 'password-target' }]]) });
    h.sandbox.classifyComputerTarget = metadata => metadata.isPassword ? 'blocked' : 'allow';
    h.sandbox.readComputerWindowLease = async binding => h.sandbox.readWindowLease(binding.handle);
    let writes = 0;
    h.sandbox.confirmComputerAction = async () => {
      if (mode === 'source-changed') h.rows[0].title += ' changed';
      if (mode === 'field-changed') args.ref = 2;
      if (mode === 'text-changed') args.text += ' changed';
      if (mode === 'pause') await h.sandbox.pauseComputerAssist();
      return mode !== 'deny';
    };
    h.sandbox.computerOverlay.prepare = async () => true;
    h.sandbox.handleDesktopToolAction = async () => { writes++; return { ok: true }; };
    if (mode === 'v1') { delete h.context.textFlow; delete h.context.applicationScopes; delete h.context.authorization; }
    const req = { runId: h.context.sessionId, requestId: 'c'.repeat(48), generation: 1, toolName: 'computer_transfer_text' };
    h.sandbox.activeDesktopToolRequest = { ...req, expiresAtMs: Date.now() + 60000 };
    assert.equal((await h.sandbox.handleComputerToolRequest(args, req)).ok, false, mode); assert.equal(writes, 0, mode);
  }
});

test('B5b1 native consent text explicitly calls out uncertain model transcription, both windows and one-step boundary', async () => {
  const h = host(); await h.sandbox.initializeComputerTaskApplications(h.context); await h.propose(h.refs[1]);
  const req = { runId: h.context.sessionId, requestId: 'c'.repeat(48), generation: 1, toolName: 'computer_transfer_text' };
  h.context.activeRequestId = req.requestId; h.context.activeGeneration = 1;
  h.sandbox.activeDesktopToolRequest = { ...req, expiresAtMs: Date.now() + 60000 };
  let details;
  h.sandbox.dialog = { showMessageBox: async options => { details = options; return { response: 1 }; } };
  const transfer = { receipt: h.context.textFlow.source(h.refs[0], h.refs[1]),
    source: h.context.applicationScopes.get(h.refs[0]), destination: h.context.applicationScopes.get(h.refs[1]) };
  assert.equal(await h.sandbox.confirmComputerAction(h.context, '输入文本：verbatim preview', { label: 'Note' }, transfer), true);
  assert.match(details.detail, /Fixture 1/); assert.match(details.detail, /Fixture 2/);
  assert.match(details.detail, /verbatim preview/); assert.match(details.detail, /无法保证转写正确/);
  assert.equal(details.defaultId, 0); assert.equal(details.cancelId, 0);
});
