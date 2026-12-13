'use strict';
const { sliceBetween } = require('../scripts/test-slice.cjs');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { createComputerAssistSession } = require('./computer-assist-session');
const { createComputerClarifications, normalizeClarification, isTaskStopChoice } = require('./computer-clarification');
const { createComputerActionReviews, actionReviewKey } = require('./computer-action-review');
const { classifyCommit, collectSubmitEvidence, submitEvidenceBinding, submitEvidenceSummary } = require('./computer-submit-evidence');
const { selectSubmitAdapter, adapterCapability } = require('./computer-submit-adapters');
const { buildGeometryDiagnostics, describeGeometryDiagnostics } = require('./computer-geometry-diagnostics');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const { validInputMarker, createComputerInputSourceGate } = require('./computer-input-source');
const { ACTION_LABELS, createComputerAssistProgress, computerProgressSession, waitForComputerState } = require('./computer-assist-progress');
const { createComputerWindowLease, frameKey } = require('./computer-window-lease');
const { computerTargetRiskReason: policyRiskReason, classifyComputerTarget: policyVerdict,
  isUnlabelledEditTarget: policyIsUnlabelledEdit, requiresComputerActionConfirmation: policyRequiresConfirmation } = require('./computer-assist-policy');
const { createComputerTargetBinding, describeComputerTargetDrift, sameRect, sameWindowTitle } = require('./computer-window-target');
const { isWindowControlPoint, pointerIssuedDiagnostic, observationFailureDiagnostic } = require('./computer-pointer-safety');
const { formatComputerDiagnostic } = require('./computer-diagnostics');
const { computerRectText } = require('./computer-format');
const { createComputerWindowCapture } = require('./computer-window-capture');
const { createComputerConfirmAction } = require('./computer-confirm-action');
const { createComputerResume } = require('./computer-resume');
const { createComputerStart } = require('./computer-start');
const { createComputerToolRequest } = require('./computer-tool-request');
const { createComputerToolRouter } = require('./computer-tool-router');
const { createComputerTargetBinding: createComputerTargetBindingModule } = require('./computer-target-binding');
const { createComputerAssistControl } = require('./computer-assist-control');
const { createComputerLeaseRebuild } = require('./computer-lease-rebuild');
const { createComputerInputJudgements } = require('./computer-input-judgements');
const { createComputerSessionResources } = require('./computer-session-resources');
const { createComputerAssistObserve } = require('./computer-assist-observe');
const { createComputerInputSupport } = require('./computer-input-support');

// 目标绑定族（读窗口租约 / 两条重锚日志 / 目标核验 / 窗口改绑）已整段搬进 desktop/computer-target-binding.js，
// 切片不再包含它们。这些测试用同一个 deps 视图按需装回沙箱：只装用到的名字，免得盖掉沙箱里已有的桩。
function installTargetBinding(sandbox, names) {
  const built = createComputerTargetBindingModule(sandbox);
  for (const name of names) sandbox[name] = built[name];
  return sandbox;
}
const fieldScopes = require('./computer-field-scopes');
const computerAudit = require('./computer-audit');
const computerOcr = require('./computer-ocr');
const { findBlockedWindowSource } = require('./screen-privacy-guard');
const path = require('node:path');
const leaseIdentity = { processId: 1, processStarted: '123456789012345', imagePath: 'C:\\fixtures\\fixture.exe', imageSha256: 'f'.repeat(64) };
function leaseRow() { return { handle: '1', processId: 1, title: '无害标靶', className: 'FixtureClass', runtimeId: [42, 1], dpi: 96,
  visible: true, foreground: true, enabled: true, windowRect: { x: 0, y: 0, width: 400, height: 400 }, clientRect: { x: 0, y: 20, width: 400, height: 380 } }; }
function leaseSnapshot(row = leaseRow()) { return { ok: true, root: row, target: row, ownerChain: [], labels: [], password: false, truncated: false }; }

// Exercise the actual main-process orchestration with no Windows input or live model.
const source = fs.readFileSync(require.resolve('./main'), 'utf8');
const functions = sliceBetween(source, 'function publishComputerTaskPreview', 'function registerIpc');
const appsSource = fs.readFileSync(require.resolve('./computer-task-apps'), 'utf8').replace(/^module\.exports = .*;\r?$/mu, '');
// 观测回收族（复拍取帧 / 输入后复拍自愈）也搬出切片了（desktop/computer-observation-recovery.js），
// 工具路由与观测工具都经 deps 调用它们，所以模块源码同样要切进这个 vm。
const observationSource = fs.readFileSync(require.resolve('./computer-observation-recovery'), 'utf8').replace(/^module\.exports = .*;\r?$/mu, '');
// 瞬时前台失败白名单只有一份真源（desktop/main.js 的模块级常量）；测试从源码里取出来注入沙箱，
// 免得两边各写一份常量、以后加状态时只改了一处。
const transientForegroundReasons = new Set(((source.match(/const LEASE_TRANSIENT_FOREGROUND_REASONS = new Set\(\[[\s\S]*?\]\);/u) || [''])[0]
  .match(/'[a-z_]+'/gu) || []).map((token) => token.slice(1, -1)));
// 核验期间的宽限同样是 main.js 的模块级常量：预算和原因集合都从源码取，测试不另写一份。
const verifyForegroundReasons = new Set(((source.match(/const LEASE_VERIFY_FOREGROUND_REASONS = new Set\(\[[\s\S]*?\]\);/u) || [''])[0]
  .match(/'[a-z_]+'/gu) || []).map((token) => token.slice(1, -1)));
const verifyForegroundBudgetMs = Number((source.match(/const LEASE_VERIFY_FOREGROUND_BUDGET_MS = (\d+);/u) || [])[1]);
// 「继续」自己置前时的重试次数/间隔同样是 main.js 的模块级真源：函数搬走后沙箱要显式给到 deps 视图，
// 否则 deps.COMPUTER_RESUME_FOCUS_ATTEMPTS 是 undefined，置前循环一次都不会跑。
const resumeFocusAttempts = Number((source.match(/const COMPUTER_RESUME_FOCUS_ATTEMPTS = (\d+);/u) || [])[1]);
const resumeFocusIntervalMs = Number((source.match(/const COMPUTER_RESUME_FOCUS_INTERVAL_MS = (\d+);/u) || [])[1]);
// 启动置前的重试次数/间隔同样是 main.js 的模块级常量。函数搬进 desktop/computer-start.js 之后
// vm 切片不再是它的词法作用域，deps.COMPUTER_STARTUP_FOCUS_ATTEMPTS 会是 undefined：三次快速置前
// 一次都不跑，启动直接滑进 settle 等待，四条置前用例会全部超时。
const startupFocusAttempts = Number((source.match(/const COMPUTER_STARTUP_FOCUS_ATTEMPTS = (\d+);/u) || [])[1]);
const startupFocusRetryMs = Number((source.match(/const COMPUTER_STARTUP_FOCUS_RETRY_MS = (\d+);/u) || [])[1]);
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
// Human native decision is deliberately held, independently of renderer ACK.
function holdNativeDecision(h, beforeAnswer = () => {}) {
  const decision = deferred(); let options;
  h.sandbox.dialog = { showMessageBox: value => { options = value; return decision.promise; } };
  return { options: () => options, answer(response = 0) { beforeAnswer(); decision.resolve({ response }); } };
}
function host() {
  const sessionId = 'a'.repeat(48); const requestId = 'c'.repeat(48);
  const geometryCalls = [];
  const geometryProbe = value => { geometryCalls.push(value); return buildGeometryDiagnostics(value); };
  const request = { runId: sessionId, requestId, generation: 0, toolName: 'computer_click' };
  const context = {
    sessionId, session: createComputerAssistSession({ sessionId, targetWindowId: 'window:1:0', maxSteps: 8,
      maxDurationSeconds: 60, observationToken: 'b'.repeat(48) }),
    binding: { sourceId: 'window:1:0', title: '无害标靶', processId: 1, clientRect: {} },
    mapping: {}, observation: { dataUrl: 'data:image/jpeg;base64,initial' }, observationToken: 'b'.repeat(48),
    activeGeneration: 0, cancelled: false, inputInFlight: false, pausePromise: null, pauseAcknowledged: false,
    inputMarker: 123456,
    abortController: new AbortController(),
  };
  const calls = [];
  const sandbox = {
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    ...fieldScopes,
    ...computerAudit,
    // The picture fallback is stubbed by default so every other named-target test keeps the
    // miss path it was written against; the tests that exercise it replace this stub.
    computerOcr: { ...computerOcr, findTextPoint: async () => { calls.push('ocr'); return null; } },
    showComputerNativeConfirmation: ({ showMessageBox }, options) => showMessageBox(null, options),
    preferences: { nativeWriteApps: [...require('./native-write-apps').DEFAULT_NATIVE_WRITE_APPS] },
    matchesNativeWriteApp: require('./native-write-apps').matchesNativeWriteApp,
    computerOwnedDraftHost: { isBusy: () => false, cancel: () => false },
    computerClarifications: createComputerClarifications(), normalizeClarification, isTaskStopChoice,
    // Existing native/input regression fixtures simulate a user ACK; C3b1 tests
    // below replace this with the actual unacknowledged main-owned ledger.
    computerActionReviews: { preview: async () => ({}), isCurrent: () => true, consume: () => true, cancel() {} }, actionReviewKey,
    // C3b2 submit evidence: real modules, empty reads map (no reader ships yet).
    classifyCommit, collectSubmitEvidence, submitEvidenceBinding, submitEvidenceSummary,
    selectSubmitAdapter, adapterCapability, submitEvidenceReads: Object.freeze({}), pendingSubmitEvidence: null,
    // C4 geometry diagnosis: wrapped so a test can assert it ran and saw the real inputs.
    buildGeometryDiagnostics: geometryProbe, describeGeometryDiagnostics,
    computerTaskTelemetry: createComputerTaskTelemetry(),
    activeComputerAssist: context, activeComputerWebTask: null, activeDesktopToolRequest: { ...request, expiresAtMs: Date.now() + 60000 },
    mainWindow: null, tray: null, computerNativeDialogDepth: 0, quitting: false, systemScreenLocked: false,
    FIRST_FRAME_WAIT_MS: 20000, LEASE_AUTO_RELOCK_WAIT_MS: 15000,
    LEASE_FOREGROUND_RETRY_MS: 400, LEASE_FOREGROUND_RETRY_BUDGET_MS: 15000,
    LEASE_TRANSIENT_FOREGROUND_REASONS: transientForegroundReasons,
    LEASE_VERIFY_FOREGROUND_BUDGET_MS: verifyForegroundBudgetMs, LEASE_VERIFY_FOREGROUND_REASONS: verifyForegroundReasons,
    COMPUTER_RESUME_FOCUS_ATTEMPTS: resumeFocusAttempts, COMPUTER_RESUME_FOCUS_INTERVAL_MS: resumeFocusIntervalMs,
    computerAssistProgress: createComputerAssistProgress(), crypto, ACTION_LABELS, computerProgressSession, waitForComputerState,
    validInputMarker, createComputerInputSourceGate,
    computerTaskPreview: { issue() {}, clear() {} },
    computerOverlay: { async start() { return true; }, async prepare() { return true; }, async issued(kind, mapped) { this.action(kind, mapped, 'issued'); }, windows: () => [{}], phase() {}, action() {}, dispose() {} },
    desktopToolSnapshots: { clear() {} }, desktopToolTargets: { clear() {} },
    clearActiveComputerTargetCapture() {}, clearComputerSelectableWindows() {}, cancelActiveDesktopToolRequest() {}, log() {},
    inspectComputerTargetBinding: async () => ({ ok: true }),
    runWindowsAppHost: async () => ({ ok: false, status: 'denied' }),
    captureComputerWindowObservation: async () => ({ ok: true, binding: context.binding, mapping: {},
      observation: { dataUrl: 'data:image/jpeg;base64,new' } }),
    computerNativeTarget: () => ({}),
    mapComputerInputAction: () => ({ point: { screenX: 10, screenY: 10 } }),
    classifyComputerTarget: () => 'allowed', requiresComputerActionConfirmation: () => false,
    // computerTargetRiskReason lives in the policy module, not in the main.js slice, so the
    // sandbox must receive it explicitly. The default matches the classifyComputerTarget
    // stub above ('allowed' -> no tier is ever read); the danger-coordinate tests override
    // both together so the tier and the risk verdict stay consistent.
    computerTargetRiskReason: () => '',
    isUnlabelledEditTarget: () => false,
    isWindowControlPoint, pointerIssuedDiagnostic, observationFailureDiagnostic,
    formatComputerDiagnostic,
    runWindowsInputScript: async (mode) => { if (mode === 'execute') calls.push(mode); return { ok: true }; },
    requestApi: async () => ({ ok: true }), backendReady: true, appToken: 'test',
    setTimeout, clearTimeout, Buffer, AbortController, createComputerAssistSession, createComputerResourceLifecycle,
    computerStartupFocusInProgress: false,
    // The settle waiter and its two budgets are module-level in main.js, before the extracted
    // slice, so the sandbox supplies them here. The budgets are shortened to keep the
    // bounded-wait tests quick; tests that need a long interval override these again.
    COMPUTER_STARTUP_SETTLE_BUDGET_MS: 120, COMPUTER_STARTUP_SETTLE_INTERVAL_MS: 20,
    COMPUTER_STARTUP_FOCUS_ATTEMPTS: startupFocusAttempts, COMPUTER_STARTUP_FOCUS_RETRY_MS: startupFocusRetryMs,
    activeComputerStartupWait: null,
  };
  vm.createContext(sandbox); vm.runInContext(functions, sandbox);
  // 切片里的 const/let 只活在 vm 的全局词法环境里，不会成为沙箱对象的属性。工具请求函数搬出切片后
  // 读的是 deps.NAME，必须把这几个名字从上下文里取出来放进 deps 视图，否则它们一律是 undefined。
  for (const name of ['FRESH_INSPECTION_REFUSAL_LIMIT', 'NAMED_REPROVE_LIMIT', 'NAMED_SCROLL_PLAN',
    'NAMED_SEARCH_SETTLE_MS', 'VALUE_WRITE_CONSENT_MS', 'ZERO_INPUT_REFUSALS',
    // 电脑工具路由搬出切片后要经 deps 读这两个切片内 const，否则回滚集合与续跑等待都是 undefined。
    'ZERO_INPUT_ROLLBACK_TOOLS', 'RESUME_PENDING_WAIT_MS',
    // 输入是否已发出的判据搬进 desktop/computer-assist-observe.js 后也经 deps 读这个切片内 Set，
    // 不装进沙箱就是 undefined，deps.STEP_ROLLBACK_ISSUED_STATUSES.has 直接抛 TypeError。
    'STEP_ROLLBACK_ISSUED_STATUSES']) {
    sandbox[name] = vm.runInContext(name, sandbox);
  }
  // 确认门控已搬进 desktop/computer-confirm-action.js，沙箱用同一个 deps 视图把它装回来。
  sandbox.confirmComputerAction = createComputerConfirmAction(sandbox).confirmComputerAction;
  // 「继续」的两个续跑函数也搬出去了（desktop/computer-resume.js），用同一个 deps 视图把它装回沙箱。
  const computerResume = createComputerResume(sandbox);
  sandbox.resumeLeaseComputerAssistRaw = computerResume.resumeLeaseComputerAssistRaw;
  sandbox.resumeComputerAssist = computerResume.resumeComputerAssist;
  // 启动编排也搬出去了（desktop/computer-start.js），同样用这个 deps 视图装回沙箱。
  sandbox.startComputerAssist = createComputerStart(sandbox).startComputerAssist;
  // 电脑工具请求也搬出去了（desktop/computer-tool-request.js），同样用这个 deps 视图装回沙箱；
  // 切片里的 handleComputerToolRequest 还要调它，不装回来就是 undefined。
  sandbox.executeComputerToolRequest = createComputerToolRequest(sandbox).executeComputerToolRequest;
  // 电脑工具路由整段（handleComputerToolRequest 等 11 个函数）已搬进 desktop/computer-tool-router.js，
  // 切片不再包含它们；用同一个 deps 视图把整组名字装回沙箱，测试照旧从 h.sandbox 调用同一批函数。
  Object.assign(sandbox, createComputerToolRouter(sandbox));
  Object.assign(sandbox, createComputerToolRouter(sandbox));
  // 电脑协助的任务生命周期控制（pauseComputerAssist / cancelComputerAssist）也搬走了
  // （desktop/computer-assist-control.js），同样用这个 deps 视图把这两个名字装回沙箱。
  Object.assign(sandbox, createComputerAssistControl(sandbox));
  // 改绑函数也搬走了（desktop/computer-target-binding.js），只装这一个：host 沙箱里的
  // inspectComputerTargetBinding 是自定义桩，整组覆盖会把它换掉。REBIND_* 五个 const 还留在切片里，
  // 先取进沙箱，否则 deps.REBIND_ROUNDS 是 undefined，重试轮一次都不跑。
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
  // 电脑任务启动 / 应用族五段（含 startAuthorizedComputerTask / initializeComputerTaskApplications /
  // switchComputerApplication）已整段搬进 desktop/computer-task-apps.js，用同一个 deps 视图装回沙箱；
  // 模块源码也切进这个 vm，函数仍然活在与以前相同的 realm 里。
  vm.runInContext(appsSource, sandbox);
  Object.assign(sandbox, sandbox.createComputerTaskApps(sandbox));
  // 观测回收族已搬走，切片里没有它们的声明；工具路由和观测工具都经 deps 取这两个名字，
  // 所以要把模块源码切进同一个 vm、用同一个 deps 视图装回沙箱。
  // 模块读的两个自愈常量还留在切片里（只活在 vm 的全局词法环境），先取进沙箱，否则重拍轮一次都不跑。
  for (const name of ['COMPUTER_POST_INPUT_RECOVERY_WAIT_MS', 'COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS']) sandbox[name] = vm.runInContext(name, sandbox);
  vm.runInContext(observationSource, sandbox);
  const observation = sandbox.createComputerObservation(sandbox);
  sandbox.captureComputerAssistNextObservation = observation.captureComputerAssistNextObservation;
  sandbox.recoverComputerPostInputObservation = observation.recoverComputerPostInputObservation;
  return { sandbox, context, request, calls, geometryCalls };
}

async function waitFor(predicate, timeoutMs = 2000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 4));
  }
  throw Error('fixture condition did not arrive in time');
}

async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('fixture did not settle in 3 seconds')), 3000);
  })]); } finally { clearTimeout(timer); }
}


test('C27 a zero-input focus failure rolls the step back instead of ending the run', async () => {
  const h = host();
  const first = h.sandbox.rollbackComputerStep(h.context, 'focus_restore_failed', '确认后的输入框缺少有效焦点回执。');
  assert.equal(first.ok, false);
  assert.equal(first.status, 'retry_after_rollback');
  assert.equal(first.stepConsumed, false);
  assert.match(first.error, /这次没有发出任何输入/);
  assert.match(first.error, /第 1 次退回/);
  assert.equal(h.context.stepRollbacks, 1);
  assert.equal(h.context.requiresFreshInputInspection, true);
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.terminalStatus, undefined);
  const second = h.sandbox.rollbackComputerStep(h.context, 'focus_unknown', '焦点判断不了。');
  assert.equal(second.status, 'retry_after_rollback');
  assert.equal(h.context.stepRollbacks, 2);
  // Third zero-input failure is the last straw: the caller stops the run for real.
  assert.equal(h.sandbox.rollbackComputerStep(h.context, 'confirmation_target_unknown', '绑定不了。'), null);
  assert.equal(h.context.stepRollbacks, 2);
});

test('C27b only zero-input statuses roll back, and never on a finished session', async () => {
  const h = host();
  assert.equal(h.sandbox.rollbackComputerStep(h.context, 'input_sent', '已经发出去了。'), null);
  assert.equal(h.sandbox.rollbackComputerStep(h.context, 'uncertain', '结果没法确认。'), null);
  assert.equal(h.context.stepRollbacks, undefined);
  h.context.terminalStatus = 'blocked';
  assert.equal(h.sandbox.rollbackComputerStep(h.context, 'focus_restore_failed', '确认后恢复失败。'), null);
  assert.equal(h.context.stepRollbacks, undefined);
  h.context.terminalStatus = undefined; h.context.cancelled = true;
  assert.equal(h.sandbox.rollbackComputerStep(h.context, 'focus_restore_failed', '确认后恢复失败。'), null);
});test('C27c an ineligible UIA control hands the step back instead of ending the task', async () => {
  const h = host();
  h.context.uiaSnapshotToken = 'd'.repeat(48);
  h.sandbox.desktopToolSnapshots.peek = () => ({ sourceId: h.context.binding.sourceId,
    elements: new Map([[1, { controlType: 'ControlType.ListItem', name: '文件传输助手', isPassword: false }]]) });
  h.sandbox.handleDesktopToolAction = async () => ({ ok: false, status: 'denied',
    error: '调用拒绝：只有带安全标签的按钮才能被调用，列表行和输入框都不行，没有触发。' });
  const first = await h.sandbox.handleComputerToolRequest({ ref: 1 }, { ...h.request, toolName: 'computer_invoke_element' });
  assert.equal(first.ok, false);
  assert.equal(first.status, 'retry_after_rollback');
  assert.equal(first.stepConsumed, false);
  assert.match(first.error, /调用拒绝/);
  assert.match(first.error, /这次没有发出任何输入/);
  assert.equal(h.context.stepRollbacks, 1);
  assert.equal(h.context.requiresFreshInputInspection, true);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.calls.length, 0);
});

test('C27d a UIA refusal that may have written text still stops the task', async () => {
  const h = host();
  h.context.uiaSnapshotToken = 'd'.repeat(48);
  h.sandbox.desktopToolSnapshots.peek = () => ({ sourceId: h.context.binding.sourceId,
    elements: new Map([[1, { controlType: 'ControlType.Edit', name: '搜索', isPassword: false }]]) });
  h.sandbox.handleDesktopToolAction = async () => ({ ok: false, status: 'uncertain', uncertain: true,
    error: '写入结果无法确认，文本可能已进入目标字段。' });
  const res = await h.sandbox.handleComputerToolRequest({ ref: 1, text: '测试' }, { ...h.request, toolName: 'computer_set_text' });
  assert.equal(res.ok, false);
  assert.equal(res.uncertain, true);
  assert.equal(h.context.terminalStatus, 'uncertain');
  assert.equal(h.context.stepRollbacks, undefined);
});
test('C3a actual main asks finite choices with no input; answer forces fresh token/UIA invalidation under original budget', async () => {
  const h = host(); h.request.toolName = 'computer_ask_user';
  const before = h.context.session.get(), old = h.context.observation;
  const pending = h.sandbox.handleComputerToolRequest({ question: '要整理哪部分？', choices: ['标题', '正文'] }, h.request);
  await new Promise(resolve => setImmediate(resolve)); const question = h.sandbox.computerClarifications.state();
  assert.ok(question); assert.equal(h.context.questionWait, true); assert.equal(old.dataUrl, '');
  assert.equal(h.context.observationToken, ''); assert.equal(h.context.uiaSnapshotToken, ''); assert.equal(h.context.mapping, null);
  assert.equal(h.context.session.get().steps, 1); assert.equal(h.calls.length, 0);
  assert.equal((await h.sandbox.handleComputerToolRequest({}, h.request)).status, 'busy');
  assert.equal(h.sandbox.computerClarifications.answer({ sessionId: question.sessionId, questionRef: question.ref, choiceRef: question.choices[1].ref }).ok, true);
  const result = await bounded(pending); assert.equal(result.ok, true); assert.equal(result.selected, '正文');
  assert.equal(result.observation, 'data:image/jpeg;base64,new'); assert.notEqual(h.context.observationToken, before.observationToken);
  assert.equal(h.context.session.get().expiresAtMs, before.expiresAtMs); assert.equal(h.context.session.get().steps, 1);
  assert.equal(h.context.questionWait, false); assert.equal(h.calls.length, 0); assert.equal(h.sandbox.computerClarifications.state(), null);
});

test('C3a main refuses secret question before display and cannot turn answer into native confirmation or input', async () => {
  const h = host(); h.request.toolName = 'computer_ask_user';
  const result = await h.sandbox.handleComputerToolRequest({ question: '请提供密码', choices: ['一', '二'] }, h.request);
  assert.equal(result.ok, false); assert.equal(h.sandbox.computerClarifications.state(), null);
  assert.equal(h.context.session.get().steps, 0); assert.equal(h.calls.length, 0);
});

test('C3a pause, stop, lock, wrong generation and target change while answering never continue or capture stale image', async () => {
  for (const mode of ['pause', 'stop', 'lock', 'generation', 'target']) {
    const h = host(); h.request.toolName = 'computer_ask_user'; let captures = 0;
    const capture = h.sandbox.captureComputerWindowObservation;
    h.sandbox.captureComputerWindowObservation = async (...args) => { captures++; return capture(...args); };
    const pending = h.sandbox.handleComputerToolRequest({ question: '选哪部分？', choices: ['标题', '正文'] }, h.request);
    await new Promise(resolve => setImmediate(resolve)); const question = h.sandbox.computerClarifications.state(); assert.ok(question);
    if (mode === 'pause') h.context.toolAbortController.abort();
    if (mode === 'stop') { h.context.cancelled = true; h.context.abortController.abort(); }
    if (mode === 'lock') h.sandbox.systemScreenLocked = true;
    if (mode === 'generation') h.context.session.pause('fixture');
    if (mode === 'target') h.sandbox.inspectComputerTargetBinding = async () => ({ ok: false, status: 'target_geometry_changed' });
    h.sandbox.computerClarifications.answer({ sessionId: question.sessionId, questionRef: question.ref, choiceRef: question.choices[0].ref });
    assert.equal((await bounded(pending)).ok, false, mode); assert.equal(captures, 0, mode); assert.equal(h.calls.length, 0, mode);
    assert.equal(h.sandbox.computerClarifications.state(), null); assert.equal(h.context.questionWait, false);
  }
});

test('C3a answer restores only the bound foreground and rechecks scope after capture without changing apps', async () => {
  for (const changedAfterCapture of [false, true]) {
    const h = host(); h.request.toolName = 'computer_ask_user'; let reads = 0, captures = 0, valid = true;
    h.context.authorization = {}; h.sandbox.computerV2Entry = { isGrantCurrent: () => valid, verifyGrant: async () => valid, cancel: () => false };
    h.sandbox.inspectComputerTargetBinding = async () => (++reads === 2
      ? { ok: false, status: 'target_not_foreground' } : { ok: true });
    const frame = { dataUrl: 'data:image/jpeg;base64,after-return' };
    h.sandbox.captureComputerWindowObservation = async () => {
      captures++; if (changedAfterCapture) valid = false;
      return { ok: true, binding: h.context.binding, mapping: {}, observation: frame };
    };
    h.sandbox.computerAppHost = () => { throw Error('no automatic activation permission'); };
    const deadline = h.context.session.get().expiresAtMs;
    const pending = h.sandbox.handleComputerToolRequest({ question: '填写在哪？', choices: ['标题', '正文'] }, h.request);
    await new Promise(resolve => setImmediate(resolve)); const q = h.sandbox.computerClarifications.state();
    h.sandbox.computerClarifications.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref });
    const result = await bounded(pending);
    assert.equal(result.ok, !changedAfterCapture); assert.equal(captures, 1); assert.equal(h.calls.length, 0);
    assert.equal(h.context.session.get().expiresAtMs, deadline); assert.equal(h.context.session.get().steps, 1);
    if (changedAfterCapture) assert.equal(frame.dataUrl, '');
  }
});
test('answer automatically focuses exactly the approved binding then obtains a new frame, without input or deadline extension', async () => {
  const h = host(); let restored = false, captures = 0; const modes = [];
  h.context.binding.windowRect = { x: 10, y: 20, width: 700, height: 500 };
  h.context.binding.clientRect = { x: 12, y: 40, width: 696, height: 476 }; h.context.binding.dpi = 144;
  h.sandbox.inspectComputerTargetBinding = async () => !h.context.questionWait || restored ? { ok: true } : { ok: false, status: 'target_not_foreground' };
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    modes.push(mode); assert.equal(mode, 'focus');
    assert.deepEqual(JSON.parse(JSON.stringify(options.action)), { expectedWindowRect: h.context.binding.windowRect,
      expectedClientRect: h.context.binding.clientRect, expectedDpi: 144 }); restored = true; return { ok: true };
  };
  h.sandbox.captureComputerWindowObservation = async () => { assert(restored); captures++;
    return { ok: true, binding: h.context.binding, mapping: {}, observation: { dataUrl: 'data:image/jpeg;base64,fresh' } }; };
  const deadline = h.context.session.get().expiresAtMs;
  const pending = h.sandbox.handleComputerToolRequest({ question: '查看哪部分？', choices: ['标题', '正文'] },
    { ...h.request, toolName: 'computer_ask_user' });
  await new Promise(r => setImmediate(r)); const q = h.sandbox.computerClarifications.state(); assert(q);
  h.sandbox.computerClarifications.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref });
  assert.equal((await bounded(pending)).ok, true); assert.deepEqual(modes, ['focus']);
  assert.equal(captures, 1); assert.equal(h.calls.length, 0);
  assert.equal(h.context.session.get().expiresAtMs, deadline); assert.equal(h.context.questionWait, false);
});
test('cancellation during question focus cannot publish a fresh frame or continue an input', async () => {
  const h = host(), focused = deferred(); let captures = 0, focusCalls = 0;
  h.sandbox.inspectComputerTargetBinding = async () => h.context.questionWait ? { ok: false, status: 'target_not_foreground' } : { ok: true };
  h.sandbox.runWindowsInputScript = () => { focusCalls++; return focused.promise; };
  h.sandbox.captureComputerWindowObservation = async () => { captures++; throw Error('must not capture'); };
  const pending = h.sandbox.handleComputerToolRequest({ question: '选哪部分？', choices: ['标题', '正文'] },
    { ...h.request, toolName: 'computer_ask_user' });
  await new Promise(r => setImmediate(r)); const q = h.sandbox.computerClarifications.state();
  h.sandbox.computerClarifications.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref });
  await new Promise(r => setImmediate(r)); assert.equal(focusCalls, 1);
  h.context.cancelled = true; h.context.abortController.abort(); focused.resolve({ ok: true });
  assert.equal((await bounded(pending)).ok, false); assert.equal(captures, 0); assert.equal(h.calls.length, 0);
});
test('focus diagnostics retain only finite native reasons, not titles or arbitrary errors', () => {
  const h = host(); assert.equal(h.sandbox.computerFocusFailureReason({ status: 'rejected', error: 'target_geometry_changed' }), 'target_geometry_changed');
  assert.equal(h.sandbox.computerFocusFailureReason({ status: 'rejected', error: 'SECRET title' }), 'rejected');
  assert.equal(h.sandbox.computerFocusFailureReason({ status: 'SECRET', error: 'SECRET' }), 'focus_unknown');
});

test('B6l physical input foundation freezes generation/tokens synchronously before pause RPC and blocks next action', async () => {
  const h = host(), pending = deferred(); let pauses = 0;
  h.sandbox.requestApi = (_route, options) => {
    if (JSON.parse(options.body).operation === 'pause') { pauses++; return pending.promise; } return { ok: true };
  };
  const expiry = h.context.session.get().expiresAtMs;
  assert.equal(h.sandbox.observeComputerInputSource(h.context, 0, { kind: 'mouse', flags: 0, extraInfo: 0 }), true);
  assert.equal(h.context.session.get().status, 'paused'); assert.equal(h.context.session.get().generation, 1);
  assert.equal(h.context.observationToken, ''); assert.equal(h.context.session.get().observationToken, '');
  assert.equal(h.context.session.get().expiresAtMs, expiry); assert.equal(pauses, 0);
  assert.equal((await h.sandbox.handleComputerToolRequest({ x: 1, y: 1 }, h.request)).status, 'paused');
  assert.equal(h.calls.length, 0);
  await Promise.resolve(); assert.equal(pauses, 1); pending.resolve({ ok: true }); await h.context.pausePromise;
});

test('B6l matching tagged input is only ignored during an in-flight helper; unknown/foreign input freezes it', async () => {
  for (const packet of [{ kind: 'keyboard', flags: 0x10, extraInfo: 42 }, { kind: 'mouse', flags: 2, extraInfo: 123456 }, null]) {
    const h = host(); h.context.inputInFlight = true;
    assert.equal(h.sandbox.observeComputerInputSource(h.context, 0, { kind: 'keyboard', flags: 0x10, extraInfo: 123456 }), false);
    assert.equal(h.context.session.get().status, 'active');
    assert.equal(h.sandbox.observeComputerInputSource(h.context, 0, packet), true);
    assert.equal(h.context.session.get().status, 'pause_requested');
    assert.equal((await h.sandbox.handleComputerToolRequest({}, h.request)).status, 'busy');
    assert.equal(h.calls.length, 0);
    await h.context.pausePromise; h.context.inputInFlight = false; h.context.session.settlePause();
    assert.equal((await h.sandbox.handleComputerToolRequest({}, h.request)).status, 'paused');
  }
});

test('B6l old context/generation, terminal, locked and quitting source callbacks cannot pause a successor', async () => {
  const packet = { kind: 'mouse', flags: 0, extraInfo: 0 };
  for (const mode of ['context', 'generation', 'terminal', 'cancelled', 'locked', 'quitting']) {
    const h = host(); let rpc = 0; h.sandbox.requestApi = async () => { rpc++; return { ok: true }; };
    if (mode === 'context') h.sandbox.activeComputerAssist = { other: true };
    if (mode === 'generation') h.context.session.pause();
    if (mode === 'terminal') h.context.session.finish();
    if (mode === 'cancelled') h.context.cancelled = true;
    if (mode === 'locked') h.sandbox.systemScreenLocked = true;
    if (mode === 'quitting') h.sandbox.quitting = true;
    const before = h.context.session.get();
    assert.equal(h.sandbox.observeComputerInputSource(h.context, 0, packet), false, mode);
    assert.deepEqual(h.context.session.get(), before, mode); assert.equal(rpc, 0, mode);
  }
});

test('B6l failed pause acknowledgement stops locally; cancellation disposes source scope and marker', async () => {
  const h = host(); h.sandbox.requestApi = async () => ({ ok: false });
  assert.equal(h.sandbox.observeComputerInputSource(h.context, 0, { kind: 'mouse', flags: 0, extraInfo: 0 }), true);
  await h.context.pausePromise; await h.context.cancelPromise;
  assert.equal(h.context.cancelled, true); assert.equal(h.context.inputMarker, 0);
  assert.equal(h.context.inputSourceGate.observe(null, { currentGeneration: 0 }).source, 'stale');
  assert.equal(h.calls.length, 0);
});

test('B6l resume requires new frame and discards old source generation; marker never enters model start body', async () => {
  const h = host();
  assert.equal(h.sandbox.observeComputerInputSource(h.context, 0, { kind: 'mouse', flags: 0, extraInfo: 0 }), true);
  await h.context.pausePromise; assert.equal((await h.sandbox.resumeComputerAssist()).ok, true);
  assert.equal(h.sandbox.observeComputerInputSource(h.context, 0, { kind: 'mouse', flags: 0, extraInfo: 0 }), false);
  assert.equal(h.context.session.get().status, 'active');
  assert.equal(h.sandbox.observeComputerInputSource(h.context, 1, { kind: 'mouse', flags: 0, extraInfo: 0 }), true);
  await h.context.pausePromise;
  const startup = authorizedHost(); assert.equal((await startup.sandbox.startComputerAssist(startup.payload, startup.grant)).ok, true);
  const body = startup.calls.find(call => call.route === '/app/api/computer/start').body;
  assert.doesNotMatch(JSON.stringify(body), /inputMarker|inputSourceGate|inputSourceGeneration/);
});


test('manual resume brings the bound window forward itself instead of asking the user to switch back', async () => {
  // 2026-10-20 真机 T2：点「继续」的人就在工作台上，目标窗口不可能在前台；
  // 主机自己把窗口置前（只置前、不发输入），并用重读后的矩形，才不用人手切回去。
  const h = host(), modes = [];
  const moved = { windowRect: { left: 5, top: 6, width: 7, height: 8 } };
  h.sandbox.inspectComputerTargetBinding = async () => ({ ok: true, binding: moved });
  h.sandbox.runWindowsInputScript = async (mode, target, options) => { modes.push({ mode, options }); return { ok: true }; };
  assert.equal(h.sandbox.observeComputerInputSource(h.context, 0, { kind: 'mouse', flags: 0, extraInfo: 0 }), true);
  await h.context.pausePromise;
  assert.equal((await h.sandbox.resumeComputerAssist()).ok, true);
  assert.equal(modes[0].mode, 'focus');
  assert.deepEqual(modes[0].options.action.expectedWindowRect, moved.windowRect);
  assert.deepEqual(h.context.binding.windowRect, moved.windowRect);
  assert.equal(h.context.session.get().status, 'active');
});
test('B6d cancel at each pre-input dependency exits without waiting for an ignored-abort provider', async () => {
  for (const stage of ['binding', 'hit', 'prepare', 'uia', 'screenshot']) {
    const h = host(), pending = deferred(), started = deferred();
    const hook = () => { started.resolve(); return pending.promise; };
    let tool = h.request;
    if (stage === 'binding') h.sandbox.inspectComputerTargetBinding = hook;
    if (stage === 'hit') h.sandbox.runWindowsInputScript = mode => mode === 'hitTest' ? hook() : assert.fail('unexpected input');
    if (stage === 'prepare') h.sandbox.computerOverlay.prepare = hook;
    if (stage === 'uia') { h.sandbox.inspectDesktopToolUi = hook; h.sandbox.desktopToolTargets.issue = () => [{ target_token: 'fixture' }];
      tool = { ...tool, toolName: 'computer_inspect_ui' }; }
    if (stage === 'screenshot') { h.sandbox.captureComputerWindowObservation = hook; tool = { ...tool, toolName: 'computer_screenshot' }; }
    const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, tool);
    await bounded(started.promise); await bounded(h.sandbox.cancelComputerAssist());
    assert.equal((await bounded(running)).status, 'cancelled', stage);
    const image = { dataUrl: 'late private frame' };
    pending.resolve({ ok: true, observation: image, binding: h.context.binding, snapshot_token: 'late' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.calls.length, 0, stage); assert.equal(h.context.uiaSnapshotToken, '', stage);
    if (stage === 'screenshot') assert.equal(image.dataUrl, '');
  }
});

// 2026-10-18 真机：任务在窗口租约初始化阶段被暂停 → 引擎还没有这个 session，409 被当成
// 「暂停未被确认」→ 取消任务 → 日志却报成 user_stopped / window_lease_scope_lost。
test('a pause during window-lease preparation is deferred instead of cancelling the run', async () => {
  const h = authorizedHost(), logs = [], pauses = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  const base = h.sandbox.requestApi;
  h.sandbox.requestApi = async (route, options) => {
    const body = JSON.parse(options.body);
    if (body.operation === 'pause') { pauses.push(body); return { ok: true }; }
    return base(route, options);
  };
  const gate = deferred(); h.sandbox.readWindowLease = () => gate.promise;
  const running = h.sandbox.startComputerAssist(h.payload, h.grant);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sandbox.activeComputerAssist !== null, true);
  const paused = await bounded(h.sandbox.pauseComputerAssist('workbench_focused'));
  assert.equal(paused.ok, true); assert.equal(paused.deferred, true);
  assert.equal(pauses.length, 0, 'the engine has no session yet, so no pause may be asked of it');
  assert.equal(h.controller.signal.aborted, false);
  assert.equal(h.sandbox.activeComputerAssist.cancelled, false);
  assert.equal(h.sandbox.activeComputerAssist.session.get().status, 'active');
  assert.match(logs.join('\n'), /Computer pause skipped during preparation.*reason=workbench_focused/);
  gate.resolve(leaseSnapshot());
  const started = await bounded(running); assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(pauses.length, 0, 'the deferred pause never reached the engine, and the run was not killed');
  assert.equal(h.controller.signal.aborted, false);
  await bounded(h.sandbox.cancelComputerAssist());
});

// 2026-10-21 真机 run 9a4b34b88962：开始后 2 秒内点「暂停」，窗口绑定+截图还在准备（实测 2~5 秒），
// 旧实现直接 cancelComputerAssist → 整轮被取消，界面表现为「失败/已取消」。
// 现在准备阶段的暂停是真的暂停：不请求模型、不发输入，点「继续」才继续走 start。
test('a pause during preparation is a real pause that resumes into the start request', async () => {
  const h = authorizedHost(), logs = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  const gate = deferred(); h.sandbox.readWindowLease = () => gate.promise;
  const running = h.sandbox.startComputerAssist(h.payload, h.grant);
  await new Promise(resolve => setImmediate(resolve));
  const paused = await bounded(h.sandbox.pauseComputerAssist('user_paused'));
  assert.equal(paused.ok, true); assert.equal(paused.paused, true); assert.equal(paused.deferred, true);
  assert.equal(paused.cancelled, undefined, 'a pause must not cancel the run');
  assert.equal(h.sandbox.computerAssistProgress.get().status, 'paused');
  assert.equal(h.controller.signal.aborted, false);
  const context = h.sandbox.activeComputerAssist;
  assert.equal(context.cancelled, false);
  assert.equal(context.preparationPaused, true);
  // 引擎还没有这个 session：暂停绝不能去问它（那正是 409 → 整轮取消的老坑）。
  assert.equal(h.calls.some(call => call.body && call.body.operation === 'pause'), false);
  gate.resolve(leaseSnapshot());
  await waitFor(() => logs.join('\n').includes('Computer preparation waiting for resume'));
  assert.match(logs.join('\n'), /Computer pause during preparation deferred/);
  assert.equal(h.calls.some(call => call.route === '/app/api/computer/start'), false, 'paused preparation must not ask the model');
  assert.equal(context.preparing, true, 'the preparation stage is still where it stopped');
  const resumed = await bounded(h.sandbox.resumeComputerAssist());
  assert.equal(resumed.ok, true); assert.equal(resumed.resumed, true);
  const started = await bounded(running);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(h.calls.filter(call => call.route === '/app/api/computer/start').length, 1);
  assert.equal(context.preparationPaused, false);
  await bounded(h.sandbox.cancelComputerAssist());
});

// 暂停期间被取消／到期必须照旧走既有取消路径，而且绝不能在醒来后再发 start。
test('cancelling while preparation is paused never reaches the start request', async () => {
  const h = authorizedHost(), logs = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  const gate = deferred(); h.sandbox.readWindowLease = () => gate.promise;
  const running = h.sandbox.startComputerAssist(h.payload, h.grant);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await bounded(h.sandbox.pauseComputerAssist('user_paused'))).paused, true);
  gate.resolve(leaseSnapshot());
  await waitFor(() => logs.join('\n').includes('Computer preparation waiting for resume'));
  await bounded(h.sandbox.cancelComputerAssist());
  const result = await bounded(running);
  assert.equal(result.ok, false);
  assert.equal(h.calls.some(call => call.route === '/app/api/computer/start'), false, '取消之后不得再请求模型');
  assert.equal(h.sandbox.activeComputerAssist, null);
  assert.equal(logs.join('\n').includes('Computer task scope expired before start'), false);
});
test('cancelling during preparation records the real reason instead of the grant abort', async () => {
  const h = authorizedHost(), logs = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  const gate = deferred(); h.sandbox.readWindowLease = () => gate.promise;
  const running = h.sandbox.startComputerAssist(h.payload, h.grant);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sandbox.activeComputerAssist === null, false);
  await bounded(h.sandbox.cancelComputerAssist('pause_not_acknowledged'));
  assert.equal(h.controller.signal.aborted, true, 'cancelling the entry aborts the grant');
  const rows = logs.filter(line => line.startsWith('Computer diagnostic '))
    .map(line => JSON.parse(line.slice('Computer diagnostic '.length)));
  const cancelled = rows.filter(row => row.event === 'task_cancel');
  assert.equal(cancelled.length, 1, 'the nested abort must not log a second cancellation');
  assert.equal(cancelled[0].reason, 'pause_not_acknowledged');
  assert.equal(logs.join('\n').includes('Computer authorization aborted'), false);
  gate.resolve(leaseSnapshot());
  const result = await bounded(running); assert.equal(result.ok, false);
  assert.equal(h.sandbox.activeComputerAssist, null);
});
test('B6d manual pause aborts hung pre-input checks but retains acknowledged pause and original budget', async () => {
  for (const stage of ['binding', 'hit', 'prepare']) {
    const h = host(), pending = deferred(), started = deferred();
    const hook = () => { started.resolve(); return pending.promise; };
    if (stage === 'binding') h.sandbox.inspectComputerTargetBinding = hook;
    if (stage === 'hit') h.sandbox.runWindowsInputScript = hook;
    if (stage === 'prepare') h.sandbox.computerOverlay.prepare = hook;
    const deadline = h.context.session.get().expiresAtMs;
    const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
    await bounded(started.promise); assert.equal((await h.sandbox.pauseComputerAssist()).ok, true);
    assert.equal((await bounded(running)).status, 'paused', stage);
    assert.equal(h.context.session.get().status, 'paused'); assert.equal(h.context.session.get().expiresAtMs, deadline);
    pending.resolve({ ok: true }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.calls.length, 0); assert.equal(h.context.terminalStatus, undefined);
    await h.sandbox.cancelComputerAssist();
  }
});

test('B6d parallel proposals cannot overwrite an issued input flag or release its single-task gate', async () => {
  const h = host(), pending = deferred(), started = deferred();
  h.sandbox.runWindowsInputScript = mode => { if (mode !== 'execute') return { ok: true };
    h.calls.push(mode); started.resolve(); return pending.promise; };
  const first = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await bounded(started.promise);
  assert.equal((await h.sandbox.handleComputerToolRequest({}, h.request)).status, 'busy');
  assert.equal(h.context.inputInFlight, true); assert.equal(h.context.session.get().steps, 1);
  const cancelled = h.sandbox.cancelComputerAssist(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sandbox.activeComputerAssist, h.context);
  pending.resolve({ ok: true }); assert.equal((await first).status, 'uncertain'); await cancelled;
  assert.equal(h.calls.length, 1); assert.equal(h.sandbox.activeComputerAssist, null);
});

test('B6d cancellation during hung post-input capture is uncertain, drains the paired tool and wipes late image', async () => {
  const h = host(), pending = deferred(), started = deferred();
  h.sandbox.captureComputerWindowObservation = () => { started.resolve(); return pending.promise; };
  const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await bounded(started.promise);
  const stopped = h.sandbox.cancelComputerAssist();
  assert.equal((await bounded(running)).status, 'uncertain'); await bounded(stopped);
  const successor = { marker: 'new task' }; h.sandbox.activeComputerAssist = successor;
  let globalClears = 0; h.sandbox.computerOverlay.dispose = () => globalClears++;
  h.sandbox.desktopToolSnapshots.clear = () => globalClears++;
  const image = { dataUrl: 'late sensitive frame' };
  pending.resolve({ ok: true, observation: image, binding: h.context.binding });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(image.dataUrl, ''); assert.equal(h.sandbox.activeComputerAssist, successor);
  assert.equal(globalClears, 0); assert.equal(h.calls.length, 1);
});

function confirmationFixture() {
  const h = host(); h.sandbox.requiresComputerActionConfirmation = () => true;
  h.sandbox.runWindowsInputScript = async mode => {
    if (mode === 'execute') { h.calls.push(mode); return { ok: true }; }
    return { ok: true, runtimeId: [42, 7], processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.Button').toString('base64'), labelBase64: Buffer.from('保存').toString('base64') };
  };
  h.sandbox.mapComputerInputAction = () => ({ type: 'click', point: { x: 10, y: 20, screenX: 10, screenY: 20 } });
  return h;
}

async function realReviewFixture() {
  const h = confirmationFixture(); h.sandbox.computerActionReviews = createComputerActionReviews();
  const native = deferred(), opened = deferred(); let dialogs = 0, options;
  h.sandbox.dialog = { showMessageBox: value => { dialogs++; options = value; opened.resolve(); return native.promise; } };
  const deadline = h.context.session.get().expiresAtMs;
  const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await new Promise(resolve => setImmediate(resolve));
  const review = h.sandbox.computerActionReviews.state(); assert.ok(review);
  return { ...h, running, native, opened, review, deadline, dialogs: () => dialogs, options: () => options,
    ack: () => h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true }) };
}

test('MAIN opens exactly one default-refuse native dialog; workspace ACK cannot grant input, refusal stops', async () => {
  const h = await realReviewFixture();
  assert.equal(h.dialogs(), 1); assert.equal(h.calls.length, 0); assert.equal(h.context.reviewWait, true);
  assert.equal(h.review.evidence, 'proposed-action-only'); assert.equal(h.review.proposedText, null);
  assert.equal(h.context.session.get().steps, 1); assert.equal(h.context.session.get().expiresAtMs, h.deadline);
  assert.equal(h.sandbox.computerClarifications.answer({ sessionId: h.review.sessionId,
    questionRef: h.review.ref, choiceRef: 'e'.repeat(48) }).ok, false);
  assert.equal(h.sandbox.computerActionReviews.acknowledge({ sessionId: h.review.sessionId,
    reviewRef: 'e'.repeat(48), acknowledged: true }).ok, false); assert.equal(h.dialogs(), 1);
  assert.equal(h.ack().ok, false); await bounded(h.opened.promise);
  assert.equal(h.calls.length, 0); assert.equal(h.options().defaultId, 0); assert.equal(h.options().cancelId, 0);
  assert.equal(h.ack().ok, false); h.native.resolve({ response: 0 });
  assert.equal((await bounded(h.running)).ok, false); assert.equal(h.calls.length, 0);
  assert.equal(h.sandbox.computerActionReviews.state(), null); assert.equal(h.context.reviewWait, false);
});

test('C3b1 real MAIN native permission plus matching live review executes once under unchanged budget', async () => {
  const h = await realReviewFixture(); assert.equal(h.ack().ok, false); await bounded(h.opened.promise);
  h.native.resolve({ response: 1 }); assert.equal((await bounded(h.running)).ok, true);
  assert.equal(h.calls.length, 1); assert.equal(h.context.session.get().steps, 1);
  assert.equal(h.context.session.get().expiresAtMs, h.deadline); assert.equal(h.sandbox.computerActionReviews.state(), null);
  assert.equal(h.ack().ok, false); assert.equal(h.context.reviewWait, false);
});

test('cancellation/pause/lock/generation/evidence changes revoke native confirmation before input', async () => {
  for (const operation of ['cancel', 'pause', 'lock', 'generation', 'evidence']) {
    const h = await realReviewFixture();
    if (operation === 'cancel') await bounded(h.sandbox.cancelComputerAssist());
    if (operation === 'pause') await h.sandbox.pauseComputerAssist();
    if (operation === 'lock') h.sandbox.systemScreenLocked = true;
    if (operation === 'generation') h.context.activeGeneration++;
    if (operation === 'evidence') h.context.binding.title = 'changed after inspection';
    assert.equal(h.ack().ok, false, operation); h.native.resolve({ response: 1 });
    assert.equal((await bounded(h.running)).ok, false, operation);
    assert.equal(h.dialogs(), 1, operation); assert.equal(h.calls.length, 0, operation);
    assert.equal(h.sandbox.computerActionReviews.state(), null, operation);
    if (operation === 'pause') await bounded(h.sandbox.cancelComputerAssist());
  }
});

test('C3b1 late native approval after ACK and cancellation or evidence change cannot inject input', async () => {
  for (const operation of ['cancel', 'evidence']) {
    const h = await realReviewFixture(); h.ack(); await bounded(h.opened.promise);
    if (operation === 'cancel') await bounded(h.sandbox.cancelComputerAssist());
    else h.context.binding.title = 'changed while dialog was open';
    if (operation === 'cancel') {
      assert.equal((await bounded(h.running)).ok, false); assert.equal(h.sandbox.computerNativeDialogDepth, 1);
      assert.equal(h.options().signal.aborted, true);
    }
    h.native.resolve({ response: 1 }); await bounded(h.running); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.calls.length, 0); assert.equal(h.sandbox.computerNativeDialogDepth, 0);
    assert.equal(h.sandbox.computerActionReviews.state(), null);
  }
});

test('C3b1 original review deadline expiry during native wait cannot renew permission or inject input', async () => {
  const h = confirmationFixture(); let clock = Date.now();
  h.sandbox.computerActionReviews = createComputerActionReviews({ now: () => clock });
  const native = deferred(), opened = deferred();
  h.sandbox.dialog = { showMessageBox: () => { opened.resolve(); return native.promise; } };
  const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await new Promise(resolve => setImmediate(resolve)); const review = h.sandbox.computerActionReviews.state();
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  await bounded(opened.promise); clock = review.expiresAtMs; native.resolve({ response: 1 });
  assert.equal((await bounded(running)).ok, false); assert.equal(h.calls.length, 0);
  assert.equal(h.sandbox.computerActionReviews.state(), null);
});

test('C3b1 MAIN preserves all 280 UTF-16 proposed text, labels it proposal-only, never mistakes it for live body evidence', async () => {
  const h = host(); h.context.activeRequestId = h.request.requestId;
  h.sandbox.computerActionReviews = createComputerActionReviews(); let dialogs = 0;
  const native = holdNativeDecision(h);
  const text = '正文\n<img onerror=unsafe>'.padEnd(280, '文');
  assert.equal(text.length, 280);
  const pending = h.sandbox.confirmComputerAction(h.context, '输入文本：' + text, { label: 'Note' });
  await new Promise(resolve => setImmediate(resolve)); const review = h.sandbox.computerActionReviews.state();
  assert.equal(review.proposedText, text); assert.equal(review.evidence, 'proposed-action-only');
  assert.ok(native.options().detail.includes(text));
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  native.answer(); assert.equal(await bounded(pending), false); assert.equal(h.calls.length, 0);
});

// ---------------------------------------------------------------------------
// Danger-coordinate policy: sensitive targets are confirmable, irreversible ones
// are not. Before this, any label matching the broad sensitive regex hard-stopped
// the session with no dialog and no explanation.
// ---------------------------------------------------------------------------

function pixelFixture(label, { isPassword = false, controlType = 'ControlType.Button' } = {}) {
  const h = confirmationFixture();
  // Drive the real two-tier policy through the sandbox so the tier, the risk verdict and
  // the confirmation requirement all agree on the same input.
  h.sandbox.classifyComputerTarget = policyVerdict;
  h.sandbox.computerTargetRiskReason = policyRiskReason;
  h.sandbox.isUnlabelledEditTarget = policyIsUnlabelledEdit;
  h.sandbox.requiresComputerActionConfirmation = policyRequiresConfirmation;
  h.sandbox.runWindowsInputScript = async mode => {
    if (mode === 'execute') { h.calls.push(mode); return { ok: true }; }
    const hit = { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
      runtimeId: [42, 7], processId: 1, isPassword,
      controlTypeBase64: Buffer.from(controlType).toString('base64'),
      labelBase64: Buffer.from(label).toString('base64') };
    return mode === 'focus' ? { ok: true, focusRestored: true, restoredFocusTarget: hit } : hit;
  };
  h.sandbox.mapComputerInputAction = () => ({ type: 'click', point: { x: 10, y: 20, screenX: 10, screenY: 20 } });
  return h;
}

test('danger-coordinate irreversible target stops without a dialog and records the cause', async () => {
  const h = pixelFixture('转账');
  let dialogs = 0; h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'blocked');
  assert.equal(dialogs, 0);
  assert.equal(h.calls.length, 0);
  assert.equal(h.context.terminalStatus, 'blocked');
  assert.match(h.context.lastSafetyMessage, /不可逆/);
});

test('unlabelled text permission is minted only after matching review and native consent, never from click consent or model fields', async () => {
  for (const operation of ['approve_text', 'refuse_text', 'cancel_text', 'approve_click']) {
    const h = pixelFixture('', { controlType: 'ControlType.Edit' }), executions = [];
    const typing = operation !== 'approve_click';
    h.request.toolName = typing ? 'computer_type_text' : 'computer_click';
    h.sandbox.mapComputerInputAction = () => ({ type: typing ? 'type_text' : 'click',
      ...(typing ? { text: 'ordinary draft' } : {}), point: { x: 10, y: 20, screenX: 10, screenY: 20 } });
    const original = h.sandbox.runWindowsInputScript;
    h.sandbox.runWindowsInputScript = async (mode, target, options) => {
      if (mode === 'execute') executions.push(JSON.parse(JSON.stringify(options.action)));
      return original(mode, target, options);
    };
    h.sandbox.computerActionReviews = createComputerActionReviews();
    const native = deferred(), opened = deferred(); let options;
    h.sandbox.dialog = { showMessageBox: value => { options = value; opened.resolve(); return native.promise; } };
    const deadline = h.context.session.get().expiresAtMs;
    const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'ordinary draft', allowUnlabelledText: true }, h.request);
    await new Promise(resolve => setImmediate(resolve)); const review = h.sandbox.computerActionReviews.state();
    assert.ok(review); assert.equal(executions.length, 0);
    assert.equal(h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true }).ok, false);
    await bounded(opened.promise); assert.equal(executions.length, 0); assert.equal(options.defaultId, 0);
    if (typing) assert.match(options.detail, /仅授权本次文字输入，不自动发送/);
    if (operation === 'cancel_text') await bounded(h.sandbox.cancelComputerAssist());
    native.resolve({ response: operation === 'refuse_text' ? 0 : 1 });
    const result = await bounded(running);
    if (operation.startsWith('approve_')) {
      assert.equal(result.ok, true); assert.equal(executions.length, 1);
      assert.equal(executions[0].allowUnlabelledText, typing ? true : undefined);
      // An Edit target keeps its byte-identical action: the body-text channel is not a general grant.
      assert.equal(executions[0].allowDocumentText, undefined);
      assert.equal(executions[0].expectedTargets.length, 1);
      assert.equal(h.context.session.get().expiresAtMs, deadline);
    } else { assert.equal(result.ok, false); assert.equal(executions.length, 0); }
    assert.equal(h.sandbox.computerActionReviews.state(), null);
  }
});

// Notepad, Word and other body-text editors expose their document area as ControlType.Document /
// ControlType.RichEdit, so the unlabelled-Edit grant above can never cover them and the native helper
// refused every keystroke (real run f7471f9ebdd8: input_sent=0). The channel is minted by the host and
// only for that exact tool, purpose and target shape; the native helper then re-proves writability,
// non-password and focus on the control itself before any input.
function documentTextFixture(controlType = 'ControlType.Document', extra = {}) {
  const h = pixelFixture('文档正文', { controlType, ...extra }), actions = [];
  const original = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') actions.push(JSON.parse(JSON.stringify(options.action)));
    return original(mode, target, options);
  };
  h.request.toolName = 'computer_type_text';
  h.sandbox.mapComputerInputAction = () => ({ type: 'type_text', text: '正文一',
    point: { x: 10, y: 20, screenX: 10, screenY: 20 } });
  return { ...h, actions };
}

test('a Document or RichEdit body-text control receives allowDocumentText for an any/draft text action', async () => {
  for (const controlType of ['ControlType.Document', 'ControlType.RichEdit']) {
    const h = documentTextFixture(controlType);
    const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '正文一', target_role: 'any' }, h.request));
    assert.equal(result.ok, true, controlType + JSON.stringify(result));
    assert.equal(h.actions.length, 1, controlType);
    assert.equal(h.actions[0].allowDocumentText, true, controlType);
    // The wider grant never rides along: one channel at a time, so a reviewer sees which one applied.
    assert.equal(h.actions[0].allowUnlabelledText, undefined, controlType);
  }
  // An omitted target_role is still the any-purpose case, exactly as for an Edit field.
  const h = documentTextFixture();
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '正文一' }, h.request))).ok, true);
  assert.equal(h.actions[0].allowDocumentText, true);
});

test('allowDocumentText never reaches a click, a search purpose, a password target or a model field', async () => {
  const click = documentTextFixture();
  click.request.toolName = 'computer_click';
  click.sandbox.mapComputerInputAction = () => ({ type: 'click', point: { x: 10, y: 20, screenX: 10, screenY: 20 } });
  assert.equal((await bounded(click.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, click.request))).ok, true);
  assert.equal(click.actions.length, 1); assert.equal(click.actions[0].allowDocumentText, undefined);
  for (const [args, status] of [
    [{ x: 5, y: 5, text: '正文一', target_role: 'search' }, 'target_role_mismatch'],
    [{ x: 5, y: 5, text: '正文一', target_role: 'draft' }, 'target_role_mismatch'],
    [{ x: 5, y: 5, text: '正文一', target_role: 'outer' }, 'target_role_invalid']]) {
    const h = documentTextFixture();
    const result = await bounded(h.sandbox.handleComputerToolRequest(args, h.request));
    assert.equal(result.status, status, args.target_role);
    assert.equal(h.actions.length, 0, args.target_role);
  }
  const secret = documentTextFixture('ControlType.Document', { isPassword: true });
  const blocked = await bounded(secret.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '正文一', target_role: 'any' }, secret.request));
  assert.equal(blocked.ok, false); assert.equal(secret.actions.length, 0);
  assert.equal(secret.context.terminalStatus, 'blocked');
  // Model args never become host action fields: the mapper rebuilds the action from the point.
  const forged = documentTextFixture('ControlType.Edit');
  assert.equal((await bounded(forged.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '普通草稿', allowDocumentText: true }, forged.request))).ok, true);
  assert.equal(forged.actions[0].allowDocumentText, undefined);
});

async function hotkeyRestorationFixture(mode = 'safe') {
  const h = pixelFixture('', { controlType: 'ControlType.Edit' }), issued = [], restores = [], frames = [];
  h.request.toolName = 'computer_hotkey';
  h.sandbox.mapComputerInputAction = () => ({ type: 'hotkey', combo: 'ENTER' });
  h.sandbox.computerActionReviews = createComputerActionReviews();
  const native = deferred(), opened = deferred(), restoring = deferred(), finishRestore = deferred();
  h.sandbox.dialog = { showMessageBox: () => { opened.resolve(); return native.promise; } };
  const info = { ok: true, available: true, processId: 1, runtimeId: [42, 7], isPassword: false,
    enabled: true, keyboardFocusable: true, readOnly: false,
    controlTypeBase64: Buffer.from('ControlType.Edit').toString('base64'), labelBase64: '' };
  h.sandbox.runWindowsInputScript = async (kind, target, options) => {
    if (kind === 'focusTest') return info;
    if (kind === 'focus') {
      assert(options.action.expectedFocusTarget); restores.push(options.action);
      restoring.resolve(); if (mode === 'hung') return finishRestore.promise;
      return mode === 'missing' ? { ok: false, status: 'rejected', error: 'focus_target_missing' }
        : { ok: true, foreground: true, focusRestored: mode !== 'unverified' };
    }
    if (kind === 'execute') { issued.push(options.action); return { ok: true }; }
    return { ok: true };
  };
  const originalCapture = h.sandbox.captureComputerWindowObservation;
  h.sandbox.captureComputerWindowObservation = async (...args) => {
    const frame = await originalCapture(...args); frames.push(frame);
    if (mode === 'capture_failed') frame.ok = false;
    return frame;
  };
  const running = h.sandbox.handleComputerToolRequest({ combo: 'ENTER', expectedFocusTarget: { runtimeId: [99] } }, h.request);
  await new Promise(resolve => setImmediate(resolve)); const review = h.sandbox.computerActionReviews.state(); assert.ok(review);
  const ack = () => h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  return { ...h, native, opened, restoring, finishRestore, running, issued, restores, frames, ack };
}

test('approved hotkey restores the native original field and captures fresh state before execute, without replacing old proof', async () => {
  const h = await hotkeyRestorationFixture(), deadline = h.context.session.get().expiresAtMs;
  assert.equal(h.restores.length, 0); assert.equal(h.issued.length, 0); assert.equal(h.ack().ok, false);
  await bounded(h.opened.promise); assert.equal(h.restores.length, 0);
  h.native.resolve({ response: 1 }); assert.equal((await bounded(h.running)).ok, true);
  assert.equal(h.restores.length, 1); assert.equal(h.issued.length, 1);
  assert.deepEqual(Array.from(h.restores[0].expectedFocusTarget.runtimeId), [42, 7]);
  assert.deepEqual(Array.from(h.issued[0].expectedTargets[0].runtimeId), [42, 7]);
  assert(h.restores[0].expiresAtMs <= deadline); assert.equal(h.context.session.get().expiresAtMs, deadline);
  assert.equal(h.frames.length, 2); assert.equal(h.frames[0].observation.dataUrl, '');
  assert.equal(h.ack().ok, false);
});

// A lost focus proof must never press the key. A transient miss steps the run back once,
// and the third miss ends it (A2 rollback).
test('a lost focus proof never presses the key: first misses step back, the third stops the run', async () => {
  for (const mode of ['missing', 'unverified', 'capture_failed']) for (const attempts of [0, 2]) {
    const h = await hotkeyRestorationFixture(mode);
    h.context.stepRollbacks = attempts;
    h.ack(); await bounded(h.opened.promise); h.native.resolve({ response: 1 });
    const result = await bounded(h.running);
    if (attempts === 0) {
      assert.equal(result.status, 'retry_after_rollback'); assert.equal(result.stepConsumed, false);
      assert.match(result.error, /这次没有发出任何输入/);
      assert.equal(h.context.stepRollbacks, 1); assert.equal(h.context.requiresFreshInputInspection, true);
      assert.equal(h.context.terminalStatus, undefined);
    } else {
      assert.equal(result.status, 'blocked'); assert.equal(h.context.terminalStatus, 'blocked');
      assert.equal(h.context.stepRollbacks, 2);
    }
    assert.equal(h.issued.length, 0); assert.equal(h.restores.length, 1);
    for (const frame of h.frames) assert.equal(frame.observation.dataUrl, '');
  }
});
test('cancel, lock, generation or target evidence changes while field restoration waits cannot issue a late hotkey', async () => {
  for (const operation of ['cancel', 'lock', 'generation', 'evidence']) {
    const h = await hotkeyRestorationFixture('hung'); h.ack(); await bounded(h.opened.promise); h.native.resolve({ response: 1 });
    await bounded(h.restoring.promise);
    if (operation === 'cancel') await bounded(h.sandbox.cancelComputerAssist());
    if (operation === 'lock') h.sandbox.systemScreenLocked = true;
    if (operation === 'generation') h.context.activeGeneration++;
    if (operation === 'evidence') h.context.binding.title = 'changed';
    h.finishRestore.resolve({ ok: true, foreground: true, focusRestored: true });
    assert.equal((await bounded(h.running)).ok, false); assert.equal(h.issued.length, 0); assert.equal(h.restores.length, 1);
    assert.equal(h.sandbox.computerActionReviews.state(), null);
  }
});

test('restoration never accepts password, opaque or unknown-writable fields as an internal focus proof', () => {
  const h = host(), valid = { available: true, processId: 1, runtimeId: [42, 7], isPassword: false, enabled: true,
    keyboardFocusable: true, readOnly: false, controlTypeBase64: Buffer.from('ControlType.Edit').toString('base64'), labelBase64: '' };
  assert(h.sandbox.computerFocusRestoreTarget(valid));
  for (const patch of [{ isPassword: true }, { isPassword: null }, { readOnly: null }, { enabled: false },
    { controlTypeBase64: Buffer.from('ControlType.Pane').toString('base64') }, { runtimeId: [] }, { processId: 0 }]) {
    assert.equal(h.sandbox.computerFocusRestoreTarget({ ...valid, ...patch }), null);
  }
});

function ordinaryFieldFixture(role = 'search_query') {
  const h = pixelFixture('', { controlType: 'ControlType.Edit' }), actions = [], native = [];
  h.context.task = 'complete an ordinary task';
  const hit = { ok: true, available: true, processId: 1, runtimeId: [42, 7], isPassword: false, enabled: true,
    keyboardFocusable: true, readOnly: false, controlTypeBase64: Buffer.from('ControlType.Edit').toString('base64'), labelBase64: '',
    fieldContext: { version: 1, source: 'uia-context-v1', role, sensitive: false, uniqueEdit: true, parentRuntimeId: [42, 2],
      contextHash: 'd'.repeat(64), anchorHash: 'e'.repeat(64) } };
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    native.push(mode);
    if (mode === 'execute') { actions.push(options.action); return { ok: true }; }
    if (mode === 'focus') return { ok: true, focusRestored: true, restoredFocusTarget: hit };
    return hit;
  };
  h.sandbox.mapComputerInputAction = (tool, args) => tool === 'computer_hotkey' ? { type: 'hotkey', combo: args.combo }
    : { type: tool === 'computer_type_text' ? 'type_text' : 'click', text: args.text, point: { screenX: 10, screenY: 20 } };
  return { ...h, hit, actions, native };
}

test('verified WeChat field uses native replacement only after explicit native consent and focus restoration', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
  h.context.binding.v2Identity = { processId: 1, imagePath: 'C:\\fixture\\Weixin.exe' };
  let detail = '';
  h.sandbox.dialog = { showMessageBox: async options => { detail = options.detail; return { response: 1 }; } };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '测试A123：你好，鲸鱼娘。' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].useValuePattern, true); assert.equal(h.actions[0].useConfirmedFocus, true);
  assert.match(detail, /替换/); assert.match(detail, /不读取原内容/);
  assert.equal(h.actions[0].expectedTargets.length, 1);
});

// A second action needs its own screenshot token, exactly like the real pump hands one out
// after the model's next look at the screen.
function renewObservation(h) {
  const token = crypto.randomBytes(24).toString('hex');
  assert.equal(h.context.session.issueObservation(token), true);
  h.context.observationToken = token;
}

test('a second native replacement into the same verified field reuses the run consent without another dialog', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
  h.context.binding.v2Identity = { processId: 1, imagePath: 'C:\\fixture\\Weixin.exe' };
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  const first = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request));
  assert.equal(first.ok, true, JSON.stringify(first)); assert.equal(dialogs, 1);
  assert.equal(h.context.valueWriteConsent.key, '1|ordinary_text|' + 'd'.repeat(64));
  assert.ok(h.context.valueWriteConsent.expiresAtMs > Date.now());
  renewObservation(h);
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(dialogs, 1, 'the same verified field must not ask twice in one run');
  assert.equal(h.actions.length, 2);
  for (const action of h.actions) { assert.equal(action.useValuePattern, true); assert.equal(action.useConfirmedFocus, true); }
  assert.deepEqual(Array.from(h.actions[1].expectedTargets[0].runtimeId), [42, 7]);
  // The reused approval still has to be in date, so it carries its own expiry.
  assert.ok(h.actions[1].confirmedFocusExpiresAtMs > Date.now());
  // Reuse skips the dialog, never the focus proof: one restore for the dialog path, one here.
  assert.deepEqual(h.native.filter(mode => mode === 'focus').length, 2);
});

test('a reused consent that cannot re-prove the field focus refuses the step without input', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
  h.context.binding.v2Identity = { processId: 1, imagePath: 'C:\\fixture\\Weixin.exe' };
  h.sandbox.dialog = { showMessageBox: async () => ({ response: 1 }) };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request))).ok, true);
  const written = h.actions.length;
  const original = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (mode, target, options) =>
    (mode === 'focus' ? { ok: true, focusRestored: false } : original(mode, target, options));
  renewObservation(h);
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, false);
  assert.equal(second.status, 'focus_restore_failed');
  assert.equal(second.stepConsumed, false, 'a refusal before any input must hand the step back');
  assert.equal(h.actions.length, written);
  assert.equal(h.context.valueWriteConsent, null);
});

// A second run is a fresh task context: no run-level consent, no confirmed focus, its own
// observation token. Only the main-process approval outlives it.
function nextRun(h) {
  const sessionId = h.context.sessionId;
  const context = { ...h.context,
    session: createComputerAssistSession({ sessionId, targetWindowId: 'window:1:0', maxSteps: 8, maxDurationSeconds: 60,
      observationToken: 'e'.repeat(48) }),
    observation: { dataUrl: 'data:image/jpeg;base64,next' }, observationToken: 'e'.repeat(48),
    valueWriteConsent: undefined, runValueWriteConsent: undefined, confirmedTextFocus: false,
    approvedFocusProof: null, fieldScopes: undefined,
    terminalStatus: undefined, cancelled: false, inputInFlight: false, abortController: new AbortController() };
  h.context = context;
  h.sandbox.activeComputerAssist = context;
  h.sandbox.activeDesktopToolRequest = { ...h.request, expiresAtMs: Date.now() + 60000 };
  assert.equal(context.session.issueObservation(context.observationToken), true);
  return context;
}

// A draft field carries the stable peer profile, which is what the focus proof is rebuilt
// from after a reuse (desktop/computer-field-scopes.js logicalFocusProof).
function draftFieldFixture(role = 'message_draft') {
  const h = ordinaryFieldFixture(role);
  h.context.binding.v2Identity = { processId: 1, imagePath: 'C:\\fixture\\Weixin.exe' };
  Object.assign(h.hit.fieldContext, { businessVersion: 1, businessProfile: 'uia-stable-peers-v1', businessHash: 'a'.repeat(64) });
  return h;
}

function consentCache(h) { return vm.runInContext('valueWriteConsents', h.sandbox); }
const DRAFT_KEY = '1|message_draft|' + 'd'.repeat(64);

test('a different field in the same run is answered by the run approval and still re-proved', async () => {
  const h = draftFieldFixture(); h.request.toolName = 'computer_type_text';
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request))).ok, true);
  assert.equal(dialogs, 1);
  h.hit.fieldContext.contextHash = 'f'.repeat(64);
  renewObservation(h);
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(dialogs, 1, 'one answer covers the run; another conversation is another field, not another question');
  assert.equal(h.native.filter(mode => mode === 'focus').length, 2, 'the second box is restored and re-proved');
  for (const action of h.actions) { assert.equal(action.useValuePattern, true); assert.equal(action.useConfirmedFocus, true); }
  // The suppressed dialog never mints: the per-field approval still names the field asked about.
  assert.equal(h.context.valueWriteConsent.key, DRAFT_KEY);
});

test('the same verified draft field reuses an earlier run approval instead of asking again', async () => {
  const h = draftFieldFixture(); h.request.toolName = 'computer_type_text';
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  const first = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request));
  assert.equal(first.ok, true, JSON.stringify(first)); assert.equal(dialogs, 1);
  assert.equal(h.context.valueWriteConsent.key, DRAFT_KEY);
  nextRun(h);
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(dialogs, 1, 'approving the box must outlive the run that asked');
  assert.equal(h.actions.length, 2);
  for (const action of h.actions) { assert.equal(action.useValuePattern, true); assert.equal(action.useConfirmedFocus, true); }
  assert.equal(h.native.filter(mode => mode === 'focus').length, 2, 'reuse skips the dialog, never the re-proof');
});

test('an expired run consent falls back to the remembered approval without asking again', async () => {
  const h = draftFieldFixture(); h.request.toolName = 'computer_type_text';
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request))).ok, true);
  nextRun(h);
  assert.equal(h.context.valueWriteConsent, undefined);
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(dialogs, 1, 'the run consent expiring is not the approval expiring');
  assert.equal(h.context.valueWriteConsent, undefined, 'a reuse never re-mints a run consent');
});

test('a remembered approval never covers another conversation, another control, an unknown field or an expired entry', async () => {
  for (const change of ['conversation', 'control', 'unknown', 'expired']) {
    const h = change === 'unknown' ? draftFieldFixture('unknown') : draftFieldFixture();
    h.request.toolName = 'computer_type_text';
    let dialogs = 0;
    h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
    assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request))).ok, true, change);
    assert.equal(dialogs, 1, change);
    if (change === 'conversation') h.hit.fieldContext.contextHash = 'f'.repeat(64);
    if (change === 'control') h.hit.runtimeId = [42, 8];
    if (change === 'expired') consentCache(h).set(DRAFT_KEY, { key: DRAFT_KEY, target: Object.freeze({
      runtimeId: Object.freeze([42, 7]), processId: 1, controlTypeBase64: Buffer.from('ControlType.Edit').toString('base64'),
      labelBase64: '', isPassword: false }), expiresAtMs: Date.now() - 1 });
    nextRun(h);
    const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
    assert.equal(second.ok, true, change + ' ' + JSON.stringify(second));
    assert.equal(dialogs, 2, change);
  }
});

test('a reused approval that cannot re-prove the field is dropped instead of being kept for later', async () => {
  const h = draftFieldFixture(); h.request.toolName = 'computer_type_text';
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request))).ok, true);
  const original = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (mode, target, options) =>
    (mode === 'focus' ? { ok: true, focusRestored: false } : original(mode, target, options));
  nextRun(h);
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, false); assert.equal(second.status, 'focus_restore_failed');
  assert.equal(second.stepConsumed, false, 'a refusal before any input must hand the step back');
  assert.equal(h.actions.length, 1, 'no input may follow a failed re-proof');
  assert.equal(consentCache(h).has(DRAFT_KEY), false, 'the failed approval must not stay cached');
  h.sandbox.runWindowsInputScript = original;
  nextRun(h);
  const third = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第三条' }, h.request));
  assert.equal(third.ok, true, JSON.stringify(third));
  assert.equal(dialogs, 2);
});

test('WeChat native replacement decline emits zero input and never falls back to Unicode', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
  h.context.binding.v2Identity = { processId: 1, imagePath: 'C:\\fixture\\WeChat.exe' };
  h.sandbox.dialog = { showMessageBox: async () => ({ response: 0 }) };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '测试' }, h.request));
  assert.equal(result.ok, false); assert.equal(h.actions.length, 0);
});

test('native value backend is never selected for other apps, passwords, non-writable fields or transferred text', () => {
  const h = ordinaryFieldFixture(); h.context.binding.v2Identity = { processId: 1, imagePath: 'C:\\fixture\\Weixin.exe' };
  assert.equal(h.sandbox.computerNativeValueWrite(h.context, 'computer_type_text', h.hit), true);
  for (const change of [{isPassword:true},{readOnly:null},{keyboardFocusable:false},{runtimeId:[]},{processId:2}])
    assert.equal(h.sandbox.computerNativeValueWrite(h.context, 'computer_type_text', {...h.hit,...change}), false);
  h.context.binding.v2Identity.imagePath='C:\\fixture\\Other.exe';
  assert.equal(h.sandbox.computerNativeValueWrite(h.context, 'computer_type_text', h.hit), false);
});

test('the native value list comes from preferences, not from a hardcoded application', () => {
  const h = ordinaryFieldFixture(); h.context.binding.v2Identity = { processId: 1, imagePath: 'C:\\fixture\\Weixin.exe' };
  assert.equal(h.sandbox.computerNativeValueWrite(h.context, 'computer_type_text', h.hit), true, 'the default list keeps WeChat on the native backend');
  h.sandbox.preferences.nativeWriteApps = ['notepad.exe'];
  assert.equal(h.sandbox.computerNativeValueWrite(h.context, 'computer_type_text', h.hit), false, 'an application taken off the list falls back to keyboard input');
  h.sandbox.preferences.nativeWriteApps = [];
  assert.equal(h.sandbox.computerNativeValueWrite(h.context, 'computer_type_text', h.hit), false, 'an empty list means keyboard only, never every application');
  h.sandbox.preferences.nativeWriteApps = ['other.exe'];
  h.context.binding.v2Identity = { processId: 1, imagePath: 'C:\\fixture\\Other.exe' };
  assert.equal(h.sandbox.computerNativeValueWrite(h.context, 'computer_type_text', h.hit), true, 'a listed application that is not WeChat may use it too');
});

test('search field Enter is refused outright: no dialog, no native execute, step not consumed', async () => {
  const h = ordinaryFieldFixture();
  h.sandbox.dialog = { showMessageBox: () => { throw Error('a search field Enter must not ask'); } };
  for (const [tool, args] of [['computer_click', { x: 5, y: 5 }], ['computer_type_text', { x: 5, y: 5, text: 'ordinary query' }]]) {
    h.request.toolName = tool;
    const result = await bounded(h.sandbox.handleComputerToolRequest(args, h.request)); assert.equal(result.ok, true);
  }
  const focusProbes = h.native.filter(mode => mode === 'focus').length;
  // Enter used to ask once here. WeChat's search Enter picks nothing and opens its own web-search
  // window, so run 5751e1442199 spent both dialogs and the foreground for no result: this is a
  // zero-input refusal now, and the step is handed back instead of consumed.
  h.request.toolName = 'computer_hotkey';
  const refused = await bounded(h.sandbox.handleComputerToolRequest({ combo: 'ENTER' }, h.request));
  assert.equal(refused.ok, false); assert.equal(refused.status, 'search_enter_refused');
  assert.equal(refused.stepConsumed, false); assert.match(refused.error, /搜索框里的回车一律拒绝/);
  assert.equal(h.actions.length, 2, 'a refused Enter never reaches the native execute');
  assert.equal(h.native.filter(mode => mode === 'focus').length, focusProbes, 'the refusal restores nothing');
  assert.equal(h.context.terminalStatus, undefined, 'a refusal is not a safety stop');
  assert.equal(h.actions[1].allowUnlabelledText, true);
  for (const action of h.actions) { assert.equal(action.expectedTargets.length, 1); assert.equal(action.ordinaryFieldScope.role, 'search_query'); }
});

test('ordinary Delete edits only a native approved field without a new dialog; non-field Delete still confirms', async () => {
  const h = ordinaryFieldFixture(); h.request.toolName = 'computer_hotkey';
  h.sandbox.dialog = { showMessageBox: () => { throw Error('ordinary field must not ask'); } };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ combo: 'DELETE' }, h.request))).ok, true);
  assert.equal(h.actions.length, 1); assert.equal(h.actions[0].ordinaryFieldScope.role, 'search_query');
  assert.equal(h.actions[0].expectedTargets.length, 1); assert.equal(h.native.includes('focus'), false);
  const other = pixelFixture('Synthetic list item'); other.request.toolName = 'computer_hotkey'; let dialogs = 0;
  other.sandbox.mapComputerInputAction = () => ({ type: 'hotkey', combo: 'DELETE' });
  other.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 0 }; } };
  assert.equal((await bounded(other.sandbox.handleComputerToolRequest({ combo: 'DELETE' }, other.request))).ok, false);
  assert.equal(dialogs, 1); assert.equal(other.calls.length, 0);
});

test('a cached search purpose that lost its live role refuses Enter instead of asking, and never poisons the scope', async () => {
  const h = ordinaryFieldFixture();
  Object.assign(h.hit.fieldContext, { businessVersion: 1, businessProfile: 'uia-stable-peers-v1', businessHash: 'b'.repeat(64) });
  h.request.toolName = 'computer_click';
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request))).ok, true);
  // The live context degrades to 'unknown' while the host's own click grant still says search box.
  // That cached role used to turn this Enter into one native question per press; now it refuses it.
  h.hit.fieldContext.role = 'unknown'; h.hit.fieldContext.contextHash = 'c'.repeat(64);
  h.sandbox.dialog = { showMessageBox: () => { throw Error('a search field Enter must not ask'); } };
  h.request.toolName = 'computer_hotkey';
  const refused = await bounded(h.sandbox.handleComputerToolRequest({ combo: 'ENTER' }, h.request));
  assert.equal(refused.ok, false); assert.equal(refused.status, 'search_enter_refused');
  assert.equal(refused.stepConsumed, false); assert.match(refused.error, /搜索框里的回车一律拒绝/);
  assert.equal(h.actions.length, 1, 'the cached click grant never becomes a native Enter');
  assert.equal(h.context.fieldScopes.diagnostics().purposeConfirmed, 0);
  // The refusal comes before any re-scope, so the cached row is untouched and the next step still
  // has to prove its own field instead of inheriting a confirmed native scope.
  assert.equal(h.context.fieldScopes.diagnostics().active, 1);
});

test('main keeps the original approved business evidence across display refresh, reuses ordinary editing once, never grants Enter', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
  let actual = JSON.parse(JSON.stringify(h.hit)); Object.assign(actual.fieldContext, {
    businessVersion: 1, businessProfile: 'uia-stable-peers-v1', businessHash: 'b'.repeat(64) });
  const initialHash = actual.fieldContext.contextHash;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') {
      assert.equal(options.action.ordinaryFieldScope.businessHash, 'b'.repeat(64));
      h.actions.push(JSON.parse(JSON.stringify(options.action))); return { ok: true };
    }
    const hit = JSON.parse(JSON.stringify(actual));
    return mode === 'focus' ? { ok: true, focusRestored: true, restoredFocusTarget: hit } : hit;
  };
  const decision = holdNativeDecision(h); const pending = h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'ordinary draft' }, h.request);
  await new Promise(resolve => setImmediate(resolve)); assert(decision.options());
  actual.fieldContext.contextHash = 'c'.repeat(64); decision.answer(1);
  assert.equal((await bounded(pending)).ok, true); assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].ordinaryFieldScope.contextHash, initialHash); // Not replaced just to bypass refusal.
  h.sandbox.dialog = { showMessageBox: () => { throw Error('stable ordinary business context must not ask twice'); } };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'next draft' }, h.request))).ok, true);
  assert.equal(h.context.fieldScopes.diagnostics().purposeConfirmed, 1);
  h.request.toolName = 'computer_hotkey'; const sending = holdNativeDecision(h);
  const send = h.sandbox.handleComputerToolRequest({ combo: 'ENTER' }, h.request);
  await new Promise(resolve => setImmediate(resolve)); assert(sending.options()); sending.answer(0);
  assert.equal((await bounded(send)).ok, false); assert.equal(h.actions.length, 2);
});

test('business evidence change after native consent refuses text without broadening or retrying the old grant', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text'; let calls = 0;
  let actual = JSON.parse(JSON.stringify(h.hit)); Object.assign(actual.fieldContext, {
    businessVersion: 1, businessProfile: 'uia-stable-peers-v1', businessHash: 'b'.repeat(64) });
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') { calls++; assert.equal(options.action.ordinaryFieldScope.businessHash, 'b'.repeat(64));
      return { ok: false, status: 'rejected', error: 'field_scope_changed', uncertain: false }; }
    const hit = JSON.parse(JSON.stringify(actual));
    return mode === 'focus' ? { ok: true, focusRestored: true, restoredFocusTarget: hit } : hit;
  };
  const decision = holdNativeDecision(h), pending = h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'ordinary draft' }, h.request);
  await new Promise(resolve => setImmediate(resolve)); actual.fieldContext.businessHash = 'f'.repeat(64); decision.answer(1);
  const refused = await bounded(pending);
  // Run a00423c77116: this refusal is thrown before the helper types anything, so the step is handed
  // back instead of killing the run. The stale grant is still gone - the run may not reuse it.
  assert.equal(refused.ok, false); assert.equal(refused.status, 'retry_after_rollback'); assert.equal(refused.stepConsumed, false);
  assert.match(refused.error, /输入框的范围变了/);
  assert.equal(calls, 1); assert.equal(h.actions.length, 0);
  assert.equal(h.context.terminalStatus, undefined); assert.equal(h.context.stepRollbacks, 1);
  // Handing the step back is not a free retry: a blind retry behind the gate is refunded, asks for
  // no second consent, and never re-executes with the stale business evidence.
  h.sandbox.dialog = { showMessageBox: async () => { throw Error('a rolled-back step must not ask to re-consent itself'); } };
  const blind = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'ordinary draft' }, h.request));
  assert.equal(blind.status, 'fresh_inspection_required'); assert.equal(blind.stepConsumed, false);
  assert.equal(calls, 1); assert.equal(h.actions.length, 0);
});

test('confirmed text restores its exact field and fresh frame before focus-only input, not the old coordinate or marker', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
  const events = [], original = h.sandbox.runWindowsInputScript, oldDeadline = h.context.session.get().expiresAtMs;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    events.push(mode);
    if (mode === 'execute') {
      assert.equal(options.action.useConfirmedFocus, true);
      assert(options.action.confirmedFocusExpiresAtMs <= oldDeadline);
      assert.deepEqual(Array.from(options.action.expectedTargets[0].runtimeId), [42, 7]);
    }
    return original(mode, target, options);
  };
  const capture = h.sandbox.captureComputerWindowObservation;
  h.sandbox.captureComputerWindowObservation = async (...args) => { events.push('capture'); return capture(...args); };
  h.sandbox.computerOverlay.prepare = async () => { throw Error('do not show a stale pointer marker for focus-only text'); };
  h.sandbox.computerOverlay.issued = async () => { throw Error('no pointer was issued'); };
  const decision = holdNativeDecision(h), pending = h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'ordinary draft' }, h.request);
  await new Promise(resolve => setImmediate(resolve)); assert(decision.options()); assert.equal(h.actions.length, 0);
  decision.answer(1); assert.equal((await bounded(pending)).ok, true);
  assert(events.indexOf('focus') < events.indexOf('capture')); assert(events.indexOf('capture') < events.indexOf('execute'));
  assert.equal(h.actions.length, 1); assert.equal(h.context.session.get().expiresAtMs, oldDeadline);
});

test('text confirmation restore failure, changed native field, capture failure or cancellation never issue text', async () => {
  for (const mode of ['missing', 'changed', 'readonly', 'capture', 'cancel']) {
    const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
    const original = h.sandbox.runWindowsInputScript;
    h.sandbox.runWindowsInputScript = async (operation, target, options) => {
      if (operation !== 'focus') return original(operation, target, options);
      if (mode === 'cancel') await h.sandbox.cancelComputerAssist();
      if (mode === 'missing') return { ok: false, error: 'focus_target_missing' };
      const hit = JSON.parse(JSON.stringify(h.hit));
      if (mode === 'changed') { hit.runtimeId = [42, 99]; hit.controlTypeBase64 = Buffer.from('ControlType.Button').toString('base64'); }
      if (mode === 'readonly') hit.readOnly = true;
      return { ok: true, focusRestored: true, restoredFocusTarget: hit };
    };
    if (mode === 'capture') h.sandbox.captureComputerWindowObservation = async () => ({ ok: false });
    const decision = holdNativeDecision(h), pending = h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'ordinary draft' }, h.request);
    await new Promise(resolve => setImmediate(resolve)); assert(decision.options()); decision.answer(1);
    const result = await bounded(pending); assert.equal(result.ok, false, mode); assert.equal(h.actions.length, 0, mode);
    if (mode !== 'cancel') assert.equal(h.context.confirmationFailureReason, 'focus_restore_failed');
  }
});

test('necessary answer restores only a known native logical field, then returns a fresh frame without input or permission', async () => {
  for (const role of ['search_query', 'message_draft']) {
    const h = ordinaryFieldFixture(role); h.request.toolName = 'computer_ask_user';
    const before = h.context.session.get(), oldToken = h.context.observationToken;
    const pending = h.sandbox.handleComputerToolRequest({ question: '要处理哪部分？', choices: ['标题', '正文'] }, h.request);
    await new Promise(resolve => setImmediate(resolve)); const q = h.sandbox.computerClarifications.state(); assert.ok(q);
    assert.equal(h.actions.length, 0); assert.equal(h.native.includes('focus'), false);
    assert.equal(h.sandbox.computerClarifications.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref }).ok, true);
    const result = await bounded(pending); assert.equal(result.status, 'answered');
    assert.deepEqual(h.native, ['focusTest', 'focus']); assert.equal(h.actions.length, 0);
    assert.notEqual(h.context.observationToken, oldToken); assert.equal(h.context.uiaSnapshotToken, '');
    assert.equal(h.context.session.get().expiresAtMs, before.expiresAtMs); assert.equal(h.context.session.get().steps, 1);
    assert.equal(h.context.approvedFocusProof, undefined); // Reply never mints submit proof.
  }
});

test('unknown question field is not guessed or restored; answer still requires new observation', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_ask_user';
  const pending = h.sandbox.handleComputerToolRequest({ question: '要处理哪部分？', choices: ['标题', '正文'] }, h.request);
  await new Promise(resolve => setImmediate(resolve)); const q = h.sandbox.computerClarifications.state();
  h.sandbox.computerClarifications.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref });
  const result = await bounded(pending); assert.equal(result.ok, true); assert.deepEqual(h.native, ['focusTest']);
  assert.equal(h.actions.length, 0); assert.match(result.observation, /new/);
});

test('choosing cancel task stops in actual main before focus restoration, capture, or input', async () => {
  const h = ordinaryFieldFixture(); h.request.toolName = 'computer_ask_user';
  let captures = 0; h.sandbox.captureComputerWindowObservation = async () => { captures++; throw Error('must not capture'); };
  const pending = h.sandbox.handleComputerToolRequest({ question: '请扫码后继续', choices: ['已完成', '取消任务'] }, h.request);
  await new Promise(resolve => setImmediate(resolve)); const q = h.sandbox.computerClarifications.state(); assert.ok(q);
  h.sandbox.computerClarifications.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[1].ref });
  const result = await bounded(pending);
  assert.equal(result.reason, 'user_stopped'); assert.equal(result.ok, false);
  assert.equal(h.context.terminalStatus, 'stopped'); assert.equal(h.sandbox.computerClarifications.state(), null);
  assert.equal(captures, 0); assert.equal(h.native.length, 0); assert.equal(h.actions.length, 0);
});

test('QR answer discards pre-login field proof and obtains fresh observation without restoring an obsolete field', async () => {
  const h = ordinaryFieldFixture('message_draft'); h.request.toolName = 'computer_ask_user';
  const deadline = h.context.session.get().expiresAtMs, oldToken = h.context.observationToken;
  const pending = h.sandbox.handleComputerToolRequest({ question: '请扫码登录完成后继续', choices: ['已完成', '取消任务'] }, h.request);
  await new Promise(resolve => setImmediate(resolve)); const q = h.sandbox.computerClarifications.state(); assert.ok(q);
  assert(q.expiresAtMs <= deadline);
  h.sandbox.computerClarifications.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref });
  assert.equal((await bounded(pending)).status, 'answered');
  assert.equal(h.native.length, 0); assert.equal(h.actions.length, 0);
  assert.notEqual(h.context.observationToken, oldToken); assert.equal(h.context.session.get().expiresAtMs, deadline);
});

test('cross-application coordinate text uses real native confirmation and restored focus, never old-point injection', async () => {
  for (const mode of ['approve', 'decline', 'changed-field', 'missing-receipt']) {
    const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
    h.context.applicationScopes = new Map();
    const original = h.sandbox.runWindowsInputScript;
    h.sandbox.runWindowsInputScript = async (kind, target, options) => {
      const result = await original(kind, target, options);
      if (kind === 'focus' && mode === 'changed-field') result.restoredFocusTarget = { ...h.hit, runtimeId: [42, 999] };
      return result;
    };
    if (mode === 'missing-receipt') h.sandbox.confirmComputerAction = async () => true;
    else h.sandbox.dialog = { showMessageBox: async () => ({ response: mode === 'decline' ? 0 : 1 }) };
    const deadline = h.context.session.get().expiresAtMs;
    const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'ordinary draft' }, h.request));
    assert.equal(result.ok, mode === 'approve', mode); assert.equal(h.actions.length, mode === 'approve' ? 1 : 0, mode);
    if (mode === 'approve') {
      assert(h.native.includes('focus')); assert.equal(h.actions[0].useConfirmedFocus, true);
      assert.equal(h.actions[0].ordinaryFieldScope, undefined);
      assert(h.actions[0].confirmedFocusExpiresAtMs <= deadline);
    }
    assert.equal(h.context.session.get().expiresAtMs, deadline);
  }
});

test('answer cannot restore a changed recipient, ambiguous focus, password, or uncertain native result', async () => {
  for (const mode of ['recipient', 'password', 'ambiguous', 'uncertain', 'cancel', 'lock']) {
    const h = ordinaryFieldFixture('message_draft'); h.request.toolName = 'computer_ask_user'; let captures = 0;
    h.sandbox.captureComputerWindowObservation = async () => { captures++; throw Error('changed focus must not capture or continue'); };
    const original = h.sandbox.runWindowsInputScript;
    h.sandbox.runWindowsInputScript = async (kind, target, options) => {
      if (kind !== 'focus') return original(kind, target, options);
      assert.equal(options.action.expectedFocusTarget.logicalFieldContext.role, 'message_draft');
      // The helper only collects the field context when it can; a restore bound to one must fail
      // closed rather than treat a missing context as a match.
      assert.equal(options.action.expectedFieldContextRequired, true);
      assert(options.action.expiresAtMs <= h.context.session.get().expiresAtMs);
      if (mode === 'cancel') { h.context.cancelled = true; h.context.abortController.abort(); }
      if (mode === 'lock') h.sandbox.systemScreenLocked = true;
      if (mode === 'ambiguous') return { ok: false, error: 'focus_target_ambiguous' };
      if (mode === 'uncertain') return { ok: false, uncertain: true, error: 'timeout' };
      return { ok: true, focusRestored: true, restoredFocusTarget: { ...h.hit, isPassword: mode === 'password',
        fieldContext: { ...h.hit.fieldContext, contextHash: mode === 'recipient' ? 'f'.repeat(64) : h.hit.fieldContext.contextHash } } };
    };
    const pending = h.sandbox.handleComputerToolRequest({ question: '要处理哪部分？', choices: ['标题', '正文'] }, h.request);
    await new Promise(resolve => setImmediate(resolve)); const q = h.sandbox.computerClarifications.state(); assert.ok(q);
    h.sandbox.computerClarifications.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref });
    assert.equal((await bounded(pending)).ok, false, mode); assert.equal(h.actions.length, 0, mode); assert.equal(captures, 0, mode);
    assert.equal(h.context.questionWait, false); assert.equal(h.sandbox.computerClarifications.state(), null);
  }
});

test('in-flight input blocks necessary question before publication or native probing', async () => {
  const h = ordinaryFieldFixture(); h.context.inputInFlight = true; h.context.activeRequestId = h.request.requestId;
  const result = await h.sandbox.askComputerTaskQuestion(h.context, { question: '要处理哪部分？', choices: ['标题', '正文'] }, h.request, h.context.observationToken);
  assert.equal(result.ok, false); assert.equal(h.native.length, 0); assert.equal(h.sandbox.computerClarifications.state(), null);
});

test('unknown writable field focus/navigation is automatic but a text purpose grant is explicit, task-local and not a send grant', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_click';
  assert.equal((await h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request)).ok, true);
  assert.equal(h.context.fieldScopes.diagnostics().purposeConfirmed, 0);
  h.request.toolName = 'computer_type_text';
  h.sandbox.computerActionReviews = createComputerActionReviews();
  const opened = deferred(), decision = deferred(); let options;
  h.sandbox.dialog = { showMessageBox: value => { options = value; opened.resolve(); return decision.promise; } };
  const pending = h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'ordinary draft' }, h.request);
  await new Promise(resolve => setImmediate(resolve)); const review = h.sandbox.computerActionReviews.state(); assert.ok(review);
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  await bounded(opened.promise); assert.equal(options.title, '确认输入框用途'); assert.match(options.buttons[1], /本任务此框普通编辑/); assert.match(options.detail, /本任务内所有普通输入框都不再逐个询问/); assert.match(options.detail, /不用于密码或验证码/);
  decision.resolve({ response: 1 }); assert.equal((await bounded(pending)).ok, true);
  assert.equal(h.context.fieldScopes.diagnostics().purposeConfirmed, 1);
  h.sandbox.dialog = { showMessageBox: () => { throw Error('same ordinary draft must not ask again'); } };
  assert.equal((await h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'revised draft' }, h.request)).ok, true);
  h.request.toolName = 'computer_hotkey'; const sendDecision = holdNativeDecision(h);
  const sending = h.sandbox.handleComputerToolRequest({ combo: 'ENTER' }, h.request);
  await new Promise(resolve => setImmediate(resolve)); const sendReview = h.sandbox.computerActionReviews.state(); assert.ok(sendReview);
  h.sandbox.computerActionReviews.acknowledge({ sessionId: sendReview.sessionId, reviewRef: sendReview.ref, acknowledged: true });
  sendDecision.answer(); assert.equal((await bounded(sending)).status, 'cancelled'); assert.equal(h.actions.length, 3);
});

test('native draft role allows ordinary text but Enter and save still require confirmation', async () => {
  for (const combo of ['ENTER', 'CTRL+S']) {
    const h = ordinaryFieldFixture('message_draft'); h.request.toolName = 'computer_type_text';
    assert.equal((await h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'ordinary draft' }, h.request)).ok, true);
    h.request.toolName = 'computer_hotkey'; h.sandbox.computerActionReviews = createComputerActionReviews();
    const decision = holdNativeDecision(h);
    const running = h.sandbox.handleComputerToolRequest({ combo }, h.request);
    await new Promise(resolve => setImmediate(resolve)); const review = h.sandbox.computerActionReviews.state(); assert.ok(review);
    h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
    decision.answer(); assert.equal((await bounded(running)).status, 'cancelled'); assert.equal(h.actions.length, 1);
  }
});

test('confirmed draft Enter can rebind a rebuilt native field only when the logical recipient context matches', async () => {
  for (const change of [false, true]) {
    const h = ordinaryFieldFixture('message_draft'); h.request.toolName = 'computer_hotkey';
    h.sandbox.computerActionReviews = createComputerActionReviews();
    const decision = holdNativeDecision(h);
    const original = h.sandbox.runWindowsInputScript;
    h.sandbox.runWindowsInputScript = async (mode, target, options) => {
      if (mode !== 'focus') return original(mode, target, options);
      const rebound = { ...h.hit, runtimeId: [42, 99], fieldContext: { ...h.hit.fieldContext,
        contextHash: change ? 'c'.repeat(64) : h.hit.fieldContext.contextHash } };
      return { ok: true, focusRestored: true, restoredFocusTarget: rebound };
    };
    const running = h.sandbox.handleComputerToolRequest({ combo: 'ENTER' }, h.request);
    await new Promise(resolve => setImmediate(resolve)); const review = h.sandbox.computerActionReviews.state(); assert.ok(review);
    h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
    decision.answer(1); const result = await bounded(running);
    assert.equal(result.ok, !change); assert.equal(h.actions.length, change ? 0 : 1);
    if (!change) assert.deepEqual(Array.from(h.actions[0].expectedTargets[0].runtimeId), [42, 99]);
  }
});

test('named Close and unlabelled physical caption corner wait for review without input; dialog shows actual screen coordinates', async () => {
  for (const corner of [false, true]) {
    const h = pixelFixture(corner ? '' : '关闭');
    h.context.binding.windowRect = { x: -800, y: 20, width: 600, height: 500 };
    h.context.binding.dpi = 144;
    h.context.mapping = { kind: 'zoom', screenRect: { x: -250, y: 30, width: 40, height: 40 } };
    h.sandbox.mapComputerInputAction = () => ({ type: 'click', point: { screenX: -220, screenY: 40 } });
    h.sandbox.computerActionReviews = createComputerActionReviews();
    const opened = deferred(), native = deferred(); let options;
    h.sandbox.dialog = { showMessageBox: value => { options = value; opened.resolve(); return native.promise; } };
    const running = h.sandbox.handleComputerToolRequest({ x: 750, y: 250 }, h.request);
    await new Promise(resolve => setImmediate(resolve));
    const review = h.sandbox.computerActionReviews.state(); assert.ok(review); assert.equal(h.calls.length, 0);
    h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
    await bounded(opened.promise);
    assert.match(options.detail, /\(-220, 40\)/); assert.doesNotMatch(options.detail, /undefined/);
    assert.match(options.detail, corner ? /窗口右上角/ : /关闭、退出/);
    assert.equal(options.defaultId, 0); native.resolve({ response: 0 });
    assert.equal((await bounded(running)).status, 'cancelled'); assert.equal(h.calls.length, 0);
  }
});

test('caption corner without native identity cannot execute or ask to override; irreversible policy still wins', async () => {
  for (const label of ['', '转账']) {
    const h = pixelFixture(label); h.context.binding.windowRect = { x: 0, y: 0, width: 600, height: 500 }; h.context.binding.dpi = 96;
    h.sandbox.mapComputerInputAction = () => ({ type: 'click', point: { screenX: 590, screenY: 10 } });
    const original = h.sandbox.runWindowsInputScript;
    h.sandbox.runWindowsInputScript = async (...args) => ({ ...await original(...args), runtimeId: [] });
    h.sandbox.dialog = { showMessageBox: async () => { throw Error('must not confirm an unbound target'); } };
    assert.equal((await h.sandbox.handleComputerToolRequest({ x: 980, y: 20 }, h.request)).status, 'blocked');
    assert.equal(h.calls.length, 0);
  }
});

test('UIA Close invocation uses the same review and cannot bypass pointer protections', async () => {
  const h = pixelFixture('关闭窗口'); h.sandbox.computerActionReviews = createComputerActionReviews();
  h.context.uiaSnapshotToken = 'd'.repeat(48);
  h.sandbox.desktopToolSnapshots.peek = () => ({ sourceId: h.context.binding.sourceId,
    elements: new Map([[1, { controlType: 'ControlType.Button', name: '关闭窗口', isPassword: false }]]) });
  h.sandbox.handleDesktopToolAction = async () => { throw Error('UIA must not invoke before approval'); };
  const decision = holdNativeDecision(h);
  const running = h.sandbox.handleComputerToolRequest({ ref: 1 }, { ...h.request, toolName: 'computer_invoke_element' });
  await new Promise(resolve => setImmediate(resolve)); const review = h.sandbox.computerActionReviews.state();
  assert.ok(review); assert.equal(h.calls.length, 0);
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  decision.answer(); assert.equal((await bounded(running)).status, 'cancelled'); assert.equal(h.calls.length, 0);
});

test('issued pointer geometry survives failed recapture without labels or a second input', async () => {
  const h = pixelFixture('无害私聊标题'); const logs = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  h.context.mapping = { kind: 'zoom', imageWidth: 1100, imageHeight: 550, screenRect: { x: -600, y: 80, width: 300, height: 150 } };
  let captures = 0;
  h.sandbox.captureComputerWindowObservation = async () => { captures++; return { ok: false, status: 'target_closed', error: 'private-path' }; };
  const result = await h.sandbox.handleComputerToolRequest({ x: 500, y: 500 }, h.request);
  assert.equal(result.status, 'uncertain'); assert.equal(result.uncertain, true); assert.equal(h.calls.length, 1); assert.equal(captures, 1);
  const log = logs.join('\n'); assert.match(log, /view=zoom; norm=500,500/); assert.match(log, /screen=10,20/);
  assert.match(log, /Computer post-input observation failed.*reason=target_closed/);
  assert.doesNotMatch(log, /无害私聊标题|private-path|base64/);
});

test('correlated tool stages include rejected input coordinates but never the proposed text or arbitrary exception', async () => {
  for (const thrown of [false, true]) {
    const h = pixelFixture('Ordinary'); const logs = []; h.sandbox.log = (...values) => logs.push(values.join(' '));
    h.sandbox.runWindowsInputScript = async mode => {
      if (mode === 'execute') { h.calls.push('execute'); if (thrown) throw Error('PRIVATE error with body');
        return { ok: false, status: 'rejected', error: 'text_target_not_safe' }; }
      return { ok: true };
    };
    const result = await h.sandbox.handleComputerToolRequest({ x: 500, y: 500, text: 'PRIVATE draft' }, h.request);
    assert.equal(result.ok, false); assert.equal(h.calls.length, 1);
    const joined = logs.join('\n'); assert.match(joined, /"event":"tool_start"/);
    // A helper that refuses before pressing anything hands the step back; only a throw (which
    // proves nothing about the window) still ends the run here.
    assert.match(joined, thrown ? /"event":"task_stop"/ : /Computer step rolled back status=text_target_not_safe/);
    assert.match(joined, thrown ? /"event":"tool_throw"/ : /Computer pointer rejected.*screen=10,20/);
    assert.doesNotMatch(joined, /PRIVATE/);
  }
});

test('pre-input hit rejection writes the real view dimensions and geometry to local logs without input or content', async () => {
  const h = pixelFixture('Ordinary'), logs = []; h.sandbox.log = (...values) => logs.push(values.join(' '));
  h.context.mapping = { kind: 'zoom', imageWidth: 1100, imageHeight: 550 }; h.context.binding.imageWidth = 800;
  h.sandbox.runWindowsInputScript = async mode => { assert.equal(mode, 'hitTest');
    return { ok: false, status: 'point_obscured', error: 'PRIVATE window name', geometry: { foreground: true, pointInClient: true } }; };
  const refused = await h.sandbox.handleComputerToolRequest({ x: 500, y: 500 }, h.request);
  // A covered point sends nothing, so it must not end the task: the step is refunded and
  // the model gets a chance to close the covering window or pick another point.
  assert.equal(refused.status, 'point_obscured'); assert.equal(refused.stepConsumed, false);
  assert.match(refused.error, /盖住/);
  assert.equal(h.calls.length, 0); assert.equal(h.geometryCalls[0].imageWidth, 1100);
  const joined = logs.join('\n'); assert.match(joined, /Computer geometry diagnostic.*1100.*550/); assert.doesNotMatch(joined, /PRIVATE/);
});

test('a native request in flight is not issued-input evidence; refused and uncertain receipts remain distinct', async () => {
  for (const uncertain of [false, true]) {
    const h = confirmationFixture(); h.sandbox.dialog = { showMessageBox: async () => ({ response: 1 }) };
    const original = h.sandbox.runWindowsInputScript;
    h.sandbox.runWindowsInputScript = async (mode, ...args) => mode !== 'execute' ? original(mode, ...args)
      : { ok: false, status: uncertain ? 'uncertain' : 'rejected', uncertain,
        error: uncertain ? 'input_uncertain' : 'confirmation_target_invalid' };
    const result = await h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
    assert.equal(result.status, uncertain ? 'uncertain' : 'rejected');
    assert.equal(h.geometryCalls.at(-1).inputIssued, uncertain ? null : false);
    assert.equal(h.context.nativeInputOutcome, uncertain ? 'uncertain' : 'not_issued');
  }
});

test('UIA attempted failure without definite delivery evidence stays unknown rather than claiming no input', async () => {
  const h = host(); h.context.uiaSnapshotToken = 'd'.repeat(48);
  h.sandbox.desktopToolSnapshots.peek = () => ({ sourceId: h.context.binding.sourceId,
    elements: new Map([[1, { controlType: 'ControlType.Button', name: 'Ordinary', isPassword: false }]]) });
  h.sandbox.handleDesktopToolAction = async (_args, _kind, _request, options) => {
    options.onInputIssued(); return { ok: false, status: 'failed' };
  };
  assert.equal((await h.sandbox.handleComputerToolRequest({ ref: 1 }, { ...h.request, toolName: 'computer_invoke_element' })).ok, false);
  assert.equal(h.context.nativeInputOutcome, 'uncertain'); assert.equal(h.calls.length, 0);
});

test('danger-coordinate sensitive target asks for confirmation instead of stopping', async () => {
  const h = pixelFixture('Account');
  const native = deferred(), opened = deferred(); let options;
  h.sandbox.computerActionReviews = createComputerActionReviews();
  h.sandbox.dialog = { showMessageBox: value => { options = value; opened.resolve(); return native.promise; } };
  const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await new Promise(resolve => setImmediate(resolve));
  const review = h.sandbox.computerActionReviews.state();
  assert.ok(review, 'a sensitive target must raise a review card');
  assert.equal(h.context.terminalStatus, undefined, 'the session must stay alive while the user decides');
  assert.equal(h.calls.length, 0);
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  await bounded(opened.promise);
  assert.equal(options.defaultId, 0); assert.equal(options.cancelId, 0);
  assert.equal(options.buttons[1], '仅允许这一步');
  assert.match(options.detail, /账户、安全或隐私/);
  native.resolve({ response: 1 });
  const result = await bounded(running);
  assert.equal(result.ok, true);
  assert.equal(h.calls.length, 1);
  assert.equal(h.context.terminalStatus, undefined);
});

test('danger-coordinate an empty edit field asks for confirmation with its own wording', async () => {
  // 2026-10-12 real run: clicking an empty text box hard-stopped the whole task
  // ("坐标命中不可逆目标"), because the unlabelled-edit fallback sat in the
  // irreversible tier. Ordinary empty search/chat boxes are common; the fallback is
  // now a confirmation whose wording names the actual situation.
  const h = pixelFixture('', { controlType: 'ControlType.Edit' });
  const native = deferred(), opened = deferred(); let options;
  h.sandbox.computerActionReviews = createComputerActionReviews();
  h.sandbox.dialog = { showMessageBox: value => { options = value; opened.resolve(); return native.promise; } };
  const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await new Promise(resolve => setImmediate(resolve));
  const review = h.sandbox.computerActionReviews.state();
  assert.ok(review, 'an empty edit must raise a review card, not a hard stop');
  assert.equal(h.context.terminalStatus, undefined, 'the session must stay alive while the user decides');
  assert.equal(h.calls.length, 0);
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  await bounded(opened.promise);
  assert.match(options.detail, /用途无法确认的输入框/);
  assert.doesNotMatch(options.detail, /账户、安全或隐私/);
  native.resolve({ response: 1 });
  const result = await bounded(running);
  assert.equal(result.ok, true);
  assert.equal(h.calls.length, 1);
  assert.equal(h.context.terminalStatus, undefined);
});

test('an accepted confirmation restores the target window automatically, then proceeds', async () => {
  // The confirmation flow (workspace card + native dialog) is what pushes the workbench
  // in front of the target. Asking the user to switch back by hand was redundant; the
  // step now restores the target with the same helper the task start uses.
  const h = pixelFixture('Account');
  h.sandbox.computerActionReviews = createComputerActionReviews();
  const native = deferred(), opened = deferred();
  h.sandbox.dialog = { showMessageBox: () => { opened.resolve(); return native.promise; } };
  const modes = [];
  let confirmed = false, restored = false, rechecks = 0;
  // Pre-confirmation binding checks must pass; only after the dialog closes does the
  // target count as "behind the workbench" until the automatic focus restores it.
  h.sandbox.inspectComputerTargetBinding = async () => {
    if (!confirmed) return { ok: true };
    rechecks += 1;
    return restored ? { ok: true } : { ok: false, status: 'target_not_foreground' };
  };
  const input = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (mode, ...rest) => {
    modes.push(mode);
    if (mode === 'focus') { restored = true; return { ok: true, foreground: true }; }
    return input(mode, ...rest);
  };
  const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await new Promise(resolve => setImmediate(resolve));
  const review = h.sandbox.computerActionReviews.state();
  assert.ok(review, 'a sensitive target must raise a review card');
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  await bounded(opened.promise);
  confirmed = true;
  native.resolve({ response: 1 });
  const result = await bounded(running);
  assert.equal(result.ok, true, 'the step must continue once the window is restored');
  assert.equal(modes.filter(mode => mode === 'focus').length, 1, 'exactly one automatic focus attempt');
  assert.ok(rechecks >= 2, 'detect + verify after the automatic focus (extra host checks may follow)');
  assert.equal(h.calls.filter(call => call === 'execute').length, 1);
  assert.equal(h.context.terminalStatus, undefined);
});

test('a refused automatic focus falls back to manual guidance and still proceeds', async () => {
  const h = pixelFixture('Account');
  h.sandbox.computerActionReviews = createComputerActionReviews();
  const native = deferred(), opened = deferred();
  h.sandbox.dialog = { showMessageBox: () => { opened.resolve(); return native.promise; } };
  const modes = [];
  let confirmed = false, rechecks = 0;
  h.sandbox.inspectComputerTargetBinding = async () => {
    if (!confirmed) return { ok: true };
    rechecks += 1;
    // 1st: behind the workbench; 2nd: the automatic focus was refused; 3rd (inside the
    // manual wait): the user switched back by hand.
    return rechecks >= 3 ? { ok: true } : { ok: false, status: 'target_not_foreground' };
  };
  const input = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (mode, ...rest) => {
    modes.push(mode);
    return mode === 'focus' ? { ok: false, status: 'target_focus_denied' } : input(mode, ...rest);
  };
  const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await new Promise(resolve => setImmediate(resolve));
  const review = h.sandbox.computerActionReviews.state();
  assert.ok(review, 'a sensitive target must raise a review card');
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  await bounded(opened.promise);
  confirmed = true;
  native.resolve({ response: 1 });
  const result = await bounded(running);
  assert.equal(result.ok, true, 'the manual fallback must still allow the step');
  assert.equal(modes.filter(mode => mode === 'focus').length, 1, 'no repeated focus attempts');
  assert.equal(h.calls.filter(call => call === 'execute').length, 1);
});

test('danger-coordinate a two-app GUI clipboard control is stopped on the pixel path', async () => {
  // The two-app clipboard guard answers 'blocked' for a label the policy word lists know
  // nothing about. Before 2026-10-13 the hard-stop site filtered on
  // `reason === 'irreversible'`, so a GUI Copy/Paste control executed silently. This drives
  // the real execution path (not just the classifier) to keep that wiring honest.
  const h = pixelFixture('粘贴');
  h.context.applicationScopes = new Map();
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'blocked');
  assert.equal(h.calls.length, 0, 'no native input may be issued');
  assert.equal(h.context.terminalStatus, 'blocked');
  assert.match(h.context.lastSafetyMessage, /剪贴板/);
});

test('danger-coordinate a refused sensitive target stops with a readable cause', async () => {
  const h = pixelFixture('安全中心');
  h.sandbox.computerActionReviews = createComputerActionReviews();
  const native = deferred(), opened = deferred();
  h.sandbox.dialog = { showMessageBox: () => { opened.resolve(); return native.promise; } };
  const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await new Promise(resolve => setImmediate(resolve));
  const review = h.sandbox.computerActionReviews.state();
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  await bounded(opened.promise);
  native.resolve({ response: 0 });
  const result = await bounded(running);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'cancelled');
  assert.equal(h.calls.length, 0);
  assert.equal(h.context.terminalStatus, 'blocked');
  assert.match(h.context.lastSafetyMessage, /账户、安全或隐私/);
});

test('a named miss scrolls the list and clicks the row once it appears', async () => {
  // The list only exposes the rows it is showing, so a name that is scrolled out of view
  // resolves after one scroll instead of becoming a dead end for the model.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  let lookups = 0;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll:' + options.action.direction : 'execute');
      return { ok: true };
    }
    lookups += 1;
    if (lookups === 1) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    return { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
      runtimeId: [42, 7], processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { x: 0, y: 0, target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.calls, ['scroll:up', 'execute']);
});

test('the named-target sweep goes up first, then down, and still refunds the miss', async () => {
  // 2026-10-19: the row was above the viewport, the helper only scrolled down, and three downward
  // retries pushed it further away until the model gave up. Sweep up first, then come back down.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  const directions = [];
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') {
      if (options?.action?.type === 'scroll') directions.push(options.action.direction);
      return { ok: true };
    }
    return { ok: false, status: 'rejected', error: 'named_target_missing' };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { x: 0, y: 0, target_text: '文件传输助手' }, h.request));
  assert.equal(result.status, 'named_target_missing');
  assert.equal(result.stepConsumed, false);
  assert.deepEqual(directions, ['up', 'up', 'up', 'down', 'down', 'down', 'down']);
  assert.match(result.error, /上下滚动查找 7 次/);
});

test('a named target the window does not show is refunded instead of killing the run', async () => {
  // 2026-10-18: the model sent target_text with x/y=0, the helper threw
  // named_target_missing (the row was scrolled out of view) and the generic 'rejected'
  // status ended the whole task at step 1. A miss on a name sends nothing, so it must be
  // retryable and say what to do instead.
  for (const [nativeError, expected] of [['named_target_missing', 'named_target_missing'],
    ['named_target_ambiguous', 'named_target_ambiguous'], ['named_target_invalid', 'named_target_invalid']]) {
    const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
    h.sandbox.runWindowsInputScript = async mode => (mode === 'execute' ? { ok: true }
      : { ok: false, status: 'rejected', error: nativeError });
    const result = await bounded(h.sandbox.handleComputerToolRequest(
      { x: 0, y: 0, target_text: '文件传输助手' }, h.request));
    assert.equal(result.ok, false, nativeError);
    assert.equal(result.status, expected, nativeError);
    assert.equal(result.stepConsumed, false, nativeError);
    assert.match(result.error, nativeError === 'named_target_missing' ? /没有点击目标条目/ : /没有输入/, nativeError);
    assert.equal(h.calls.length, 0, nativeError);
  }
});

test('a window that could not be read is swept like a miss instead of being called absent', async () => {
  // The hole in the walk may simply be a subtree that scrolled away: one more sweep is
  // cheaper than telling the model the row does not exist and sending it down a dead end.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  let lookups = 0;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll:' + options.action.direction : 'execute');
      return { ok: true };
    }
    lookups += 1;
    if (lookups === 1) return { ok: false, status: 'rejected', error: 'named_target_unreadable', namedScan: 'unreadable' };
    return { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
      runtimeId: [42, 7], processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { x: 0, y: 0, target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(lookups, 2);
  assert.deepEqual(h.calls, ['scroll:up', 'execute']);
});

test('an unreadable window says so honestly instead of claiming the row is gone', async () => {
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.runWindowsInputScript = async mode => (mode === 'execute' ? { ok: true }
    : { ok: false, status: 'rejected', error: 'named_target_unreadable', namedScan: 'unreadable' });
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { x: 0, y: 0, target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'named_target_unreadable');
  assert.equal(result.stepConsumed, false);
  assert.match(result.error, /没读全/);
  assert.match(result.error, /不能断定它不存在/);
  assert.doesNotMatch(result.error, /找不到写着这个名字/);
  assert.equal(h.calls.length, 0);
});

test('a sweep that ran out of node budget admits the scan was incomplete', async () => {
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.runWindowsInputScript = async mode => (mode === 'execute' ? { ok: true }
    : { ok: false, status: 'rejected', error: 'named_target_missing', namedScan: 'incomplete' });
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { x: 0, y: 0, target_text: '文件传输助手' }, h.request));
  assert.equal(result.status, 'named_target_missing');
  assert.match(result.error, /节点预算用尽没走完/);
});
test('the sweep hands the name to the window search box and clicks the row it finds', async () => {
  // 2026-10-19: a row that is neither scrolled out of view nor exposed before the sweep has one
  // more honest path - the window own search box. The host types the name once (never ENTER) and
  // then re-runs the very same verified lookup instead of guessing a coordinate.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  let typed = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll:' + options.action.direction : 'execute');
      return { ok: true };
    }
    if (mode === 'search') {
      h.calls.push('search:' + options?.action?.type);
      if (options?.action?.type === 'query') typed = true;
      return { ok: true };
    }
    if (!typed) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    return { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
      runtimeId: [42, 7], processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { x: 0, y: 0, target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.calls, ['scroll:up', 'scroll:up', 'scroll:up', 'scroll:down', 'scroll:down',
    'scroll:down', 'scroll:down', 'search:query', 'execute']);
});

test('a name the sweep and the search box both miss is refunded and the panel is closed', async () => {
  // The search box is a last resort, not a loop: one query, one dismissal, one honest refund.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'search') { h.calls.push('search:' + options?.action?.type); return { ok: true }; }
    if (mode === 'execute') { h.calls.push('execute'); return { ok: true }; }
    return { ok: false, status: 'rejected', error: 'named_target_missing' };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { x: 0, y: 0, target_text: '文件传输助手' }, h.request));
  assert.equal(result.status, 'named_target_missing');
  assert.equal(result.stepConsumed, false);
  assert.match(result.error, /搜索框/);
  assert.match(result.error, /没有点击目标条目/);
  assert.equal(h.calls.filter(name => name === 'search:query').length, 1);
  assert.equal(h.calls.filter(name => name === 'search:dismiss').length, 1);
});

test('an interrupted named sweep reports actual attempts without claiming a search or seven scrolls', async () => {
  for (const phase of ['first_scroll', 'search_refused']) {
    const h = pixelFixture('PRIVATE contact', { controlType: 'ControlType.ListItem' });
    const logs = [];
    h.sandbox.log = (...v) => logs.push(v.join(' '));
    h.sandbox.scrollForNamedTarget = async () => { h.calls.push('scroll'); return phase !== 'first_scroll'; };
    h.sandbox.searchForNamedTarget = async () => { h.calls.push('search'); return false; };
    h.sandbox.runWindowsInputScript = async mode => {
      assert.equal(mode, 'hitTest');
      return { ok: false, status: 'named_target_missing' };
    };
    const result = await bounded(h.sandbox.handleComputerToolRequest({ target_text: 'PRIVATE contact' }, h.request));
    assert.equal(result.status, 'named_target_missing', JSON.stringify(result));
    assert.equal(result.stepConsumed, false);
    assert.match(result.error, /没有点击目标条目/);
    if (phase === 'first_scroll') {
      assert.deepEqual(h.calls, ['scroll', 'ocr'], 'the existing read-only OCR fallback is retained');
      assert.match(result.error, /查找 0 次（尝试 1 次）；未尝试窗口搜索/);
    } else {
      assert.equal(h.calls.filter(v => v === 'scroll').length, 7);
      assert.equal(h.calls.filter(v => v === 'search').length, 1);
      assert.match(result.error, /查找 7 次（尝试 7 次）；已尝试窗口搜索，但未取得查询投递回执/);
    }
    const costs = logs.filter(v => v.includes('Computer named lookup cost'));
    assert.equal(costs.length, 1);
    assert.doesNotMatch(costs[0], /PRIVATE|contact/);
  }
});

test('persistent foreign occlusion refuses each pointer gesture with no input or search recovery', async () => {
  for (const type of ['click', 'double_click', 'scroll', 'drag']) {
    const h = pixelFixture('Ordinary');
    h.request.toolName = 'computer_' + type;
    const point = { x: 10, y: 20, screenX: 10, screenY: 20 };
    h.sandbox.mapComputerInputAction = () => ({ type, point, start: point, end: point });
    h.sandbox.runWindowsInputScript = async mode => {
      assert.equal(mode, 'hitTest', 'no input helper may run while foreign occlusion persists');
      return { ok: false, status: 'point_obscured', ownPopup: false, obscuredBy: 'foreign' };
    };
    h.sandbox.scrollForNamedTarget = async () => { assert.fail('occlusion is not a missing name'); };
    h.sandbox.searchForNamedTarget = async () => { assert.fail('occlusion cannot authorize query input'); };
    const result = await bounded(h.sandbox.handleComputerToolRequest(
      { x: 10, y: 20, start_x: 10, start_y: 20, end_x: 30, end_y: 40 }, h.request));
    assert.equal(result.status, 'point_obscured', JSON.stringify(result));
    assert.equal(result.stepConsumed, false);
    assert.equal(h.calls.length, 0);
  }
});
test('a probe that lands on some other row is a miss, never the click', async () => {
  // 2026-10-22 run 44b1e77852ee: the model asked for 文件传输助手 by name only. After the sweep typed
  // the query, the next hit test returned ok with a ListItem under the probe point, the loop read that
  // as 'found', and the step died with 按名字命中的控件没有回传坐标. The probe is never the click: no
  // namedPoint means the helper placed no row, so this is still a miss and it is refundable.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  let typed = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'search') {
      if (options?.action?.type === 'query') { typed = true; h.calls.push('search:query'); return { ok: true }; }
      h.calls.push('search:' + options?.action?.type); return { ok: true };
    }
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll:' + options.action.direction : 'execute');
      return { ok: true };
    }
    if (!typed) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    return { ok: true, available: true, enabled: true, processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('搜索聊天记录').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'named_target_missing');
  assert.equal(result.stepConsumed, false);
  assert.match(result.error, /探针/);
  assert.equal(h.calls.filter(name => name === 'execute').length, 0);
  assert.equal(h.calls.filter(name => name === 'search:query').length, 1);
  assert.equal(h.calls.filter(name => name === 'search:dismiss').length, 1);
});

test('a probe the helper places by name clicks the row it measured', async () => {
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  let typed = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'search') {
      if (options?.action?.type === 'query') typed = true;
      h.calls.push('search:' + options?.action?.type); return { ok: true };
    }
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll' : 'execute');
      return { ok: true };
    }
    if (!typed) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    return { ok: true, available: true, enabled: true, processId: 1, isPassword: false,
      namedPoint: { x: 640, y: 480 },
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.calls.filter(name => name === 'execute').length, 1);
});

test('a name no control carries is found in the picture and clicked there', async () => {
  // WeChat draws its own list rows, so the row can be visible in the picture while no control
  // exports its name. The local OCR reads that same picture - no extra model round trip - and
  // the point it names is hit-tested again, so it cannot silently land on another row.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  const executed = [];
  let typed = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'search') {
      if (options?.action?.type === 'query') typed = true;
      h.calls.push('search:' + options?.action?.type); return { ok: true };
    }
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll' : 'execute');
      if (options?.action?.type !== 'scroll' && options?.action?.point) executed.push(options.action.point);
      return { ok: true };
    }
    if (!typed) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    // The helper found a row under the sweep probe but measured no point for the name, which is
    // exactly the case that used to end as a miss while the row was plainly visible.
    return { ok: true, available: true, enabled: true, processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  let ocrAsked = null;
  h.sandbox.computerOcr.findTextPoint = async request => {
    ocrAsked = request;
    return { ok: true, status: 'text_found', point: { screenX: 640, screenY: 480 },
      result: { ok: true, status: 'text_found', rule: 'exact', matches: 1, ms: 140,
        imageWidth: 1578, imageHeight: 1009 } };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(ocrAsked.text, '文件传输助手');
  assert.equal(h.calls.filter(name => name === 'execute').length, 1);
  // The click is the point the fallback measured, not the probe that missed.
  assert.equal(JSON.stringify(executed), JSON.stringify([{ x: 640, y: 480 }]));
});

test('when the picture carries no such text either, the step is still a refundable miss', async () => {
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  let typed = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'search') {
      if (options?.action?.type === 'query') typed = true;
      h.calls.push('search:' + options?.action?.type); return { ok: true };
    }
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll' : 'execute');
      return { ok: true };
    }
    if (!typed) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    return { ok: true, available: true, enabled: true, processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('搜索聊天记录').toString('base64') };
  };
  let asked = 0;
  h.sandbox.computerOcr.findTextPoint = async () => {
    asked += 1;
    return { ok: false, status: 'text_missing', point: null,
      result: { ok: false, status: 'text_missing', rule: 'none', matches: 0, ms: 120,
        imageWidth: 1578, imageHeight: 1009 } };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'named_target_missing');
  assert.equal(result.stepConsumed, false);
  console.log('DEBUG_RESULT', JSON.stringify(result));
  assert.equal(asked, 1);
  // The message has to name the third attempt, or the operator cannot tell a miss from a bug.
  assert.match(result.error, /文字识别/);
  assert.equal(h.calls.filter(name => name === 'execute').length, 0);
});
test('a drag that starts on message content sends nothing and refunds the step', async () => {
  // 2026-10-18 run 712b43e9bb85 dragged inside the chat area and the user reported
  // "不知道在拖动什么东西": a content-area drag selects text or moves the item, so the
  // host refuses before input and the engine may retry with scroll or a click.
  const h = pixelFixture('消息内容', { controlType: 'ControlType.ListItem' });
  h.sandbox.mapComputerInputAction = () => ({ type: 'drag',
    start: { x: 10, y: 20, screenX: 10, screenY: 20 }, end: { x: 10, y: 60, screenX: 10, screenY: 60 } });
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { start_x: 5, start_y: 5, end_x: 5, end_y: 15, duration_ms: 300 }, { ...h.request, toolName: 'computer_drag' }));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'drag_target_unsafe');
  assert.equal(result.stepConsumed, false);
  assert.equal(h.calls.length, 0);
});

test('C4 a refused coordinate step records the whole geometry chain and keeps it out of the model result', async () => {
  const h = confirmationFixture();
  const nativeGeometry = { windowRect: { x: 1000, y: 60, width: 816, height: 601 },
    clientRect: { x: 1000, y: 100, width: 800, height: 561 },
    monitorRect: { x: 0, y: 0, width: 2560, height: 1440 }, dpi: 144,
    requestedX: 1399, requestedY: 380, pointInWindow: true, pointInClient: false, foreground: true };
  h.sandbox.runWindowsInputScript = async mode => (mode === 'hitTest'
    ? { ok: false, status: 'point_outside_client', error: 'point_outside_client', geometry: nativeGeometry }
    : { ok: true });
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 500, y: 500 }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'point_outside_client'); assert.equal(result.stepConsumed, false);
  assert.equal(h.geometryCalls.length, 1);
  const seen = h.geometryCalls[0];
  assert.equal(seen.stage, 'point_outside_client');
  assert.equal(seen.request.normX, 500); assert.equal(seen.request.normY, 500);
  assert.equal(seen.native.clientRect.x, 1000);
  assert.equal(seen.native.pointInClient, false);
  // The diagnosis is for the user, never for the model: the tool result stays as small
  // as it was, carrying only the status and its message.
  const flat = JSON.stringify(result);
  for (const leak of ['clientRect', 'windowRect', 'monitorRect', 'dpi', 'pointInClient', '1399']) {
    assert.equal(flat.includes(leak), false, leak);
  }
  assert.deepEqual(Object.keys(result).sort(), ['error', 'ok', 'status', 'stepConsumed']);
});

test('C4 a refused coordinate step without native geometry still records what the host knew', async () => {
  const h = confirmationFixture();
  h.sandbox.runWindowsInputScript = async mode => (mode === 'hitTest'
    ? { ok: false, status: 'target_dpi_changed', error: 'target_dpi_changed' } : { ok: true });
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 10, y: 20 }, h.request));
  assert.equal(result.ok, false); assert.equal(result.status, 'target_dpi_changed');
  assert.equal(h.geometryCalls.length, 1);
  assert.equal(h.geometryCalls[0].stage, 'target_dpi_changed');
  assert.equal(h.geometryCalls[0].native, undefined);
});

test('C3b1 review cannot authorize a changed foreground target even after positive native confirmation', async () => {
  const h = await realReviewFixture(); h.ack(); await bounded(h.opened.promise);
  h.sandbox.inspectComputerTargetBinding = async () => ({ ok: false, status: 'target_changed' });
  h.native.resolve({ response: 1 }); assert.equal((await bounded(h.running)).ok, false);
  assert.equal(h.calls.length, 0); assert.equal(h.sandbox.computerActionReviews.state(), null);
});

test('C3b2 commit step publishes explicit unreadable submit evidence without widening the card', async () => {
  const h = host(); h.context.activeRequestId = h.request.requestId;
  h.sandbox.computerActionReviews = createComputerActionReviews(); h.sandbox.pendingSubmitEvidence = null;
  const decision = holdNativeDecision(h);
  const pending = h.sandbox.confirmComputerAction(h.context, '快捷键 CTRL+S', { label: '保存', isPassword: false });
  await new Promise(resolve => setImmediate(resolve));
  const review = h.sandbox.computerActionReviews.state(); assert.ok(review);
  // The C3b1 card contract is untouched: no extra key, still proposal-only.
  assert.equal(review.evidence, 'proposed-action-only');
  assert.deepEqual(Object.keys(review).sort(),
    ['action', 'controlLabel', 'evidence', 'expiresAtMs', 'proposedText', 'ref', 'sessionId', 'sourceLabel', 'windowTitle'].sort());
  const published = h.sandbox.pendingSubmitEvidence;
  assert.equal(published.commit, 'save');
  assert.equal(published.evidence.recipient.grade, 'verified');
  assert.equal(published.evidence.recipient.control, '保存');
  // No reader ships in this batch, so body and destination stay explicitly unread
  // instead of being guessed from the title or the label.
  assert.equal(published.evidence.body.grade, 'unreadable'); assert.equal(published.evidence.body.digest, '');
  assert.equal(published.evidence.destination.grade, 'unreadable'); assert.equal(published.evidence.destination.path, null);
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  assert.match(decision.options().detail, /本机未读回完整内容/);
  decision.answer(); assert.equal(await bounded(pending), false); // native refusal still stops the task
  assert.equal(h.sandbox.pendingSubmitEvidence, null); // cleared together with the card
});

test('C3b2 non-commit steps and blank targets carry no submit evidence at all', async () => {
  for (const [action, target] of [['输入文本：请发送这条消息', { label: '发送' }], ['快捷键 CTRL+Z', { label: '保存' }],
    ['computer_scroll', { label: '取消' }]]) {
    const h = host(); h.context.activeRequestId = h.request.requestId;
    h.sandbox.computerActionReviews = createComputerActionReviews(); h.sandbox.pendingSubmitEvidence = null;
    const decision = holdNativeDecision(h);
    const pending = h.sandbox.confirmComputerAction(h.context, action, target);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(h.sandbox.computerActionReviews.state(), action);
    assert.equal(h.sandbox.pendingSubmitEvidence, null, action);
    h.sandbox.computerActionReviews.acknowledge({ sessionId: h.sandbox.computerActionReviews.state().sessionId,
      reviewRef: h.sandbox.computerActionReviews.state().ref, acknowledged: true });
    decision.answer(); assert.equal(await bounded(pending), false, action);
  }
});

test('C3b2 a configured body reader turns read-back into verified evidence on the same card', async () => {
  const h = host(); h.context.activeRequestId = h.request.requestId;
  h.sandbox.computerActionReviews = createComputerActionReviews(); h.sandbox.pendingSubmitEvidence = null;
  let reads = 0; const hash = 'a'.repeat(64);
  h.sandbox.selectSubmitAdapter = () => ({ id: 'probe-adapter',
    sources: { recipient: 'uia-label', body: 'win32-plain-text-field', destination: null } });
  h.sandbox.submitEvidenceReads = { body: () => { reads++;
    return { source: 'win32-plain-text-field', textSha256: hash, utf8Bytes: 12, utf16Length: 8, modified: false }; } };
  const decision = holdNativeDecision(h);
  const pending = h.sandbox.confirmComputerAction(h.context, '快捷键 CTRL+S', { label: '保存', isPassword: false });
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  const review = h.sandbox.computerActionReviews.state(); assert.ok(review);
  assert.equal(reads, 1);
  const published = h.sandbox.pendingSubmitEvidence;
  assert.equal(published.commit, 'save');
  assert.equal(published.evidence.body.grade, 'verified');
  assert.equal(published.evidence.body.digest, hash.slice(0, 16)); // short digest only
  assert.equal(published.evidence.body.bytes, 12); assert.equal(published.evidence.body.units, 8);
  // The card body itself still carries no digest and no extra key.
  assert.equal(review.evidence, 'proposed-action-only');
  assert.deepEqual(Object.keys(review).sort(),
    ['action', 'controlLabel', 'evidence', 'expiresAtMs', 'proposedText', 'ref', 'sessionId', 'sourceLabel', 'windowTitle'].sort());
  assert.equal(JSON.stringify(review).includes(hash), false);
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  assert.match(decision.options().detail, /正文读回一致/);
  decision.answer(); assert.equal(await bounded(pending), false);
});

test('C4 review and execution both re-read commit evidence; changed or unreadable body cannot reuse old permission', async () => {
  for (const tool of ['pixel', 'uia']) for (const change of ['stable', 'native-dialog', 'prepare', 'unreadable']) {
    const h = confirmationFixture(); h.sandbox.computerActionReviews = createComputerActionReviews();
    let hash = 'a'.repeat(64), reads = 0, unreadable = false;
    h.sandbox.selectSubmitAdapter = () => ({ id: 'probe-adapter',
      sources: { recipient: 'uia-label', body: 'win32-plain-text-field', destination: null } });
    h.sandbox.submitEvidenceReads = { body: () => { reads++;
      return unreadable ? null : { source: 'win32-plain-text-field', textSha256: hash, utf8Bytes: 12, utf16Length: 8, modified: false }; } };
    const decision = holdNativeDecision(h, () => {
      if (change === 'native-dialog') hash = 'b'.repeat(64);
      if (change === 'unreadable') unreadable = true;
    });
    h.sandbox.computerOverlay.prepare = async () => { if (change === 'prepare') hash = 'b'.repeat(64); return true; };
    let request = h.request, args = { x: 5, y: 5 };
    if (tool === 'uia') {
      request = { ...request, toolName: 'computer_invoke_element' }; args = { ref: 1 };
      h.context.uiaSnapshotToken = 'd'.repeat(48);
      h.sandbox.desktopToolSnapshots.peek = () => ({ sourceId: h.context.binding.sourceId,
        elements: new Map([[1, { controlType: 'ControlType.Button', name: '保存', isPassword: false }]]) });
      h.sandbox.classifyComputerTarget = () => 'confirm';
      h.sandbox.handleDesktopToolAction = async () => { h.calls.push('uia-input'); return { ok: true }; };
    }
    const expiry = h.context.session.get().expiresAtMs;
    const pending = h.sandbox.handleComputerToolRequest(args, request);
    await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
    const review = h.sandbox.computerActionReviews.state(); assert.ok(review, `${tool}/${change}`);
    h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
    decision.answer(1); const result = await bounded(pending);
    assert.equal(result.ok, change === 'stable', `${tool}/${change}`);
    assert.equal(h.calls.length, change === 'stable' ? 1 : 0, `${tool}/${change}`);
    assert.equal(reads, ['stable', 'prepare'].includes(change) ? 3 : 2, `${tool}/${change}`);
    assert.equal(h.context.session.get().expiresAtMs, expiry);
    assert.equal(h.sandbox.computerActionReviews.state(), null);
    assert.equal(h.sandbox.pendingSubmitEvidence, null);
  }
});

test('C4 cancellation during post-confirmation read-back drops late evidence with zero input', async () => {
  const h = confirmationFixture(); h.sandbox.computerActionReviews = createComputerActionReviews();
  const started = deferred(), read = deferred(); let reads = 0;
  const row = { source: 'win32-plain-text-field', textSha256: 'a'.repeat(64), utf8Bytes: 12, utf16Length: 8, modified: false };
  h.sandbox.selectSubmitAdapter = () => ({ id: 'probe-adapter',
    sources: { recipient: 'uia-label', body: 'win32-plain-text-field', destination: null } });
  h.sandbox.submitEvidenceReads = { body: () => { if (++reads === 1) return row; started.resolve(); return read.promise; } };
  h.sandbox.dialog = { showMessageBox: async () => ({ response: 1 }) };
  const pending = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  const review = h.sandbox.computerActionReviews.state();
  h.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  await bounded(started.promise); await bounded(h.sandbox.cancelComputerAssist());
  assert.equal((await bounded(pending)).ok, false); read.resolve(row);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(h.calls.length, 0);
  assert.equal(h.sandbox.pendingSubmitEvidence, null);
});

test('C4 confirmation guidance is bounded by the original request and names the real native button', async () => {
  const h = host(); h.context.activeRequestId = h.request.requestId;
  h.sandbox.activeDesktopToolRequest.expiresAtMs = Date.now() + 12000;
  let scope; const messages = [];
  h.sandbox.publishComputerAssistStatus = (_status, message) => messages.push(message);
  h.sandbox.computerActionReviews.preview = async (_detail, value) => { scope = value; return null; };
  assert.equal(await h.sandbox.confirmComputerAction(h.context, '快捷键 ENTER', { label: '发送' }), false);
  assert.equal(scope.expiresAtMs, h.sandbox.activeDesktopToolRequest.expiresAtMs - 500);
  assert.match(messages.join('\n'), /最多剩余 1[01] 秒/);
  assert.match(messages.join('\n'), /本机弹窗确认一次/);
  assert.doesNotMatch(messages.join('\n'), /卡点【继续】/);
  assert.doesNotMatch(messages.join('\n'), /90 秒内完成/);
});

test('C3b2 a promised read-back that cannot be honoured stops the step before any native dialog', async () => {
  const h = host(); h.context.activeRequestId = h.request.requestId;
  h.sandbox.computerActionReviews = createComputerActionReviews();
  let dialogs = 0; h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  // A half-written adapter: it claims a body read-back but no awaited path is wired
  // for it yet. That is refused outright rather than silently trusted or dropped.
  h.sandbox.selectSubmitAdapter = () => ({ id: 'fixture', sources: { recipient: 'uia-label', body: 'notepad-plus-plus-scintilla', destination: null } });
  h.sandbox.submitEvidenceReads = { body: () => ({ text: 'secret' }) };
  assert.equal(await bounded(h.sandbox.confirmComputerAction(h.context, '快捷键 CTRL+S', { label: '保存' })), false);
  assert.equal(dialogs, 0); assert.equal(h.calls.length, 0);
  assert.equal(h.sandbox.computerActionReviews.state(), null);
  assert.equal(h.sandbox.pendingSubmitEvidence, null);
});

test('B6d late native approval after cancel or pause grants nothing and retains dialog gate until actual close', async () => {
  for (const operation of ['cancel', 'pause']) {
    const h = confirmationFixture(), pending = deferred(), started = deferred(); let options;
    h.sandbox.dialog = { showMessageBox: value => { options = value; started.resolve(); return pending.promise; } };
    const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
    await bounded(started.promise);
    assert.equal(options.defaultId, 0); assert.equal(options.cancelId, 0); assert.ok(options.signal);
    assert.match(options.detail, /屏幕像素位置：\(10, 20\)/); assert.match(options.detail, /授权截止/);
    if (operation === 'cancel') await bounded(h.sandbox.cancelComputerAssist()); else await h.sandbox.pauseComputerAssist();
    assert.equal((await bounded(running)).status, operation === 'cancel' ? 'cancelled' : 'paused');
    assert.equal(options.signal.aborted, true); assert.equal(h.sandbox.computerNativeDialogDepth, 1);
    pending.resolve({ response: 1 }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.sandbox.computerNativeDialogDepth, 0); assert.equal(h.calls.length, 0);
    if (operation === 'pause') { assert.equal(h.context.session.get().status, 'paused'); await h.sandbox.cancelComputerAssist(); }
  }
});

test('B6d precise confirmation carries inspected native identity to the execution helper', async () => {
  const h = confirmationFixture(); let executed;
  h.sandbox.dialog = { showMessageBox: async () => ({ response: 1 }) };
  const original = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = (mode, target, options) => {
    if (mode === 'execute') executed = options.action;
    return original(mode, target, options);
  };
  const deadline = h.context.session.get().expiresAtMs;
  assert.equal((await h.sandbox.handleComputerToolRequest({}, h.request)).ok, true);
  assert.deepEqual(Array.from(executed.expectedTargets[0].runtimeId), [42, 7]);
  assert.equal(executed.expectedTargets[0].processId, 1); assert.equal(h.calls.length, 1);
  assert.equal(h.context.session.get().expiresAtMs, deadline);
});

test('B6d a changed confirmed target is a zero-input refusal: it steps back and a blind retry stays gated', async () => {
  const h = confirmationFixture(); let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  const original = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (action, ...args) => action === 'execute'
    ? { ok: false, status: 'rejected', error: 'confirmation_target_changed' } : original(action, ...args);
  const first = await h.sandbox.handleComputerToolRequest({}, h.request);
  assert.equal(first.ok, false); assert.equal(first.status, 'retry_after_rollback'); assert.equal(first.stepConsumed, false);
  assert.equal(dialogs, 1); assert.equal(h.calls.length, 0); assert.equal(h.context.stepRollbacks, 1);
  assert.equal(h.context.session.get().status, 'active'); assert.equal(h.context.requiresFreshInputInspection, true);
  assert.equal(h.context.terminalStatus, undefined);
  const again = await h.sandbox.handleComputerToolRequest({}, h.request);
  // A blind retry behind the gate is refunded and told what to call; only a model that never
  // inspects burns through the refusal budget and gets the task stopped.
  assert.equal(again.ok, false); assert.equal(again.status, 'fresh_inspection_required'); assert.equal(again.stepConsumed, false);
  assert.equal(dialogs, 1); assert.equal(h.calls.length, 0); assert.equal(h.context.terminalStatus, undefined);
  for (let i = 0; i < 2; i += 1) await h.sandbox.handleComputerToolRequest({}, h.request);
  assert.equal(dialogs, 1); assert.equal(h.calls.length, 0); assert.equal(h.context.terminalStatus, 'blocked');
});

test('B6d missing native identity cannot be confirmed away', async () => {
  const h = confirmationFixture(); let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  const original = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (action, ...args) => { const hit = await original(action, ...args); delete hit.runtimeId; return hit; };
  assert.equal((await h.sandbox.handleComputerToolRequest({}, h.request)).ok, false);
  assert.equal(dialogs, 0); assert.equal(h.context.session.get().status, 'cancelled'); assert.equal(h.calls.length, 0);
  assert.equal((await h.sandbox.handleComputerToolRequest({}, h.request)).status, 'cancelled');
});

test('B6d original deadline and request expiry end an ignored-abort action check without input or retry', async () => {
  const h = host(), pending = deferred();
  h.sandbox.activeDesktopToolRequest.expiresAtMs = Date.now() + 600;
  h.sandbox.inspectComputerTargetBinding = () => pending.promise;
  const result = await bounded(h.sandbox.handleComputerToolRequest({}, h.request));
  assert.equal(result.ok, false); assert.equal(h.context.toolInFlight, false); assert.equal(h.calls.length, 0);
  assert.equal(h.context.session.get().status, 'cancelled');
  pending.resolve({ ok: true }); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.calls.length, 0);
});

test('B6d cancel during pause acknowledgement exits promptly; late ACK cannot acknowledge a successor', async () => {
  const h = host(), pending = deferred(), started = deferred();
  h.sandbox.requestApi = (_route, options) => {
    if (JSON.parse(options.body).operation === 'pause') { started.resolve(); return pending.promise; }
    return { ok: true };
  };
  const pausing = h.sandbox.pauseComputerAssist(); await bounded(started.promise);
  await bounded(h.sandbox.cancelComputerAssist()); assert.equal((await bounded(pausing)).ok, false);
  h.sandbox.activeComputerAssist = { marker: 'new task' }; pending.resolve({ ok: true });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(h.context.pauseAcknowledged, false);
});

test('B6d legacy resume capture can be cancelled before provider returns and its late image is discarded', async () => {
  const h = host(); await h.sandbox.pauseComputerAssist();
  const pending = deferred(), started = deferred(), deadline = h.context.session.get().expiresAtMs;
  h.sandbox.captureComputerWindowObservation = () => { started.resolve(); return pending.promise; };
  const resuming = h.sandbox.resumeComputerAssist(); await bounded(started.promise);
  await bounded(h.sandbox.cancelComputerAssist()); assert.equal((await bounded(resuming)).ok, false);
  const image = { dataUrl: 'late resume frame' }; pending.resolve({ ok: true, observation: image });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(image.dataUrl, '');
  assert.equal(h.context.session.get().expiresAtMs, deadline); assert.equal(h.calls.length, 0);
});

test('B6d resume and cancellation RPC failures cannot hold paused ownership indefinitely', async () => {
  for (const operation of ['pause', 'cancel']) {
    const h = host(), pending = deferred();
    h.sandbox.createComputerResourceLifecycle = options => createComputerResourceLifecycle({ ...options,
      expiresAtMs: Math.min(options.expiresAtMs, Date.now() + 25) });
    h.sandbox.requestApi = (_route, options) => {
      const body = JSON.parse(options.body);
      if (body.operation === 'pause' || operation === 'cancel') return pending.promise;
      return { ok: true };
    };
    const result = operation === 'pause' ? await bounded(h.sandbox.pauseComputerAssist()) : await bounded(h.sandbox.cancelComputerAssist());
    if (operation === 'pause') assert.equal(result.ok, false); else assert.equal(result.cancelled, true);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(h.context.cancelled, true);
    assert.equal(h.sandbox.activeComputerAssist, null); pending.resolve({ ok: true });
  }
});

test('B6d stale safety callback releases only its own resources, never successor global stores or overlay', () => {
  const h = host(), successor = { marker: 'current' }; let cleared = 0;
  h.sandbox.activeComputerAssist = successor;
  h.sandbox.computerOverlay.dispose = h.sandbox.computerTaskPreview.clear = h.sandbox.desktopToolSnapshots.clear
    = h.sandbox.desktopToolTargets.clear = () => cleared++;
  h.sandbox.stopComputerSessionForSafety(h.context, 'input_uncertain', 'late old failure');
  assert.equal(cleared, 0); assert.equal(h.sandbox.activeComputerAssist, successor);
  assert.equal(h.context.terminalStatus, 'uncertain');
});

test('B6d new manual pause invalidates a pending legacy resume acknowledgement without extending budget', async () => {
  const h = host(); await h.sandbox.pauseComputerAssist();
  const deadline = h.context.session.get().expiresAtMs, pending = deferred(), started = deferred();
  h.sandbox.requestApi = (_route, options) => {
    if (JSON.parse(options.body).operation === 'resume') { started.resolve(); return pending.promise; }
    return { ok: true };
  };
  const resuming = h.sandbox.resumeComputerAssist(); await bounded(started.promise);
  assert.equal((await h.sandbox.pauseComputerAssist()).ok, true);
  assert.equal((await bounded(resuming)).ok, false); pending.resolve({ ok: true });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(h.context.session.get().status, 'paused');
  assert.equal(h.context.session.get().generation, 2); assert.equal(h.context.session.get().expiresAtMs, deadline);
  assert.equal(h.context.cancelled, false); await h.sandbox.cancelComputerAssist();
});

test('paused and stale-generation proposals cause zero input and consume no step', async () => {
  const { sandbox, context, request, calls } = host();
  await sandbox.pauseComputerAssist();
  const result = await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  assert.equal(result.status, 'paused'); assert.equal(result.stepConsumed, false);
  assert.equal(context.session.get().steps, 0); assert.equal(calls.length, 0);
});

test('pause during target revalidation blocks a not-yet-issued input', async () => {
  const { sandbox, context, request, calls } = host();
  const pending = deferred(); sandbox.inspectComputerTargetBinding = () => pending.promise;
  const executing = sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  await sandbox.pauseComputerAssist(); pending.resolve({ ok: true });
  assert.equal((await executing).status, 'paused'); assert.equal(calls.length, 0);
  assert.equal(context.session.get().status, 'paused');
});

test('input already issued with unverifiable post-action image stops as uncertain without retry', async () => {
  const { sandbox, context, request, calls } = host();
  const pending = deferred(); const started = deferred();
  sandbox.runWindowsInputScript = async (mode) => {
    if (mode === 'execute') { calls.push(mode); started.resolve(); return pending.promise; }
    return { ok: true };
  };
  const executing = sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  await started.promise; await sandbox.pauseComputerAssist();
  sandbox.inspectComputerTargetBinding = async () => ({ ok: false, status: 'target_not_foreground' });
  pending.resolve({ ok: true });
  const result = await executing;
  assert.equal(result.status, 'uncertain'); assert.equal(calls.length, 1);
  assert.equal(context.terminalStatus, 'uncertain');
});

test('resume revalidates and captures before accepting the new generation', async () => {
  const { sandbox, context, request, calls } = host();
  await sandbox.pauseComputerAssist();
  let captures = 0;
  sandbox.captureComputerWindowObservation = async () => {
    captures++; return { ok: true, binding: context.binding, mapping: {}, observation: { dataUrl: 'data:image/jpeg;base64,fresh' } };
  };
  assert.equal((await sandbox.resumeComputerAssist()).ok, true);
  assert.equal(captures, 1); assert.equal(context.session.get().status, 'active');
  assert.equal((await sandbox.handleComputerToolRequest({}, request)).status, 'paused');
  assert.equal(calls.length, 0);
});

test('changed window identity prevents resume and releases the task', async () => {
  const { sandbox, context, calls } = host(); await sandbox.pauseComputerAssist();
  sandbox.inspectComputerTargetBinding = async () => ({ ok: false, status: 'target_changed' });
  assert.equal((await sandbox.resumeComputerAssist()).ok, false);
  assert.equal(context.cancelled, true); assert.equal(sandbox.activeComputerAssist, null);
  assert.equal(calls.length, 0);
});

test('successful input rotates the observation and cannot replay its old generation after pause', async () => {
  const { sandbox, context, request, calls } = host();
  const first = await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  assert.equal(first.ok, true); assert.equal(first.observation, 'data:image/jpeg;base64,new');
  await sandbox.pauseComputerAssist();
  assert.equal((await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request)).status, 'paused');
  assert.equal(calls.length, 1); assert.equal(context.session.get().observationToken, '');
});

test('failed pause acknowledgement cancels locally and permits no further input', async () => {
  const { sandbox, context, request, calls } = host();
  sandbox.requestApi = async () => ({ ok: false });
  assert.equal((await sandbox.pauseComputerAssist()).ok, false);
  assert.equal(context.cancelled, true);
  assert.equal((await sandbox.handleComputerToolRequest({}, request)).status, 'cancelled');
  assert.equal(calls.length, 0);
});

test('cancel while an input is in flight retains ownership until it returns and prevents a next action', async () => {
  const { sandbox, context, request, calls } = host();
  const pending = deferred(); const started = deferred();
  sandbox.runWindowsInputScript = async (mode) => {
    if (mode === 'execute') { calls.push(mode); started.resolve(); return pending.promise; }
    return { ok: true };
  };
  const executing = sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  await started.promise;
  const stopping = sandbox.cancelComputerAssist();
  assert.equal(sandbox.activeComputerAssist, context);
  assert.equal((await sandbox.handleComputerToolRequest({}, request)).status, 'cancelled');
  pending.resolve({ ok: true });
  assert.equal((await executing).status, 'uncertain');
  await stopping;
  assert.equal(calls.length, 1); assert.equal(sandbox.activeComputerAssist, null);
});

test('observation-only tool obtains a new token and frame with zero input', async () => {
  const { sandbox, context, request, calls } = host();
  const result = await sandbox.handleComputerToolRequest({}, { ...request, toolName: 'computer_screenshot' });
  assert.equal(result.ok, true); assert.equal(result.observation, 'data:image/jpeg;base64,new');
  assert.notEqual(context.session.get().observationToken, 'b'.repeat(48));
  assert.equal(context.session.get().steps, 0); assert.equal(context.session.get().toolCalls, 1); assert.equal(calls.length, 0);
});

test('pause at the UIA input gate returns a paired non-executed result instead of an uncertain input', async () => {
  const { sandbox, context, request, calls } = host();
  context.uiaSnapshotToken = 'd'.repeat(48);
  sandbox.desktopToolSnapshots.peek = () => ({ sourceId: context.binding.sourceId,
    elements: new Map([[1, { controlType: 'ControlType.Button', name: 'Open', isPassword: false }]]) });
  sandbox.handleDesktopToolAction = async (_args, _type, _id, options) => {
    await sandbox.pauseComputerAssist();
    assert.equal(options.mayExecute(), false);
    return { ok: false, status: 'cancelled' };
  };
  const result = await sandbox.handleComputerToolRequest({ ref: 1 }, { ...request, toolName: 'computer_invoke_element' });
  assert.equal(result.status, 'paused'); assert.equal(result.stepConsumed, true);
  assert.equal(context.inputInFlight, false); assert.equal(calls.length, 0);
});

test('expired paused session cannot accept an old proposal or resume', async () => {
  const { sandbox, context, request, calls } = host();
  let now = Date.now(); const createdAt = now;
  context.session = createComputerAssistSession({ sessionId: context.sessionId, targetWindowId: context.binding.sourceId,
    maxSteps: 3, maxDurationSeconds: 1, observationToken: context.observationToken, now: () => now });
  await sandbox.pauseComputerAssist(); now = createdAt + 1000;
  assert.equal((await sandbox.handleComputerToolRequest({}, request)).status, 'expired');
  assert.equal((await sandbox.resumeComputerAssist()).ok, false); assert.equal(calls.length, 0);
});

test('cancelled native task authorization uploads no image and starts no input helper', async () => {
  const { sandbox, calls } = host();
  sandbox.activeComputerAssist = null;
  sandbox.screenAnalysisRequestInProgress = false; sandbox.activeScreenAssistRun = null;
  sandbox.activeComputerTargetCapture = { captureId: 'preview', expiresAtMs: Date.now() + 60000,
    binding: { title: '无害标靶' }, consumed: false, starting: false };
  sandbox.mainWindow = { isDestroyed: () => false, isVisible: () => true, webContents: { send() {} } };
  sandbox.dialog = { showMessageBox: async (_window, options) => {
    assert.equal(options.defaultId, 1); return { response: 1 };
  } };
  let uploads = 0, helpers = 0;
  sandbox.requestApi = async () => { uploads++; return { ok: true }; };
  sandbox.runWindowsInputScript = async () => { helpers++; return { ok: true }; };
  const result = await sandbox.startComputerAssist({ captureId: 'preview', task: '查看测试窗口', maxSteps: 10, maxDurationSeconds: 120 });
  assert.equal(result.cancelled, true); assert.equal(uploads, 0); assert.equal(helpers, 0); assert.equal(calls.length, 0);
});

test('rejected UIA reference cannot be bypassed with a following coordinate proposal', async () => {
  const { sandbox, request, calls } = host();
  sandbox.desktopToolSnapshots.peek = () => null;
  assert.equal((await sandbox.handleComputerToolRequest({ ref: 1 }, { ...request, toolName: 'computer_invoke_element' })).status, 'denied');
  assert.equal((await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request)).status, 'cancelled');
  assert.equal(calls.length, 0);
});

test('locked or exiting main process independently closes the input gate', async () => {
  for (const condition of ['systemScreenLocked', 'quitting']) {
    const { sandbox, request, calls } = host(); sandbox[condition] = true;
    assert.equal((await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request)).status, 'cancelled');
    assert.equal(calls.length, 0);
  }
});

function authorizedHost() {
  const { sandbox, calls } = host();
  sandbox.activeComputerAssist = null; sandbox.screenAnalysisRequestInProgress = false; sandbox.activeScreenAssistRun = null;
  sandbox.AbortController = AbortController;
  sandbox.mainWindow = { isDestroyed: () => false, isVisible: () => true, webContents: { send() {} } };
  const controller = new AbortController(), task = '输入无害测试文字';
  const grant = { taskDigest: crypto.createHash('sha256').update(task).digest('hex'), maxSteps: 10,
    maxDurationSeconds: 120, expiresAtMs: Date.now() + 120000, recipient: { revision: 'e'.repeat(64) }, signal: controller.signal };
  const row = leaseRow();
  const binding = { ...row, sourceId: 'window:1:0', v2Grant: grant, v2Identity: leaseIdentity };
  Object.assign(sandbox, { app: { isPackaged: false }, path, __dirname, createComputerWindowLease, frameKey, sameRect, sameWindowTitle,
    readWindowLease: async () => leaseSnapshot(), readComputerWindowLease: async () => leaseSnapshot(),
    watchOverlayTarget: () => ({ ready: Promise.resolve(true), stop() {} }) });
  sandbox.activeComputerTargetCapture = { captureId: 'private', expiresAtMs: Date.now() + 60000, binding };
  sandbox.computerV2Entry = { isGrantCurrent: value => value === grant && !controller.signal.aborted,
    cancel: () => { const changed = !controller.signal.aborted; controller.abort(); return changed; } };
  sandbox.dialog = { showMessageBox: async () => { throw new Error('Unexpected repeated task authorization'); } };
  sandbox.captureComputerWindowObservation = async () => ({ ok: true, binding, mapping: {}, observation: { dataUrl: 'data:image/jpeg;base64,fake' } });
  sandbox.requestApi = async (route, options) => { calls.push({ route, body: JSON.parse(options.body) }); return { ok: true, text: '模拟成功' }; };
  const payload = { captureId: 'private', task, maxSteps: 10, maxDurationSeconds: 110 };
  return { sandbox, calls, grant, payload, controller };
}

test('R2 actual main forwards coordination only when routing is enabled and rejects text-only backend success', async () => {
  const { createComputerGoalEvidence } = require('./computer-goal-evidence');
  for (const enabled of [false, true]) {
    const h = authorizedHost(); h.sandbox.preferences.computerTaskRoutingEnabled = enabled;
    h.sandbox.createComputerGoalEvidence = createComputerGoalEvidence;
    const result = await h.sandbox.startComputerAssist(h.payload, h.grant);
    const body = h.calls.find(row => row.route === '/app/api/computer/start').body;
    assert.equal(body.structured_coordination, enabled ? true : undefined);
    assert.equal(result.ok, !enabled);
    if (enabled) { assert.equal(result.outcome, 'needs_user'); assert.equal(result.goalVerified, false); }
  }
});

test('R2 actual main finishes zero-action structured result neutrally and releases scope', async () => {
  const { createComputerGoalEvidence } = require('./computer-goal-evidence');
  const h = authorizedHost(); h.sandbox.preferences.computerTaskRoutingEnabled = true;
  h.sandbox.createComputerGoalEvidence = createComputerGoalEvidence;
  h.sandbox.requestApi = async (route, options) => {
    h.calls.push({ route, body: JSON.parse(options.body) });
    return { ok: true, coordination: { version: 1, outcome: 'needs_user', goalVerified: false,
      plan: null, facts: [], subgoals: [], modelSummary: '模型说已完成' } };
  };
  const result = await h.sandbox.startComputerAssist(h.payload, h.grant);
  assert.equal(result.ok, true); assert.equal(result.outcome, 'needs_user'); assert.equal(result.goalVerified, false);
  assert.equal(h.sandbox.activeComputerAssist, null);
  assert.equal(h.sandbox.computerAssistProgress.get().status, 'needs_user');
});

test('B6j actual authorized delegation measures its initial preview separately from B6i session frame and never sends receipt', async () => {
  const h = authorizedHost(), registry = createComputerTaskTelemetry({ kind: 'entry' }), telemetry = registry.begin();
  h.sandbox.readWindowAppIdentity = async () => leaseIdentity; h.sandbox.sameAppIdentity = () => true;
  h.sandbox.computerV2Entry.verifyGrant = async () => true;
  const result = await h.sandbox.startAuthorizedComputerTask({ task: h.payload.task, maxSteps: 10 },
    { window: { id: 'window:1:0', name: '无害标靶' }, identity: leaseIdentity }, h.grant, telemetry);
  telemetry.finish(result); assert.equal(result.ok, true);
  assert.equal(registry.snapshot().lastRun.initialPreviewMsCalls, 1);
  assert.equal(h.sandbox.computerTaskTelemetry.snapshot().lastRun.firstFrameMsCalls, 1);
  const body = h.calls.find(call => call.route === '/app/api/computer/start').body;
  assert.equal(body.telemetry, undefined); assert.equal(body.entryTiming, undefined);
  assert.doesNotMatch(JSON.stringify(registry.snapshot()), /输入无害|dataUrl|configuration_revision/);
});

test('B6i actual authorized startup measures host phases without inventing repeated consent or retaining body', async () => {
  const h = authorizedHost();
  assert.equal((await h.sandbox.startComputerAssist(h.payload, h.grant)).ok, true);
  const row = h.sandbox.computerTaskTelemetry.snapshot().lastRun;
  assert.equal(row.outcomeCode, 1); assert.equal(row.pendingStages, 0);
  for (const key of ['targetCheckMs', 'focusMs', 'firstFrameMs', 'leaseMs', 'decorationMs', 'backendRequestMs'])
    assert.ok(Number.isSafeInteger(row[key]), key);
  assert.equal(row.confirmationMs, null); assert.equal(row.confirmationMsCalls, 0);
  assert.equal(row.toolMs, null); assert.equal(row.nativeInputMs, null);
  assert.doesNotMatch(JSON.stringify(row), /输入无害|fake|private|configuration_revision|sessionId|dataUrl/);
});

test('B6i actual target check and first-frame failure receipts identify measured stages and send nothing', async () => {
  for (const mode of ['target', 'frame']) {
    const h = authorizedHost();
    if (mode === 'target') h.sandbox.inspectComputerTargetBinding = async () => ({ ok: false, error: 'private' });
    else h.sandbox.captureComputerWindowObservation = async () => ({ ok: false, error: 'private' });
    assert.equal((await h.sandbox.startComputerAssist(h.payload, h.grant)).ok, false);
    const row = h.sandbox.computerTaskTelemetry.snapshot().lastRun;
    assert.equal(row.outcomeCode, 2); assert.equal(row.failedStageCode, mode === 'target' ? 1 : 4);
    assert.equal(row.backendRequestMs, null); assert.equal(h.calls.length, 0);
  }
});

test('B6i actual backend exception is classified independently from text and records total backend wait, not model-only time', async () => {
  const h = authorizedHost();
  h.sandbox.requestApi = async () => { throw Error('private endpoint secret task'); };
  assert.equal((await h.sandbox.startComputerAssist(h.payload, h.grant)).ok, false);
  const row = h.sandbox.computerTaskTelemetry.snapshot().lastRun;
  assert.equal(row.outcomeCode, 2); assert.equal(row.failedStageCode, 7); assert.equal(row.backendRequestMsCalls, 1);
  assert.doesNotMatch(JSON.stringify(row), /private|secret/);
});

test('B6i actual startup cancel at unreturned native focus freezes uncertain outcome; late result cannot become success', async () => {
  const h = authorizedHost(), pending = deferred(), entered = deferred();
  h.sandbox.runWindowsInputScript = () => { entered.resolve(); return pending.promise; };
  const running = h.sandbox.startComputerAssist(h.payload, h.grant);
  await entered.promise; h.controller.abort();
  assert.equal((await settlesSoon(running)).uncertain, true);
  const before = h.sandbox.computerTaskTelemetry.snapshot();
  assert.equal(before.lastRun.outcomeCode, 4); assert.equal(before.lastRun.backendRequestMs, null);
  assert.equal(h.sandbox.computerStartupFocusInProgress, true);
  pending.resolve({ ok: true }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sandbox.computerStartupFocusInProgress, false);
  assert.deepEqual(h.sandbox.computerTaskTelemetry.snapshot(), before); assert.equal(h.calls.length, 0);
});

test('a target dragged during the confirmation re-aims the startup focus at the live rects and still starts', async () => {
  const h = authorizedHost();
  const captured = h.sandbox.activeComputerTargetCapture.binding;
  const moved = { ...captured, windowRect: { x: 120, y: 64, width: 400, height: 400 },
    clientRect: { x: 120, y: 84, width: 400, height: 380 } };
  // requireForeground false is the startup recheck: it reports the window the user dragged.
  h.sandbox.inspectComputerTargetBinding = async (expected, options = {}) => (options.requireForeground === false
    ? { ok: true, binding: moved } : { ok: true });
  const focuses = [];
  h.sandbox.runWindowsInputScript = async (mode, target, options = {}) => {
    if (mode === 'focus') focuses.push(options.action || {});
    return { ok: true };
  };
  const result = await h.sandbox.startComputerAssist(h.payload, h.grant);
  assert.equal(result.ok, true, 'a moved window must not end the round');
  assert.equal(focuses.length, 1, 'the refreshed geometry makes the first focus succeed');
  assert.deepEqual(focuses[0].expectedWindowRect, moved.windowRect, 'focus must use the live rect');
  assert.deepEqual(focuses[0].expectedClientRect, moved.clientRect);
  assert.equal(h.sandbox.computerAssistProgress.get().status === 'failed', false);
  assert.equal(h.calls.length, 1, 'the run reaches the backend instead of failing during preparation');
});

test('a dragged window parks the startup as paused and then starts it on the settled rects', async () => {
  const h = authorizedHost();
  const base = h.sandbox.activeComputerTargetCapture.binding;
  const dragged = { ...base, windowRect: { x: 40, y: 32, width: 400, height: 400 }, clientRect: { x: 40, y: 52, width: 400, height: 380 } };
  const settled = { ...base, windowRect: { x: 240, y: 96, width: 400, height: 400 }, clientRect: { x: 240, y: 116, width: 400, height: 380 } };
  let live = dragged;
  h.sandbox.inspectComputerTargetBinding = async (expected, options = {}) => (
    options.requireForeground === false ? { ok: true, binding: live } : { ok: true });
  const focuses = [], seenAtFocus = [];
  h.sandbox.runWindowsInputScript = async (mode, target, options = {}) => {
    if (mode !== 'focus') return { ok: true };
    focuses.push(options.action || {});
    const status = h.sandbox.computerAssistProgress.get().status;
    seenAtFocus.push(status);
    if (status !== 'paused') return { ok: false, status: 'rejected', error: 'target_geometry_changed' };
    // The pause is out: the hand lets go, so the NEXT inspection sees the settled geometry.
    if (live !== settled) { live = settled; return { ok: false, status: 'rejected', error: 'target_geometry_changed' }; }
    return { ok: true };
  };
  let dialogs = 0;
  const dialog = h.sandbox.dialog;
  h.sandbox.dialog = { showMessageBox: (...args) => { dialogs += 1; return dialog.showMessageBox(...args); } };
  const result = await bounded(h.sandbox.startComputerAssist(h.payload, h.grant));
  assert.equal(result.ok, true, 'a window still being dragged must not end the round');
  assert.equal(focuses.length, 5, 'three quick attempts, then re-aims from the pause until the window stops');
  assert.deepEqual(seenAtFocus.slice(0, 3).filter(status => status === 'paused'), [],
    'the pause is published only after the quick retries gave up');
  assert.equal(seenAtFocus[4], 'paused', 'the settling attempt happens inside the settle wait');
  assert.deepEqual(focuses[4].expectedWindowRect, settled.windowRect, 'focus must aim at the settled rect');
  assert.deepEqual(focuses[4].expectedClientRect, settled.clientRect);
  assert.equal(dialogs, 0, 'the parked startup never asks for authorization a second time');
  assert.equal(h.calls.length, 1, 'the run reaches the backend exactly once');
  assert.equal(h.sandbox.activeComputerStartupWait, null, 'the waiter is unregistered once it settles');
});

test('the continue button wakes a parked startup at once instead of waiting out the settle interval', async () => {
  const h = authorizedHost();
  h.sandbox.COMPUTER_STARTUP_SETTLE_INTERVAL_MS = 5000;
  h.sandbox.COMPUTER_STARTUP_SETTLE_BUDGET_MS = 30000;
  let focuses = 0, allow = false;
  h.sandbox.runWindowsInputScript = async (mode) => {
    if (mode !== 'focus') return { ok: true };
    focuses += 1;
    return allow ? { ok: true } : { ok: false, status: 'rejected', error: 'target_geometry_changed' };
  };
  const running = h.sandbox.startComputerAssist(h.payload, h.grant);
  await waitFor(() => Boolean(h.sandbox.activeComputerStartupWait) && h.sandbox.computerAssistProgress.get().status === 'paused');
  const parked = focuses;
  allow = true;
  const resumed = await h.sandbox.resumeComputerAssist();
  // The result object comes from the vm realm, so compare the fields rather than the prototype.
  assert.equal(resumed.ok, true, '继续 advances the startup without a session');
  assert.equal(Object.keys(resumed).join(','), 'ok', 'no fabricated session is attached');
  const result = await bounded(running);
  assert.equal(result.ok, true, 'the wake retries at once; a 5 s interval would blow the 3 s fixture bound');
  assert.equal(focuses, parked + 1, 'exactly one more attempt');
  assert.equal(h.sandbox.activeComputerStartupWait, null, 'the waiter is unregistered after the wake');
});

test('a target that keeps moving ends in the bounded settle budget with Chinese wording and no raw code', async () => {
  const h = authorizedHost();
  const cleared = [];
  h.sandbox.clearActiveComputerTargetCapture = owner => {
    cleared.push(owner);
    if (!owner || h.sandbox.activeComputerTargetCapture === owner) h.sandbox.activeComputerTargetCapture = null;
  };
  let focuses = 0;
  const seenAtFocus = [];
  h.sandbox.runWindowsInputScript = async (mode) => {
    if (mode !== 'focus') return { ok: true };
    focuses += 1;
    seenAtFocus.push(h.sandbox.computerAssistProgress.get().status);
    return { ok: false, status: 'rejected', error: 'target_geometry_changed' };
  };
  const result = await bounded(h.sandbox.startComputerAssist(h.payload, h.grant));
  assert.equal(result.ok, false);
  assert.equal(h.sandbox.computerAssistProgress.get().status, 'failed');
  assert.ok(focuses > 3, 'the pause keeps re-aiming instead of failing after three attempts');
  assert.ok(focuses <= 12, 'and the re-aiming stays bounded by the settle budget');
  assert.equal(seenAtFocus.at(-1), 'paused', 'the late attempts happen while the pause is published');
  assert.match(result.error, /[\u4e00-\u9fa5]/u, 'the failure must be explained in Chinese');
  assert.match(result.error, /没有发出任何输入/u);
  assert.doesNotMatch(result.error, /target_geometry_changed|rejected/u);
  assert.equal(h.sandbox.activeComputerTargetCapture, null, 'the capture is cleaned up on give-up');
  assert.ok(cleared.length >= 1);
  assert.equal(h.sandbox.activeComputerStartupWait, null, 'the waiter is unregistered on give-up');
  assert.equal(h.calls.length, 0, 'nothing was ever sent');
});

test('stopping a parked startup sends no focus and leaves no waiter behind', async () => {
  const h = authorizedHost();
  h.sandbox.COMPUTER_STARTUP_SETTLE_INTERVAL_MS = 5000;
  h.sandbox.COMPUTER_STARTUP_SETTLE_BUDGET_MS = 30000;
  const cleared = [];
  h.sandbox.clearActiveComputerTargetCapture = owner => {
    cleared.push(owner);
    if (!owner || h.sandbox.activeComputerTargetCapture === owner) h.sandbox.activeComputerTargetCapture = null;
  };
  let focuses = 0;
  h.sandbox.runWindowsInputScript = async (mode) => {
    if (mode === 'focus') focuses += 1;
    return { ok: false, status: 'rejected', error: 'target_geometry_changed' };
  };
  const running = h.sandbox.startComputerAssist(h.payload, h.grant);
  await waitFor(() => Boolean(h.sandbox.activeComputerStartupWait) && h.sandbox.computerAssistProgress.get().status === 'paused');
  const parked = focuses;
  const stopped = await h.sandbox.cancelComputerAssist('user_stopped', 'toolbar');
  assert.equal(stopped.ok, true);
  const result = await bounded(running);
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
  assert.equal(result.uncertain, undefined, 'nothing is in flight while the startup waits');
  assert.match(result.error, /没有启动电脑协助/u);
  assert.equal(focuses, parked, 'no further focus after the stop');
  assert.equal(h.sandbox.activeComputerStartupWait, null, 'the waiter is unregistered');
  assert.equal(h.sandbox.computerStartupFocusInProgress, false);
  assert.equal(h.calls.length, 0);
  assert.ok(cleared.length >= 1, 'the capture is cleaned up');
});

test('a resized client box stops the startup before any native focus and keeps the Chinese inspection wording', async () => {
  const h = authorizedHost();
  const drift = '窗口、客户区、DPI 或显示器发生变化；请重新选择并截取。';
  let inspections = 0;
  h.sandbox.inspectComputerTargetBinding = async () => {
    inspections += 1;
    return inspections === 1 ? { ok: true } : { ok: false, status: 'target_changed', error: drift };
  };
  let focuses = 0;
  h.sandbox.runWindowsInputScript = async (mode) => { if (mode === 'focus') focuses += 1; return { ok: true }; };
  const result = await h.sandbox.startComputerAssist(h.payload, h.grant);
  assert.equal(result.ok, false);
  assert.equal(focuses, 0, 'a resize must not be guessed into new rects');
  assert.equal(result.error, drift);
  assert.equal(h.calls.length, 0);
});

test('the input gate stays busy across every startup focus retry, not just one attempt', async () => {
  const h = authorizedHost();
  const gate = [];
  h.sandbox.runWindowsInputScript = async (mode) => {
    if (mode === 'focus') gate.push(h.sandbox.computerStartupFocusInProgress);
    return { ok: false, status: 'rejected', error: 'target_geometry_changed' };
  };
  const result = await h.sandbox.startComputerAssist(h.payload, h.grant);
  assert.equal(result.ok, false);
  assert.ok(gate.length >= 3, 'the gate must be sampled on every attempt');
  assert.deepEqual([...new Set(gate)], [true], 'the gate must never open between two attempts');
  assert.equal(h.sandbox.computerStartupFocusInProgress, false, 'and it is released once the loop ends');
});

test('B6i actual paired coordinate action records tool, native input and recapture separately', async () => {
  const h = host(); h.context.telemetry = h.sandbox.computerTaskTelemetry.begin();
  const result = await h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  assert.equal(result.ok, true); h.context.telemetry.finish(result);
  const row = h.sandbox.computerTaskTelemetry.snapshot().lastRun;
  assert.equal(row.toolMsCalls, 1); assert.equal(row.nativeInputMsCalls, 1); assert.equal(row.recaptureMsCalls, 2);
  assert.equal(row.outcomeCode, 1); assert.equal(row.pendingStages, 0); assert.equal(h.calls.length, 1);
});

test('B6i actual uncertain verification cannot be relabelled completed by a later successful model response', async () => {
  const h = host(); h.context.telemetry = h.sandbox.computerTaskTelemetry.begin();
  h.sandbox.captureComputerWindowObservation = async () => ({ ok: false, error: 'secret' });
  assert.equal((await h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request)).status, 'uncertain');
  h.context.telemetry.finish({ ok: true, text: 'model claims success' });
  const row = h.sandbox.computerTaskTelemetry.snapshot().lastRun;
  assert.equal(row.outcomeCode, 4); assert.equal(row.pendingStages, 0);
  assert.equal(row.failedStageCode, 10); assert.equal(row.nativeInputMsCalls, 1);
  assert.equal(h.calls.length, 1); assert.doesNotMatch(JSON.stringify(row), /secret|model claims/);
});
test('actual main orchestrator consumes private authorization, pins recipient and skips only repeated task dialog', async () => {
  const { sandbox, calls, grant, payload } = authorizedHost();
  const result = await sandbox.startComputerAssist(payload, grant);
  assert.equal(result.ok, true); assert.equal(sandbox.activeComputerAssist, null);
  const upload = calls.find(call => call.route === '/app/api/computer/start');
  assert.equal(upload.body.configuration_revision, grant.recipient.revision);
  assert.equal(upload.body.max_steps, 10); assert.ok(upload.body.max_duration_seconds > 0 && upload.body.max_duration_seconds <= 110);
  assert.equal(upload.body.task, payload.task); assert.equal(calls.includes('execute'), false);
  assert.equal(upload.body.window_lease_refresh, true);
});
function readonlyAuthorizedHost() {
  const h = authorizedHost(); let live = true;
  h.grant.documentScope = { kind: 'text-observe', live: () => live, check: async () => live,
    invalidate: () => { live = false; }, permitsTool: name => live && ['computer_screenshot', 'computer_wait'].includes(name) };
  h.sandbox.computerV2Entry.verifyGrant = async grant => h.sandbox.computerV2Entry.isGrantCurrent(grant);
  h.sandbox.runWindowsInputScript = async mode => { h.calls.push(mode); return { ok: true }; };
  return h;
}

async function settlesSoon(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('Cancellation left startup waiting')), 1000);
  })]); } finally { clearTimeout(timer); }
}

test('B6c actual initial capture and identity pipeline cancels every await and erases late owned image', async () => {
  for (const stage of ['verify-before', 'image', 'verify-after', 'identity']) {
    const h = authorizedHost(), entered = deferred(), pending = deferred(); let verifies = 0;
    const image = { ok: true, binding: h.sandbox.activeComputerTargetCapture.binding, observation: { dataUrl: 'private-frame' } };
    h.sandbox.computerTargetCaptureExpiryTimer = null;
    h.sandbox.clearActiveComputerTargetCapture = expected => {
      if (expected && h.sandbox.activeComputerTargetCapture !== expected) return;
      h.sandbox.activeComputerTargetCapture = null;
    };
    h.sandbox.sameAppIdentity = () => true;
    h.sandbox.computerV2Entry.verifyGrant = async () => {
      verifies++;
      if ((stage === 'verify-before' && verifies === 1) || (stage === 'verify-after' && verifies === 2)) {
        entered.resolve(); return pending.promise;
      }
      return true;
    };
    h.sandbox.captureComputerWindowObservation = async () => {
      if (stage === 'image') { entered.resolve(); return pending.promise; }
      return image;
    };
    h.sandbox.readWindowAppIdentity = async () => {
      if (stage === 'identity') { entered.resolve(); return pending.promise; }
      return leaseIdentity;
    };
    const started = h.sandbox.startAuthorizedComputerTask({ task: h.payload.task, maxSteps: 10 },
      { window: { id: 'window:1:0', name: '无害标靶' }, identity: leaseIdentity }, h.grant);
    await entered.promise; h.controller.abort();
    assert.equal((await settlesSoon(started)).cancelled, true, stage);
    const successor = { captureId: 'successor', observation: { dataUrl: 'new-private' } };
    h.sandbox.activeComputerTargetCapture = successor;
    pending.resolve(stage === 'image' ? image : stage === 'identity' ? leaseIdentity : true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(image.observation.dataUrl, stage === 'verify-before' ? 'private-frame' : '', stage);
    assert.equal(h.sandbox.activeComputerTargetCapture, successor, stage);
    assert.equal(successor.observation.dataUrl, 'new-private');
    assert.equal(h.calls.length, 0, stage);
  }
});

test('B6c pre-model startup waits cancel promptly; late replies do not touch a successor or upload', async () => {
  for (const stage of ['validation', 'focus', 'image', 'lease-read', 'lease-ready', 'lease-inspect', 'overlay']) {
    const h = authorizedHost(), entered = deferred(), pending = deferred(); let inspections = 0, watches = 0;
    const lateFrame = { ok: true, binding: h.sandbox.activeComputerTargetCapture.binding,
      mapping: {}, observation: { dataUrl: 'late-private' } };
    const hang = () => { entered.resolve(); return pending.promise; };
    h.sandbox.inspectComputerTargetBinding = async () => {
      inspections++;
      if (stage === 'validation' && inspections === 1 || stage === 'lease-inspect' && inspections === 2) return hang();
      return { ok: true };
    };
    if (stage === 'focus') h.sandbox.runWindowsInputScript = hang;
    if (stage === 'image') h.sandbox.captureComputerWindowObservation = hang;
    if (stage === 'lease-read') h.sandbox.readWindowLease = hang;
    h.sandbox.watchOverlayTarget = () => { watches++; return { ready: stage === 'lease-ready' ? hang() : Promise.resolve(true), stop() {} }; };
    if (stage === 'overlay') h.sandbox.computerOverlay.start = hang;
    const started = h.sandbox.startComputerAssist(h.payload, h.grant);
    await entered.promise; h.controller.abort();
    const stopped = await settlesSoon(started);
    assert.equal(stopped.ok, false, stage);
    assert.equal(h.calls.some(row => row.route === '/app/api/computer/start'), false, stage);
    if (stage === 'focus') {
      assert.equal(stopped.uncertain, true);
      assert.equal(h.sandbox.computerStartupFocusInProgress, true);
      assert.match((await h.sandbox.startComputerAssist(h.payload, h.grant)).error, /正在运行/);
    }
    const successor = { sessionId: 'new-session', cancelled: false };
    h.sandbox.activeComputerAssist = successor;
    pending.resolve(stage === 'image' ? lateFrame : stage === 'lease-read' ? leaseSnapshot()
      : ['lease-ready', 'overlay'].includes(stage) ? true : { ok: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.sandbox.activeComputerAssist, successor, stage);
    assert.equal(successor.cancelled, false, stage);
    assert.equal(h.calls.some(row => row.route === '/app/api/computer/start'), false, stage);
    if (stage === 'image') assert.equal(lateFrame.observation.dataUrl, '');
    if (stage === 'lease-read') assert.equal(watches, 0);
    if (stage === 'focus') assert.equal(h.sandbox.computerStartupFocusInProgress, false);
  }
});

test('B6c ignores a model transport that resolves late despite abort and cancels exactly its session', async () => {
  const h = authorizedHost(), entered = deferred(), pending = deferred(); let uploaded;
  h.sandbox.requestApi = async (route, options) => {
    const body = JSON.parse(options.body); h.calls.push({ route, body });
    if (route.endsWith('/start')) { uploaded = body; entered.resolve(); return pending.promise; }
    return { ok: true };
  };
  const started = h.sandbox.startComputerAssist(h.payload, h.grant);
  await entered.promise; const oldContext = h.sandbox.activeComputerAssist;
  await h.sandbox.cancelComputerAssist('user_stopped');
  assert.equal((await settlesSoon(started)).cancelled, true);
  assert.equal(oldContext.observation, null);
  assert.deepEqual(h.calls.filter(row => row.route.endsWith('/cancel')).map(row => row.body.session_id), [uploaded.session_id]);
  const successor = { sessionId: 'successor', cancelled: false };
  h.sandbox.activeComputerAssist = successor;
  pending.resolve({ ok: true, text: 'obsolete model result' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sandbox.activeComputerAssist, successor); assert.equal(successor.cancelled, false);
});

test('B6c readonly pre-upload and final document checks cannot hold cancelled startup', async () => {
  for (const final of [false, true]) {
    const h = readonlyAuthorizedHost(), entered = deferred(), pending = deferred(); let checks = 0;
    h.grant.documentScope.check = async () => {
      if (++checks === (final ? 2 : 1)) { entered.resolve(); return pending.promise; }
      return true;
    };
    const started = h.sandbox.startComputerAssist(h.payload, h.grant);
    await entered.promise; await h.sandbox.cancelComputerAssist('user_stopped');
    assert.equal((await settlesSoon(started)).ok, false);
    assert.equal(h.calls.filter(row => row.route.endsWith('/start')).length, final ? 1 : 0);
    const successor = { sessionId: 'new', cancelled: false };
    h.sandbox.activeComputerAssist = successor; pending.resolve(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.sandbox.activeComputerAssist, successor);
  }
});

test('B6c production capture clears obsolete document frame without cancelling a newer grant', async () => {
  const pending = deferred(), entered = deferred(); let current = true, cancels = 0;
  const frame = { ok: true, observation: { dataUrl: 'old-document' } };
  const grant = { documentScope: { check: async () => true } };
  const sandbox = vm.createContext({ computerOverlay: { withoutDecoration: fn => fn() },
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    computerV2Entry: { verifyGrant: async () => current, isGrantCurrent: () => current, cancel: () => cancels++ },
    captureComputerWindowObservationRaw: () => { entered.resolve(); return pending.promise; } });
  sandbox.captureComputerWindowObservation = createComputerWindowCapture(sandbox).captureComputerWindowObservation;
  const capture = sandbox.captureComputerWindowObservation('window:1:0', { resourceGrant: grant });
  await entered.promise; current = false; pending.resolve(frame);
  assert.equal((await capture).ok, false); assert.equal(frame.observation.dataUrl, ''); assert.equal(cancels, 0);
});

test('B6c target-capture cleanup requires ownership and cannot erase a successor', () => {
  const old = { observation: { dataUrl: 'old' } }, next = { observation: { dataUrl: 'next' } };
  const sandbox = vm.createContext({ ...require('./computer-format'), ...require('./computer-window-rules'), ...require('./computer-observation-tools'), activeComputerTargetCapture: next, computerTargetCaptureExpiryTimer: null, clearTimeout });
  vm.runInContext(sliceBetween(source, 'function clearActiveComputerTargetCapture(', 'function clearComputerSelectableWindows'), sandbox);
  sandbox.clearActiveComputerTargetCapture(old); assert.equal(sandbox.activeComputerTargetCapture, next);
  assert.equal(next.observation.dataUrl, 'next');
  sandbox.clearActiveComputerTargetCapture(next); assert.equal(sandbox.activeComputerTargetCapture, null);
  assert.equal(next.observation.dataUrl, '');
});

test('B6c actual capture pipeline fences metadata, inspection and native thumbnails without releasing native gate early', async () => {

  for (const stage of ['before', 'metadata', 'inspection', 'native']) {
    const entered = deferred(), pending = deferred(); let current = stage !== 'before', inspected = 0, native = 0, encoded = 0;
    const grant = {}, rows = [{ id: 'window:1:0', name: 'fixture', displayId: '1' }];
    const sources = [{ id: 'window:1:0', name: 'fixture', display_id: '1', thumbnail: {} }];
    const hang = () => { entered.resolve(); return pending.promise; };
    const sandbox = vm.createContext({ systemScreenLocked: false, quitting: false, screenAnalysisRequestInProgress: false,
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    computerEmptyThumbSources: new Map(),
      screenCaptureInProgress: false, screenCaptureEpoch: 0, getComputerDisplaySnapshot: () => [], normalizeDisplayFingerprint: () => ({}),
      computerV2Entry: { isGrantCurrent: () => current }, getInspectableWindowSources: () => stage === 'metadata' ? hang() : rows,
      parseWindowSourceHandle: () => '1', resolveNativeDisplayId: () => '1', screen: { dipToScreenRect: (_window, rect) => rect },
      runWindowsInputScript: () => { inspected++; return stage === 'inspection' ? hang() : { ok: true, display: { rect: {} } }; },
      desktopCapturer: { getSources: () => { native++; return stage === 'native' ? hang() : sources; } },
      encodeComputerObservation: () => { encoded++; throw Error('Cancelled frames must not be encoded'); } });
    sandbox.captureComputerWindowObservationRaw = createComputerWindowCapture(sandbox).captureComputerWindowObservationRaw;
    const capturing = sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: grant });
    if (stage !== 'before') {
      await entered.promise; current = false;
      assert.equal(sandbox.screenCaptureInProgress, true, stage);
      const late = stage === 'native' ? sources : stage === 'metadata' ? rows : { ok: true };
      pending.resolve(late);
    }
    assert.equal((await capturing).ok, false, stage);
    assert.equal(sandbox.screenCaptureInProgress, false, stage);
    assert.equal(encoded, 0, stage);
    assert.equal(native, stage === 'native' ? 1 : 0, stage);
    assert.equal(inspected, ['inspection', 'native'].includes(stage) ? 1 : 0, stage);
    if (stage === 'native') assert.equal(sources.length, 0);
  }
});

test('B6c capture hands its own window enumeration to the post-capture recheck instead of enumerating twice', async () => {
  let enumerated = 0, thumbnails = 0, seen = null;
  const rows = [{ id: 'window:1:0', name: 'fixture', displayId: '1' }];
  const sources = [{ id: 'window:1:0', name: 'fixture', display_id: '1', thumbnail: {} }];
  const observation = { dataUrl: 'data:image/png;base64,AA', imageWidth: 800, imageHeight: 600 };
  const binding = { sourceId: 'window:1:0', handle: '1', title: 'fixture', processId: 7, displayId: '1',
    imageWidth: 800, imageHeight: 600, windowRect: {}, clientRect: {} };
  const sandbox = vm.createContext({
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    computerEmptyThumbSources: new Map(),
    systemScreenLocked: false, quitting: false, screenAnalysisRequestInProgress: false, screenCaptureInProgress: false,
    screenCaptureEpoch: 0, getComputerDisplaySnapshot: () => [], normalizeDisplayFingerprint: () => ({}),
    sameDisplayFingerprint: () => true,
    getInspectableWindowSources: () => { enumerated++; return rows; },
    parseWindowSourceHandle: () => '1', resolveNativeDisplayId: () => '1',
    screen: { dipToScreenRect: (_window, rect) => rect, getAllDisplays: () => [] },
    runWindowsInputScript: async () => ({ ok: true, foreground: true, display: { rect: {} }, windowRect: {}, clientRect: {} }),
    desktopCapturer: { getSources: () => { thumbnails++; return sources; } },
    computerV2Entry: { isGrantCurrent: () => true },
    encodeComputerObservation: () => ({ dataUrl: 'raw' }),
    cropComputerObservationToClient: () => observation,
    createComputerTargetBinding: () => binding,
    resolveCaptureMapping: () => ({ handles: 1 }), resolveOwnedPopupCaptureMapping: () => ({ handles: 1 }),
    publishComputerGeometryDiagnostics: () => {},
    inspectComputerTargetBinding: async (_binding, options) => { seen = options; return { ok: true }; },
    log: () => {},
  });
  sandbox.captureComputerWindowObservationRaw = createComputerWindowCapture(sandbox).captureComputerWindowObservationRaw;
  const result = await sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: {}, requireForeground: true });
  assert.equal(result.ok, true);
  assert.equal(enumerated, 1);
  assert.equal(thumbnails, 1);
  assert.equal(seen.requireForeground, true);
  assert.equal(seen.windowSources, sources);
  assert.equal(sources.length, 0);
});


test('B6d a window whose thumbnail is always empty is requested at 0x0 next time instead of paying the WGC timeout twice', async () => {

  const rows = [{ id: 'window:1:0', name: 'fixture', displayId: '1' }];
  const requests = [];
  let encodes = 0;
  const binding = { sourceId: 'window:1:0', handle: '1', title: 'fixture', processId: 7, displayId: '1',
    imageWidth: 800, imageHeight: 600, windowRect: {}, clientRect: {} };
  const observation = { dataUrl: 'data:image/png;base64,AA', imageWidth: 800, imageHeight: 600 };
  const screenThumb = { getSize: () => ({ width: 1920, height: 1080 }), isEmpty: () => false,
    crop: () => ({ getSize: () => ({ width: 800, height: 600 }) }) };
  const sandbox = vm.createContext({
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    systemScreenLocked: false, quitting: false, screenAnalysisRequestInProgress: false, screenCaptureInProgress: false,
    screenCaptureEpoch: 0, getComputerDisplaySnapshot: () => [], normalizeDisplayFingerprint: () => ({}),
    sameDisplayFingerprint: () => true,
    computerEmptyThumbSources: new Map(),
    window: { name: 'fixture' },
    getInspectableWindowSources: () => rows,
    parseWindowSourceHandle: () => '1', resolveNativeDisplayId: () => '1',
    screen: { dipToScreenRect: (_window, rect) => rect,
      getAllDisplays: () => [{ id: '1', bounds: { x: 0, y: 0, width: 1920, height: 1080 } }] },
    runWindowsInputScript: async () => ({ ok: true, foreground: true, display: { rect: {} },
      windowRect: { x: 100, y: 100, width: 800, height: 600 },
      clientRect: { x: 100, y: 140, width: 800, height: 560 } }),
    desktopCapturer: { getSources: (options) => {
      requests.push({ kind: options.types.join(','), width: options.thumbnailSize.width, height: options.thumbnailSize.height });
      if (options.types.includes('screen')) return [{ id: 'screen:1:0', thumbnail: screenThumb }];
      return [{ id: 'window:1:0', name: 'fixture', display_id: '1',
        thumbnail: { getSize: () => ({ width: 0, height: 0 }), isEmpty: () => true } }];
    } },
    computerV2Entry: { isGrantCurrent: () => true },
    encodeComputerObservation: () => { encodes++; return encodes === 1 ? null : observation; },
    cropComputerObservationToClient: () => observation,
    createComputerTargetBinding: () => binding,
    resolveCaptureMapping: () => ({ handles: 1 }), resolveOwnedPopupCaptureMapping: () => ({ handles: 1 }),
    publishComputerGeometryDiagnostics: () => {},
    inspectComputerTargetBinding: async () => ({ ok: true }),
    log: () => {},
  });
  sandbox.captureComputerWindowObservationRaw = createComputerWindowCapture(sandbox).captureComputerWindowObservationRaw;

  const first = await sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: {}, requireForeground: true });
  assert.equal(first.ok, true, JSON.stringify({ status: first.status, error: first.error, requests, encodes }));
  const windowRequests = requests.filter((row) => row.kind === 'window');
  assert.deepEqual({ width: windowRequests[0].width, height: windowRequests[0].height }, { width: 1600, height: 1200 });
  console.log('B6D first ok=' + first.ok + ' requests=' + JSON.stringify(requests));
  assert.equal(encodes, 2, 'the empty thumbnail plus the screen-region fallback are each encoded once');
  const encodesAfterFirst = encodes, requestsBefore = requests.length;
  const second = await sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: {}, requireForeground: true });
  assert.equal(second.ok, true);
  const nextWindowRequest = requests.slice(requestsBefore).find((row) => row.kind === 'window');
  assert.deepEqual({ width: nextWindowRequest.width, height: nextWindowRequest.height }, { width: 0, height: 0 },
    'a known-empty thumbnail must not be rendered again');
  assert.equal(encodes, encodesAfterFirst + 1, 'only the screen-region fallback is encoded the second time');

});


test('B6e a probe capture never asks for the 1600x1200 window thumbnail while a display frame still does', async () => {

  const rows = [{ id: 'window:1:0', name: 'fixture', displayId: '1' }];
  const requests = [];
  let encodes = 0;
  const binding = { sourceId: 'window:1:0', handle: '1', title: 'fixture', processId: 7, displayId: '1',
    imageWidth: 800, imageHeight: 600, windowRect: {}, clientRect: {} };
  const observation = { dataUrl: 'data:image/png;base64,AA', imageWidth: 800, imageHeight: 600 };
  const emptyThumb = { getSize: () => ({ width: 0, height: 0 }), isEmpty: () => true };
  const windowThumb = { getSize: () => ({ width: 800, height: 600 }), isEmpty: () => false };
  const screenThumb = { getSize: () => ({ width: 1920, height: 1080 }), isEmpty: () => false,
    crop: () => ({ getSize: () => ({ width: 800, height: 600 }) }) };
  const sandbox = vm.createContext({
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    systemScreenLocked: false, quitting: false, screenAnalysisRequestInProgress: false, screenCaptureInProgress: false,
    screenCaptureEpoch: 0, getComputerDisplaySnapshot: () => [], normalizeDisplayFingerprint: () => ({}),
    sameDisplayFingerprint: () => true,
    computerEmptyThumbSources: new Map(),
    window: { name: 'fixture' },
    getInspectableWindowSources: () => rows,
    parseWindowSourceHandle: () => '1', resolveNativeDisplayId: () => '1',
    screen: { dipToScreenRect: (_window, rect) => rect,
      getAllDisplays: () => [{ id: '1', bounds: { x: 0, y: 0, width: 1920, height: 1080 } }] },
    runWindowsInputScript: async () => ({ ok: true, foreground: true, display: { rect: {} },
      windowRect: { x: 100, y: 100, width: 800, height: 600 },
      clientRect: { x: 100, y: 140, width: 800, height: 560 } }),
    desktopCapturer: { getSources: (options) => {
      requests.push({ kind: options.types.join(','), width: options.thumbnailSize.width, height: options.thumbnailSize.height });
      if (options.types.includes('screen')) return [{ id: 'screen:1:0', thumbnail: screenThumb }];
      // 真机行为：问 0×0 拿不到缩略图（WGC 也不必出首帧）；要 1600×1200 才给一张能编码的位图。
      return [{ id: 'window:1:0', name: 'fixture', display_id: '1',
        thumbnail: options.thumbnailSize.width > 0 ? windowThumb : emptyThumb }];
    } },
    computerV2Entry: { isGrantCurrent: () => true },
    encodeComputerObservation: () => { encodes++; return observation; },
    cropComputerObservationToClient: () => observation,
    createComputerTargetBinding: () => binding,
    resolveCaptureMapping: () => ({ handles: 1 }), resolveOwnedPopupCaptureMapping: () => ({ handles: 1 }),
    publishComputerGeometryDiagnostics: () => {},
    inspectComputerTargetBinding: async () => ({ ok: true }),
    log: () => {},
  });
  sandbox.captureComputerWindowObservationRaw = createComputerWindowCapture(sandbox).captureComputerWindowObservationRaw;

  const probe = await sandbox.captureComputerWindowObservationRaw('window:1:0',
    { resourceGrant: {}, requireForeground: true, probe: true });
  assert.equal(probe.ok, true, JSON.stringify({ status: probe.status, error: probe.error, requests }));
  const probeWindow = requests.find((row) => row.kind === 'window');
  assert.deepEqual({ width: probeWindow.width, height: probeWindow.height }, { width: 0, height: 0 },
    'a probe frame must not pay the WGC first-frame timeout');
  assert.equal(encodes, 1, 'the probe frame comes from the screen-region fallback only');
  assert.equal(sandbox.computerEmptyThumbSources.size, 0, 'a probe must not teach the empty-thumbnail cache');

  const display = await sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: {}, requireForeground: true });
  assert.equal(display.ok, true, JSON.stringify({ status: display.status, error: display.error, requests }));
  const displayWindow = requests.filter((row) => row.kind === 'window').at(-1);
  assert.deepEqual({ width: displayWindow.width, height: displayWindow.height }, { width: 1600, height: 1200 },
    'a display frame still asks for the 1600x1200 thumbnail');
  assert.equal(encodes, 2, 'the display frame is encoded straight from the window thumbnail');
});


test('B6c main upload forwards the bounded absolute session deadline, not a renewed duration grant', async () => {
  const h = authorizedHost(); let deadline;
  const request = h.sandbox.requestApi;
  h.sandbox.requestApi = (route, options) => { deadline = h.sandbox.activeComputerAssist.session.get().expiresAtMs; return request(route, options); };
  assert.equal((await h.sandbox.startComputerAssist(h.payload, h.grant)).ok, true);
  const sent = h.calls.find(row => row.route.endsWith('/start'));
  assert.equal(sent.body.expires_at_ms, deadline);
  assert.ok(deadline <= h.grant.expiresAtMs);
});

test('B5b2e actual main sends readonly flag and generic title without another focus/input or renewed deadline', async () => {
  const h = readonlyAuthorizedHost(); h.grant.expiresAtMs = Date.now() + 20000;
  assert.equal((await h.sandbox.startComputerAssist(h.payload, h.grant)).ok, true);
  const upload = h.calls.find(call => call.route === '/app/api/computer/start');
  assert.equal(upload.body.observation_only, true); assert.equal(upload.body.window_lease_refresh, true);
  assert.match(upload.body.target_title, /仅当前可见/); assert.ok(upload.body.max_duration_seconds <= 20);
  assert.equal(upload.body.task_applications, undefined); assert.equal(upload.body.text_transfer, undefined);
  assert.equal(h.calls.includes('focus'), false); assert.equal(h.calls.includes('execute'), false);
  assert.equal(h.grant.documentScope.live(), false);
});

test('B5b2e changed document or elapsed original deadline at preupload check yields zero model upload', async () => {
  for (const mode of ['document', 'expiry', 'cancel']) {
    const h = readonlyAuthorizedHost();
    if (mode === 'expiry') {
      // 启动编排搬进 desktop/computer-start.js 后不再读 vm 沙箱里的 Date，改成拨会话自己的时钟：
      // 文档检查放行后把 now() 拨快 120 秒，session.get() 当场判定 expired，preupload 闸门仍以
      // task_scope_expired 拦下，'零模型上传'的断言一个字没动。
      const createSession = h.sandbox.createComputerAssistSession;
      h.sandbox.createComputerAssistSession = options => createSession({ ...options, now: () => Date.now() + (h.sandbox.clockOffset || 0) });
    }
    h.grant.documentScope.check = async () => {
      if (mode === 'expiry') h.sandbox.clockOffset = 120000;
      if (mode === 'cancel') h.controller.abort();
      return mode !== 'document';
    };
    assert.equal((await h.sandbox.startComputerAssist(h.payload, h.grant)).ok, false, mode);
    assert.equal(h.calls.some(call => call.route === '/app/api/computer/start'), false, mode);
    assert.equal(h.calls.includes('execute'), false);
  }
});

test('B5b2e document invalidation during model response rejects late success and erases captured frame', async () => {
  const h = readonlyAuthorizedHost();
  h.sandbox.requestApi = async (route, options) => {
    h.calls.push({ route, body: JSON.parse(options.body) });
    h.grant.documentScope.check = async () => false; return { ok: true, text: '不应显示的迟到结果' };
  };
  const result = await h.sandbox.startComputerAssist(h.payload, h.grant);
  assert.equal(result.ok, false); assert.equal(result.text, undefined); assert.match(result.error, /文档范围/);
  assert.equal(h.sandbox.activeComputerAssist, null); assert.equal(h.grant.documentScope.live(), false);
});

test('B5b2e actual main rejects all non-observation tools before input, UIA and step consumption', async () => {
  for (const toolName of ['computer_inspect_ui', 'computer_click', 'computer_double_click', 'computer_scroll', 'computer_drag',
    'computer_type_text', 'computer_hotkey', 'computer_set_value', 'computer_invoke_element', 'computer_switch_app', 'computer_transfer_text']) {
    const { sandbox, context, request, calls } = host(); let inspected = 0, invalidated = 0;
    const grant = { signal: new AbortController().signal, documentScope: { permitsTool: () => false, invalidate: () => invalidated++ } };
    context.authorization = grant; sandbox.computerV2Entry = { isGrantCurrent: () => true, cancel: () => true };
    sandbox.inspectComputerTargetBinding = async () => { inspected++; return { ok: true }; };
    const result = await sandbox.handleComputerToolRequest({}, { ...request, toolName });
    assert.equal(result.ok, false, toolName); assert.equal(result.status, 'blocked', toolName);
    assert.equal(inspected, 0); assert.equal(context.session.get().steps, 0); assert.equal(calls.length, 0); assert.ok(invalidated > 0);
  }
});

test('B5b2e production capture wrapper checks scope before/after capture and clears raced frame', async () => {
  for (const mode of ['before', 'after', 'recipient', 'success', 'ordinary']) {
    let reads = 0, captures = 0, cancels = 0;
    const frame = { ok: true, observation: { dataUrl: 'data:image/jpeg;base64,fake' } };
    const grant = { documentScope: { check: async () => ++reads !== (mode === 'before' ? 1 : mode === 'after' ? 2 : -1) } };
    const context = vm.createContext({ computerOverlay: { withoutDecoration: fn => fn() },
      ...require('./computer-format'),
      ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
      computerV2Entry: { verifyGrant: async () => mode !== 'recipient', isGrantCurrent: () => true, cancel: () => cancels++ },
      captureComputerWindowObservationRaw: async (_source, options) => {
        captures++; assert.equal(options.requireForeground, mode === 'ordinary' ? undefined : true); return frame;
      } });
    context.captureComputerWindowObservation = createComputerWindowCapture(context).captureComputerWindowObservation;
    const result = await context.captureComputerWindowObservation('window:1:0', mode === 'ordinary' ? {} : { resourceGrant: grant });
    assert.equal(result.ok, ['success', 'ordinary'].includes(mode), mode);
    assert.equal(captures, ['before', 'recipient'].includes(mode) ? 0 : 1, mode);
    assert.equal(cancels, ['success', 'ordinary'].includes(mode) ? 0 : 1, mode);
    if (mode === 'after') assert.equal(frame.observation.dataUrl, '');
    if (mode === 'success') assert.equal(reads, 2);
  }
});

test('B5b2e pause/manual/automatic resume revoke readonly scope before metadata, image or control uploads', async () => {
  for (const mode of ['pause', 'resume', 'lease-resume']) {
    const { sandbox, context, calls } = host(); let invalidated = 0, captured = 0;
    context.authorization = { signal: new AbortController().signal, documentScope: { invalidate: () => invalidated++ } };
    sandbox.computerV2Entry = { isGrantCurrent: () => true, cancel: () => true };
    sandbox.captureComputerWindowObservation = async () => { captured++; throw new Error('no capture'); };
    const result = mode === 'pause' ? await sandbox.pauseComputerAssist() : mode === 'resume'
      ? await sandbox.resumeComputerAssist() : await sandbox.resumeLeaseComputerAssist(context, true);
    assert.equal(result.ok, false, mode); assert.equal(context.cancelled, true); assert.ok(invalidated > 0);
    assert.equal(captured, 0); assert.equal(calls.length, 0); assert.equal(sandbox.activeComputerAssist, null);
  }
});

test('B5b2e readonly lifecycle watcher cancels focus/frame changes and never renews permission', () => {
  for (const mode of ['same', 'focus', 'hidden', 'title', 'dpi', 'window', 'client']) {
    const { sandbox, context } = host(), stopped = [];
    sandbox.sameRect = sameRect; sandbox.sameWindowTitle = sameWindowTitle;
    Object.assign(context.binding, leaseRow()); context.authorization = { documentScope: {} };
    const lease = { root: leaseRow(), observeEvents: () => true }; context.windowLease = lease; context.leaseReady = true;
    sandbox.cancelComputerAssist = async reason => { stopped.push(reason); };
    sandbox.refreshComputerWindowLease = () => { throw new Error('readonly cannot renew'); };
    const native = { ...leaseRow(), alive: true, locked: false };
    if (mode === 'focus') native.foreground = false;
    if (mode === 'hidden') native.visible = false;
    if (mode === 'title') native.title = 'other document';
    if (mode === 'dpi') native.dpi = 144;
    if (mode === 'window') native.windowRect = { ...native.windowRect, x: 10 };
    if (mode === 'client') native.clientRect = { ...native.clientRect, width: 300 };
    sandbox.observeComputerApplicationLease(context, lease, native);
    assert.deepEqual(stopped, mode === 'same' ? [] : ['document_window_changed'], mode);
  }
});

test('main rejects forged identity object, task changes and budget escalation before focus or upload', async () => {
  for (const kind of ['clone', 'task', 'steps', 'duration']) {
    const { sandbox, calls, grant, payload } = authorizedHost();
    if (kind === 'task') payload.task = '未经授权任务';
    if (kind === 'steps') payload.maxSteps = 11;
    if (kind === 'duration') payload.maxDurationSeconds = 121;
    const result = await sandbox.startComputerAssist(payload, kind === 'clone' ? { ...grant } : grant);
    assert.equal(result.ok, false, kind); assert.equal(calls.length, 0, kind);
  }
});
test('authorization cancellation at focus gate prevents the first model upload', async () => {
  const { sandbox, calls, grant, payload, controller } = authorizedHost();
  sandbox.runWindowsInputScript = async () => { controller.abort(); return { ok: true }; };
  assert.equal((await sandbox.startComputerAssist(payload, grant)).ok, false);
  assert.equal(calls.length, 0);
});
test('authorization abort during model wait stops the actual main session and has no next input', async () => {
  const { sandbox, calls, grant, payload, controller } = authorizedHost();
  const started = deferred(), response = deferred();
  sandbox.requestApi = async route => { calls.push(route);
    if (route === '/app/api/computer/start') { started.resolve(); return response.promise; }
    return { ok: true };
  };
  const task = sandbox.startComputerAssist(payload, grant); await started.promise;
  controller.abort(); response.resolve({ ok: true, text: '迟到的结果' });
  const result = await task; assert.equal(result.cancelled, true); assert.equal(sandbox.activeComputerAssist, null);
  assert.equal(calls.filter(value => value === '/app/api/computer/cancel').length, 1);
  assert.equal(calls.includes('execute'), false);
});

test('missing target decoration aborts before the initial model upload and releases resources', async () => {
  const { sandbox, calls, grant, payload } = authorizedHost(); let cleared = 0, disposed = 0;
  sandbox.computerOverlay.start = async () => false;
  sandbox.computerOverlay.dispose = () => disposed++;
  sandbox.computerTaskPreview.clear = () => cleared++;
  assert.equal((await sandbox.startComputerAssist(payload, grant)).ok, false);
  assert.equal(calls.some(call => call.route === '/app/api/computer/start'), false);
  assert.equal(sandbox.activeComputerAssist, null); assert.ok(cleared > 0); assert.ok(disposed > 0);
});

test('cancel during prepared marker emits zero native input and never an issued marker', async () => {
  const { sandbox, request, calls } = host(); const hints = [];
  sandbox.computerOverlay.prepare = async kind => { hints.push('prepared:' + kind); await sandbox.cancelComputerAssist(); return false; };
  sandbox.computerOverlay.action = () => hints.push('issued');
  const result = await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  assert.equal(result.ok, false); assert.equal(calls.length, 0); assert.deepEqual(hints, ['prepared:computer_click']);
});

test('failed native input never shows an issued or verified marker', async () => {
  const { sandbox, request } = host(); const hints = [];
  sandbox.computerOverlay.action = (_kind, _point, phase) => hints.push(phase);
  sandbox.computerOverlay.phase = phase => hints.push(phase);
  sandbox.runWindowsInputScript = async mode => mode === 'execute' ? { ok: false, status: 'uncertain' } : { ok: true };
  const result = await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  assert.equal(result.ok, false); assert.equal(hints.includes('issued'), false); assert.equal(hints.includes('verified'), false);
});

test('model transport exception clears preview, decoration and live ownership', async () => {
  const { sandbox, grant, payload } = authorizedHost(); let clears = 0, disposed = 0;
  sandbox.computerTaskPreview.clear = () => clears++; sandbox.computerOverlay.dispose = () => disposed++;
  sandbox.requestApi = async () => { throw new Error('mock transport failure'); };
  assert.equal((await sandbox.startComputerAssist(payload, grant)).ok, false);
  assert.equal(sandbox.activeComputerAssist, null); assert.ok(clears > 0); assert.ok(disposed > 0);
});

test('preview publisher accepts only current live authorized task, never paused or late contexts', () => {
  const { sandbox, context } = host(); let images = 0; sandbox.computerTaskPreview.issue = () => images++;
  sandbox.publishComputerTaskPreview(context); assert.equal(images, 1);
  context.session.pause(); sandbox.publishComputerTaskPreview(context); assert.equal(images, 1);
  sandbox.activeComputerAssist = null; sandbox.publishComputerTaskPreview(context); assert.equal(images, 1);
});

test('cancel during issued feedback cannot take a subsequent screenshot or resurrect preview', async () => {
  const { sandbox, context, request, calls } = host(); let captures = 0;
  sandbox.captureComputerWindowObservation = async () => { captures++; throw new Error('late capture'); };
  sandbox.computerOverlay.issued = async () => { context.cancelled = true; sandbox.activeComputerAssist = null; };
  const result = await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  assert.equal(result.status, 'uncertain'); assert.equal(captures, 0); assert.equal(calls.length, 1);
});

test('UIA input completing after cancellation cannot publish issued feedback or recapture', async () => {
  const { sandbox, context, request } = host(); let captures = 0, hints = 0;
  context.uiaSnapshotToken = 'd'.repeat(48);
  sandbox.desktopToolSnapshots.peek = () => ({ sourceId: context.binding.sourceId,
    elements: new Map([[1, { controlType: 'ControlType.Edit', name: 'Test field', isPassword: false }]]) });
  sandbox.handleDesktopToolAction = async (_args, _type, _id, options) => {
    options.onInputIssued(); context.cancelled = true; sandbox.activeComputerAssist = null; return { ok: true };
  };
  sandbox.computerOverlay.issued = async () => hints++;
  sandbox.captureComputerWindowObservation = async () => captures++;
  const result = await sandbox.handleComputerToolRequest({ ref: 1, text: 'test' }, { ...request, toolName: 'computer_set_text' });
  assert.equal(result.status, 'uncertain'); assert.equal(hints, 0); assert.equal(captures, 0);
});

function leasedHost(options = {}) {
  const fixture = host(), { sandbox, context } = fixture;
  const row = leaseRow(), grant = { signal: new AbortController().signal, expiresAtMs: Date.now() + (Number(options.grantMs) || 60000) };
  context.authorization = grant;
  context.windowLease = createComputerWindowLease({ root: row, identity: leaseIdentity, expiresAtMs: grant.expiresAtMs });
  context.binding = { ...row, sourceId: 'window:1:0', v2Grant: grant, v2Identity: leaseIdentity,
    v2Lease: context.windowLease, displayFingerprint: 'topology' };
  const native = { row: { ...row, title: '普通新标题', windowRect: { ...row.windowRect, x: 30 }, clientRect: { ...row.clientRect, x: 30 } } };
  Object.assign(sandbox, { app: { isPackaged: false }, path, __dirname, frameKey, sameRect, sameWindowTitle, preferences: {}, findBlockedWindowSource,
    parseWindowSourceHandle: require('./windows-uia').parseWindowSourceHandle,
    computerV2Entry: { isGrantCurrent: () => true, verifyGrant: async () => true, cancel: () => false },
    getComputerDisplaySnapshot: () => 'topology', sameDisplayFingerprint: (a, b) => a === b,
    readComputerWindowLease: async () => leaseSnapshot(native.row), readWindowAppIdentity: async () => leaseIdentity,
    getInspectableWindowSources: async () => [{ id: 'window:1:0', name: native.row.title }],
    captureComputerWindowObservation: async (_id, options) => ({ ok: true,
      binding: { ...options.leaseBinding, ...native.row, sourceId: 'window:1:0' }, mapping: { fresh: true },
      observation: { dataUrl: 'data:image/jpeg;base64,fresh' } }),
  });
  return { ...fixture, native };
}

test('a direct input attempt behind the post-resume gate is refunded until it re-inspects', async () => {
  const h = leasedHost(); await h.sandbox.pauseComputerAssist();
  assert.equal((await bounded(h.sandbox.resumeComputerAssist())).ok, true);
  assert.equal(h.context.requiresFreshInputInspection, true);
  const before = h.context.session.get().steps;
  h.request.generation = h.context.session.get().generation;
  const request = {...h.request, toolName:'computer_type_text'};
  const first = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '不应输入' }, request));
  // Ending the run here killed run 9ef01a19d6c2: the model took a screenshot, asked to scroll, and the
  // refusal itself finished the task at 2/40. Nothing was sent, so the step goes back instead.
  assert.equal(first.status, 'fresh_inspection_required'); assert.equal(first.stepConsumed, false);
  assert.equal(h.context.freshInspectionRefusals, 1);
  assert.match(first.error, /computer_inspect_ui/);
  assert.match(first.error, /没有发出任何输入/);
  assert.equal(h.calls.length, 0); assert.equal(h.context.session.get().steps, before);
  assert.equal(h.context.terminalStatus, undefined);
  for (let i = 0; i < 2; i += 1) {
    await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '不应输入' }, request));
  }
  // Only a model that never inspects runs out of patience; the budget itself is untouched.
  assert.equal(h.context.terminalStatus, 'blocked');
  assert.equal(h.context.session.get().steps, before);
  assert.equal(h.calls.length, 0);
});

test('only a current successful UIA snapshot clears the post-resume input gate', async () => {
  const h = host(); h.context.requiresFreshInputInspection = true;
  h.sandbox.desktopToolTargets.issue = () => [{target_token:'fixture'}];
  h.sandbox.inspectDesktopToolUi = async () => ({ok:true,snapshot_token:'fresh-snapshot'});
  const result = await bounded(h.sandbox.handleComputerToolRequest({}, {...h.request,toolName:'computer_inspect_ui'}));
  assert.equal(result.ok,true); assert.equal(h.context.requiresFreshInputInspection,false); assert.equal(h.calls.length,0);
});

test('post-input moved-window capture failure holds paused with dead coordinates, then explicit resume gets a new frame without replay', async () => {
  const h = leasedHost(); let captures = 0;
  const capture = h.sandbox.captureComputerWindowObservation;
  h.sandbox.captureComputerWindowObservation = async (...args) => ++captures === 1
    ? { ok: false, status: 'capture_failed' } : capture(...args);
  h.sandbox.inspectComputerTargetBinding = async binding => ({ ok: binding.title === h.native.row.title, status: 'target_changed' });
  h.context.verifyingInput = true; h.context.inputInFlight = true; h.context.toolInFlight = true;
  const deadline = h.context.session.get().expiresAtMs;
  const result = await bounded(h.sandbox.captureComputerAssistNextObservation(h.context));
  assert.equal(result.paused, true); assert.equal(result.ok, true);
  assert.equal(h.context.session.get().status, 'paused'); assert.equal(h.context.cancelled, false);
  assert.equal(h.context.manualPause, true); assert.equal(h.context.observationToken, '');
  assert.equal(h.context.observation.dataUrl, ''); assert.equal(h.calls.length, 0);
  h.context.inputInFlight = false; h.context.toolInFlight = false; h.context.verifyingInput = false;
  assert.equal((await bounded(h.sandbox.resumeComputerAssist())).ok, true);
  assert.equal(h.context.session.get().status, 'active'); assert.equal(h.context.manualPause, false);
  assert.equal(h.context.binding.windowRect.x, 30); assert.equal(captures, 2);
  assert.equal(h.context.session.get().expiresAtMs, deadline); assert.equal(h.calls.length, 0);
});

test('manual pause and move during post-input verification remains paused until explicit re-observation', async () => {
  const h = leasedHost(); h.context.verifyingInput = true; h.context.inputInFlight = true;
  await h.sandbox.pauseComputerAssist();
  h.sandbox.inspectComputerTargetBinding = async () => ({ ok: false, status: 'target_changed' });
  const result = await bounded(h.sandbox.captureComputerAssistNextObservation(h.context));
  assert.equal(result.ok, true); assert.equal(result.paused, true);
  assert.equal(h.context.session.get().status, 'paused'); assert.equal(h.context.manualPauseReason, 'post_input_reobserve');
  assert.equal(h.context.terminalStatus, undefined); assert.equal(h.calls.length, 0);
});

test('post-input observation deferral never survives cancellation, expired grant, lock or invalid lease', async () => {
  for (const mode of ['cancel', 'grant', 'lock', 'lease']) {
    const h = leasedHost(); h.context.verifyingInput = true; h.context.inputInFlight = true;
    await h.sandbox.pauseComputerAssist();
    if (mode === 'cancel') h.context.cancelled = true;
    if (mode === 'grant') h.sandbox.computerV2Entry.isGrantCurrent = () => false;
    if (mode === 'lock') h.sandbox.systemScreenLocked = true;
    if (mode === 'lease') h.context.windowLease.invalidate();
    assert.equal(h.sandbox.deferComputerPostInputObservation(h.context), false, mode);
    assert.notEqual(h.context.manualPauseReason, 'post_input_reobserve', mode);
  }
});

test('manual leased resume re-reads moved background geometry, focuses only original HWND, and resumes from fresh capture', async () => {
  const h = leasedHost(), controls = [], focus = [];
  h.native.row = { ...h.native.row, foreground: false, dpi: 144,
    windowRect: { ...h.native.row.windowRect, x: -620 }, clientRect: { ...h.native.row.clientRect, x: -618 } };
  h.sandbox.requestApi = async (_route, options) => { controls.push(JSON.parse(options.body)); return { ok: true }; };
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    assert.equal(mode, 'focus'); assert.equal(target.handle, h.context.binding.handle);
    assert.equal(target.processId, h.context.binding.processId);
    assert.equal(options.action.expectedWindowRect.x, -620); assert.equal(options.action.expectedClientRect.x, -618);
    assert.equal(options.action.expectedDpi, 144); assert(options.action.lease);
    focus.push(mode); h.native.row.foreground = true; return { ok: true, foreground: true };
  };
  const deadline = h.context.session.get().expiresAtMs, old = h.context.observation;
  await h.sandbox.pauseComputerAssist();
  assert.equal((await bounded(h.sandbox.resumeComputerAssist())).ok, true);
  assert.deepEqual(focus, ['focus']); assert.equal(h.calls.length, 0);
  assert.equal(h.context.binding.windowRect.x, -620); assert.equal(h.context.mapping.fresh, true);
  assert.equal(h.context.session.get().expiresAtMs, deadline); assert.equal(h.context.session.get().steps, 0);
  assert.equal(old.dataUrl, ''); assert.equal(controls.filter(row => row.operation === 'resume').length, 1);
  assert.match(controls.at(-1).observation, /fresh/);
  assert.equal((await h.sandbox.handleComputerToolRequest({}, h.request)).status, 'paused');
});

test('manual resume refuses changed instance, disabled window or unrelated handle before foreground activation', async () => {
  for (const mode of ['instance', 'disabled', 'handle', 'topology']) {
    const h = leasedHost(); h.native.row.foreground = false; let focus = 0, captures = 0;
    h.sandbox.runWindowsInputScript = async () => { focus++; throw Error('invalid target must not focus'); };
    h.sandbox.captureComputerWindowObservation = async () => { captures++; throw Error('must not capture'); };
    if (mode === 'instance') h.sandbox.readWindowAppIdentity = async () => ({ ...leaseIdentity, processStarted: '987654321012345' });
    if (mode === 'disabled') h.native.row.enabled = false;
    if (mode === 'handle') h.native.row.handle = '2';
    if (mode === 'topology') h.sandbox.getComputerDisplaySnapshot = () => 'different';
    await h.sandbox.pauseComputerAssist();
    assert.equal((await bounded(h.sandbox.resumeComputerAssist())).ok, false, mode);
    assert.equal(focus, 0, mode); assert.equal(captures, 0, mode); assert.equal(h.calls.length, 0);
  }
});

test('cancellation or second pause during manual foreground restoration cannot resume or keep a late image', async () => {
  for (const operation of ['cancel', 'pause']) {
    const h = leasedHost(), started = deferred(), pending = deferred(); let captures = 0;
    h.native.row.foreground = false;
    h.sandbox.runWindowsInputScript = () => { started.resolve(); return pending.promise; };
    h.sandbox.captureComputerWindowObservation = async () => { captures++; throw Error('late activation must not capture'); };
    await h.sandbox.pauseComputerAssist(); const resuming = h.sandbox.resumeComputerAssist(); await bounded(started.promise);
    if (operation === 'cancel') await bounded(h.sandbox.cancelComputerAssist());
    else await bounded(h.sandbox.pauseComputerAssist());
    assert.equal((await bounded(resuming)).ok, false); pending.resolve({ ok: true });
    await new Promise(resolve => setImmediate(resolve)); assert.equal(captures, 0); assert.equal(h.calls.length, 0);
  }
});

test('automatic relock retries foreground focus instead of abandoning the run', async () => {
  // 真机 run 15672c0c4939：一次 target_not_foreground 就把 0 步任务整轮 cancel 掉了。
  // 现在窗口在重锁过程中短暂不在前台，会在预算内重新置前并接着做，不再判死整轮。
  assert.ok(transientForegroundReasons.has('target_not_foreground'), 'the transient list was read from main.js');
  const h = leasedHost(); h.native.row.foreground = false; let focus = 0;
  h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5;
  h.sandbox.runWindowsInputScript = async (mode) => {
    if (mode !== 'focus') { h.calls.push(mode); return { ok: true }; }
    focus += 1;
    if (focus < 3) return { ok: false, status: 'target_focus_denied' };
    h.native.row.foreground = true;
    return { ok: true };
  };
  const result = await bounded(h.sandbox.refreshComputerWindowLease(h.context));
  assert.equal(result.ok, true);
  assert.equal(focus, 3);
  assert.equal(h.context.cancelled, false);
  assert.equal(h.calls.length, 0);
});

test('a target that stays in the background pauses the run so the user can bring it back', async () => {
  const h = leasedHost(); h.native.row.foreground = false;
  h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5; h.sandbox.LEASE_FOREGROUND_RETRY_BUDGET_MS = 250;
  let focus = 0;
  h.sandbox.runWindowsInputScript = async (mode) => { if (mode === 'focus') focus += 1; return { ok: true }; };
  const result = await bounded(h.sandbox.refreshComputerWindowLease(h.context));
  // 预算内一直在重试置前，用完了就把任务停在暂停上，而不是 cancel 整轮。
  assert.deepEqual({ ok: result.ok, paused: result.paused }, { ok: false, paused: true });
  assert.ok(focus >= 2, 'kept retrying focus inside the budget: ' + focus);
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.manualPause, true);
  assert.equal(h.context.manualPauseReason, 'target_not_foreground');
  assert.equal(h.context.session.get().status, 'paused');
  // 用户把窗口切回前台后点「继续」：同一会话接着做，已发出的输入不会被重放。
  h.native.row.foreground = true;
  const resumed = await bounded(h.sandbox.resumeLeaseComputerAssist(h.context, false));
  assert.equal(resumed.ok, true);
  assert.equal(h.context.manualPause, false);
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.session.get().status, 'active');
});

test('a recapture that keeps failing pauses the run instead of cancelling it', async () => {
  // 真机 run eb708bac9ea8：重锁循环里一次失败都没记到就整轮取消，事后查不出是哪一步。
  // 现在每个出口都留名字，且「重拍失败」这种零输入的出口改成暂停。
  const h = leasedHost(); h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5;
  h.sandbox.captureComputerWindowObservation = async () => ({ ok: false, status: 'busy' });
  const result = await bounded(h.sandbox.refreshComputerWindowLease(h.context));
  assert.deepEqual({ ok: result.ok, paused: result.paused }, { ok: false, paused: true });
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.manualPauseReason, 'capture_failed');
  assert.equal(h.context.session.get().status, 'paused');
});

test('a frame that never settles ends the budget as a pause, not a cancellation', async () => {
  const h = leasedHost(); h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5; h.sandbox.LEASE_FOREGROUND_RETRY_BUDGET_MS = 120;
  let moved = 0;
  h.sandbox.readComputerWindowLease = async (_context, options) => {
    if (options && options.discover) { moved += 1; return leaseSnapshot({ ...h.native.row, windowRect: { ...h.native.row.windowRect, x: 30 + moved } }); }
    return leaseSnapshot(h.native.row);
  };
  const result = await bounded(h.sandbox.refreshComputerWindowLease(h.context));
  assert.ok(moved >= 1, 'kept re-reading the moving window: ' + moved);
  assert.deepEqual({ ok: result.ok, paused: result.paused }, { ok: false, paused: true });
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.manualPauseReason, 'resume_timeout');
});

test('a window that is no longer among the inspectable sources pauses the run instead of cancelling it', async () => {
  const h = leasedHost(); h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5;
  h.sandbox.getInspectableWindowSources = async () => [{ id: 'window:9:0', name: 'unrelated' }];
  const result = await bounded(h.sandbox.refreshComputerWindowLease(h.context));
  assert.deepEqual({ ok: result.ok, paused: result.paused }, { ok: false, paused: true });
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.manualPauseReason, 'window_source_unavailable');
});
test('foreground loss while input is in flight still ends the run as uncertain', async () => {
  // 已发出的输入不能靠「继续」重放：inputInFlight / verifyCompletedInput 这一路保持旧行为。
  const h = leasedHost(); h.native.row.foreground = false; h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5;
  let focus = 0; const cancels = [], logs = [];
  h.sandbox.runWindowsInputScript = async (mode) => { if (mode === 'focus') focus += 1; return { ok: true }; };
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  // 这条路径上的 cancel 是 fire-and-forget（真实代码也不 await 它），就地记账就够了；
  // 让真的 cancel 在后台跑完会拖着测试进程不退出（它要等一次永远不会来的渲染进程 ACK）。
  h.sandbox.cancelComputerAssist = async (reason) => { cancels.push(reason); h.context.cancelled = true; return { ok: true, cancelled: true }; };
  await bounded(h.sandbox.pauseComputerAssist('window_refresh'));
  h.context.inputInFlight = true; h.context.verifyingInput = true;
  const result = await bounded(h.sandbox.resumeLeaseComputerAssist(h.context, true, { verifyCompletedInput: true }));
  assert.equal(result.ok, false);
  assert.equal(result.paused, undefined);
  assert.deepEqual(cancels, ['lease_refresh_rejected']);
  assert.equal(h.context.cancelled, true);
  assert.equal(h.context.terminalStatus, 'uncertain');
  assert.equal(h.context.lastSafetyMessage, '输入后新窗口帧无法核实。');
  assert.ok(logs.some(line => line.includes('post_action_observation_failed')), logs.join(' | '));
  assert.ok(!h.context.manualPause, 'input in flight must never degrade to a pause');
  assert.equal(focus, 0, 'no focus retry while input is in flight');
});

test('B6d actual leased resume cancels hung providers at every stage and releases late private frames', async () => {
  for (const stage of ['grant', 'lease', 'identity', 'metadata', 'capture', 'overlay', 'inspection', 'ack']) {
    const h = leasedHost(), pending = deferred(), started = deferred();
    const hook = () => { started.resolve(); return pending.promise; };
    const deadline = h.context.session.get().expiresAtMs;
    if (stage === 'grant') h.sandbox.computerV2Entry.verifyGrant = hook;
    if (stage === 'lease') h.sandbox.readComputerWindowLease = hook;
    if (stage === 'identity') h.sandbox.readWindowAppIdentity = hook;
    if (stage === 'metadata') h.sandbox.getInspectableWindowSources = hook;
    if (stage === 'capture') h.sandbox.captureComputerWindowObservation = hook;
    if (stage === 'overlay') h.sandbox.computerOverlay.start = hook;
    if (stage === 'inspection') h.sandbox.inspectComputerTargetBinding = hook;
    if (stage === 'ack') h.sandbox.requestApi = (_route, options) => JSON.parse(options.body).operation === 'resume' ? hook() : { ok: true };
    const recovery = h.sandbox.refreshComputerWindowLease(h.context); await bounded(started.promise);
    await bounded(h.sandbox.cancelComputerAssist()); assert.equal((await bounded(recovery)).ok, false);
    const image = { dataUrl: 'late lease frame' };
    pending.resolve({ ok: true, observation: image, target: h.native.row, binding: h.context.binding });
    await new Promise(resolve => setImmediate(resolve));
    if (stage === 'capture') assert.equal(image.dataUrl, '');
    assert.equal(h.context.session.get().expiresAtMs, deadline); assert.equal(h.calls.length, 0, stage);
    assert.equal(h.sandbox.activeComputerAssist, null);
  }
});

test('B4a ordinary title/geometry renewal freezes synchronously, reobserves, retains budget and rejects old generation', async () => {
  const { sandbox, context, request, calls } = leasedHost(); const controls = [];
  sandbox.requestApi = async (_route, options) => { controls.push(JSON.parse(options.body)); return { ok: true }; };
  context.session.consumeReadOnlyStep();
  const deadline = context.session.get().expiresAtMs;
  const pending = sandbox.refreshComputerWindowLease(context);
  assert.equal(context.session.get().status, 'paused'); assert.equal(context.session.get().observationToken, '');
  assert.equal((await pending).ok, true); assert.equal(context.binding.title, '普通新标题');
  assert.equal(context.mapping.fresh, true); assert.equal(context.session.get().steps, 0);
  assert.equal(context.session.get().toolCalls, 1);
  assert.equal(context.session.get().expiresAtMs, deadline); assert.equal(context.windowLease.get().renewals, 1);
  assert.equal(controls[1].reason, 'window_refresh');
  assert.equal((await sandbox.handleComputerToolRequest({}, request)).status, 'paused'); assert.equal(calls.length, 0);
});

test('B4a concurrent change notifications share one recovery and never reissue a consumed action', async () => {
  const { sandbox, context } = leasedHost(); let captures = 0;
  const capture = sandbox.captureComputerWindowObservation;
  sandbox.captureComputerWindowObservation = async (...args) => { captures++; return capture(...args); };
  const a = sandbox.refreshComputerWindowLease(context), b = sandbox.refreshComputerWindowLease(context);
  assert.equal(a, b); await a; assert.equal(captures, 1);
});

test('B4a focus/topology/identity/password title changes prevent new screenshots and model resume', async () => {
  for (const kind of ['focus', 'topology', 'identity', 'sensitive', 'runtime']) {
    const { sandbox, context, native, calls } = leasedHost(); let captures = 0, resumes = 0;
    if (kind === 'focus') native.row.foreground = false;
    if (kind === 'focus') { sandbox.LEASE_FOREGROUND_RETRY_MS = 5; sandbox.LEASE_FOREGROUND_RETRY_BUDGET_MS = 250; }
    if (kind === 'topology') sandbox.getComputerDisplaySnapshot = () => 'new';
    if (kind === 'identity') sandbox.readWindowAppIdentity = async () => ({ ...leaseIdentity, processStarted: '987654321012345' });
    if (kind === 'sensitive') native.row.title = 'Password login';
    if (kind === 'runtime') native.row.runtimeId = [42, 99];
    sandbox.captureComputerWindowObservation = async () => { captures++; throw new Error('must not capture'); };
    sandbox.requestApi = async (_route, options) => { if (JSON.parse(options.body).operation === 'resume') resumes++; return { ok: true }; };
    const refresh = await bounded(sandbox.refreshComputerWindowLease(context));
    assert.equal(refresh.ok, false, kind);
    assert.equal(captures + resumes + calls.length, 0, kind);
    if (kind === 'focus') {
      // 自动重锁时「目标一时不在前台」属于瞬时失败：预算内重试置前后转成暂停，不再判死整轮
      // （真机 run 15672c0c4939）。身份/显示器/敏感标题/运行时变化仍然直接 reject，见下面的 else。
      assert.equal(refresh.paused, true, kind);
      assert.equal(context.cancelled, false, kind);
      assert.equal(context.manualPause, true, kind);
    } else {
      assert.equal(context.cancelled, true, kind);
    }
  }
});

test('B4a manual pause during automatic recovery cannot be overridden by a late resume acknowledgement', async () => {
  const { sandbox, context } = leasedHost(); const waiting = deferred(), sent = deferred();
  sandbox.requestApi = async (_route, options) => {
    if (JSON.parse(options.body).operation === 'resume') { sent.resolve(); return waiting.promise; }
    return { ok: true };
  };
  const recovery = sandbox.refreshComputerWindowLease(context); await sent.promise;
  await sandbox.pauseComputerAssist(); waiting.resolve({ ok: true }); await recovery;
  assert.equal(context.session.get().status, 'paused'); assert.equal(context.session.get().generation, 2);
  assert.equal(context.manualPause, true); assert.equal(context.session.get().observationToken, '');
});

test('B4a cancel while capture is pending discards late image and cannot resume', async () => {
  const { sandbox, context } = leasedHost(); const waiting = deferred(), sent = deferred(); let resumes = 0;
  sandbox.captureComputerWindowObservation = async () => { sent.resolve(); return waiting.promise; };
  sandbox.requestApi = async (_route, options) => { if (JSON.parse(options.body).operation === 'resume') resumes++; return { ok: true }; };
  const recovery = sandbox.refreshComputerWindowLease(context); await sent.promise; await sandbox.cancelComputerAssist();
  const observation = { dataUrl: 'data:image/jpeg;base64,late' }; waiting.resolve({ ok: true, observation }); await recovery;
  assert.equal(observation.dataUrl, ''); assert.equal(resumes, 0); assert.equal(context.windowLease.live(), false);
});

test('B4a missing lifecycle lease fails before any model upload and releases ownership', async () => {
  const { sandbox, calls, grant, payload } = authorizedHost();
  sandbox.watchOverlayTarget = () => ({ ready: Promise.resolve(false), stop() {} });
  assert.equal((await sandbox.startComputerAssist(payload, grant)).ok, false);
  assert.equal(calls.some(call => call.route === '/app/api/computer/start'), false); assert.equal(sandbox.activeComputerAssist, null);
});

test('B4a late geometry change during decoration or resume acknowledgement never opens the input gate', async () => {
  for (const phase of ['decoration', 'acknowledgement']) {
    const { sandbox, context } = leasedHost(); let checks = 0, resumes = 0;
    sandbox.inspectComputerTargetBinding = async () => ({ ok: ++checks < (phase === 'decoration' ? 1 : 2), status: 'target_changed' });
    sandbox.requestApi = async (_route, options) => { if (JSON.parse(options.body).operation === 'resume') resumes++; return { ok: true }; };
    const leaseResult = await sandbox.refreshComputerWindowLease(context);
    // 装饰/确认阶段改用「暂停交回用户」：没有发出任何输入，重拍失败不该判死整轮；
    // 但输入闸门依旧不打开（观察令牌清空、resume 次数不变）。
    assert.equal(leaseResult.paused, true);
    assert.equal(context.cancelled, false); assert.equal(context.session.get().observationToken, '');
    assert.equal(context.manualPause, true);
    assert.ok(['binding_changed', 'overlay_failed', 'control_resume_failed'].includes(context.manualPauseReason), context.manualPauseReason);
    assert.equal(context.terminalStatus, undefined);
    assert.equal(resumes, phase === 'decoration' ? 0 : 1);
  }
});

test('B4a successful native input followed by ordinary window change reobserves once and pairs old result without retry', async () => {
  const { sandbox, context, request, calls } = leasedHost(); let captures = 0, checks = 0;
  const capture = sandbox.captureComputerWindowObservation;
  sandbox.captureComputerWindowObservation = async (...args) => { captures++; return capture(...args); };
  sandbox.inspectComputerTargetBinding = async () => ({ ok: ++checks !== 2, status: 'target_changed' });
  const result = await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  assert.equal(result.status, 'paused'); assert.equal(result.stepConsumed, true);
  assert.equal(calls.length, 1); assert.equal(captures, 1); assert.equal(context.session.get().steps, 1);
  assert.equal(context.session.get().status, 'active'); assert.equal(context.session.get().generation, 1);
  assert.equal(context.binding.title, '普通新标题'); assert.equal(context.terminalStatus, undefined);
});

test('B4a explicit resume owns one renewal; watcher notifications cannot change its generation', async () => {
  const { sandbox, context } = leasedHost(); await sandbox.pauseComputerAssist();
  const baseCapture = sandbox.captureComputerWindowObservation;
  sandbox.captureComputerWindowObservation = async (...args) => {
    const generation = context.session.get().generation;
    await sandbox.refreshComputerWindowLease(context);
    assert.equal(context.session.get().generation, generation);
    return baseCapture(...args);
  };
  assert.equal((await sandbox.resumeComputerAssist()).ok, true);
  assert.equal(context.session.get().generation, 1); assert.equal(context.manualPause, false);
});

test('B4a movement can settle before one bounded recapture instead of reusing an intermediate rectangle', async () => {
  const { sandbox, context, native } = leasedHost(); let reads = 0;
  sandbox.readComputerWindowLease = async () => {
    reads++; return leaseSnapshot(reads === 1 ? { ...native.row, windowRect: { ...native.row.windowRect, x: 20 } } : native.row);
  };
  assert.equal((await sandbox.refreshComputerWindowLease(context)).ok, true);
  assert.equal(context.binding.windowRect.x, 30); assert.equal(context.windowLease.get().renewals, 1); assert.equal(reads, 4);
});

test('B4a failed post-input renewal stops uncertain without waiting on its own tool-drain or retrying', async () => {
  const { sandbox, context, request, calls } = leasedHost(); let checks = 0;
  sandbox.inspectComputerTargetBinding = async () => ({ ok: ++checks === 1, status: 'target_changed' });
  const result = await Promise.race([sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request),
    new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('self-drain deadlock')), 2000); timer.unref(); })]);
  assert.equal(result.status, 'uncertain'); assert.equal(context.terminalStatus, 'uncertain'); assert.equal(calls.length, 1);
  await context.cancelPromise;
  assert.equal(sandbox.activeComputerAssist, null); assert.equal(context.windowLease.live(), false);
});

function popupHost() {
  const fixture = leasedHost(), { sandbox, context, native, calls } = fixture;
  const root = leaseRow(), popup = { ...root, handle: '2', sourceId: 'window:2:0', runtimeId: [42,2], className: '#32770', title: 'Find options' };
  context.windowLease = createComputerWindowLease({ root, identity: leaseIdentity, expiresAtMs: context.authorization.expiresAtMs, allowPopups: true });
  context.binding = { ...context.binding, v2Lease: context.windowLease };
  native.row = root; let hasPopup = false;
  sandbox.runWindowsInputScript = async mode => {
    if (mode === 'execute') { calls.push(mode); hasPopup = true; native.row = popup;
      context.windowLease.observeEvents([{ sequence: 1, handle: '2', kind: 'create', atMs: Date.now() }]); }
    return { ok: true };
  };
  sandbox.inspectComputerTargetBinding = async binding => ({ ok: !hasPopup || binding.handle === '2', status: 'target_changed' });
  sandbox.readComputerWindowLease = async () => ({ ...leaseSnapshot(root), target: native.row, ownerChain: hasPopup ? ['1'] : [] });
  sandbox.getInspectableWindowSources = async () => [{ id: 'window:2:0', name: popup.title }];
  sandbox.dialog = { showMessageBox: async () => ({ response: 1 }) };
  sandbox.captureComputerWindowObservation = async (_id, options) => ({ ok: true, binding: { ...options.leaseBinding, ...native.row },
    mapping: { fresh: true }, observation: { dataUrl: 'data:image/jpeg;base64,popup' } });
  return { ...fixture, root, popup };
}

test('B6d cancel during popup scope dialog drains the already-issued action without granting late scope', async () => {
  const h = popupHost(), pending = deferred(), started = deferred(); let signal;
  h.sandbox.dialog.showMessageBox = options => { signal = options.signal; started.resolve(); return pending.promise; };
  const running = h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request); await bounded(started.promise);
  const stopping = h.sandbox.cancelComputerAssist(); assert.equal((await bounded(running)).status, 'uncertain'); await bounded(stopping);
  assert.equal(signal.aborted, true); assert.equal(h.sandbox.computerNativeDialogDepth, 1);
  pending.resolve({ response: 1 }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sandbox.computerNativeDialogDepth, 0); assert.equal(h.calls.length, 1);
});

test('B4b completed input creates owned dialog: confirm before any capture, new target budget stays, old tool paired without retry', async () => {
  const { sandbox, context, request, calls } = popupHost(), events = [];
  const capture = sandbox.captureComputerWindowObservation;
  sandbox.dialog.showMessageBox = async (_options) => { events.push('confirm'); assert.equal(context.session.get().status, 'resume_pending'); return { response: 1 }; };
  sandbox.captureComputerWindowObservation = async (...args) => { events.push('capture'); return capture(...args); };
  sandbox.requestApi = async (_route, options) => { const body = JSON.parse(options.body); if (body.operation === 'resume') events.push(body.reason); return { ok: true }; };
  const deadline = context.session.get().expiresAtMs;
  const result = await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
  assert.equal(result.status, 'paused'); assert.equal(result.stepConsumed, true);
  assert.deepEqual(events, ['confirm', 'capture', 'window_scope']); assert.equal(calls.length, 1);
  assert.equal(context.session.get().targetWindowId, 'window:2:0'); assert.equal(context.session.get().steps, 1);
  assert.equal(context.session.get().expiresAtMs, deadline); assert.equal(context.windowLease.inputProof().targetHandle, '2');
});

test('B4b reject scope, sensitive or truncated dialog, unobserved create: zero capture/upload and no repeated input', async () => {
  for (const variation of ['reject','password','truncated','no_event','cancel_confirm']) {
    const { sandbox, context, request, calls } = popupHost(); let captures = 0, resumes = 0;
    const read = sandbox.readComputerWindowLease;
    sandbox.readComputerWindowLease = async (...args) => { const s = await read(...args); return { ...s, password: variation === 'password', truncated: variation === 'truncated' }; };
    if (variation === 'no_event') sandbox.runWindowsInputScript = async mode => { if (mode === 'execute') calls.push(mode); return { ok: true }; };
    // no-event fixture still presents the new dialog, but has no native creation evidence.
    if (variation === 'no_event') sandbox.readComputerWindowLease = async () => ({ ...leaseSnapshot(leaseRow()), target: { ...leaseRow(), handle: '2', runtimeId: [42,2], className: '#32770' }, ownerChain: ['1'] });
    if (variation === 'no_event') sandbox.inspectComputerTargetBinding = async () => ({ ok: calls.length === 0, status: 'target_changed' });
    sandbox.dialog.showMessageBox = async () => {
      if (variation === 'cancel_confirm') { context.cancelled = true; context.session.cancel(); }
      return { response: variation === 'reject' ? 0 : 1 };
    };
    sandbox.captureComputerWindowObservation = async () => { captures++; return { ok: false }; };
    sandbox.requestApi = async (_route, options) => { if (JSON.parse(options.body).operation === 'resume') resumes++; return { ok: true }; };
    const result = await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request);
    assert.equal(result.status, 'uncertain', variation); assert.equal(captures, 0, variation); assert.equal(resumes, 0, variation); assert.equal(calls.length, 1, variation);
  }
});

test('B4b a dialog not initiated by completed native input cannot obtain scope approval', async () => {
  const { sandbox, context, native, popup, calls } = popupHost(); native.row = popup;
  sandbox.readComputerWindowLease = async () => ({ ...leaseSnapshot(leaseRow()), target: popup, ownerChain: ['1'] });
  let confirmations = 0; sandbox.dialog.showMessageBox = async () => { confirmations++; return { response: 1 }; };
  assert.equal((await sandbox.refreshComputerWindowLease(context)).ok, false);
  assert.equal(confirmations, 0); assert.equal(calls.length, 0); assert.equal(context.cancelled, true);
});

test('B4b dialog destroyed and same handle recreated during scope confirmation never gets captured', async () => {
  const { sandbox, context, request, calls } = popupHost(); let captures = 0;
  sandbox.dialog.showMessageBox = async () => {
    context.windowLease.observeEvents([{ sequence: 2, handle: '2', kind: 'destroy', atMs: Date.now() },
      { sequence: 3, handle: '2', kind: 'create', atMs: Date.now() }]);
    return { response: 1 };
  };
  sandbox.captureComputerWindowObservation = async () => { captures++; return { ok: false }; };
  assert.equal((await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request)).status, 'uncertain');
  assert.equal(captures, 0); assert.equal(calls.length, 1);
});

test('B4b missing independent dialog capture stops uncertain without model resume or input fallback', async () => {
  const { sandbox, context, request, calls } = popupHost(); let resumes = 0;
  sandbox.captureComputerWindowObservation = async () => ({ ok: false, status: 'capture_failed' });
  sandbox.requestApi = async (_route, options) => { if (JSON.parse(options.body).operation === 'resume') resumes++; return { ok: true }; };
  assert.equal((await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request)).status, 'uncertain');
  assert.equal(resumes, 0); assert.equal(calls.length, 1); assert.equal(context.windowLease.live(), false);
});

test('B4b popup close returns to exact root with fresh frame and no new approval/input/budget reset', async () => {
  const { sandbox, context, request, calls, root } = popupHost();
  assert.equal((await sandbox.handleComputerToolRequest({ x: 5, y: 5 }, request)).status, 'paused');
  const deadline = context.session.get().expiresAtMs;
  context.windowLease.observeEvents([{ sequence: 2, handle: '2', kind: 'destroy', atMs: Date.now() }]);
  sandbox.readComputerWindowLease = async () => leaseSnapshot(root);
  sandbox.getInspectableWindowSources = async () => [{ id: 'window:1:0', name: root.title }];
  sandbox.dialog.showMessageBox = async () => { throw new Error('root return must not request new scope'); };
  sandbox.captureComputerWindowObservation = async (_id, options) => ({ ok: true, binding: { ...options.leaseBinding, ...root, sourceId: 'window:1:0' },
    mapping: { fresh: true }, observation: { dataUrl: 'data:image/jpeg;base64,root-return' } });
  sandbox.inspectComputerTargetBinding = async binding => ({ ok: binding.handle === '1', status: 'target_changed' });
  assert.equal((await sandbox.refreshComputerWindowLease(context)).ok, true);
  assert.equal(context.session.get().targetWindowId, 'window:1:0'); assert.equal(context.session.get().steps, 1);
  assert.equal(context.session.get().expiresAtMs, deadline); assert.equal(context.windowLease.inputProof().targetHandle, '1');
  assert.equal(calls.length, 1); assert.equal(context.observation.dataUrl, 'data:image/jpeg;base64,root-return');
});

test('C4 the execute payload re-keys projected points onto the native x/y contract', async () => {
  // mapNormalizedPoint projects to {imageX,imageY,screenX,screenY} - there is no x/y
  // member. The native execute helper reads $action.point.x/.y as screen coordinates,
  // so a payload shipped as-is makes it evaluate 0/0, move the cursor to the screen
  // origin and refuse every single click with point_outside_client even though the very
  // same point had just passed hitTest (which receives the coordinates as parameters).
  // This pins the re-keying that bridges the two contracts.
  const h = confirmationFixture();
  h.sandbox.requiresComputerActionConfirmation = () => false;
  h.sandbox.mapComputerInputAction = () => ({ type: 'click',
    expectedWindowRect: { x: 100, y: 60, width: 560, height: 320 },
    expectedClientRect: { x: 108, y: 100, width: 544, height: 281 }, expectedDpi: 144,
    point: { imageX: 271, imageY: 140, screenX: 379, screenY: 240 } });
  const executeActions = [];
  h.sandbox.runWindowsInputScript = async (mode, target, payload) => {
    if (mode === 'execute') { executeActions.push(payload.action); return { ok: true, status: 'input_sent' }; }
    return { ok: true, runtimeId: [42, 7], processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.Edit').toString('base64'),
      labelBase64: Buffer.from('消息输入框').toString('base64') };
  };
  await bounded(h.sandbox.handleComputerToolRequest({ x: 500, y: 500 }, h.request));
  assert.equal(executeActions.length, 1, 'execute must be reached');
  assert.equal(executeActions[0].point.x, 379);
  assert.equal(executeActions[0].point.y, 240);
  // The geometry contract travels unchanged alongside the re-keyed point.
  assert.equal(executeActions[0].expectedClientRect.width, 544);
  assert.equal(executeActions[0].expectedDpi, 144);
  // And the projection-only fields do not leak into the native payload.
  assert.equal(executeActions[0].point.screenX, undefined);
  assert.equal(executeActions[0].point.imageX, undefined);
});

// ---------------------------------------------------------------------------
// Pointer precision: a click aimed at a small field lands on the bar behind it.
// WeChat's search box is 30px tall; three consecutive clicks nine pixels high hit
// the container, did nothing, and burned the task's step budget.
// ---------------------------------------------------------------------------

function snapFixture(snapControlType) {
  const h = pixelFixture('', { controlType: 'ControlType.Group' });
  h.request.toolName = 'computer_click';
  h.sandbox.computerActionReviews = createComputerActionReviews();
  h.sandbox.mapComputerInputAction = () => ({ type: 'click', point: { x: 135, y: 62, screenX: 793, screenY: 306 } });
  const executions = [], hitPoints = [], logs = [], native = deferred(), opened = deferred();
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  h.sandbox.dialog = { showMessageBox: () => { opened.resolve(); return native.promise; } };
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') { executions.push(JSON.parse(JSON.stringify(options.action))); return { ok: true }; }
    if (mode === 'hitTest') {
      hitPoints.push({ x: options.x, y: options.y });
      const snapped = options.x === 842;
      const kind = snapped ? snapControlType : 'ControlType.Group';
      return { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
        runtimeId: [42, snapped ? 7 : 8], processId: 1, isPassword: false,
        controlTypeBase64: Buffer.from(kind).toString('base64'), labelBase64: '',
        ...(snapped ? {} : { snapPoint: { x: 842, y: 330, distance: 55 } }) };
    }
    return { ok: true };
  };
  return { ...h, executions, hitPoints, logs, native, opened };
}

// The snapped target is an unlabelled field, which the policy layer requires a human to
// allow; the un-snapped container is ordinary and runs without asking. Drive whichever
// branch this fixture actually reached so the assertion follows the real gate.
async function runSnapRequest(f) {
  const running = f.sandbox.handleComputerToolRequest({ x: 135, y: 62 }, f.request);
  await new Promise(resolve => setImmediate(resolve));
  const review = f.sandbox.computerActionReviews.state();
  if (!review) return { result: await bounded(running), reviewed: false };
  f.sandbox.computerActionReviews.acknowledge({ sessionId: review.sessionId, reviewRef: review.ref, acknowledged: true });
  await bounded(f.opened.promise);
  f.native.resolve({ response: 1 });
  return { result: await bounded(running), reviewed: true };
}

test('a click that lands on the bar above a field is proved again on the field and executed there', async () => {
  const f = snapFixture('ControlType.Edit');
  const { result } = await runSnapRequest(f);
  assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + f.logs.join(' | '));
  assert.deepEqual(f.hitPoints, [{ x: 793, y: 306 }, { x: 842, y: 330 }], f.logs.join(' | '));
  assert.equal(f.executions.length, 1);
  assert.equal(f.executions[0].point.x, 842, 'the executed pointer must use the field, not the bar');
  assert.equal(f.executions[0].point.y, 330);
});

// Typing needs the same correction: aimed at the bar, the native helper refuses the whole
// step with text_target_not_safe and the task dies at step two, before any confirmation.
test('typing aimed at the bar is re-tested on the field before the helper can refuse it', async () => {
  const f = snapFixture('ControlType.Edit');
  f.request.toolName = 'computer_type_text';
  f.sandbox.mapComputerInputAction = () => ({ type: 'text', text: '测试A123',
    point: { x: 155, y: 57, screenX: 822, screenY: 301 } });
  await runSnapRequest(f);
  assert.deepEqual(f.hitPoints, [{ x: 822, y: 301 }, { x: 842, y: 330 }], f.logs.join(' | '));
  assert.ok(f.logs.some(line => line.includes('Computer pointer snapped') && line.includes('tool=computer_type_text')),
    f.logs.join(' | '));
});

test('the suggestion is discarded when the point it offers is not itself a field', async () => {
  const f = snapFixture('ControlType.Button');
  const { result } = await runSnapRequest(f);
  assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + f.logs.join(' | '));
  assert.equal(f.executions.length, 1);
  assert.equal(f.executions[0].point.x, 793, 'a suggestion re-tested as a non-field never moves the click');
  assert.equal(f.executions[0].point.y, 306);
});

test('a declared purpose must match the resolved field and refuses the wrong box before any input', async () => {
  const mismatch = ordinaryFieldFixture('message_draft'); mismatch.request.toolName = 'computer_type_text';
  const refused = await bounded(mismatch.sandbox.handleComputerToolRequest(
    { x: 5, y: 5, text: '测试A123', target_role: 'search' }, mismatch.request));
  assert.equal(refused.ok, false); assert.equal(refused.status, 'target_role_mismatch');
  assert.match(refused.error, /不是搜索框/); assert.equal(mismatch.actions.length, 0);
  assert.equal(mismatch.native.includes('execute'), false);

  const draft = ordinaryFieldFixture('message_draft'); draft.request.toolName = 'computer_type_text';
  const wrongWay = await bounded(draft.sandbox.handleComputerToolRequest(
    { x: 5, y: 5, text: '测试A123', target_role: 'search' }, draft.request));
  assert.equal(wrongWay.status, 'target_role_mismatch');

  const search = ordinaryFieldFixture('search_query'); search.request.toolName = 'computer_type_text';
  const accepted = await bounded(search.sandbox.handleComputerToolRequest(
    { x: 5, y: 5, text: '测试A123', target_role: 'search' }, search.request));
  assert.notEqual(accepted.status, 'target_role_mismatch'); assert.equal(search.native.includes('execute'), true);

  const bogus = ordinaryFieldFixture('search_query'); bogus.request.toolName = 'computer_type_text';
  const invalid = await bounded(bogus.sandbox.handleComputerToolRequest(
    { x: 5, y: 5, text: 'x', target_role: 'clipboard' }, bogus.request));
  assert.equal(invalid.status, 'target_role_invalid'); assert.equal(bogus.actions.length, 0);
});

test('a click inside the application own popup runs once without confirmation, and only for single clicks', async () => {
  const h = pixelFixture('', { controlType: 'ControlType.ListItem', label: '文件传输助手' }), actions = [];
  h.context.task = 'complete an ordinary task'; h.request.toolName = 'computer_click';
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') { actions.push(options.action); return { ok: true }; }
    return { ok: true, available: true, ownPopupClick: true, processId: 1, runtimeId: [42, 31], isPassword: false,
      enabled: true, keyboardFocusable: true, readOnly: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64'),
      fieldContext: { version: 1, source: 'uia-context-v1', role: 'unknown', sensitive: false, uniqueEdit: false,
        parentRuntimeId: [42, 2], contextHash: 'a'.repeat(64), anchorHash: 'b'.repeat(64) } };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 235, y: 184 }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(actions.length, 1);

  // Typing must never inherit a popup click: the field rules still require a verified Edit
  // inside the authorized window.
  const typed = pixelFixture('', { controlType: 'ControlType.ListItem', label: '文件传输助手' });
  typed.context.task = 'complete an ordinary task'; typed.request.toolName = 'computer_type_text';
  typed.sandbox.runWindowsInputScript = async mode => (mode === 'execute'
    ? { ok: true } : { ok: true, available: true, ownPopupClick: true, processId: 1, runtimeId: [42, 31],
      isPassword: false, enabled: true, keyboardFocusable: true, readOnly: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') });
  const refused = await bounded(typed.sandbox.handleComputerToolRequest({ x: 235, y: 184, text: '测试' }, typed.request));
  assert.equal(refused.ok, false); assert.equal(refused.stepConsumed, false);
  assert.match(refused.error, /弹层/);
});

function adoptionFixture() {
  const { createComputerTargetBinding } = require('./computer-window-target');
  const { resolveCaptureMapping } = require('./computer-geometry');
  const { sameAppIdentity } = require('./windows-app-identity');
  const displays = [{ id: '1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }];
  const display = { rect: { x: 0, y: 0, width: 1920, height: 1080 }, device: 'MON-A' };
  const binding = createComputerTargetBinding({
    source: { id: 'window:1:0', name: '无害标靶', displayId: '1' },
    inspection: { processId: 1, windowRect: { x: 0, y: 0, width: 400, height: 400 },
      clientRect: { x: 0, y: 20, width: 400, height: 380 }, dpi: 96, display },
    imageWidth: 400, imageHeight: 380, displays,
  });
  const movedRow = { ...leaseRow(), windowRect: { x: 60, y: 40, width: 400, height: 400 },
    clientRect: { x: 60, y: 60, width: 400, height: 380 } };
  const h = host();
  const logs = [];
  const controller = new AbortController();
  Object.assign(h.sandbox, {
    app: { isPackaged: false }, path, __dirname, createComputerTargetBinding, createComputerWindowLease, resolveCaptureMapping,
    sameRect, sameWindowTitle, sameAppIdentity, watchOverlayTarget: () => ({ ready: Promise.resolve(true), stop() {} }),
    getComputerDisplaySnapshot: () => displays,
    computerNativeTarget: (row) => ({ handle: row.handle, processId: row.processId, title: row.title }),
    readWindowAppIdentity: async () => leaseIdentity,
    readWindowLease: async () => leaseSnapshot(movedRow),
    runWindowsInputScript: async () => ({ ok: true, foreground: true, processId: 1, dpi: 96, display,
      windowRect: movedRow.windowRect, clientRect: movedRow.clientRect }),
    computerV2Entry: { isGrantCurrent: () => true },
    log: (message, extra) => { logs.push(message + (extra ? ' ' + extra : '')); },
  });
  const context = {
    authorization: { signal: controller.signal, expiresAtMs: Date.now() + 60000 },
    session: { get: () => ({ expiresAtMs: Date.now() + 60000 }) },
    mapping: Object.freeze({ kind: 'stale' }),
    binding: Object.freeze({ ...binding, sourceId: 'window:1:0', v2Identity: leaseIdentity, v2Grant: {} }),
    windowLease: createComputerWindowLease({ root: leaseRow(), identity: leaseIdentity,
      expiresAtMs: Date.now() + 60000, allowPopups: true }),
  };
  h.sandbox.activeComputerAssist = context;
  return { sandbox: h.sandbox, context, movedRow, displays, display, controller, logs };
}

test('a target dragged between the lease snapshot and the recheck is adopted instead of failing the run', async () => {
  const f = adoptionFixture();
  assert.equal(await f.sandbox.adoptMovedComputerWindow(f.context), true, f.logs.join(' | '));
  assert.equal(f.context.binding.windowRect.x, 60);
  assert.equal(f.context.binding.clientRect.y, 60);
  assert.equal(f.context.binding.title, '无害标靶');
  assert.equal(f.context.binding.v2Identity, leaseIdentity);
  assert.equal(f.context.mapping.kind, 'client');
  assert.equal(f.context.mapping.imageWidth, 400);
  assert.equal(f.context.windowLease.matches(leaseSnapshot(f.movedRow), leaseIdentity), true);
});

test('adoption refuses a resized client area and leaves the binding and mapping untouched', async () => {
  const f = adoptionFixture();
  f.sandbox.runWindowsInputScript = async () => ({ ok: true, foreground: true, processId: 1, dpi: 96,
    display: f.display, windowRect: { x: 60, y: 40, width: 300, height: 400 },
    clientRect: { x: 60, y: 60, width: 300, height: 380 } });
  const before = f.context.binding;
  assert.equal(await f.sandbox.adoptMovedComputerWindow(f.context), false);
  assert.equal(f.context.binding, before);
  assert.equal(f.context.mapping.kind, 'stale');
});

test('adoption refuses when the inspect no longer reports the target in the foreground', async () => {
  const f = adoptionFixture();
  f.sandbox.runWindowsInputScript = async () => ({ ok: true, foreground: false, processId: 1, dpi: 96,
    display: f.display, windowRect: f.movedRow.windowRect, clientRect: f.movedRow.clientRect });
  const before = f.context.binding;
  assert.equal(await f.sandbox.adoptMovedComputerWindow(f.context), false);
  assert.equal(f.context.binding, before);
});

test('lease initialization adopts a moved window and rechecks it before handing over to the model', async () => {
  const f = adoptionFixture();
  let rechecks = 0;
  f.sandbox.readWindowLease = async () => leaseSnapshot();
  f.sandbox.inspectComputerTargetBinding = async () => (++rechecks === 1 ? { ok: false, status: 'target_changed' } : { ok: true });
  // 第十二刀把 adoptMovedComputerWindow 搬进了 desktop/computer-lease-rebuild.js，initializeComputerWindowLease
  // 调的是模块里的本名，沙箱桩已经拦不到它（拦得到就等于把实现改回去）。改成看它真跑出来的结果：
  // 绑定被重锚到实时矩形、打了 adopted 日志，然后才做第二次复检。
  assert.equal(await f.sandbox.initializeComputerWindowLease(f.context), true);
  assert.equal(rechecks, 2);
  assert.equal(f.context.binding.windowRect.x, 60);
  assert.equal(f.context.binding.clientRect.y, 60);
  assert.ok(f.logs.some(line => line.startsWith('Computer window adopted')), f.logs.join(' | '));
  assert.equal(f.context.leaseReady, true);
  assert.equal(f.context.leaseFailure, undefined);
});

test('lease initialization still fails when the moved window cannot be adopted', async () => {
  const f = adoptionFixture();
  let rechecks = 0;
  f.sandbox.readWindowLease = async () => leaseSnapshot();
  f.sandbox.inspectComputerTargetBinding = async () => { rechecks++; return { ok: false, status: 'target_changed' }; };
  // 同上：桩拦不到模块内的 adoptMovedComputerWindow，改用一个真的装不上的窗口 —— 客户区被改宽
  // （300≠400），真实现按 client_resized 拒绝，等价于原来那个 async () => false 的桩。
  f.sandbox.runWindowsInputScript = async () => ({ ok: true, foreground: true, processId: 1, dpi: 96,
    display: f.display, windowRect: { x: 60, y: 40, width: 300, height: 400 },
    clientRect: { x: 60, y: 60, width: 300, height: 380 } });
  assert.equal(await f.sandbox.initializeComputerWindowLease(f.context), false);
  assert.equal(rechecks, 1);
  assert.equal(f.context.leaseFailure, 'window_lease_recheck_failed');
  assert.equal(f.context.leaseReady, false);
});

test('lease initialization re-anchors a purely moved window instead of failing the round', async () => {
  const f = adoptionFixture();
  assert.equal(await f.sandbox.initializeComputerWindowLease(f.context), true, f.logs.join(' | '));
  assert.equal(f.context.leaseFailure, undefined);
  assert.equal(f.context.leaseReady, true);
  assert.equal(f.context.binding.windowRect.x, 60, 'the binding follows the window it kept');
  assert.equal(f.context.binding.windowRect.y, 40);
  assert.equal(f.context.binding.clientRect.x, 60);
  assert.equal(f.context.binding.clientRect.y, 60);
  assert.equal(f.context.binding.v2Identity, leaseIdentity, 'the window identity is untouched');
  assert.ok(f.context.binding.v2Lease, 'the lease is still attached to the re-anchored binding');
  assert.equal(f.context.mapping.kind, 'client');
  assert.equal(f.context.mapping.imageWidth, 400);
  assert.equal(f.context.mapping.screenRect.x, 60, 'the mapping follows the window, not the capture origin');
  assert.ok(f.logs.some(line => line.startsWith('Computer binding reanchored before lease')),
    'the re-anchor is logged: ' + f.logs.join(' | '));
});

test('lease initialization still refuses a resized window and a changed dpi', async () => {
  const wide = adoptionFixture();
  wide.sandbox.readWindowLease = async () => leaseSnapshot({ ...wide.movedRow,
    windowRect: { x: 60, y: 40, width: 320, height: 400 } });
  const beforeWide = wide.context.binding;
  assert.equal(await wide.sandbox.initializeComputerWindowLease(wide.context), false);
  assert.equal(wide.context.leaseFailure, 'window_lease_rect_changed');
  assert.notEqual(wide.context.leaseReady, true, 'the lease never reports ready');
  assert.equal(wide.context.binding, beforeWide, 'a resize never re-anchors the binding');
  assert.equal(wide.context.mapping.kind, 'stale', 'a resize never re-anchors the mapping');

  const tall = adoptionFixture();
  tall.sandbox.readWindowLease = async () => leaseSnapshot({ ...tall.movedRow,
    clientRect: { x: 60, y: 60, width: 400, height: 300 } });
  assert.equal(await tall.sandbox.initializeComputerWindowLease(tall.context), false);
  assert.equal(tall.context.leaseFailure, 'window_lease_client_changed');
  assert.notEqual(tall.context.leaseReady, true, 'the lease never reports ready');
  assert.equal(tall.context.mapping.kind, 'stale');

  const scaled = adoptionFixture();
  scaled.sandbox.readWindowLease = async () => leaseSnapshot({ ...scaled.movedRow, dpi: 144 });
  assert.equal(await scaled.sandbox.initializeComputerWindowLease(scaled.context), false);
  assert.equal(scaled.context.leaseFailure, 'window_lease_dpi_changed');
  assert.notEqual(scaled.context.leaseReady, true, 'the lease never reports ready');
});

function rebindFixture() {
  const { createComputerTargetBinding } = require('./computer-window-target');
  const { resolveCaptureMapping } = require('./computer-geometry');
  const { sameAppIdentity } = require('./windows-app-identity');
  const displays = [{ id: '1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }];
  const display = { rect: { x: 0, y: 0, width: 1920, height: 1080 }, device: 'MON-A' };
  const inspection = { processId: 1, windowRect: { x: 0, y: 0, width: 400, height: 400 },
    clientRect: { x: 0, y: 20, width: 400, height: 380 }, dpi: 96, display };
  const login = createComputerTargetBinding({ source: { id: 'window:1:0', name: '微信登录', displayId: '1' },
    inspection, imageWidth: 400, imageHeight: 380, displays });
  const main = createComputerTargetBinding({ source: { id: 'window:9:0', name: '微信', displayId: '1' },
    inspection, imageWidth: 400, imageHeight: 380, displays });
  const row = { ...leaseRow(), handle: '9', title: '微信' };
  const logs = [], cancelled = [];
  const controller = new AbortController();
  const h = host();
  const session = createComputerAssistSession({ sessionId: 'a'.repeat(48), targetWindowId: 'window:1:0',
    maxSteps: 8, maxDurationSeconds: 60, observationToken: 'b'.repeat(48) });
  Object.assign(h.sandbox, {
    app: { isPackaged: false }, path, __dirname, createComputerWindowLease, resolveCaptureMapping,
    sameRect, sameWindowTitle, sameAppIdentity, watchOverlayTarget: () => ({ ready: Promise.resolve(true), stop() {} }),
    getComputerDisplaySnapshot: () => displays,
    computerNativeTarget: (value) => ({ handle: value.handle, processId: value.processId, title: value.title }),
    runWindowsAppHost: async () => ({ ok: true, windows: [
      { id: 'window:1:0', name: '微信登录', processId: 1, minimized: false },
      { id: 'window:9:0', name: '微信', processId: 1, minimized: false },
    ] }),
    readWindowAppIdentity: async () => leaseIdentity,
    readWindowLease: async () => leaseSnapshot(row),
    captureComputerWindowObservation: async () => ({ ok: true, binding: main, observation: {
      dataUrl: 'data:image/jpeg;base64,rebound' },
      mapping: resolveCaptureMapping({ imageWidth: 400, imageHeight: 380,
        windowRect: main.windowRect, clientRect: main.clientRect }) }),
    computerV2Entry: { isGrantCurrent: () => true, verifyGrant: async () => true },
    cancelComputerAssist: async (reason) => { cancelled.push(reason); return true; },
    log: (message, extra) => { logs.push(message + (extra ? ' ' + extra : '')); },
  });
  const context = {
    sessionId: 'a'.repeat(48), session,
    authorization: { signal: controller.signal, expiresAtMs: Date.now() + 60000, identity: leaseIdentity },
    binding: Object.freeze({ ...login, sourceId: 'window:1:0', v2Identity: leaseIdentity, v2Grant: {} }),
    mapping: Object.freeze({ kind: 'stale' }), observation: { dataUrl: 'data:image/jpeg;base64,first' },
    observationCapturedAtMs: Date.now(), observationToken: 'b'.repeat(48), uiaSnapshotToken: '',
    cancelled: false, inputInFlight: false, toolInFlight: false, verifyingInput: false, leaseReady: false,
    windowLease: createComputerWindowLease({ root: leaseRow(), identity: leaseIdentity,
      expiresAtMs: Date.now() + 60000, allowPopups: true }),
    leaseWatch: { ready: Promise.resolve(true), stop() {} },
  };
  h.sandbox.activeComputerAssist = context;
  return { sandbox: h.sandbox, context, cancelled, logs, row, controller };
}

test('a destroyed window is rebound to the same process main window with a fresh frame', async () => {
  const f = rebindFixture();
  assert.equal(await f.sandbox.recoverLostComputerWindow(f.context, 'lease_target_destroyed'), true, f.logs.join(' | '));
  assert.equal(f.context.binding.handle, '9');
  assert.equal(f.context.binding.sourceId, 'window:9:0');
  assert.equal(f.context.binding.v2Identity, leaseIdentity);
  assert.equal(f.context.mapping.kind, 'client');
  assert.equal(f.context.observation.dataUrl, 'data:image/jpeg;base64,rebound');
  assert.notEqual(f.context.observationToken, 'b'.repeat(48));
  assert.equal(f.context.session.get().observationToken, f.context.observationToken);
  assert.equal(f.context.windowLease.live(), true);
  assert.equal(f.context.leaseReady, true);
  assert.deepEqual(f.cancelled, []);
});

test('rebinding refuses a different process instance and stops the run instead', async () => {
  const f = rebindFixture();
  f.sandbox.readWindowAppIdentity = async () => ({ ...leaseIdentity, processStarted: '987654321012345' });
  f.sandbox.captureComputerWindowObservation = async () => ({ ok: false, status: 'target_changed' });
  assert.equal(await f.sandbox.recoverLostComputerWindow(f.context, 'lease_events_lost'), false);
  assert.equal(f.context.binding.sourceId, 'window:1:0');
  assert.deepEqual(f.cancelled, ['lease_events_lost']);
});

test('rebinding never runs while an input is in flight: the run stops and says why', async () => {
  const f = rebindFixture();
  let listed = 0;
  f.sandbox.runWindowsAppHost = async () => { listed += 1; return { ok: true, windows: [] }; };
  f.context.inputInFlight = true;
  assert.equal(await f.sandbox.recoverLostComputerWindow(f.context, 'lease_target_destroyed'), false);
  assert.equal(listed, 0);
  assert.equal(f.context.binding.sourceId, 'window:1:0');
  assert.deepEqual(f.cancelled, ['lease_target_destroyed']);
});

test('lease initialization rebinds when the authorized window was replaced during preparation', async () => {
  const f = rebindFixture();
  f.sandbox.readWindowLease = async (handle) => leaseSnapshot(handle === '9' ? f.row : { ...leaseRow(), title: '微信登录' });
  let rechecks = 0;
  f.sandbox.inspectComputerTargetBinding = async () => {
    rechecks += 1;
    return rechecks === 1 ? { ok: false, status: 'target_changed' } : { ok: true };
  };
  f.sandbox.adoptMovedComputerWindow = async () => false;
  assert.equal(await f.sandbox.initializeComputerWindowLease(f.context), true, f.logs.join(' | '));
  assert.equal(rechecks, 2);
  assert.equal(f.context.binding.sourceId, 'window:9:0');
  assert.equal(f.context.observation.dataUrl, 'data:image/jpeg;base64,rebound');
  assert.equal(f.context.leaseReady, true);
  assert.deepEqual(f.cancelled, []);
});
test('the lifecycle watcher hands a vanished window to the rebind path instead of ending the run', async () => {
  const f = rebindFixture();
  f.sandbox.observeComputerApplicationLease(f.context, f.context.windowLease, { alive: false, events: [] });
  const pending = f.context.rebindPromise;
  assert.ok(pending, f.logs.join(' | '));
  assert.equal(await pending, true, f.logs.join(' | '));
  assert.equal(f.context.binding.sourceId, 'window:9:0');
  assert.deepEqual(f.cancelled, []);
});
test('a window destroyed while the run is paused is remembered instead of ending it', async () => {
  const f = rebindFixture();
  const notices = [];
  f.sandbox.syncComputerNotification = (status, message) => notices.push(status + ':' + message);
  assert.equal(f.context.session.pause('workbench_focused').status, 'paused');
  assert.equal(await f.sandbox.recoverLostComputerWindow(f.context, 'lease_events_lost'), true, f.logs.join(' | '));
  // 等人时必须叫得应：publish 自己那条 resume_pending 只是撤残留通知，真正提醒的是最后这条
  // （工作台在前台时 syncComputerNotification 会自己 dismiss，不会打扰）。
  assert.equal(notices.at(-1), 'needs_review:目标窗口已关闭；任务已暂停，窗口回来后会自动继续，不用手动点「继续」。');
  assert.deepEqual(f.cancelled, []);
  assert.equal(f.context.rebindPending, 'lease_events_lost');
  assert.equal(f.context.binding.sourceId, 'window:1:0');
  assert.ok(f.logs.some(line => line.includes('Computer window rebind deferred')
    && line.includes('state=paused')), f.logs.join(' | '));
});

test('resuming a paused run rebinds the replacement window before the old lease is used again', async () => {
  const f = rebindFixture();
  f.context.session.pause('workbench_focused');
  f.context.pauseAcknowledged = true;
  await f.sandbox.recoverLostComputerWindow(f.context, 'lease_events_lost');
  f.sandbox.runWindowsAppHost = async () => ({ ok: false, status: 'denied' });
  const result = await f.sandbox.resumeLeaseComputerAssist(f.context);
  assert.equal(result.ok, false);
  // 失败不是终点：待办要放回去，下一次「继续」仍然先找接替窗口。
  assert.equal(f.context.rebindPending, 'lease_events_lost');
  assert.equal(result.error, '目标窗口已关闭，同一应用里没有可接替的窗口；任务已停止，没有沿用旧坐标。');
  assert.equal(f.context.session.get().status, 'paused');
  assert.equal(f.context.binding.sourceId, 'window:1:0');
  assert.deepEqual(f.cancelled, ['lease_refresh_rejected']);
  assert.ok(f.logs.some(line => line.includes('Computer window rebind on resume')
    && line.includes('cause=resume_lease_events_lost')), f.logs.join(' | '));
});
function captureWatch(f) {
  let options;
  f.sandbox.watchOverlayTarget = (_binding, _expires, value) => {
    options = value;
    return { ready: Promise.resolve(true), stop() {} };
  };
  f.sandbox.watchComputerApplicationLease(f.context, f.context.windowLease, f.context.binding);
  return () => options.onFailure();
}

test('a lifecycle watcher that dies while the run is paused defers instead of ending it', async () => {
  const f = rebindFixture();
  f.context.session.pause('workbench_focused');
  const fail = captureWatch(f);
  fail();
  await Promise.resolve();
  assert.deepEqual(f.cancelled, []);
  assert.equal(f.context.rebindPending, 'lease_watch_failed');
  assert.ok(f.logs.some(line => line.includes('Computer window rebind deferred')
    && line.includes('cause=lease_watch_failed')), f.logs.join(' | '));
});

test('a dead lifecycle watcher hands the run to the rebind path instead of ending it', async () => {
  const f = rebindFixture();
  const fail = captureWatch(f);
  fail();
  assert.ok(f.context.rebindPromise, f.logs.join(' | '));
  assert.equal(await f.context.rebindPromise, true, f.logs.join(' | '));
  assert.equal(f.context.binding.sourceId, 'window:9:0');
  assert.equal(f.context.leaseReady, true);
  assert.deepEqual(f.cancelled, []);
});

test('a watcher that keeps dying still ends the run once the recovery budget is spent', async () => {
  const f = rebindFixture();
  f.context.session.pause('workbench_focused');
  const fail = captureWatch(f);
  for (let round = 0; round < 3; round += 1) fail();
  assert.deepEqual(f.cancelled, []);
  fail();
  assert.deepEqual(f.cancelled, ['lease_watch_failed']);
});
test('rebinding while the run is paused says so instead of reporting a running task', async () => {
  const f = rebindFixture();
  const statuses = [];
  f.sandbox.publishComputerAssistStatus = status => statuses.push(status);
  assert.equal(f.context.session.pause('workbench_focused').status, 'paused');
  const captured = await f.sandbox.rebindComputerApplicationWindow(f.context, 'test_paused');
  assert.ok(captured, f.logs.join(' | '));
  assert.equal(f.context.binding.sourceId, 'window:9:0');
  assert.deepEqual(statuses, ['paused']);
});

test('watcher failures spaced out over time do not spend the recovery budget', async () => {
  const f = rebindFixture();
  f.context.session.pause('workbench_focused');
  const fail = captureWatch(f);
  for (let round = 0; round < 5; round += 1) {
    f.context.watcherFailedAtMs = Date.now() - 60_000;
    fail();
  }
  assert.deepEqual(f.cancelled, []);
  assert.equal(f.context.rebindPending, 'lease_watch_failed');
});
test('a run paused by a lost window resumes itself once the replacement window is back', async () => {
  const f = rebindFixture();
  const resumes = [];
  f.sandbox.resumeLeaseComputerAssist = async (context, automatic) => { resumes.push(automatic); return { ok: true }; };
  const published = [];
  f.sandbox.publishComputerAssistStatus = (status, message) => published.push([status, message]);
  assert.equal(f.context.session.pause('workbench_focused').status, 'paused');
  assert.equal(await f.sandbox.recoverLostComputerWindow(f.context, 'lease_events_lost'), true, f.logs.join(' | '));
  // 暂停期间窗口消失：先挂一次探测，而不是结束任务
  assert.ok(f.context.autoResumeTimer, 'the deferral should arm the first probe');
  f.sandbox.stopAutoResume(f.context, 'test');
  await f.sandbox.attemptAutoResume(f.context);
  assert.equal(f.context.binding.sourceId, 'window:9:0', f.logs.join(' | '));
  assert.equal(f.context.rebindPending, '');
  assert.deepEqual(f.cancelled, []);
  // 改绑成功只算「窗口回来了」，还要走一段短倒计时再继续（界面上留着「立即停止」）
  assert.ok(f.context.autoResumeTimer, 'a countdown should be armed once the window is back');
  assert.deepEqual(published.at(-1), ['resume_pending',
    '目标窗口回来了（已改绑并重拍，旧截图作废）。0.6 秒后自动继续；不想继续就点「立即停止」。']);
  f.sandbox.stopAutoResume(f.context, 'test');
  await f.sandbox.runAutoResume(f.context);
  assert.deepEqual(resumes, [false]);
  assert.ok(f.logs.some(line => line.startsWith('Computer auto resume firing')), f.logs.join(' | '));
});


test('the resume probe asks for a probe frame, and an ordinary rebind still asks for a display frame', async () => {
  const f = rebindFixture();
  const seen = [];
  const capture = f.sandbox.captureComputerWindowObservation;
  f.sandbox.captureComputerWindowObservation = async (id, options) => {
    seen.push({ id, probe: options?.probe });
    return capture(id, options);
  };
  assert.equal(f.context.session.pause('workbench_focused').status, 'paused');
  f.context.rebindPending = 'lease_watch_failed';
  await f.sandbox.attemptAutoResume(f.context);
  assert.deepEqual(seen, [{ id: 'window:9:0', probe: true }], f.logs.join(' | '));
  f.sandbox.stopAutoResume(f.context, 'test');

  seen.length = 0;
  assert.ok(await f.sandbox.rebindComputerApplicationWindow(f.context, 'lease_recheck'), f.logs.join(' | '));
  assert.equal(seen.length, 1, f.logs.join(' | '));
  assert.equal(seen[0].probe, undefined, 'an ordinary rebind keeps the display-frame capture');
});

test('the automatic-continue countdown is short, and the timer, the log and the status text agree', async () => {
  const f = rebindFixture();
  const delays = [];
  const timer = f.sandbox.setTimeout;
  f.sandbox.setTimeout = (fn, ms) => { delays.push(ms); return timer(fn, ms); };
  const published = [];
  f.sandbox.publishComputerAssistStatus = (status, message) => published.push([status, message]);
  assert.equal(f.context.session.pause('workbench_focused').status, 'paused');
  f.context.rebindPending = 'lease_watch_failed';
  await f.sandbox.attemptAutoResume(f.context);
  const countdown = delays.at(-1);
  assert.ok(countdown > 0, 'the countdown must leave the human time to press 立即停止, so it is never zero');
  assert.ok(countdown <= 800, 'the countdown was ' + countdown + 'ms');
  assert.ok(f.logs.some((line) => line.startsWith('Computer auto resume armed') && line.includes('inMs=' + countdown)),
    f.logs.join(' | '));
  assert.deepEqual(published.at(-1), ['resume_pending',
    '目标窗口回来了（已改绑并重拍，旧截图作废）。' + (countdown / 1000).toFixed(1) + ' 秒后自动继续；不想继续就点「立即停止」。']);
  f.sandbox.stopAutoResume(f.context, 'test');
});
test('a manual pause is never resumed automatically even when the window comes back', async () => {
  const f = rebindFixture();
  let listed = 0;
  const list = f.sandbox.runWindowsAppHost;
  f.sandbox.runWindowsAppHost = async (...args) => { listed += 1; return list(...args); };
  f.context.manualPause = true;
  f.context.manualPauseReason = 'user_paused';
  assert.equal(f.context.session.pause('user_paused').status, 'paused');
  await f.sandbox.recoverLostComputerWindow(f.context, 'lease_events_lost');
  assert.equal(f.context.rebindPending, 'lease_events_lost');
  assert.ok(!f.context.autoResumeTimer, 'a pause the human pressed must not arm anything');
  await f.sandbox.attemptAutoResume(f.context);
  assert.equal(listed, 0);
  assert.equal(f.context.binding.sourceId, 'window:1:0');
  assert.deepEqual(f.cancelled, []);
});
test('auto resume never probes while an input is still in flight', async () => {
  const f = rebindFixture();
  let listed = 0;
  const list = f.sandbox.runWindowsAppHost;
  f.sandbox.runWindowsAppHost = async (...args) => { listed += 1; return list(...args); };
  f.context.rebindPending = 'lease_events_lost';
  f.context.inputInFlight = true;
  assert.equal(f.context.session.pause('window_refresh').status, 'paused');
  await f.sandbox.attemptAutoResume(f.context);
  assert.equal(listed, 0);
  assert.equal(f.context.rebindPending, 'lease_events_lost');
  assert.ok(!f.context.autoResumeTimer);
});
test('auto resume brings the target window back itself instead of waiting for a human', async () => {
  const f = rebindFixture();
  const resumes = [], activations = [];
  f.sandbox.resumeLeaseComputerAssist = async (context, automatic) => { resumes.push(automatic); return { ok: true }; };
  const list = f.sandbox.runWindowsAppHost;
  f.sandbox.runWindowsAppHost = async (mode, payload) => {
    if (mode === 'activate') { activations.push(payload); return { ok: true, foreground: true }; }
    return list(mode, payload);
  };
  assert.equal(f.context.session.pause('workbench_focused').status, 'paused');
  await f.sandbox.runAutoResume(f.context);
  assert.deepEqual(resumes, [false]);
  assert.deepEqual(activations.map(payload => payload.sourceId), ['window:1:0']);
  assert.ok(f.logs.some(line => line.startsWith('Computer auto resume firing')), f.logs.join(' | '));
});
test('auto resume retries instead of continuing when the target window cannot be activated', async () => {
  const f = rebindFixture();
  const resumes = [];
  f.sandbox.resumeLeaseComputerAssist = async (context, automatic) => { resumes.push(automatic); return { ok: true }; };
  const list = f.sandbox.runWindowsAppHost;
  f.sandbox.runWindowsAppHost = async (mode, payload) => (mode === 'activate'
    ? { ok: false, status: 'activation_denied' } : list(mode, payload));
  assert.equal(f.context.session.pause('workbench_focused').status, 'paused');
  await f.sandbox.runAutoResume(f.context);
  assert.deepEqual(resumes, []);
  assert.ok(f.context.autoResumeTimer, 'the tick should re-arm while the window refuses to come back');
  assert.ok(f.logs.some(line => line.startsWith('Computer auto resume cannot activate the target')), f.logs.join(' | '));
  f.sandbox.stopAutoResume(f.context, 'test');
});
test('auto rebind brings the candidate window to the front before capturing its frame', async () => {
  const f = rebindFixture();
  const activates = [];
  let captures = 0;
  const capture = f.sandbox.captureComputerWindowObservation;
  f.sandbox.captureComputerWindowObservation = async (...args) => { captures += 1; return capture(...args); };
  const list = f.sandbox.runWindowsAppHost;
  f.sandbox.runWindowsAppHost = async (mode, payload) => {
    if (mode === 'activate') { activates.push(payload.sourceId); return { ok: true, foreground: true }; }
    return list(mode, payload);
  };
  assert.equal(f.context.session.pause('workbench_focused').status, 'paused');
  await f.sandbox.recoverLostComputerWindow(f.context, 'lease_events_lost');
  f.sandbox.stopAutoResume(f.context, 'test');
  await f.sandbox.attemptAutoResume(f.context);
  assert.deepEqual(activates, ['window:9:0']);
  assert.equal(captures, 1);
  assert.equal(f.context.binding.sourceId, 'window:9:0');
  f.sandbox.stopAutoResume(f.context, 'test');
});

// 2026-10-19 03:04Z run e5315db29e8b: the helper refused the click before pressing anything
// (ok:0, uncertain:0) and that refusal ended the whole run with a bare native code.
test('a coordinate click the host refused itself steps back instead of ending the run', async () => {
  for (const attempts of [0, 2]) {
    const h = pixelFixture('无害标靶');
    h.context.stepRollbacks = attempts;
    const base = h.sandbox.runWindowsInputScript; let executions = 0;
    h.sandbox.runWindowsInputScript = async (mode, target, options) => {
      if (mode !== 'execute') return base(mode, target, options);
      executions += 1;
      return { ok: false, status: 'rejected', error: 'confirmation_target_changed', uncertain: 0 };
    };
    const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
    if (attempts === 0) {
      assert.equal(result.status, 'retry_after_rollback');
      assert.equal(result.stepConsumed, false);
      assert.match(result.error, /确认之后目标控件变了/);
      assert.match(result.error, /这次没有发出任何输入/);
      assert.equal(h.context.stepRollbacks, 1);
      assert.equal(h.context.requiresFreshInputInspection, true);
      assert.equal(h.context.terminalStatus, undefined);
      assert.equal(h.context.lastSafetyMessage, undefined);
    } else {
      assert.equal(result.ok, false);
      assert.equal(result.error, '确认之后目标控件变了，多半是它自己重建了');
      assert.equal(h.context.stepRollbacks, 2);
      assert.equal(h.context.terminalStatus, 'blocked');
      assert.match(h.context.lastSafetyMessage, /确认之后目标控件变了/);
    }
    assert.equal(executions, 1);
  }
});

// An uncertain write is the one case that must stay terminal: a retry could double-type.
test('a click whose outcome is uncertain still ends the run instead of stepping back', async () => {
  const h = pixelFixture('无害标靶');
  const base = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => mode === 'execute'
    ? { ok: false, status: 'uncertain', uncertain: true, error: 'input_uncertain' } : base(mode, target, options);
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(result.status, 'uncertain');
  assert.equal(h.context.terminalStatus, 'uncertain');
  assert.ok(!h.context.stepRollbacks);
});

// Which tools may hand a zero-input refusal back is one whitelist, not a second `||`: a click and a
// type both press nothing when the native helper refuses them, so ending the whole run is wrong.
function zeroInputTypeFixture(role, code) {
  const h = ordinaryFieldFixture(role); h.request.toolName = 'computer_type_text';
  h.sandbox.dialog = { showMessageBox: async () => ({ response: 1 }) };
  const base = h.sandbox.runWindowsInputScript; let executions = 0;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode !== 'execute') return base(mode, target, options);
    executions += 1;
    return typeof code === 'function' ? code() : { ok: false, status: 'rejected', error: code, uncertain: false };
  };
  return { ...h, executions: () => executions };
}

// 2026-10-19 04:52:45Z run a00423c77116: the WeChat search box changed scope before the helper typed
// (confirmed-focus text, textUnits=6, pointerIssued=false, outcome=not_issued) and a word that never
// left the clipboard killed the whole run with "已投递 3 个输入动作，但目标未验证；输入框的范围变了".
test('C27e a refused type_text that typed nothing steps back instead of ending the run', async () => {
  const h = zeroInputTypeFixture('search_query', 'field_scope_changed');
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '文件传输助手' }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'retry_after_rollback');
  assert.equal(result.stepConsumed, false);
  assert.match(result.error, /输入框的范围变了/);
  assert.match(result.error, /这次没有发出任何输入/);
  assert.equal(h.context.stepRollbacks, 1);
  assert.equal(h.context.requiresFreshInputInspection, true);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.lastSafetyMessage, undefined);
  assert.equal(h.context.session.get().status, 'active');
  // Nothing landed: the helper's own refusal is the only execute, no value-pattern write was ever
  // attempted, and no finished action was recorded as delivered input.
  assert.equal(h.executions(), 1);
  assert.equal(h.context.nativeInputOutcome, 'not_issued');
  assert.equal(h.native.includes('write'), false);
  assert.equal(h.actions.length, 0);
});

// The refund is bounded: two handed-back steps, then the run really stops. A model that never
// re-inspects burns its two gate refunds and gets the literal `blocked` status.
// 2026-10-19 evening: a helper that dies before its ready handshake proves nothing reached the
// window, so its receipt must hand the step back like any other zero-input refusal.
test('C27i a helper that never started serving hands the step back instead of ending the run', async () => {
  const dead = () => ({ ok: false, status: 'helper_unavailable', uncertain: false,
    error: 'Windows 输入助手中断，在它开始服务之前；这次请求没有发出去，也不会重放。' });
  const h = zeroInputTypeFixture('search_query', dead);
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '文件传输助手' }, h.request));
  assert.equal(result.status, 'retry_after_rollback');
  assert.equal(result.stepConsumed, false);
  assert.equal(h.context.stepRollbacks, 1);
  assert.equal(h.context.requiresFreshInputInspection, true);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.nativeInputOutcome, 'not_issued');
  assert.equal(h.actions.length, 0);
});
test('C27j a key press is handed back too when the helper never started serving', async () => {
  // A chat draft, not a search box: since 2026-10-19 the host refuses a search field Enter and it
  // never reaches the helper, so only a draft Enter can prove what this receipt does.
  const h = zeroInputTypeFixture('message_draft', () => ({ ok: false, status: 'helper_unavailable', uncertain: false,
    error: 'Windows 输入助手中断，在它开始服务之前；这次请求没有发出去，也不会重放。' }));
  h.request.toolName = 'computer_hotkey';
  const result = await bounded(h.sandbox.handleComputerToolRequest({ combo: 'ENTER' }, h.request));
  assert.equal(result.status, 'retry_after_rollback');
  assert.equal(result.stepConsumed, false);
  assert.equal(h.context.stepRollbacks, 1);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.actions.length, 0);
});

// 2026-10-21 05:31:35Z run 351c80533668: on the second monitor the model's typing point landed on the
// window's own toolbar (hitTest control=ToolBar, native reason=not_edit). Nothing was typed, yet the
// run ended at step two with the generic "cannot identify a writable field" sentence. A refusal that
// presses nothing must hand the step back, and the sentence has to say where the input box actually is.
test('C27k a typing point that landed on the window toolbar steps back instead of ending the run', async () => {
  const h = zeroInputTypeFixture('message_draft', 'text_target_not_safe');
  const first = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'draft one' }, h.request));
  assert.equal(first.ok, false);
  assert.equal(first.status, 'retry_after_rollback');
  assert.equal(first.stepConsumed, false);
  assert.match(first.error, /不是可写的输入框/);
  assert.match(first.error, /输入框在它正上方/);
  assert.match(first.error, /这次没有发出任何输入/);
  assert.equal(h.context.stepRollbacks, 1);
  assert.equal(h.context.requiresFreshInputInspection, true);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.lastSafetyMessage, undefined);
  assert.equal(h.context.nativeInputOutcome, 'not_issued');
  assert.equal(h.executions(), 1);
  assert.equal(h.actions.length, 0);
  // Two hand-backs, then the host really stops: the last attempt is terminal even though every
  // native call refused before pressing anything.
  const inspect = () => { h.context.requiresFreshInputInspection = false; h.context.freshInspectionRefusals = 0; renewObservation(h); };
  h.context.stepRollbacks = 2;
  inspect();
  const last = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'draft one' }, h.request));
  assert.equal(last.status, 'rejected');
  assert.equal(h.context.terminalStatus, 'blocked');
  assert.equal(h.executions(), 2);
  assert.equal(h.actions.length, 0);
});test('C27f three refused type_text steps in one run stop it on the third', async () => {
  const h = zeroInputTypeFixture('search_query', 'field_scope_changed');
  // What a successful computer_inspect_ui does: clears the gate, and the model's next look hands out
  // its own observation token, so the retried step is authorized by a fresh frame and nothing else.
  const inspect = () => { h.context.requiresFreshInputInspection = false; h.context.freshInspectionRefusals = 0; renewObservation(h); };
  const first = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'draft one' }, h.request));
  assert.equal(first.status, 'retry_after_rollback'); assert.equal(h.context.stepRollbacks, 1);
  // Behind the gate a blind retry is refunded, and it never reaches the helper a second time.
  const blind = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'draft one' }, h.request));
  assert.equal(blind.status, 'fresh_inspection_required'); assert.equal(blind.stepConsumed, false);
  assert.equal(h.executions(), 1); assert.equal(h.context.stepRollbacks, 1);
  inspect();
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'draft two' }, h.request));
  assert.equal(second.status, 'retry_after_rollback'); assert.equal(h.context.stepRollbacks, 2);
  assert.equal(h.context.terminalStatus, undefined);
  inspect();
  const third = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'draft three' }, h.request));
  assert.equal(third.ok, false);
  assert.equal(h.executions(), 3);
  assert.equal(h.context.stepRollbacks, 2);
  assert.equal(h.context.terminalStatus, 'blocked');
  assert.equal(h.context.session.get().status, 'cancelled');
  assert.match(h.context.lastSafetyMessage, /输入框的范围变了/);
  assert.equal(h.actions.length, 0);
  // A model that ignores the gate instead of inspecting stops with the literal `blocked` status.
  const stubborn = zeroInputTypeFixture('search_query', 'field_scope_changed');
  assert.equal((await bounded(stubborn.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'a' }, stubborn.request))).status, 'retry_after_rollback');
  for (let i = 0; i < 2; i += 1) {
    assert.equal((await bounded(stubborn.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'a' }, stubborn.request))).status, 'fresh_inspection_required');
  }
  const stopped = await bounded(stubborn.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: 'a' }, stubborn.request));
  assert.equal(stopped.status, 'blocked'); assert.equal(stopped.stepConsumed, false);
  assert.equal(stubborn.context.terminalStatus, 'blocked'); assert.equal(stubborn.executions(), 1);
});

// 2026-10-21 真机 run a7ab335c64fd：type_text 要确认、主机却绑不上「确认后待恢复的原输入框」时，
// 这一步零输入、连确认框都没弹，旧实现直接 stopComputerSessionForSafety 判死整轮。
// 现在先退回重来（最多 2 次），第 3 次才真的停。
function unboundConfirmedTypeFixture() {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
  h.context.binding.v2Identity = { processId: 1, imagePath: 'C:\\fixture\\Weixin.exe' };
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs += 1; return { response: 1 }; } };
  // 与真机一致：主机拿不到确认后待恢复的原输入框。
  h.sandbox.computerFocusRestoreTarget = () => null;
  return { ...h, dialogs: () => dialogs };
}

test('a confirmed type_text that cannot bind its original field steps back instead of ending the run', async () => {
  const h = unboundConfirmedTypeFixture();
  const inspect = () => { h.context.requiresFreshInputInspection = false; h.context.freshInspectionRefusals = 0; renewObservation(h); };
  const first = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '草稿一' }, h.request));
  assert.equal(first.ok, false);
  assert.equal(first.status, 'retry_after_rollback');
  assert.equal(first.stepConsumed, false);
  assert.match(first.error, /无法绑定确认后待恢复的原输入框/);
  assert.match(first.error, /这次没有发出任何输入/);
  assert.match(first.error, /第 1 次退回/);
  assert.equal(h.context.stepRollbacks, 1);
  assert.equal(h.context.requiresFreshInputInspection, true);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.lastSafetyMessage, undefined);
  assert.equal(h.context.session.get().status, 'active');
  assert.equal(h.native.filter(mode => mode === 'execute').length, 0);
  assert.equal(h.actions.length, 0);
  assert.equal(h.dialogs(), 0, '绑不上原输入框就不该弹确认框');
  inspect();
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '草稿二' }, h.request));
  assert.equal(second.status, 'retry_after_rollback'); assert.equal(h.context.stepRollbacks, 2);
  assert.equal(h.context.terminalStatus, undefined);
  inspect();
  const third = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '草稿三' }, h.request));
  assert.equal(third.ok, false); assert.equal(third.status, 'blocked');
  assert.equal(h.context.stepRollbacks, 2, '第三次不再退回');
  assert.equal(h.context.terminalStatus, 'blocked');
  assert.equal(h.context.session.get().status, 'cancelled');
  assert.equal(h.native.filter(mode => mode === 'execute').length, 0);
  assert.equal(h.actions.length, 0);
});

// The one case that must stay terminal: the text is out there. A handed-back step would double-type.
test('C27g type_text whose input already landed is never handed back', async () => {
  for (const receipt of ['uncertain', 'input_sent']) {
    const h = zeroInputTypeFixture('search_query', () => receipt === 'uncertain'
      ? { ok: false, status: 'uncertain', uncertain: true, error: 'input_uncertain' }
      : { ok: true, status: 'input_sent' });
    // Only the frame taken after the keys landed fails; the pre-input confirmed-focus frame is real.
    let typed = false; const base = h.sandbox.runWindowsInputScript;
    h.sandbox.runWindowsInputScript = async (mode, target, options) => {
      if (mode === 'execute') typed = true;
      return base(mode, target, options);
    };
    const capture = h.sandbox.captureComputerWindowObservation;
    h.sandbox.captureComputerWindowObservation = async (...args) => typed
      ? { ok: false, status: 'target_closed', error: 'private-path' } : capture(...args);
    const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '文件传输助手' }, h.request));
    assert.equal(result.ok, false);
    assert.equal(result.status, 'uncertain', receipt);
    assert.equal(h.context.terminalStatus, 'uncertain', receipt);
    assert.equal(h.context.stepRollbacks || 0, 0, receipt);
    assert.notEqual(h.context.nativeInputOutcome, 'not_issued', receipt);
    assert.equal(h.executions(), 1, receipt);
    // The landed input is never recorded as a dry run: the model is told to check, not to retry.
    assert.match(result.error, /不(会|要)重试/);
  }
});

// Outside the six zero-input codes the whitelist must not widen: a target that lost the foreground
// still ends the run, and the raw code is still all the model sees.
test('C27h a type_text refusal outside the zero-input list still stops the run', async () => {
  const h = zeroInputTypeFixture('search_query', 'target_not_foreground');
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '文件传输助手' }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.error, 'target_not_foreground');
  assert.equal(h.context.terminalStatus, 'blocked');
  assert.equal(h.context.lastSafetyMessage, 'target_not_foreground');
  assert.equal(h.context.stepRollbacks, undefined);
  assert.equal(h.context.requiresFreshInputInspection, undefined);
  assert.equal(h.context.nativeInputOutcome, 'not_issued');
  assert.equal(h.executions(), 1); assert.equal(h.actions.length, 0);
});

// 2026-10-19 03:03Z run 22ab60c26cf3: the click landed, then WeChat swapped windows and the
// lease refused to follow, so the post-input frame could not be verified. That must leave the
// run paused and re-observable, not uncertain and dead.
test('a post-input window identity change pauses the run instead of ending it as uncertain', async () => {
  const h = leasedHost();
  h.context.verifyingInput = true; h.context.inputInFlight = true; h.context.toolInFlight = true;
  h.sandbox.inspectComputerTargetBinding = async () => ({ ok: false, status: 'target_not_foreground' });
  h.sandbox.readComputerWindowLease = async () => leaseSnapshot({ ...leaseRow(), handle: '9' });
  const result = await bounded(h.sandbox.captureComputerAssistNextObservation(h.context));
  assert.equal(result.ok, true);
  assert.equal(result.paused, true);
  assert.equal(h.context.session.get().status, 'paused');
  assert.equal(h.context.manualPause, true);
  assert.equal(h.context.manualPauseReason, 'post_input_reobserve');
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.cancelled, false);
  assert.equal(h.calls.length, 0);
});

// ---------------------------------------------------------------------------
// 2026-10-17 run 87926129ab80: two computer_type_text steps spent 3.5s / 3.6s between the
// policy gate and their first native call (target_policy 04:14:40.537 -> inspect 04:14:44.034,
// 04:15:20.757 -> 04:15:24.399). That span is the native human confirmation, not a fixed
// pause: the sibling step that only reused the same field's consent had a 0.24-0.94s span.
// These two tests pin the invariant so a constant pause cannot come back unnoticed: with the
// human answer supplied immediately the approved path must run straight through, and no
// computer action path may contain a fixed one-second-or-longer wait.
// ---------------------------------------------------------------------------
test('an approved type_text never pauses a constant time before or after the human answer', async () => {
  const h = ordinaryFieldFixture('unknown'); h.request.toolName = 'computer_type_text';
  const base = h.sandbox.runWindowsInputScript, marks = [];
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    marks.push({ mode, at: Date.now() }); return base(mode, target, options);
  };
  let dialogs = 0, dialogAt = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs += 1; dialogAt = Date.now(); return { response: 1 }; } };
  const start = Date.now();
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '普通草稿' }, h.request));
  const settledAt = Date.now();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.actions.length, 1);
  assert.equal(dialogs, 1, 'a new text field still asks the human exactly once');
  const order = marks.map(mark => mark.mode);
  assert.equal(order.filter(mode => mode === 'execute').length, 1);
  assert.ok(order.indexOf('focus') >= 0 && order.indexOf('focus') < order.indexOf('execute'));
  assert.ok(dialogAt - start < 1000, `spent ${dialogAt - start}ms before the human gate was opened`);
  const after = marks.filter(mark => mark.at >= dialogAt).map(mark => mark.mode);
  assert.ok(after.length > 0 && after[after.length - 1] === 'execute');
  assert.ok(settledAt - dialogAt < 1000, `spent ${settledAt - dialogAt}ms after the human answer`);
});

test('no computer action path holds a constant wait of a second or more', () => {
  // 确认门控、电脑工具请求、电脑工具路由和 UIA 族都搬进独立模块后，对应的源码锚点跟着搬。
  const confirmSource = fs.readFileSync(require.resolve('./computer-confirm-action'), 'utf8');
  const toolRequestSource = fs.readFileSync(require.resolve('./computer-tool-request'), 'utf8');
  const routerSource = fs.readFileSync(require.resolve('./computer-tool-router'), 'utf8');
  const uiaSource = fs.readFileSync(require.resolve('./desktop-tool-uia'), 'utf8');
  const spans = [
    // 路由整段（11 个函数）都在这个模块里，整份扫一遍。
    [routerSource, 'async function handleComputerToolRequest', 'module.exports'],
    // UIA 族整段（含 performUiaActionRequest）现在在 desktop-tool-uia.js，同样整份模块扫一遍。
    [uiaSource, 'async function performUiaActionRequest', 'module.exports'],
    [toolRequestSource, 'async function executeComputerToolRequest', 'module.exports'],
    [confirmSource, 'async function confirmComputerAction', 'return { confirmComputerAction };'],
  ];
  for (const [text, from, to] of spans) {
    const start = text.indexOf(from), end = start < 0 ? -1 : text.indexOf(to, start + from.length);
    assert.ok(start >= 0 && end > start, `lost the anchor ${from} .. ${to}`);
    for (const match of text.slice(start, end).matchAll(/setTimeout\([^,]*,\s*([0-9][0-9_]{3,})\s*\)/g)) {
      assert.fail(`${from} still waits a constant ${match[1]}ms`);
    }
  }
  const confirm = sliceBetween(confirmSource, 'async function confirmComputerAction', 'return { confirmComputerAction };');
  assert.match(confirm, /const reviewDeadline = Math\.min\(/,
    'the human dialog must stay bounded by a deadline instead of a fixed pause');
});

// ---------------------------------------------------------------------------
// 2026-10-17 decision: one confirmation per run covers every ordinary field of that run.
// The dialogs are what cost the time (3.5s and 3.6s in run 87926129ab80) while the step
// that reused a consent took 0ms. Only the question widens: each box is still inspected,
// and its own native focus is still restored and re-proved before the write.
// ---------------------------------------------------------------------------
function secondOrdinaryField(h, { role = 'message_draft', processId = 1 } = {}) {
  Object.assign(h.hit, { processId, runtimeId: [43, 9] });
  Object.assign(h.hit.fieldContext, { role, contextHash: 'f'.repeat(64), anchorHash: 'c'.repeat(64) });
  renewObservation(h);
}

test('one run approval covers the run: a second ordinary field is written without a second dialog', async () => {
  const h = draftFieldFixture(); h.request.toolName = 'computer_type_text';
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request))).ok, true);
  assert.equal(dialogs, 1);
  assert.equal(h.context.runValueWriteConsent.processId, 1, 'the approval names the process it answered for');
  secondOrdinaryField(h);
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(dialogs, 1, 'the run approval answered the second ordinary field');
  assert.equal(h.actions.length, 2, 'both writes really executed');
  assert.equal(h.native.filter(mode => mode === 'execute').length, 2);
  for (const action of h.actions) { assert.equal(action.useValuePattern, true); assert.equal(action.useConfirmedFocus, true); }
  assert.equal(h.native.filter(mode => mode === 'focus').length, 2, 'the second field is restored and re-proved');
  assert.equal(h.actions[1].expectedTargets.length, 1);
  assert.equal(h.actions[1].expectedTargets[0].runtimeId.join(','), '43,9', 'the proof names the field this step looked at');
  assert.equal(h.actions[1].ordinaryFieldScope.role, 'message_draft');
  assert.equal(h.context.valueWriteConsent.key, DRAFT_KEY, 'a suppressed dialog never mints the other field key');
});

test('a run approval never crosses into another process', async () => {
  const h = draftFieldFixture(); h.request.toolName = 'computer_type_text';
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request))).ok, true);
  assert.equal(dialogs, 1);
  // WeChat restarted under the same image name: same application, a different process.
  h.context.binding = { ...h.context.binding, processId: 2, v2Identity: { processId: 2, imagePath: 'C:\\fixture\\Weixin.exe' } };
  secondOrdinaryField(h, { processId: 2 });
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(dialogs, 2, 'the approval names a process, not an application name');
});

test('the run approval never covers a window-corner point', async () => {
  const h = draftFieldFixture(); h.request.toolName = 'computer_type_text';
  Object.assign(h.context.binding, { windowRect: { x: 0, y: 0, width: 400, height: 400 }, dpi: 96 });
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request))).ok, true);
  assert.equal(dialogs, 1);
  assert.equal(h.context.runValueWriteConsent.processId, 1);
  secondOrdinaryField(h);
  // The next point sits in the caption band of the whole window, top right.
  h.sandbox.mapComputerInputAction = (tool, args) => ({ type: 'text', text: args.text,
    point: { screenX: 395, screenY: 5 } });
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(dialogs, 2, 'a run approval is not a licence for the title bar');
});

test('the run approval expires on its own deadline and asks again', async () => {
  const h = draftFieldFixture(); h.request.toolName = 'computer_type_text';
  let dialogs = 0;
  h.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  assert.equal((await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第一条' }, h.request))).ok, true);
  assert.equal(dialogs, 1);
  // The approval carries the field consent's deadline, ten minutes out.
  assert.equal(h.context.runValueWriteConsent.expiresAtMs, h.context.valueWriteConsent.expiresAtMs);
  assert.ok(h.context.runValueWriteConsent.expiresAtMs <= Date.now() + 10 * 60 * 1000, 'ten minutes, not the whole run');
  // Aged past that deadline inside the same run: the next field asks again. The clock is not
  // moved because a session may not outlive ten minutes, so the record is aged instead.
  h.context.runValueWriteConsent = Object.freeze({ processId: 1, expiresAtMs: Date.now() - 1 });
  secondOrdinaryField(h);
  const second = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '第二条' }, h.request));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(dialogs, 2, 'ten minutes of approval does not cover a later write');
});

test('C28 a transient search window in front is closed, then the step continues', async () => {
  const h = host();
  let reads = 0, captures = 0;
  const modes = [];
  h.sandbox.inspectComputerTargetBinding = async () => (++reads === 1
    ? { ok: false, status: 'target_not_foreground' } : { ok: true });
  h.sandbox.runWindowsInputScript = async mode => {
    modes.push(mode);
    return { ok: true, closed: true, status: 'stray_closed', reason: 'closed', title: '搜索聊天记录' };
  };
  h.sandbox.captureComputerWindowObservation = async () => { captures += 1; return { ok: false, status: 'capture_failed' }; };
  h.context.verifyingInput = true;
  const result = await bounded(h.sandbox.captureComputerAssistNextObservation(h.context));
  assert.deepEqual(modes, ['stray']);
  assert.equal(reads, 2, 'the binding must be re-inspected after the window is closed');
  assert.equal(captures, 1, 'a cleared foreground continues into the capture instead of pausing');
  assert.notEqual(result.paused, true);
});

test('C28b any other window in front keeps the old pause path, without a retry', async () => {
  const h = host();
  let reads = 0, captures = 0;
  const modes = [];
  h.sandbox.inspectComputerTargetBinding = async () => { reads += 1; return { ok: false, status: 'target_not_foreground' }; };
  h.sandbox.runWindowsInputScript = async mode => {
    modes.push(mode);
    return { ok: true, closed: false, status: 'stray_none', reason: 'not_transient', title: '微信' };
  };
  h.sandbox.captureComputerWindowObservation = async () => { captures += 1; return { ok: false, status: 'capture_failed' }; };
  h.context.verifyingInput = true;
  const result = await bounded(h.sandbox.captureComputerAssistNextObservation(h.context));
  assert.deepEqual(modes, ['stray']);
  assert.equal(reads, 1, 'nothing was closed, so nothing may be re-inspected');
  assert.equal(captures, 0);
  assert.equal(result.ok, false);
});

// ---------------------------------------------------------------------------
// ref aim: computer_inspect_ui already measured the control, so the model names it
// and the host turns that rect into a point. The point must be the measured centre,
// and no gate of the coordinate path may be skipped because the aim came from a ref.
// ---------------------------------------------------------------------------
const realMapComputerInputAction = require('./computer-action').mapComputerInputAction;
// 1001 pixels over 1000 normalized steps and the same span back: centre -> normalized ->
// screen carries no rounding error, so the executed pointer must equal the measured centre.
const REF_AREA = { x: 0, y: 0, width: 1001, height: 1001 };

function refFixture(options = {}) {
  // controlType is what the snapshot named; hitControlType is what the native hit test found at
  // that point now. They decide stale together, so each side needs its own knob.
  const { controlType = 'ControlType.ListItem', hitControlType = controlType, name = '文件传输助手', enabled = true,
    rect = { x: 100, y: 200, width: 200, height: 100 }, role = 'unknown', snapPoint = null,
    ref = 7, snapshot = true, elementRuntimeId = null, hitRuntimeId = [42, 7],
    hitRefAnchored = null, hitFailure = null } = options;
  const h = pixelFixture(name, { controlType });
  h.context.mapping = { imageWidth: 1001, imageHeight: 1001, screenRect: { ...REF_AREA } };
  h.context.binding = { ...h.context.binding, dpi: 96, windowRect: { ...REF_AREA }, clientRect: { ...REF_AREA } };
  // host() stubs the projection for the coordinate tests; this fixture needs the real one.
  h.sandbox.mapComputerInputAction = realMapComputerInputAction;
  h.context.uiaSnapshotToken = 'd'.repeat(48);
  // A snapshot element may or may not carry a runtime id; without one the host cannot
  // prove the aimed rect is stale, and it must not start refusing ordinary clicks.
  const element = { ref, controlType, name, enabled, isPassword: false, rect,
    ...(Array.isArray(elementRuntimeId) ? { runtimeId: elementRuntimeId } : {}) };
  h.sandbox.desktopToolSnapshots = { clear() {}, peek: () => (snapshot
    ? { sourceId: h.context.binding.sourceId, elements: new Map([[ref, element]]) } : undefined) };
  const hitPoints = [], hitPayloads = [], executions = [], logs = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  const hit = { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
    ...(Array.isArray(hitRuntimeId) ? { runtimeId: hitRuntimeId } : {}), processId: 1,
    isPassword: false,
    ...(hitControlType ? { controlTypeBase64: Buffer.from(hitControlType).toString('base64') } : {}),
    labelBase64: Buffer.from(name).toString('base64'),
    fieldContext: { version: 1, source: 'uia-context-v1', role, sensitive: false, uniqueEdit: true,
      parentRuntimeId: [42, 2], contextHash: 'd'.repeat(64), anchorHash: 'e'.repeat(64) },
    ...(snapPoint ? { snapPoint } : {}) };
  h.sandbox.runWindowsInputScript = async (mode, target, callOptions) => {
    if (mode === 'execute') { executions.push(JSON.parse(JSON.stringify(callOptions.action))); return { ok: true }; }
    if (mode === 'focus') return { ok: true, focusRestored: true, restoredFocusTarget: hit };
    if (mode === 'hitTest') {
      hitPoints.push({ x: callOptions.x, y: callOptions.y });
      hitPayloads.push(JSON.parse(JSON.stringify(callOptions.action)));
      // hitFailure refuses the whole hit test (a ref the helper could not re-find);
      // hitRefAnchored is the centre of the control the helper re-measured by identity.
      if (hitFailure) return { ...hitFailure };
      return { ...hit, ...(hitRefAnchored ? { refAnchored: hitRefAnchored } : {}) };
    }
    return { ok: true };
  };
  return { ...h, hitPoints, hitPayloads, executions, logs, element };
}

// Diagnostic rows are logged as 'Computer diagnostic <json>', so parse from the object itself.
function diagnostics(logs, event) {
  return logs.map(line => { const at = line.indexOf('{'); if (at < 0) return null;
    try { return JSON.parse(line.slice(at)); } catch { return null; } })
    .filter(row => row && row.event === event);
}

test('a ref-aimed click executes at the measured control centre, skips the snap and records the ref', async () => {
  // A snapPoint far away would move the pointer if the ref aim still went through snapping.
  const f = refFixture({ snapPoint: { x: 640, y: 640, distance: 40 } });
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + f.logs.join(' | '));
  // rect { x: 100, y: 200, width: 200, height: 100 } centres on (200, 250).
  assert.deepEqual(f.hitPoints, [{ x: 200, y: 250 }], 'one hit test on the centre, never re-snapped');
  assert.equal(f.executions.length, 1);
  assert.equal(f.executions[0].point.x, 200);
  assert.equal(f.executions[0].point.y, 250);
  assert.equal(result.hit.ref, 7);
  assert.equal(result.hit.control_type, 'ControlType.ListItem');
  assert.equal(result.hit.screen_x, 200);
  assert.equal(result.hit.screen_y, 250);
  assert.equal(f.context.uiaSnapshotToken, '', 'the snapshot token is spent like invoke_element');
  assert.equal(f.context.session.get().steps, 1);
  assert.ok(f.logs.some(line => line.includes('Computer control ref resolved')), f.logs.join(' | '));
});

test('a ref whose snapshot is gone hands the step back as element_ref_missing', async () => {
  const f = refFixture({ snapshot: false });
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'retry_after_rollback');
  assert.equal(result.stepConsumed, false);
  assert.match(result.error, /控件编号/);
  assert.match(result.error, /这次没有发出任何输入/);
  assert.equal(f.context.stepRollbacks, 1);
  assert.equal(f.context.requiresFreshInputInspection, true);
  assert.equal(f.hitPoints.length, 0);
  assert.equal(f.executions.length, 0);
  assert.equal(f.calls.length, 0);
  const rows = diagnostics(f.logs, 'target_policy');
  assert.ok(rows.some(row => row.reason === 'element_ref_missing'), f.logs.join(' | '));
});

test('a ref with no snapshot token at all is the same missing ref, not a coordinate fallback', async () => {
  const f = refFixture();
  f.context.uiaSnapshotToken = '';
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.status, 'retry_after_rollback');
  assert.equal(result.stepConsumed, false);
  assert.equal(f.executions.length, 0);
});

// 真机 run 54843844ae8e 里这两件事共用一个 element_ref_offscreen：模型看不出「这个控件不能写」
// 和「主机量不到它的位置」，只能重复拿同一个 ref 试。拆开后每种原因各自有码、有文案、有子条件。
test('a disabled ref hands the step back as element_ref_disabled', async () => {
  const f = refFixture({ enabled: false });
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'retry_after_rollback');
  assert.equal(result.stepConsumed, false);
  assert.match(result.error, /被禁用/);
  assert.equal(f.context.stepRollbacks, 1);
  assert.equal(f.hitPoints.length, 0);
  assert.equal(f.executions.length, 0);
  const rows = diagnostics(f.logs, 'target_policy');
  assert.ok(rows.some(row => row.reason === 'element_ref_disabled'), f.logs.join(' | '));
  assert.ok(!rows.some(row => row.reason === 'element_ref_offscreen'), 'the overloaded code is no longer produced');
  const row = rows.find(entry => entry.reason === 'element_ref_disabled');
  assert.equal(row.detail, 'disabled');
  assert.equal(row.rect, '100,200,200,100', 'the UIA rectangle is on the refusal itself, not just in a later snapshot');
});

test('a ref the host cannot measure hands the step back as element_ref_geom_unavailable with its sub-condition', async () => {
  // 零面积是「Edit 的 UIA 矩形退化成 0×0」这一假设的现场形状；外侧矩形是同一族失败的另一半，
  // 两者都必须带上 rect 与 detail，才能在没有真机的情况下先钉住证据格式。
  for (const patch of [
    { rect: { x: 100, y: 200, width: 0, height: 100 }, detail: 'rect_not_positive' },
    { rect: { x: 2000, y: 200, width: 200, height: 100 }, detail: 'outside_client' },
  ]) {
    const f = refFixture({ rect: patch.rect });
    const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
    assert.equal(result.ok, false, f.logs.join(' | '));
    assert.equal(result.status, 'retry_after_rollback');
    assert.equal(result.stepConsumed, false);
    assert.match(result.error, /坐标算不出来/);
    assert.equal(f.context.stepRollbacks, 1);
    assert.equal(f.hitPoints.length, 0);
    assert.equal(f.executions.length, 0);
    const rows = diagnostics(f.logs, 'target_policy');
    assert.ok(rows.some(row => row.reason === 'element_ref_geom_unavailable'), f.logs.join(' | '));
    assert.ok(!rows.some(row => row.reason === 'element_ref_offscreen'), 'the overloaded code is no longer produced');
    const row = rows.find(entry => entry.reason === 'element_ref_geom_unavailable');
    assert.equal(row.detail, patch.detail);
    assert.equal(row.rect, [patch.rect.x, patch.rect.y, patch.rect.width, patch.rect.height].join(','));
  }
});

test('a ref combined with coordinates or target_text is a named conflict with no input', async () => {
  for (const args of [{ ref: 7, x: 10, y: 10 }, { ref: 7, target_text: '文件传输助手' }]) {
    const f = refFixture();
    const result = await bounded(f.sandbox.handleComputerToolRequest(args, { ...f.request, toolName: 'computer_click' }));
    assert.equal(result.ok, false);
    assert.equal(result.status, 'element_ref_conflict');
    assert.equal(result.stepConsumed, false);
    assert.equal(f.calls.length, 0);
    assert.equal(f.executions.length, 0);
    assert.equal(f.context.stepRollbacks, undefined, 'a model mistake costs the step, not a rollback');
    assert.equal(f.context.terminalStatus, undefined);
    assert.ok(diagnostics(f.logs, 'target_policy').some(row => row.reason === 'element_ref_conflict'), f.logs.join(' | '));
  }
});

test('a ref aimed at a sensitive control still asks the human and sends no input on refusal', async () => {
  const f = refFixture({ controlType: 'ControlType.Button', name: '登录' });
  let dialogs = 0;
  f.sandbox.dialog = { showMessageBox: async () => { dialogs++; return { response: 0 }; } };
  const refused = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(dialogs, 1, 'the element label is what the policy sees, so the ref cannot dodge the dialog');
  assert.equal(refused.ok, false);
  assert.equal(f.executions.length, 0);
  assert.equal(f.calls.length, 0);
});

test('type_text aimed by ref types into the measured centre and still enforces the declared purpose', async () => {
  const editOptions = { controlType: 'ControlType.Edit', name: '聊天输入框', role: 'message_draft',
    rect: { x: 300, y: 400, width: 200, height: 100 } };
  const f = refFixture(editOptions);
  f.context.task = 'complete an ordinary task';
  const typed = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7, text: '你好', target_role: 'draft' },
    { ...f.request, toolName: 'computer_type_text' }));
  assert.equal(typed.ok, true, JSON.stringify(typed) + ' | ' + f.logs.join(' | '));
  assert.deepEqual(f.hitPoints, [{ x: 400, y: 450 }]);
  assert.equal(f.executions.length, 1);
  assert.equal(f.executions[0].type, 'type_text');
  assert.equal(f.executions[0].text, '你好');
  assert.equal(f.executions[0].point.x, 400);
  assert.equal(f.executions[0].point.y, 450);

  const g = refFixture(editOptions);
  g.context.task = 'complete an ordinary task';
  const mismatched = await bounded(g.sandbox.handleComputerToolRequest({ ref: 7, text: '你好', target_role: 'search' },
    { ...g.request, toolName: 'computer_type_text' }));
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.status, 'target_role_mismatch');
  assert.equal(mismatched.stepConsumed, false);
  assert.equal(g.executions.length, 0);
  assert.equal(g.calls.length, 0);
});

// ---------------------------------------------------------------------------
// C1: a refusal before any input must cost nothing. It used to keep the step AND
// leave the one-use screenshot token cleared, so the model's retry on the same
// picture came back 'stale_observation' - a status the engine cannot recover from -
// and a task whose screen never changed ended as a protocol error.
// ---------------------------------------------------------------------------

test('C1 a refused argument hands the step, the tool slot and the screenshot token back', async () => {
  const h = pixelFixture('Ordinary'), logs = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  h.sandbox.dialog = { showMessageBox: async () => ({ response: 1 }) };
  const before = h.context.session.get();
  h.sandbox.mapComputerInputAction = () => null;
  const denied = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 'denied');
  assert.equal(denied.stepConsumed, false);
  assert.deepEqual(Object.keys(denied).sort(), ['error', 'ok', 'status', 'stepConsumed']);
  const after = h.context.session.get();
  assert.equal(after.steps, before.steps, 'the refused step is not charged');
  assert.equal(after.toolCalls, before.toolCalls, 'the tool-call slot comes back too');
  assert.equal(after.observationToken, before.observationToken, 'the same picture stays usable');
  assert.ok(logs.some(line => line.includes('Computer action step refunded')), logs.join(' | '));
  // The retry the receipt asks for must not die as a stale observation.
  h.sandbox.mapComputerInputAction = () => ({ type: 'click', point: { x: 10, y: 20, screenX: 10, screenY: 20 } });
  const retried = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.notEqual(retried.status, 'stale_observation');
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(h.context.session.get().steps, before.steps + 1);
  assert.equal(h.calls.length, 1);
});

test('C1 a later refusal never refunds an earlier step that really ran', async () => {
  const h = pixelFixture('Ordinary');
  h.sandbox.dialog = { showMessageBox: async () => ({ response: 1 }) };
  const first = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(h.context.session.get().steps, 1);
  renewObservation(h);
  h.sandbox.mapComputerInputAction = () => null;
  const refused = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(refused.status, 'denied');
  assert.equal(refused.stepConsumed, false);
  assert.equal(h.context.session.get().steps, 1, 'only the refused consumption is handed back');
  assert.equal(h.context.session.get().observationToken, h.context.observationToken);
});

test('C1 a handed-back step never claims a frame it did not capture', async () => {
  const h = pixelFixture('Ordinary'), logs = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  let captures = 0;
  const capture = h.sandbox.captureComputerWindowObservation;
  h.sandbox.captureComputerWindowObservation = async (...args) => { captures++; return capture(...args); };
  const receipt = h.sandbox.rollbackComputerStep(h.context, 'point_obscured', '这个点被别的窗口挡住了。');
  // A fire-and-forget recapture started here was always rejected by the request fence that
  // the same turn disposes, so give it the same turn to prove it is really gone.
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(receipt.status, 'retry_after_rollback');
  assert.equal(receipt.stepConsumed, false);
  assert.doesNotMatch(receipt.error, /已重拍/);
  assert.match(receipt.error, /这次没有发出任何输入/);
  assert.match(receipt.error, /画面没有刷新/);
  assert.match(receipt.error, /第 1 次退回/);
  assert.equal(captures, 0, 'no recapture that the fence would abort anyway');
  assert.equal(h.context.session.get().observationToken, 'b'.repeat(48), 'nothing rotated the token');
  assert.ok(logs.some(line => line.includes('Computer step recapture skipped')), logs.join(' | '));
});

// 2026-10-20T03:09Z run 764319c6904d: the scroll landed, the lease watcher itself pushed the window
// out of the foreground to re-lock it (pause -> relock -> reclaim), and the post-input recapture
// read exactly that instant as target_not_foreground and killed the whole run as uncertain. One
// recapture is not evidence of a lost target: wait out the self-heal, re-shoot once, then decide.
test('a post-input foreground loss recovers once instead of ending the run as uncertain', async () => {
  const h = leasedHost(), logs = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  // The lease watcher is holding the re-lock, so capture's own pause/resume branch cannot get a
  // new frame here: the failure has to come back to the recovery entry, not be swallowed.
  h.sandbox.pauseComputerAssist = async () => ({ ok: false, status: 'pause_not_acknowledged' });
  let recaptures = 0;
  h.sandbox.inspectComputerTargetBinding = async () => {
    if (!h.context.inputInFlight) return { ok: true };
    // First re-shoot still sees the window in the background, the one allowed retry sees it back.
    return { ok: ++recaptures > 1, status: 'target_not_foreground' };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, 'input_sent');
  assert.equal(result.observation, 'data:image/jpeg;base64,fresh');
  assert.equal(h.context.terminalStatus, undefined, 'a recovered step is not a stopped task');
  assert.equal(h.calls.length, 1, 'the issued input is never replayed');
  assert.equal(recaptures, 2, 'one failed recapture plus exactly one re-shoot');
  assert.ok(logs.some(line => line.includes('Computer post-input observation retried')), logs.join(' | '));
  assert.ok(!logs.some(line => line.includes('Computer post-input observation failed')), logs.join(' | '));
});

test('a post-input frame that never comes back still stops uncertain after two re-shoots', async () => {
  const h = leasedHost();
  h.sandbox.pauseComputerAssist = async () => ({ ok: false, status: 'pause_not_acknowledged' });
  let recaptures = 0;
  h.sandbox.inspectComputerTargetBinding = async () => {
    if (!h.context.inputInFlight) return { ok: true };
    recaptures++; return { ok: false, status: 'target_not_foreground' };
  };
  let stops = 0;
  const stopForSafety = h.sandbox.stopComputerSessionForSafety;
  h.sandbox.stopComputerSessionForSafety = (...args) => { stops++; return stopForSafety(...args); };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'uncertain');
  assert.equal(result.uncertain, true);
  assert.equal(h.context.terminalStatus, 'uncertain');
  assert.equal(recaptures, 3, 'the first recapture plus at most two re-shoots, never a loop');
  assert.equal(stops, 1, 'the stop is taken once, after both retries failed');
  assert.equal(h.calls.length, 1, 'the issued input is never replayed');
  await h.context.cancelPromise;
});

test('a manual pause during post-input verification defers instead of self-healing', async () => {
  const h = leasedHost();
  h.sandbox.inspectComputerTargetBinding = async () => (h.context.inputInFlight
    ? { ok: false, status: 'target_not_foreground' } : { ok: true });
  const input = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (mode, ...rest) => {
    // The user pressed pause right after this input was issued: the handshake already acked.
    if (mode === 'execute') await h.sandbox.pauseComputerAssist();
    return input(mode, ...rest);
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'paused');
  assert.equal(result.stepConsumed, true);
  assert.equal(h.context.terminalStatus, undefined, 'a manual pause is not a dead task');
  assert.equal(h.context.manualPauseReason, 'post_input_reobserve');
  assert.equal(h.context.manualPause, true);
  assert.equal(h.calls.length, 1, 'the issued input is never replayed');
  assert.equal(await h.sandbox.recoverComputerPostInputObservation(h.context, 'computer_click',
    { ok: false, status: 'target_not_foreground' }), null, 'a manual pause never enters the self-heal');
});

test('a task this process stopped itself is reported as such, not as a broken model connection', () => {
  const { sandbox } = host();
  const expired = sandbox.computerTaskAbortResult({}, new Error('task_scope_expired'));
  assert.equal(expired.ok, false);
  assert.equal(expired.status, undefined);
  // 引擎还没看到任务，授权就先过期了：这不是网络问题，也不是我们自己停的。
  assert.equal(expired.error, '任务授权在开始前已过期（预览/会话有截止时间）；请重新选取目标窗口后再发。');
  // Ourselves: the local abort of /app/api/computer/start after a safety stop.
  const uncertain = sandbox.computerTaskAbortResult({ terminalStatus: 'uncertain',
    lastSafetyMessage: '输入后新窗口帧无法核实。' }, new Error('This operation was aborted'));
  assert.equal(uncertain.ok, false);
  assert.equal(uncertain.status, 'uncertain');
  assert.equal(uncertain.uncertain, true);
  assert.equal(uncertain.error, '输入后新窗口帧无法核实。', 'the safety stop keeps its own reason');
  assert.doesNotMatch(uncertain.error, /模型连接中断/);
  const stopped = sandbox.computerTaskAbortResult({ cancelled: true }, new Error('This operation was aborted'));
  assert.equal(stopped.ok, false);
  assert.equal(stopped.status, 'cancelled');
  assert.equal(stopped.uncertain, false);
  assert.match(stopped.error, /任务已按安全策略停止/);
  assert.match(stopped.error, /已经发出的输入请手动核对/);
  assert.doesNotMatch(stopped.error, /模型连接中断/);
  const blocked = sandbox.computerTaskAbortResult({ terminalStatus: 'blocked' }, new Error('aborted'));
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.error, '任务已按安全策略停止；已经发出的输入请手动核对。');
  // A real break keeps the old wording, so the two causes stay distinguishable.
  const broken = sandbox.computerTaskAbortResult({}, new Error('fetch failed'));
  assert.equal(broken.ok, false);
  assert.equal(broken.status, undefined);
  assert.equal(broken.error, '模型连接中断，任务已结束；请核对目标窗口。');
});

// 目标窗口只是被拖动：换窗口/改尺寸仍要停，纯平移要让同一轮继续。
const reanchorDisplays = [{ id: '1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }];
const reanchorDisplay = { rect: { x: 0, y: 0, width: 1920, height: 1080 }, device: 'MON-A' };
function targetRects(shiftX = 0, shiftY = 0, clientWidth = 400, clientHeight = 380) {
  return { windowRect: { x: shiftX, y: shiftY, width: 400, height: 400 },
    clientRect: { x: shiftX, y: 20 + shiftY, width: clientWidth, height: clientHeight } };
}
function targetBinding(rects) {
  return createComputerTargetBinding({ source: { id: 'window:1:0', name: '无害标靶', displayId: '1' },
    inspection: { processId: 1, dpi: 96, ...rects, display: reanchorDisplay },
    imageWidth: 400, imageHeight: 380, displays: reanchorDisplays });
}
function inspectHarness({ lease, expected, snapshot, inspection }) {
  const logs = [];
  const sandbox = vm.createContext({
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    systemScreenLocked: false, quitting: false, app: { isPackaged: false }, process: { resourcesPath: 'C:\\res' },
    path, __dirname: 'C:\\fixtures',
    sameDisplayFingerprint: () => true, getComputerDisplaySnapshot: () => reanchorDisplays, screenCaptureEpoch: 0,
    computerV2Entry: { verifyGrant: async () => true },
    readWindowAppIdentity: async () => leaseIdentity, sameAppIdentity: () => true,
    readWindowLease: async () => snapshot,
    selectInspectableWindowSources: rows => rows,
    getInspectableWindowSources: async () => [],
    parseWindowSourceHandle: () => '1',
    runWindowsInputScript: async () => ({ ok: true, foreground: true, processId: 1, dpi: 96, ...inspection, display: reanchorDisplay }),
    computerNativeTarget: () => ({}),
    computerRectText,
    resolveNativeDisplayId: () => '1',
    screen: { dipToScreenRect: (_window, rect) => rect },
    createComputerTargetBinding, describeComputerTargetDrift,
    log: (message, extra = '') => logs.push(message + (extra ? ' ' + extra : '')),
  });
  installTargetBinding(sandbox, ['readComputerWindowLease', 'logComputerTargetReanchor',
    'logComputerTargetDisplayReanchor', 'inspectComputerTargetBinding']);
  const binding = Object.freeze({ ...expected, v2Grant: {}, v2Identity: leaseIdentity, v2Lease: lease });
  return { logs, inspect: () => sandbox.inspectComputerTargetBinding(binding,
    { windowSources: [{ id: 'window:1:0', name: '无害标靶', displayId: '1' }] }) };
}

test('a dragged target window re-anchors the lease and the frame instead of failing the round', async () => {
  const lease = createComputerWindowLease({ root: leaseRow(), identity: leaseIdentity, expiresAtMs: Date.now() + 60000 });
  const moved = { ...leaseRow(), ...targetRects(7, 11) };
  const h = inspectHarness({ lease, expected: targetBinding(targetRects()), snapshot: leaseSnapshot(moved),
    inspection: targetRects(7, 11) });
  const result = await h.inspect();
  assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + h.logs.join(' | '));
  assert.equal(result.status, undefined);
  assert.equal(result.binding.windowRect.x, 7);
  assert.ok(h.logs.some(line => line.includes('Computer lease reanchored moved=1; version=1')), h.logs.join(' | '));
  assert.ok(h.logs.some(line => line.includes('Computer target reanchored drift=geometry;'
    + ' window=7,11 400x400 (was 0,0 400x400); client=7,31 400x380 (was 0,20 400x380)')), h.logs.join(' | '));
});

test('a resized client box still stops the round with the unchanged target_changed wording', async () => {
  const resized = { ...leaseRow(), clientRect: { x: 0, y: 20, width: 500, height: 380 } };
  const viaLease = inspectHarness({
    lease: createComputerWindowLease({ root: leaseRow(), identity: leaseIdentity, expiresAtMs: Date.now() + 60000 }),
    expected: targetBinding(targetRects()), snapshot: leaseSnapshot(resized),
    inspection: { windowRect: targetRects().windowRect, clientRect: resized.clientRect } });
  const refused = await viaLease.inspect();
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 'target_changed');
  assert.equal(refused.error, '窗口租约或当前观察帧已变化，旧提案不可执行。');
  // 租约自己还在原帧上（evaluate 不看尺寸），判定落在绑定比较上。
  let reanchors = 0;
  const viaDrift = inspectHarness({
    // 真租约一定带 identity（readComputerWindowLease 要拿它问原生）；这个桩只控制 matches/reanchor，
    // 也补齐身份，否则核验在「问租约」那一步就抛，测不到下面的绑定比较。
    lease: { identity: leaseIdentity, root: leaseRow(), evaluate: () => ({ ok: true }), matches: () => true,
      reanchor: () => { reanchors++; return { ok: true, version: 2, key: 'k', moved: true }; } },
    expected: targetBinding(targetRects()), snapshot: leaseSnapshot(resized),
    inspection: { windowRect: targetRects().windowRect, clientRect: resized.clientRect } });
  const drifted = await viaDrift.inspect();
  assert.equal(reanchors, 0);
  assert.equal(drifted.status, 'target_changed');
  assert.equal(drifted.error, '窗口、客户区、DPI 或显示器发生变化；请重新选择并截取。');
});

test('the lease re-anchors only when the frame key itself is the whole problem', async () => {
  // 帧键包含 owner 链：位置完全没变、只是帧键漂移时也必须继续。
  const lease = createComputerWindowLease({ root: leaseRow(), identity: leaseIdentity, expiresAtMs: Date.now() + 60000 });
  const h = inspectHarness({ lease, expected: targetBinding(targetRects()),
    snapshot: { ...leaseSnapshot(), ownerChain: ['9'] }, inspection: targetRects() });
  const result = await h.inspect();
  assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + h.logs.join(' | '));
  assert.ok(h.logs.some(line => line.includes('Computer lease reanchored moved=1; version=1')), h.logs.join(' | '));
  assert.ok(!h.logs.some(line => line.includes('Computer target reanchored')), h.logs.join(' | '));
  // 需要确认的租约不许靠重锚绕过确认框。
  let reanchors = 0;
  const pending = inspectHarness({
    lease: { identity: leaseIdentity, root: leaseRow(), evaluate: () => ({ ok: true, confirmationRequired: true }), matches: () => false,
      reanchor: () => { reanchors++; return { ok: true, version: 2, key: 'k', moved: true }; } },
    expected: targetBinding(targetRects()), snapshot: leaseSnapshot(), inspection: targetRects() });
  const refused = await pending.inspect();
  assert.equal(reanchors, 0);
  assert.equal(refused.status, 'target_changed');
  assert.equal(refused.error, '窗口租约或当前观察帧已变化，旧提案不可执行。');
});

test('the capture-time recheck accepts a translated window and still refuses a resize', async () => {
  // 重锚日志的辅助函数已随目标绑定族搬进 desktop/computer-target-binding.js，这里从同一个 deps 视图注入，
  // 截图函数才不用重复实现一遍日志格式（inspect 仍由沙箱自己的桩顶替）。
  const reanchorNames = ['logComputerTargetReanchor', 'logComputerTargetDisplayReanchor'];
  for (const [kind, rects] of [['translated', targetRects(5, 9)], ['resized', targetRects(0, 0, 500, 380)]]) {
    const logs = [];
    const rows = [{ id: 'window:1:0', name: 'fixture', displayId: '1' }];
    const sources = [{ id: 'window:1:0', name: 'fixture', display_id: '1', thumbnail: {} }];
    const sandbox = vm.createContext({
      ...require('./computer-format'),
      ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
      computerEmptyThumbSources: new Map(),
      systemScreenLocked: false, quitting: false, screenAnalysisRequestInProgress: false, screenCaptureInProgress: false,
      screenCaptureEpoch: 0, getComputerDisplaySnapshot: () => reanchorDisplays, normalizeDisplayFingerprint: () => ({}),
      sameDisplayFingerprint: () => true,
      getInspectableWindowSources: () => rows, parseWindowSourceHandle: () => '1', resolveNativeDisplayId: () => '1',
      screen: { dipToScreenRect: (_window, rect) => rect, getAllDisplays: () => [] },
      runWindowsInputScript: async () => ({ ok: true, foreground: true, display: reanchorDisplay, ...targetRects() }),
      desktopCapturer: { getSources: () => sources },
      computerV2Entry: { isGrantCurrent: () => true },
      encodeComputerObservation: () => ({ dataUrl: 'raw' }),
      cropComputerObservationToClient: () => ({ dataUrl: 'data:image/png;base64,AA', imageWidth: 400, imageHeight: 380 }),
      computerRectText,
      createComputerTargetBinding: () => targetBinding(rects),
      resolveCaptureMapping: () => ({ handles: 1 }), resolveOwnedPopupCaptureMapping: () => ({ handles: 1 }),
      publishComputerGeometryDiagnostics: () => {},
      inspectComputerTargetBinding: async () => ({ ok: true }),
      describeComputerTargetDrift,
      log: (message, extra = '') => logs.push(message + (extra ? ' ' + extra : '')),
    });
    installTargetBinding(sandbox, reanchorNames);
    sandbox.captureComputerWindowObservationRaw = createComputerWindowCapture(sandbox).captureComputerWindowObservationRaw;
    const result = await sandbox.captureComputerWindowObservationRaw('window:1:0',
      { resourceGrant: {}, requireForeground: true, expectedBinding: targetBinding(targetRects()) });
    if (kind === 'translated') {
      assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + logs.join(' | '));
      assert.ok(logs.some(line => line.includes('Computer target reanchored drift=geometry')), logs.join(' | '));
    } else {
      assert.equal(result.ok, false, kind);
      assert.equal(result.status, 'target_changed', kind);
      assert.equal(result.error, '窗口、截图尺寸、DPI 或显示器在协助过程中发生变化；操作已停止。');
    }
  }
});
// 2026-10-23 run 9ba217f79210 / 0dc543834188：用户把微信窗口从 96 缩放的屏拖到 144 缩放的屏。
// 身份、标题、逻辑尺寸（DIP）都没变，只有像素尺寸随 DPI 重新栅格化——可每次「继续」都死在
// target_changed 上。换屏只允许在「马上要重抓一帧」的地方重锚，而且尺寸必须按 DIP 比。
const secondDisplay = { id: '2', bounds: { x: 1920, y: 0, width: 1516, height: 1011 }, scaleFactor: 1.5 };
const secondDisplayDevice = { rect: { x: 1920, y: 0, width: 1516, height: 1011 }, device: 'MON-B' };
const bothDisplays = [...reanchorDisplays, secondDisplay];
function movedToSecondDisplay(clientDipWidth = 400) {
  // 144dpi 屏上同一块窗口被 Windows 按 1.5 倍重新栅格化：像素变大，DIP 不变（400x380）。
  const px = (value) => Math.round(value * 1.5);
  return { windowRect: { x: 1920, y: 0, width: px(400), height: px(400) },
    clientRect: { x: 1920, y: px(20), width: px(clientDipWidth), height: px(380) } };
}
function crossDisplayInspectHarness(inspection) {
  const logs = [];
  const sandbox = vm.createContext({
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    systemScreenLocked: false, quitting: false, app: { isPackaged: false }, process: { resourcesPath: 'C:\\res' },
    path, __dirname: 'C:\\fixtures',
    sameDisplayFingerprint: () => true, getComputerDisplaySnapshot: () => bothDisplays, screenCaptureEpoch: 0,
    computerV2Entry: { verifyGrant: async () => true },
    readWindowAppIdentity: async () => leaseIdentity, sameAppIdentity: () => true,
    readWindowLease: async () => leaseSnapshot(),
    selectInspectableWindowSources: rows => rows,
    getInspectableWindowSources: async () => [],
    parseWindowSourceHandle: () => '1',
    runWindowsInputScript: async () => ({ ok: true, foreground: true, processId: 1, dpi: 144, ...inspection, display: secondDisplayDevice }),
    computerNativeTarget: () => ({}),
    computerRectText,
    resolveNativeDisplayId: require('./computer-window-target').resolveNativeDisplayId,
    screen: { dipToScreenRect: (_window, rect) => rect, getAllDisplays: () => bothDisplays },
    createComputerTargetBinding, describeComputerTargetDrift,
    log: (message, extra = '') => logs.push(message + (extra ? ' ' + extra : '')),
  });
  installTargetBinding(sandbox, ['readComputerWindowLease', 'logComputerTargetReanchor',
    'logComputerTargetDisplayReanchor', 'inspectComputerTargetBinding']);
  const binding = Object.freeze({ ...targetBinding(targetRects()), v2Grant: {}, v2Identity: leaseIdentity,
    v2Lease: { identity: leaseIdentity, root: leaseRow(), evaluate: () => ({ ok: true }), matches: () => true } });
  return { logs, inspect: options => sandbox.inspectComputerTargetBinding(binding, {
    windowSources: [{ id: 'window:1:0', name: '无害标靶', displayId: '2' }], ...options }) };
}

test('a target dragged onto another display re-anchors only where a fresh frame follows', async () => {
  // 默认口径一字不改：换屏仍旧是 target_changed，措辞也和真机日志里的一致。
  const refused = await crossDisplayInspectHarness(movedToSecondDisplay()).inspect();
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 'target_changed');
  assert.equal(refused.error, '无法唯一匹配原目标显示器。');

  const h = crossDisplayInspectHarness(movedToSecondDisplay());
  const moved = await h.inspect({ allowDisplayMove: true });
  assert.equal(moved.ok, true, JSON.stringify(moved) + ' | ' + h.logs.join(' | '));
  assert.equal(moved.displayChanged, true);
  assert.equal(moved.binding.displayId, '2');
  assert.equal(moved.binding.dpi, 144);
  assert.ok(h.logs.some(line => line.includes(
    'Computer target display reanchored from=1 to=2; dpi=96->144; width=600; height=570')), h.logs.join(' | '));

  // 逻辑尺寸真变了（400 → 500 DIP）：旧帧的像素与坐标系不能平移复用，允许换屏也不许放过。
  const resized = await crossDisplayInspectHarness(movedToSecondDisplay(500)).inspect({ allowDisplayMove: true });
  assert.equal(resized.ok, false);
  assert.equal(resized.status, 'target_changed');
  assert.equal(resized.error, '窗口、客户区、DPI 或显示器发生变化；请重新选择并截取。');
});

function crossDisplayCaptureHarness({ clientDipWidth = 400, leaseOverride = null, identity = leaseIdentity } = {}) {
  const logs = [], inspections = [];
  const rects = movedToSecondDisplay(clientDipWidth);
  const rows = [{ id: 'window:1:0', name: 'fixture', displayId: '2' }];
  const sources = [{ id: 'window:1:0', name: 'fixture', display_id: '2', thumbnail: {} }];
  const lease = leaseOverride || createComputerWindowLease({ root: leaseRow(), identity: leaseIdentity, expiresAtMs: Date.now() + 60000 });
  const sandbox = vm.createContext({
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    computerEmptyThumbSources: new Map(),
    systemScreenLocked: false, quitting: false, screenAnalysisRequestInProgress: false, screenCaptureInProgress: false,
    app: { isPackaged: false }, process: { resourcesPath: 'C:\\res' }, path, __dirname: 'C:\\fixtures',
    screenCaptureEpoch: 0, getComputerDisplaySnapshot: () => bothDisplays, normalizeDisplayFingerprint: () => ({}),
    sameDisplayFingerprint: () => true,
    getInspectableWindowSources: () => rows, parseWindowSourceHandle: () => '1',
    resolveNativeDisplayId: require('./computer-window-target').resolveNativeDisplayId,
    screen: { dipToScreenRect: (_window, rect) => rect, getAllDisplays: () => bothDisplays },
    runWindowsInputScript: async () => ({ ok: true, foreground: true, processId: 1, dpi: 144, ...rects, display: secondDisplayDevice }),
    desktopCapturer: { getSources: () => sources },
    computerV2Entry: { isGrantCurrent: () => true, verifyGrant: async () => true, cancel: () => false },
    readComputerWindowLease: async () => leaseSnapshot({ ...leaseRow(), dpi: 144, ...rects }),
    readWindowAppIdentity: async () => identity,
    encodeComputerObservation: () => ({ dataUrl: 'raw' }),
    cropComputerObservationToClient: () => ({ dataUrl: 'data:image/png;base64,AA',
      imageWidth: rects.clientRect.width, imageHeight: rects.clientRect.height }),
    computerRectText, createComputerTargetBinding, describeComputerTargetDrift,
    sameClientDipSize: require('./computer-window-target').sameClientDipSize,
    resolveCaptureMapping: () => ({ handles: 1 }), resolveOwnedPopupCaptureMapping: () => ({ handles: 1 }),
    publishComputerGeometryDiagnostics: () => {},
    inspectComputerTargetBinding: async (binding, options) => { inspections.push({ binding, options }); return { ok: true, binding }; },
    log: (message, extra = '') => logs.push(message + (extra ? ' ' + extra : '')),
  });
  installTargetBinding(sandbox, ['logComputerTargetReanchor', 'logComputerTargetDisplayReanchor']);
  const capture = createComputerWindowCapture(sandbox);
  // 生产里的形状：resume 只给 leaseBinding（没有 expectedBinding），跨屏那一道门就是租约核验。
  const provisional = Object.freeze({ ...targetBinding(targetRects()), sourceId: 'window:1:0',
    v2Grant: { signal: new AbortController().signal }, v2Identity: leaseIdentity, v2Lease: lease });
  return { logs, inspections, capture: options => capture.captureComputerWindowObservationRaw('window:1:0',
    { leaseBinding: provisional, expectedProcessId: 1, expectedTitle: 'fixture', requireForeground: true, ...options }) };
}

test('the lease-protected re-capture accepts a display move and keeps the post-capture recheck strict', async () => {
  const h = crossDisplayCaptureHarness();
  const moved = await h.capture({ allowDisplayMove: true });
  assert.equal(moved.ok, true, JSON.stringify(moved) + ' | ' + h.logs.join(' | '));
  assert.equal(moved.binding.displayId, '2');
  assert.equal(moved.binding.dpi, 144);
  assert.equal(moved.observation.dataUrl, 'data:image/png;base64,AA');
  assert.ok(h.logs.some(line => line.includes(
    'Computer target display reanchored from=1 to=2; dpi=96->144; width=600; height=570')), h.logs.join(' | '));
  // 新帧已经到手：拍完之后的核验一律按默认口径，任何漂移都要重拍，绝不放行输入。
  assert.equal(h.inspections.length, 1);
  assert.equal(h.inspections[0].options.allowDisplayMove, undefined);
  assert.equal(h.inspections[0].options.requireForeground, true);

  // 同一个跨屏拖动，没有这个开关就照旧整轮判死——真机日志里的那一条 target_changed 就是它。
  const refused = await crossDisplayCaptureHarness().capture();
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 'target_changed');
  assert.equal(refused.error, '重拍前租约核验失败，没有取得新观察帧。');

  // 换屏可以被放行，逻辑尺寸不能：旧绑定的图像比例与坐标系都作废了。
  const resized = await crossDisplayCaptureHarness({ clientDipWidth: 500 }).capture({ allowDisplayMove: true });
  assert.equal(resized.ok, false);
  assert.equal(resized.status, 'target_changed');
  assert.equal(resized.error, '重拍前租约核验失败，没有取得新观察帧。');
});

test('a refused re-capture names which lease verdict failed instead of only saying target_changed', async () => {
  // 真机 run d50e414d6a8a 只留下 matched=false; moved=false，四种可能的原因与修法完全不同。
  // 拒绝本身一个字都不改（同样的 status 与措辞），只是把裁决与分项证据一起写出来。
  const leaseOverride = { root: leaseRow(), identity: leaseIdentity, live: () => true,
    evaluate: () => ({ ok: false, status: 'lease_identity_changed' }), matches: () => false };
  const refused = await crossDisplayCaptureHarness({ leaseOverride }).capture({ allowDisplayMove: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 'target_changed');
  assert.equal(refused.error, '重拍前租约核验失败，没有取得新观察帧。');
  assert.equal(refused.leaseStatus, 'lease_identity_changed');
  const naming = crossDisplayCaptureHarness({ leaseOverride });
  const again = await naming.capture({ allowDisplayMove: true });
  assert.equal(again.ok, false);
  const row = naming.logs.find(entry => entry.includes('Computer capture refused'));
  assert.ok(row, naming.logs.join(' | '));
  assert.match(row, /status=lease_identity_changed/u);
  assert.match(row, /live=true/u);
  assert.match(row, /rootKey=true/u);
  assert.match(row, /identity=true/u);
  // 身份根本没读出来时，同一个字段必须变成 identity=false：这条日志要能分清「读不到身份」
  // 和「窗口键变了」，否则下一次真机取证还是只能猜。
  const blind = crossDisplayCaptureHarness({ leaseOverride, identity: null });
  const blindRefused = await blind.capture({ allowDisplayMove: true });
  assert.equal(blindRefused.leaseStatus, 'lease_identity_changed');
  const blindRow = blind.logs.find(entry => entry.includes('Computer capture refused'));
  assert.match(blindRow, /identity=false/u);
  assert.match(blindRow, /rootKey=true/u);
});
test('a paused run whose target moved to another display resumes on the new one without input', async () => {
  const h = leasedHost(), captures = [], inspections = [];
  // 拖到 144 缩放的第二块屏：身份、标题、客户区像素尺寸都不变，dpi 与显示器内坐标变了。
  h.native.row = { ...h.native.row, dpi: 144, windowRect: { ...h.native.row.windowRect, x: -620 },
    clientRect: { ...h.native.row.clientRect, x: -618 } };
  const capture = h.sandbox.captureComputerWindowObservation;
  h.sandbox.captureComputerWindowObservation = async (id, options) => { captures.push(options); return capture(id, options); };
  const inspect = h.sandbox.inspectComputerTargetBinding;
  h.sandbox.inspectComputerTargetBinding = async (binding, options) => {
    inspections.push({ binding, options }); return inspect(binding, options);
  };
  await h.sandbox.pauseComputerAssist();
  const resumed = await bounded(h.sandbox.resumeComputerAssist());
  assert.equal(resumed.ok, true, JSON.stringify(resumed) + ' | ' + JSON.stringify(captures));
  // 「这一帧马上就是全新截图」的那个调用点必须打开跨屏重锚，否则真机上永远拿不到新帧。
  assert.equal(captures.length, 1);
  assert.equal(captures[0].allowDisplayMove, true);
  assert.equal(captures[0].requireForeground, true);
  // 新帧到手之后的两次核验保持默认口径：那时再漂移就只能重拍，绝不做跨屏放行。
  assert.equal(inspections.length, 2);
  for (const call of inspections) assert.equal(call.options.allowDisplayMove, undefined, JSON.stringify(call.options));
  assert.equal(inspections[0].binding.windowRect.x, -620);
  assert.equal(h.calls.length, 0);
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.session.get().status, 'active');
  assert.equal(h.context.binding.dpi, 144);
});

// 2026-10-20 run 92501792a2ad: the user dragged the target while the sent input was being verified.
// One target_not_foreground cancelled the whole run, even though the relock that followed kept
// succeeding. While a sent input is being verified, a temporarily background window is now
// tolerated inside a short bounded grace, and the step still lands on input_sent.
test('a target dragged away while the sent input is verified still lands on input_sent', async () => {
  const h = leasedHost(), logs = []; let focus = 0;
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  const input = h.sandbox.runWindowsInputScript;
  h.native.row.foreground = false; h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5;
  h.sandbox.runWindowsInputScript = async (mode, ...rest) => {
    if (mode !== 'focus') return input(mode, ...rest);
    focus += 1;
    if (focus < 3) return { ok: false, status: 'target_focus_denied' };
    h.native.row.foreground = true;
    return { ok: true };
  };
  // 输入已经发出、native helper 已返回，只剩复拍核验：这就是核验宽限生效的那一刻。
  h.context.verifyingInput = true; h.context.inputInFlight = false; h.context.toolInFlight = false;
  const relocked = await bounded(h.sandbox.refreshComputerWindowLease(h.context));
  assert.equal(relocked.ok, true, JSON.stringify(relocked));
  assert.equal(focus, 3, 'kept re-focusing while the user was still dragging');
  assert.equal(h.context.cancelled, false, 'a bounded grace never cancels the run');
  assert.equal(h.context.terminalStatus, undefined, 'a bounded grace never stops the task');
  assert.ok(!h.context.manualPause, 'the relock won, so nothing had to pause');
  // 重锁成功后这一步照原路复拍：同一目标的新帧 → input_sent，已发出的输入没有被重放。
  h.context.verifyingInput = true;
  // 复拍要落在一个当前请求上，否则它自己会以 cancelled 收尾（那不是这条用例要证明的事）。
  // 重锁成功已经推进过一次 generation：这一步就属于那个新 generation。
  h.context.activeRequestId = h.request.requestId;
  h.context.activeGeneration = h.context.session.get().generation;
  const receipt = await bounded(h.sandbox.recoverComputerPostInputObservation(h.context, 'computer_click',
    { ok: false, status: 'target_not_foreground' }));
  assert.equal(receipt && receipt.status, 'input_sent', JSON.stringify(receipt) + ' | ' + logs.join(' | '));
  assert.equal(receipt.observation, 'data:image/jpeg;base64,fresh');
  assert.equal(h.calls.length, 0, 'the issued input is never replayed');
  assert.equal(h.context.cancelled, false);
});

test('a target that stays in the background during verification pauses instead of cancelling', async () => {
  assert.ok(verifyForegroundReasons.has('target_not_foreground'), 'the verify list was read from main.js');
  assert.ok(verifyForegroundBudgetMs > 0 && verifyForegroundBudgetMs < 15000,
    'the verify grace is shorter than one automatic relock budget: ' + verifyForegroundBudgetMs);
  const h = leasedHost(); h.native.row.foreground = false; let focus = 0;
  h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5; h.sandbox.LEASE_VERIFY_FOREGROUND_BUDGET_MS = 250;
  h.sandbox.runWindowsInputScript = async (mode) => { if (mode === 'focus') focus += 1; return { ok: true }; };
  h.context.verifyingInput = true; h.context.inputInFlight = false; h.context.toolInFlight = false;
  const result = await bounded(h.sandbox.refreshComputerWindowLease(h.context));
  assert.deepEqual({ ok: result.ok, paused: result.paused }, { ok: false, paused: true });
  assert.ok(focus >= 2, 'kept re-focusing inside the verify grace: ' + focus);
  assert.equal(h.context.cancelled, false, 'the grace expires into a pause, never a cancel');
  assert.equal(h.context.terminalStatus, undefined, 'and never into uncertain');
  assert.equal(h.context.manualPause, true);
  assert.equal(h.context.manualPauseReason, 'target_not_foreground');
  assert.equal(h.context.session.get().status, 'paused');
});

test('a non-foreground failure during verification still stops the run as before', async () => {
  assert.ok(!verifyForegroundReasons.has('capture_failed'), 'a capture failure is not a foreground reason');
  assert.ok(!verifyForegroundReasons.has('busy'), 'a busy target is not a foreground reason');
  for (const status of ['busy', 'capture_failed']) {
    const h = leasedHost(), cancels = [], logs = [];
    h.sandbox.log = (...values) => logs.push(values.join(' '));
    h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5; h.sandbox.LEASE_VERIFY_FOREGROUND_BUDGET_MS = 5000;
    // 这条路径的 cancel 是 fire-and-forget，就地记账，别让真的 cancel 拖着测试进程等 ACK。
    h.sandbox.cancelComputerAssist = async (reason) => { cancels.push(reason); h.context.cancelled = true; return { ok: true, cancelled: true }; };
    h.sandbox.captureComputerWindowObservation = async () => ({ ok: false, status });
    h.context.verifyingInput = true; h.context.inputInFlight = false; h.context.toolInFlight = false;
    const result = await bounded(h.sandbox.refreshComputerWindowLease(h.context));
    assert.notEqual(result.paused, true, status + ': the grace must not swallow a non-foreground failure');
    assert.deepEqual(cancels, ['lease_refresh_rejected'], status + ': the run still stops: '
      + JSON.stringify(result) + ' | ' + logs.join(' | '));
    assert.equal(h.context.cancelled, true, status);
    assert.ok(!h.context.manualPause, status + ': no pause for a failure the grace never covered');
  }
});

test('a post-input recapture that keeps failing re-shoots twice and then pauses', async () => {
  const h = leasedHost(), logs = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  h.sandbox.pauseComputerAssist = async () => ({ ok: false, status: 'pause_not_acknowledged' });
  const input = h.sandbox.runWindowsInputScript;
  h.sandbox.runWindowsInputScript = async (mode, ...rest) => {
    // 输入一发出用户就按了暂停、握手已经 ack：会话停在 pause_requested。之后每次复拍都拿不到
    // 新帧，租约监视器自己的暂停又拿不到 ACK，所以只能走自愈重试。
    if (mode === 'execute') { h.context.session.pause('user_paused', true); h.context.pauseAcknowledged = true; }
    return input(mode, ...rest);
  };
  let recaptures = 0;
  h.sandbox.inspectComputerTargetBinding = async () => {
    if (!h.context.inputInFlight) return { ok: true };
    recaptures += 1; return { ok: false, status: 'target_not_foreground' };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'paused');
  assert.equal(result.stepConsumed, true);
  assert.match(result.error, /已暂停，不会重放已发出的输入/);
  assert.equal(h.context.terminalStatus, undefined, 'a pause after bounded retries is not a dead task');
  assert.equal(h.context.manualPause, true);
  assert.equal(h.context.manualPauseReason, 'post_input_reobserve');
  assert.equal(recaptures, 3, 'the first recapture plus at most two re-shoots');
  const retried = logs.filter(line => line.includes('Computer post-input observation retried'));
  assert.equal(retried.length, 2, retried.join(' | '));
  assert.ok(retried[0].includes('attempt=1') && retried[1].includes('attempt=2'), retried.join(' | '));
  assert.ok(!logs.some(line => line.includes('Computer post-input observation failed')), logs.join(' | '));
  assert.equal(h.calls.length, 1, 'the issued input is never replayed');
  await h.context.cancelPromise;
});

// 2026-10-20 run 7771de62b4bf: the user pressed 继续, the relock re-shot the frame, and the highlight
// layer failed to start twice — the whole run was cancelled even though no input had been issued.
test('a manual resume whose highlight layer never starts pauses instead of cancelling the run', async () => {
  const h = leasedHost(), logs = [], published = [];
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  h.sandbox.publishComputerAssistStatus = (status, message) => published.push([status, message]);
  let starts = 0;
  h.sandbox.computerOverlay.start = async () => { starts += 1; return false; };
  h.sandbox.computerOverlay.failureReason = () => 'overlay_layout_invalid';
  await h.sandbox.pauseComputerAssist();
  const result = await bounded(h.sandbox.resumeComputerAssist());
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.paused, true, 'a zero-input failure must hold the task paused: ' + JSON.stringify(result));
  assert.equal(h.context.cancelled, false, 'a zero-input failure must not cancel the run');
  assert.equal(h.context.terminalStatus, undefined, 'a zero-input failure must not stop the task');
  assert.equal(h.context.manualPause, true);
  assert.equal(h.context.manualPauseReason, 'overlay_failed');
  assert.equal(starts, 2, 'the layer start is retried once before giving up');
  assert.ok(logs.some(line => line.includes('Computer overlay unavailable') && line.includes('overlay_layout_invalid')), logs.join(' | '));
  assert.ok(published.some(([status, text]) => status === 'paused' && /高亮框/u.test(text)), JSON.stringify(published));
});

test('a highlight layer that only fails once is retried and the manual resume still succeeds', async () => {
  const h = leasedHost(); let starts = 0;
  h.sandbox.computerOverlay.start = async () => { starts += 1; return starts > 1; };
  await h.sandbox.pauseComputerAssist();
  const result = await bounded(h.sandbox.resumeComputerAssist());
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(starts, 2, 'the first failure is retried, not reported');
  assert.equal(h.context.cancelled, false);
});

test('a manual resume while the target stays in the background keeps the task paused with the foreground message', async () => {
  // 手动「继续」会按 150ms 一档等用户把窗口切回来，等待上限是授权到期时刻；把租约做成 1.5 秒，
  // 让这条用例真的走到「等不到就暂停」这个出口，而不是在 15 秒预算里空转。
  const h = leasedHost({ grantMs: 1500 }), published = [];
  h.native.row.foreground = false;
  h.sandbox.publishComputerAssistStatus = (status, message) => published.push([status, message]);
  await h.sandbox.pauseComputerAssist();
  const result = await bounded(h.sandbox.resumeComputerAssist());
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.paused, true, 'a background target on manual resume holds the pause: ' + JSON.stringify(result));
  assert.equal(h.context.cancelled, false, 'clicking 继续 while the window is behind must not kill the task');
  assert.equal(h.context.manualPauseReason, 'target_not_foreground');
  assert.ok(published.some(([status, text]) => status === 'paused' && /不在前台/u.test(text)), JSON.stringify(published));
});

// ---------------------------------------------------------------------------
// 2026-10-21 real machine run e26f25e428bc: the model sent
// computer_click{target_text:"文件传输助手"} with no x/y twice, the projection refused
// both in 0.4s, and the model burned ~20s blind-clicking the search box instead. A name
// alone is a complete aim: the helper resolves the row and measures its centre, and that
// measurement - never the probe that let the pipeline run - is the click.
// ---------------------------------------------------------------------------

test('a name-only click lands on the centre the helper measured, not on the probe point', async () => {
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  const projected = [], hitOptions = [], executions = [];
  const mappedPoint = { x: 10, y: 20, screenX: 10, screenY: 20 };
  h.sandbox.mapComputerInputAction = (tool, value) => {
    projected.push({ ...value });
    return { type: 'click', point: mappedPoint };
  };
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') { executions.push(JSON.parse(JSON.stringify(options.action))); h.calls.push('execute'); return { ok: true }; }
    hitOptions.push(options);
    return { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
      runtimeId: [42, 7], processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64'),
      namedPoint: { x: 842, y: 330 } };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, 'input_sent');
  // The probe only carries the request past the projection: it is a client-centre guess, so it
  // must stay invisible to the model contract and never become the executed point.
  assert.deepEqual(projected, [{ target_text: '文件传输助手', x: 500, y: 500 }]);
  assert.equal(hitOptions.length, 2, 'the probe and the measured point are proved separately');
  assert.equal(hitOptions[0].action.namedText, '文件传输助手', 'the label reaches the helper, which does the aiming');
  assert.equal(hitOptions[1].action.namedText, undefined, 'the re-proof judges the measured point, not a name');
  assert.deepEqual({ x: hitOptions[1].x, y: hitOptions[1].y }, { x: 842, y: 330 },
    'the centre the helper measured is the point that gets re-proved');
  assert.deepEqual(executions[0].point, { x: 842, y: 330 }, 'native input aims at the measured centre');
  assert.equal(mappedPoint.screenX, 842, 'the mapped point is rewritten in place, so proofs and payload agree');
  assert.equal(mappedPoint.screenY, 330);
});

test('a named hit that reports no measured point is refused instead of clicking the probe', async () => {
  // An older helper, or any hit that cannot say which point it proved, leaves only the probe.
  // Clicking it would be a blind click at the client centre - the exact failure this path
  // exists to remove - so the step fails closed and hands the budget back. Since the 2026-10-22
  // fix the refusal comes only after the sweep and the window's own search box were both tried,
  // and it is reported as a named miss (refundable) rather than a generic denial.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  const issued = [];
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') { issued.push(options?.action?.type); return { ok: true }; }
    if (mode === 'search') return { ok: true };
    return { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
      runtimeId: [42, 7], processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.status, 'named_target_missing');
  assert.equal(result.stepConsumed, false);
  assert.match(result.error, /探针/);
  assert.equal(issued.filter(type => type === 'click').length, 0);
});

// ---------------------------------------------------------------------------
// F1: a ref must still own the point it is aimed at. Real machine run 377589a5c1d8:
// ref=21 resolved to x=475 y=694, the native hit test on that very point returned a
// ControlType.ListItem, and the host typed at it anyway (field_policy then refused it
// as target_role_mismatch, after the input had already been aimed at the wrong control).
// ---------------------------------------------------------------------------
test('C27l a ref-aimed click whose point now hits another control is refused without any input', async () => {
  // The snapshot named an Edit and the hit test finds a ListItem there: a different control,
  // not a rebuilt one, so the step is refused before any input.
  const f = refFixture({ controlType: 'ControlType.Edit', hitControlType: 'ControlType.ListItem',
    elementRuntimeId: [9, 9], hitRuntimeId: [42, 7] });
  const inspect = () => {
    f.context.requiresFreshInputInspection = false;
    f.context.freshInspectionRefusals = 0;
    f.context.uiaSnapshotToken = 'd'.repeat(48);
    renewObservation(f);
  };
  const click = () => bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  const first = await click();
  assert.equal(first.ok, false, JSON.stringify(first) + ' | ' + f.logs.join(' | '));
  assert.equal(first.status, 'element_ref_stale');
  assert.equal(first.stepConsumed, false);
  assert.equal(f.executions.length, 0, 'nothing may be sent at a point that now holds another control');
  assert.equal(f.hitPoints.length, 1, 'the hit test still ran: the refusal is based on it');
  assert.equal(f.context.stepRollbacks, 1);
  assert.equal(f.context.requiresFreshInputInspection, true);
  assert.equal(f.context.terminalStatus, undefined);
  assert.equal(f.context.lastSafetyMessage, undefined);
  assert.equal(f.context.session.get().status, 'active');
  assert.match(first.error, /控件编号 ref=7 的矩形已经不准了/);
  assert.match(first.error, /ControlType.ListItem/, 'the message names what is at that point now');
  assert.match(first.error, /没有发出任何输入/);
  assert.match(first.error, /第 1 次退回/);
  const staleLog = f.logs.filter(line => line.includes('Computer control ref stale'));
  assert.equal(staleLog.length, 1, f.logs.join(' | '));
  assert.match(staleLog[0], /ref=7/);
  assert.match(staleLog[0], /42,7/);
  assert.match(staleLog[0], /9,9/);
  const rows = diagnostics(f.logs, 'target_policy').filter(row => row.reason === 'element_ref_stale');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'denied');
  assert.equal(rows[0].tool, 'computer_click');
  inspect();
  const second = await click();
  assert.equal(second.status, 'element_ref_stale');
  assert.equal(f.context.stepRollbacks, 2);
  assert.equal(f.context.terminalStatus, undefined);
  assert.equal(f.executions.length, 0);
  inspect();
  const third = await click();
  assert.equal(third.ok, false);
  assert.equal(third.status, 'blocked');
  assert.equal(f.context.stepRollbacks, 2, 'the third attempt stops instead of handing the step back again');
  assert.equal(f.context.terminalStatus, 'blocked');
  assert.equal(f.context.session.get().status, 'cancelled');
  assert.equal(f.executions.length, 0);
});

test('C27m a ref-aimed click whose point still holds the same control goes through', async () => {
  const f = refFixture({ elementRuntimeId: [42, 7], hitRuntimeId: [42, 7] });
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + f.logs.join(' | '));
  assert.equal(result.status, 'input_sent');
  assert.equal(f.executions.length, 1);
  assert.equal(f.executions[0].point.x, 200);
  assert.equal(f.executions[0].point.y, 250);
  assert.equal(f.context.stepRollbacks || 0, 0);
  assert.equal(f.logs.some(line => line.includes('Computer control ref stale')), false);
  assert.equal(f.logs.some(line => line.includes('Computer control ref identity drifted')), false,
    'an unchanged identity is not a drift');
  assert.equal(diagnostics(f.logs, 'target_policy').some(row => row.reason === 'element_ref_stale'), false);
});

test('C27n a ref-aimed click on a rebuilt control of the same kind goes through and logs the drift', async () => {
  // WeChat rebuilds its Edit whenever it takes focus, so the runtime id changes while the
  // control stays an Edit. field_policy / field_scope / anchorHash are built for that, and
  // refusing on the runtime id alone handed the step back twice and ended the run as blocked.
  const f = refFixture({ controlType: 'ControlType.Edit', hitControlType: 'ControlType.Edit',
    elementRuntimeId: [9, 9], hitRuntimeId: [42, 7] });
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + f.logs.join(' | '));
  assert.equal(result.status, 'input_sent');
  assert.equal(f.executions.length, 1, 'a rebuilt control of the same kind is not stale');
  assert.equal(f.executions[0].point.x, 200);
  assert.equal(f.executions[0].point.y, 250);
  assert.equal(f.context.stepRollbacks || 0, 0);
  assert.equal(f.context.requiresFreshInputInspection, undefined);
  assert.equal(f.context.terminalStatus, undefined, 'the run must not be stopped for a rebuild');
  assert.equal(f.logs.some(line => line.includes('Computer control ref stale')), false);
  assert.equal(diagnostics(f.logs, 'target_policy').some(row => row.reason === 'element_ref_stale'), false);
  const drifted = f.logs.filter(line => line.includes('Computer control ref identity drifted'));
  assert.equal(drifted.length, 1, f.logs.join(' | '));
  assert.match(drifted[0], /ref=7/);
  assert.match(drifted[0], /type=ControlType\.Edit/);
  assert.match(drifted[0], /hit="42,7"/, 'the hit test found the rebuilt control');
  assert.match(drifted[0], /expected="9,9"/, 'the snapshot named the old identity');
  assert.match(drifted[0], /action=continue/);
});

test('C27o a ref-aimed click whose hit cannot name the control kind is still refused as stale', async () => {
  // Without a kind on the hit side the host cannot prove the point still belongs to this
  // control, so a changed runtime id stays a zero-input refusal and the message says why.
  const f = refFixture({ controlType: 'ControlType.Edit', hitControlType: null,
    elementRuntimeId: [9, 9], hitRuntimeId: [42, 7] });
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.ok, false, JSON.stringify(result) + ' | ' + f.logs.join(' | '));
  assert.equal(result.status, 'element_ref_stale');
  assert.equal(result.stepConsumed, false);
  assert.equal(f.executions.length, 0, 'nothing may be sent when the control cannot be proven');
  assert.equal(f.context.stepRollbacks, 1);
  assert.equal(f.context.terminalStatus, undefined);
  assert.match(result.error, /控件种类未取到/);
  assert.match(result.error, /没有发出任何输入/);
  assert.match(f.logs.filter(line => line.includes('Computer control ref stale'))[0], /9,9/);
});

test('a ref-aimed click missing a runtime id on either side keeps the old behaviour', async () => {
  // Missing evidence must not turn a good click into a false refusal: only both sides
  // proving a full identity lets the host call the ref stale.
  for (const options of [{}, { elementRuntimeId: [9, 9], hitRuntimeId: null }, { elementRuntimeId: null, hitRuntimeId: [42, 7] }]) {
    const f = refFixture(options);
    const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
    assert.equal(result.ok, true, JSON.stringify(options) + ' | ' + JSON.stringify(result) + ' | ' + f.logs.join(' | '));
    assert.equal(result.status, 'input_sent');
    assert.equal(f.executions.length, 1);
    assert.equal(diagnostics(f.logs, 'target_policy').some(row => row.reason === 'element_ref_stale'), false);
  }
});

// ---------------------------------------------------------------------------
// F2: a ref names a control, not the pixels it had when the snapshot was taken.
// Real machine run 9f5f5d6c3f9b: inspect gave ref=21 an Edit whose rect centred at
// y≈696, fifteen seconds later that rectangle sat on a message-list row, and the
// host aimed the rectangle anyway. The model only learned about it as
// target_role_mismatch (field policy) after the point had already been aimed, and
// the run ended at steps=0. Two halves: every runtime id in the snapshot was
// silently a string (so no identity evidence existed at all), and the kind rule
// refused to run without that evidence.
// ---------------------------------------------------------------------------
test('F2a a ref is re-measured by control identity and that centre is what executes', async () => {
  const f = refFixture({ controlType: 'ControlType.Edit', hitControlType: 'ControlType.Edit',
    elementRuntimeId: [9, 9], hitRuntimeId: [9, 9], hitRefAnchored: { x: 640, y: 900 } });
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + f.logs.join(' | '));
  assert.equal(result.status, 'input_sent');
  // The helper is told which control the ref means, not where it used to be.
  assert.equal(f.hitPayloads.length, 1);
  assert.deepEqual(f.hitPayloads[0].refRuntimeId, [9, 9]);
  assert.equal(f.hitPayloads[0].refControlType, 'ControlType.Edit');
  // The snapshot rectangle still aims the first probe...
  assert.deepEqual(f.hitPoints, [{ x: 200, y: 250 }]);
  // ...and the control's current centre is what the native execute uses.
  assert.equal(f.executions.length, 1);
  assert.equal(f.executions[0].point.x, 640);
  assert.equal(f.executions[0].point.y, 900);
  assert.equal(result.hit.screen_x, 640);
  assert.equal(result.hit.screen_y, 900);
  assert.equal(f.context.session.get().steps, 1);
  assert.equal(f.context.stepRollbacks || 0, 0);
  const anchored = f.logs.filter(line => line.includes('Computer ref anchored by identity'));
  assert.equal(anchored.length, 1, f.logs.join(' | '));
  assert.match(anchored[0], /ref=7/);
  assert.match(anchored[0], /x=640/);
  assert.match(anchored[0], /y=900/);
});

test('F2b a ref the helper cannot re-measure is a zero-input refusal, twice, then blocked', async () => {
  const f = refFixture({ elementRuntimeId: [9, 9],
    hitFailure: { ok: false, status: 'ref_target_missing', error: 'ref_target_missing', refScan: 'missing_window' } });
  const inspect = () => {
    f.context.requiresFreshInputInspection = false;
    f.context.freshInspectionRefusals = 0;
    f.context.uiaSnapshotToken = 'd'.repeat(48);
    renewObservation(f);
  };
  const click = () => bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  const first = await click();
  assert.equal(first.ok, false, JSON.stringify(first) + ' | ' + f.logs.join(' | '));
  assert.equal(first.status, 'retry_after_rollback');
  assert.equal(first.stepConsumed, false);
  assert.match(first.error, /按控件编号 ref=7 瞄的那个控件现在找不到了/);
  assert.match(first.error, /没有发出任何输入/);
  assert.match(first.error, /第 1 次退回/);
  assert.equal(f.executions.length, 0, 'nothing may be sent when the control cannot be re-found');
  assert.equal(f.context.stepRollbacks, 1);
  assert.equal(f.context.requiresFreshInputInspection, true);
  assert.equal(f.context.terminalStatus, undefined);
  const missing = f.logs.filter(line => line.includes('Computer control ref missing'));
  assert.equal(missing.length, 1, f.logs.join(' | '));
  assert.match(missing[0], /ref=7/);
  assert.match(missing[0], /scan=missing_window/);
  const rows = diagnostics(f.logs, 'target_policy').filter(row => row.reason === 'ref_target_missing');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'denied');
  assert.equal(rows[0].tool, 'computer_click');
  inspect();
  const second = await click();
  assert.equal(second.status, 'retry_after_rollback');
  assert.equal(second.stepConsumed, false);
  assert.equal(f.context.stepRollbacks, 2);
  assert.equal(f.context.terminalStatus, undefined);
  inspect();
  const third = await click();
  assert.equal(third.ok, false);
  assert.equal(third.status, 'blocked');
  assert.equal(f.context.stepRollbacks, 2, 'the third attempt stops instead of handing the step back again');
  assert.equal(f.context.terminalStatus, 'blocked');
  assert.equal(f.context.session.get().status, 'cancelled');
  assert.equal(f.executions.length, 0);
});

test('F2c a ref whose point holds another kind is refused with no runtime id on either side', async () => {
  // The machine failure itself: the snapshot said Edit, the point now holds a ListItem and
  // neither side carried a runtime id (every one of them had been stringified). The kind
  // difference has to be enough on its own, or the step walks into the field policy instead.
  const f = refFixture({ controlType: 'ControlType.Edit', hitControlType: 'ControlType.ListItem',
    elementRuntimeId: null, hitRuntimeId: null });
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.ok, false, JSON.stringify(result) + ' | ' + f.logs.join(' | '));
  assert.equal(result.status, 'element_ref_stale');
  assert.equal(result.stepConsumed, false);
  assert.equal(f.executions.length, 0, 'nothing may be sent at a point that holds another kind');
  assert.equal(f.context.stepRollbacks, 1);
  assert.equal(f.context.terminalStatus, undefined);
  assert.match(result.error, /控件编号 ref=7 的矩形已经不准了/);
  assert.match(result.error, /ControlType\.ListItem/);
  assert.match(result.error, /没有发出任何输入/);
  const stale = f.logs.filter(line => line.includes('Computer control ref stale'));
  assert.equal(stale.length, 1, f.logs.join(' | '));
  assert.match(stale[0], /kind=mismatch/);
  assert.equal(diagnostics(f.logs, 'target_policy').filter(row => row.reason === 'element_ref_stale').length, 1);
});

test('F2d the same kind at another runtime id is a rebuild, not a refusal: the anchored centre executes', async () => {
  // WeChat rebuilds its Edit on focus, so an id that changed under the same kind is normal.
  // The refusal stays tied to the kind, and the aim follows the rebuilt control.
  const f = refFixture({ controlType: 'ControlType.Edit', hitControlType: 'ControlType.Edit',
    elementRuntimeId: [9, 9], hitRuntimeId: [42, 7], hitRefAnchored: { x: 512, y: 768 } });
  const result = await bounded(f.sandbox.handleComputerToolRequest({ ref: 7 }, { ...f.request, toolName: 'computer_click' }));
  assert.equal(result.ok, true, JSON.stringify(result) + ' | ' + f.logs.join(' | '));
  assert.equal(result.status, 'input_sent');
  assert.equal(f.executions.length, 1);
  assert.equal(f.executions[0].point.x, 512);
  assert.equal(f.executions[0].point.y, 768);
  assert.equal(f.context.stepRollbacks || 0, 0);
  assert.equal(f.logs.some(line => line.includes('Computer control ref stale')), false);
  assert.equal(diagnostics(f.logs, 'target_policy').some(row => row.reason === 'element_ref_stale'), false);
  const drifted = f.logs.filter(line => line.includes('Computer control ref identity drifted'));
  assert.equal(drifted.length, 1, f.logs.join(' | '));
  assert.match(drifted[0], /action=continue/);
});


// ---------------------------------------------------------------------------
// 2026-10-22: a plainly visible row was refused as ambiguous twice in a row and the log had no
// record of *which* controls carried the name - only the model prompt did. The refusal hands the
// model coordinates, so the log keeps the same facts (shape, point, label length): a control name
// can be a person or a chat, so the label text itself never goes to disk.
// ---------------------------------------------------------------------------
test('an ambiguous name leaves its candidates in the log, never only in the model prompt', () => {
  // 这段分支随工具请求函数一起搬进 desktop/computer-tool-request.js，源码守卫跟着搬家。
  const toolRequest = fs.readFileSync(require.resolve('./computer-tool-request'), 'utf8');
  const start = toolRequest.indexOf("const namedCandidates = namedFailure === 'named_target_ambiguous'");
  const end = toolRequest.indexOf('const namedMessage = namedFailure ===', start);
  assert.ok(start > 0 && end > start, 'the ambiguity branch moved; update this guard');
  const branch = toolRequest.slice(start, end);
  assert.match(branch, /log\('Computer named target candidates'/, 'the refusal is replayable from the log alone');
  assert.match(branch, /controlType/, 'which control shape carried the name is what tells nesting from a real duplicate');
  assert.match(branch, /typeof candidate\?\.label === 'string' \? candidate\.label\.length : 0/,
    'only the label length is recorded, never the label');
});

// ---------------------------------------------------------------------------
// 2026-10-22: those five refusals logged "candidates: none" and nothing else, so the only
// question that mattered - did the scan finish, and how many hits did it see - was unanswerable.
// ---------------------------------------------------------------------------
test('a named refusal logs how the scan went, not just its verdict', () => {
  // 这一行日志随工具请求函数一起搬进 desktop/computer-tool-request.js，源码守卫跟着搬家。
  const toolRequest = fs.readFileSync(require.resolve('./computer-tool-request'), 'utf8');
  const line = toolRequest.split('\n').find(text => text.includes("'Computer named target refused before input'")) || '';
  assert.match(line, /scan=\$\{hit\.namedScan \|\| 'null'\}/, 'finished or truncated decides whether a miss is a claim about the screen');
  assert.match(line, /trunc=\$\{hit\.namedScanTruncated === true \? 1 : 0\}/);
  assert.match(line, /errors=\$\{Number\.isInteger\(hit\.namedScanErrors\)/, 'a read fault is not the same fact as an absent row');
  assert.match(line, /hits=\$\{Array\.isArray\(hit\.namedCandidates\) \? hit\.namedCandidates\.length : 'null'\}/,
    'zero candidates beside an ambiguous verdict is the contradiction this log has to show');
  assert.match(line, /Object\.keys\(hit\)/, 'the response shape itself, so a missing field is visible');
});

test('an ambiguous refusal hands the model the coordinates it measured', async () => {
  // 2026-10-22 run ba4f985d4b2a: the helper's own retry loop ended with named_target_ambiguous and
  // filled namedCandidates, but the worker-result normalizer kept only ok/status/uncertain/error/
  // geometry, so the refusal reached the model as 'several controls have this name' with no
  // coordinates at all - nothing it could act on. The candidates are the helper's measurements and
  // must survive a refusal.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  let typed = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'search') {
      if (options?.action?.type === 'query') typed = true;
      h.calls.push('search:' + options?.action?.type); return { ok: true };
    }
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll' : 'execute');
      return { ok: true };
    }
    if (!typed) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    return { ok: false, status: 'rejected', uncertain: false, error: 'named_target_ambiguous',
      namedScan: 'complete', namedScanErrors: 0,
      // Two rows that merely contain the name are genuinely ambiguous; two rows that ARE the
      // name are one target (see the narrowing test below).
      namedCandidates: [
        { label: '文件传输助手', controlType: 'ControlType.ListItem', x: 10, y: 40 },
        { label: '文件传输助手（旧会话）', controlType: 'ControlType.Text', x: 12, y: 42 },
      ] };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { x: 0, y: 0, target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'named_target_ambiguous');
  assert.equal(result.stepConsumed, false);
  assert.match(result.error, /（约 /, 'the refusal has to carry the coordinates it measured');
  assert.match(result.error, /挑一个/);
  assert.equal(h.calls.filter(name => name === 'execute').length, 0);
});

test('two rows that are exactly the asked name are one target, and the topmost is taken', async () => {
  // 2026-10-22 run fed8b04a3523: the search panel answered with two ListItems, both exactly
  // 文件传输助手 (3660,645 and 3660,1080). Calling that 'ambiguous' handed the model a name it
  // had already given and no usable decision; both rows open the same chat, so the topmost one
  // is what a person clicks - and every check below still judges the point it produced.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  const executed = [];
  let typed = false;
  let ambiguous = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'search') {
      if (options?.action?.type === 'query') typed = true;
      h.calls.push('search:' + options?.action?.type); return { ok: true };
    }
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll' : 'execute');
      if (options?.action?.type !== 'scroll' && options?.action?.point) executed.push(options.action.point);
      return { ok: true };
    }
    if (!typed) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    if (!ambiguous) {
      ambiguous = true;
      return { ok: false, status: 'rejected', uncertain: false, error: 'named_target_ambiguous',
        namedScan: 'complete', namedScanErrors: 0,
        namedCandidates: [
          { label: '文件传输助手', controlType: 'ControlType.ListItem', x: 300, y: 120 },
          { label: '文件传输助手', controlType: 'ControlType.ListItem', x: 120, y: 60 },
        ] };
    }
    return { ok: true, available: true, enabled: true, keyboardFocusable: true, readOnly: false,
      runtimeId: [42, 7], processId: 1, isPassword: false,
      controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(JSON.stringify(executed), JSON.stringify([{ x: 120, y: 60 }]),
    'the topmost of two identical names is the point that gets clicked');
  assert.equal(h.calls.filter(name => name === 'execute').length, 1);
});

test('the measured pixel of a name is proved itself, so a popup click is legal before input', async () => {
  // 2026-10-22 run 1659829abe3e: the hit test ran at the probe point, which sat in the main window
  // and reported nothing wrong, while the row the helper measured lived inside WeChat's own search
  // panel. The step was aimed at that pixel blind: execute refused it as obscured, and the same
  // pixel was refused three times. Proving the measured point first turns that into evidence the
  // helper already accepts for a single left click inside the application's own popup.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  const executions = [];
  const hits = [];
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') { executions.push(JSON.parse(JSON.stringify(options.action))); return { ok: true }; }
    if (mode === 'search') return { ok: true };
    hits.push({ x: options.x, y: options.y });
    if (hits.length === 1) {
      return { ok: true, available: true, enabled: true, processId: 1, isPassword: false,
        controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
        labelBase64: Buffer.from('文件传输助手').toString('base64'),
        namedPoint: { x: 842, y: 330 } };
    }
    return { ok: true, ownPopupClick: true, available: true, enabled: true, processId: 1, isPassword: false,
      runtimeId: [42, 9], controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(hits, [{ x: hits[0].x, y: hits[0].y }, { x: 842, y: 330 }],
    'the probe is followed by a hit test at the pixel the helper measured');
  assert.equal(executions.length, 1);
  assert.deepEqual(executions[0].point, { x: 842, y: 330 });
  assert.equal(executions[0].ownPopupClick, true,
    'the popup verdict travels with the action, so the native safety check can re-prove it');
});

test('a scroll over the application own popup is admitted, because a wheel changes nothing', async () => {
  // 2026-10 real-machine run: the very pixel that is a legal single click inside the application's
  // own popup (WeChat's search panel) was refused for a scroll three times. A wheel is the one
  // input that cannot alter the target, and the native helper still re-proves the foreground
  // window and the client rectangle before it turns, so the proved pixel may now be scrolled. The
  // proof travels as its own action field, so no click ever inherits it.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.context.task = 'complete an ordinary task'; h.request.toolName = 'computer_scroll';
  const executions = [], logs = [];
  h.sandbox.log = (...args) => logs.push(args.join(' '));
  h.sandbox.mapComputerInputAction = () => ({ type: 'scroll', direction: 'down', notches: 3,
    point: { x: 235, y: 184, screenX: 235, screenY: 184 } });
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') {
      executions.push(JSON.parse(JSON.stringify(options.action)));
      return { ok: true, status: 'input_sent' };
    }
    return { ok: true, ownPopupClick: true, available: true, enabled: true, processId: 1, isPassword: false,
      runtimeId: [42, 31], controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { x: 235, y: 184, direction: 'down', notches: 3 }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(executions.length, 1);
  assert.equal(executions[0].type, 'scroll');
  assert.equal(executions[0].ownPopupScroll, true,
    'the popup proof travels as the scroll field, so the helper can widen exactly this gesture');
  assert.equal(Object.hasOwn(executions[0], 'ownPopupClick'), false, 'a scroll never claims the click proof');
  assert.ok(logs.some(entry => entry.includes('Computer scroll allowed over own popup')), logs.join(' | '));
});

test('the same popup pixel still refuses every gesture that is neither a single click nor a scroll', async () => {
  const hitting = (executions) => async (mode, target, options) => {
    if (mode === 'execute') { executions.push(JSON.parse(JSON.stringify(options.action))); return { ok: true }; }
    return { ok: true, ownPopupClick: true, available: true, enabled: true, processId: 1, isPassword: false,
      runtimeId: [42, 31], controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const double = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  double.context.task = 'complete an ordinary task'; double.request.toolName = 'computer_double_click';
  const doubleActions = [];
  double.sandbox.mapComputerInputAction = () => ({ type: 'double_click', point: { x: 235, y: 184, screenX: 235, screenY: 184 } });
  double.sandbox.runWindowsInputScript = hitting(doubleActions);
  const refused = await bounded(double.sandbox.handleComputerToolRequest({ x: 235, y: 184 }, double.request));
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.status, 'point_obscured');
  assert.equal(refused.stepConsumed, false);
  assert.match(refused.error, /弹层/);
  assert.equal(doubleActions.length, 0, 'a double click over the popup still sends nothing');

  // A single click keeps its own proof and is never handed the scroll field.
  const click = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  click.context.task = 'complete an ordinary task'; click.request.toolName = 'computer_click';
  const clickActions = [];
  click.sandbox.mapComputerInputAction = () => ({ type: 'click', point: { x: 235, y: 184, screenX: 235, screenY: 184 } });
  click.sandbox.runWindowsInputScript = hitting(clickActions);
  const clicked = await bounded(click.sandbox.handleComputerToolRequest({ x: 235, y: 184 }, click.request));
  assert.equal(clicked.ok, true, JSON.stringify(clicked));
  assert.equal(clickActions.length, 1);
  assert.equal(clickActions[0].ownPopupClick, true);
  assert.equal(Object.hasOwn(clickActions[0], 'ownPopupScroll'), false,
    'the scroll relaxation must not leak into the click path');
});

test('two identical rows: the first one that is really clickable wins', async () => {
  // Same run: the topmost of the two identical rows sat under the search panel's own covering
  // layer and could never be clicked. Choosing by y alone burned three attempts on one dead pixel.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  const executions = [];
  let ambiguous = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') {
      if (options?.action?.point) executions.push(options.action.point);
      return { ok: true };
    }
    if (mode === 'search') return { ok: true };
    if (!ambiguous) {
      ambiguous = true;
      return { ok: false, status: 'rejected', error: 'named_target_ambiguous',
        namedCandidates: [
          { label: '文件传输助手', controlType: 'ControlType.ListItem', x: 120, y: 60 },
          { label: '文件传输助手', controlType: 'ControlType.ListItem', x: 120, y: 300 },
        ] };
    }
    if (options.y === 60) return { ok: false, status: 'point_obscured', obscuredBy: '', ownPopup: false };
    return { ok: true, available: true, enabled: true, processId: 1, isPassword: false,
      runtimeId: [42, 7], controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
      labelBase64: Buffer.from('文件传输助手').toString('base64') };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(JSON.stringify(executions), JSON.stringify([{ x: 120, y: 300 }]),
    'the row that survives its own hit test is the one clicked');
});

test('a named row every candidate of which is covered is refused without a single click', async () => {
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  const issued = [];
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'execute') { issued.push(options?.action?.type); return { ok: true }; }
    if (mode === 'search') return { ok: true };
    return { ok: false, status: 'point_obscured', obscuredBy: '', ownPopup: false };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest({ target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'point_obscured');
  assert.equal(result.stepConsumed, false, 'a refusal that sent nothing hands the step back');
  assert.equal(issued.length, 0);
  assert.match(result.error, /挡住/);
});

test('an ambiguous refusal that names nothing is settled by the picture', async () => {
  // A refusal with zero candidates is the same blindness as a probe that placed no name: the
  // window said 'several' while handing over nothing. The picture can still show the row once,
  // and the point OCR names is hit-tested again, so the last resort is a measurement, not a guess.
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  const executed = [];
  let typed = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'search') {
      if (options?.action?.type === 'query') typed = true;
      h.calls.push('search:' + options?.action?.type); return { ok: true };
    }
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll' : 'execute');
      if (options?.action?.type !== 'scroll' && options?.action?.point) executed.push(options.action.point);
      return { ok: true };
    }
    if (!typed) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    if (options?.x === 640 && options?.y === 480) {
      return { ok: true, available: true, enabled: true, processId: 1, isPassword: false,
        controlTypeBase64: Buffer.from('ControlType.ListItem').toString('base64'),
        labelBase64: Buffer.from('文件传输助手').toString('base64') };
    }
    return { ok: false, status: 'rejected', uncertain: false, error: 'named_target_ambiguous' };
  };
  h.sandbox.computerOcr.findTextPoint = async () => ({
    ok: true, status: 'text_found', point: { screenX: 640, screenY: 480 },
    result: { ok: true, status: 'text_found', rule: 'exact', matches: 1, ms: 150,
      imageWidth: 1578, imageHeight: 1009 },
  });
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.calls.filter(name => name === 'execute').length, 1);
  assert.equal(JSON.stringify(executed), JSON.stringify([{ x: 640, y: 480 }]));
});

test('an ambiguous refusal the picture cannot settle stays ambiguous, not missing', async () => {
  const h = pixelFixture('文件传输助手', { controlType: 'ControlType.ListItem' });
  h.sandbox.activeComputerAssist.binding.clientRect = { x: 0, y: 20, width: 400, height: 380 };
  let typed = false;
  h.sandbox.runWindowsInputScript = async (mode, target, options) => {
    if (mode === 'search') {
      if (options?.action?.type === 'query') typed = true;
      h.calls.push('search:' + options?.action?.type); return { ok: true };
    }
    if (mode === 'execute') {
      h.calls.push(options?.action?.type === 'scroll' ? 'scroll' : 'execute');
      return { ok: true };
    }
    if (!typed) return { ok: false, status: 'rejected', error: 'named_target_missing' };
    return { ok: false, status: 'rejected', uncertain: false, error: 'named_target_ambiguous' };
  };
  let asked = 0;
  h.sandbox.computerOcr.findTextPoint = async () => {
    asked += 1;
    return { ok: false, status: 'text_ambiguous', point: null,
      result: { ok: false, status: 'text_ambiguous', rule: 'none', matches: 2, ms: 160,
        imageWidth: 1578, imageHeight: 1009 } };
  };
  const result = await bounded(h.sandbox.handleComputerToolRequest(
    { target_text: '文件传输助手' }, h.request));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'named_target_ambiguous');
  assert.equal(result.stepConsumed, false);
  assert.equal(asked, 1, 'the picture is worth exactly one look');
  assert.equal(h.calls.filter(name => name === 'execute').length, 0);
});

// 句柄重建 fixture：真机 bfca28581704 的形态 —— 同一个进程实例、同一个标题，Windows 只重建了窗口句柄。
function rebuiltHost() {
  const h = leasedHost();
  h.native.row = { ...h.native.row, handle: '2', runtimeId: [42, 2], title: '无害标靶' };
  Object.assign(h.sandbox, { createComputerWindowLease, readWindowLease: async () => leaseSnapshot(h.native.row),
    sameAppIdentity: require('./windows-app-identity').sameAppIdentity,
    watchOverlayTarget: () => ({ ready: Promise.resolve(true), stop() {} }) });
  h.sandbox.getInspectableWindowSources = async () => [{ id: 'window:2:0', name: '无害标靶' }];
  // leasedHost 的抓帧桩把 sourceId 写死成重建前的句柄；重建后必须跟真正拍下的那一个源走。
  h.sandbox.captureComputerWindowObservation = async (_id, options) => ({ ok: true,
    binding: { ...options.leaseBinding, ...h.native.row, sourceId: _id }, mapping: { fresh: true },
    observation: { dataUrl: 'data:image/jpeg;base64,fresh' } });
  return h;
}

test('a rebuilt handle is adopted on a fresh lease and still demands a re-observation before any input', async () => {
  const h = rebuiltHost(), oldLease = h.context.windowLease;
  h.context.requiresFreshInputInspection = false;
  const adopted = await bounded(h.sandbox.adoptRebuiltComputerWindowLease(h.context));
  assert.equal(adopted.ok, true);
  assert.equal(h.context.binding.handle, '2'); assert.equal(h.context.binding.sourceId, 'window:2:0');
  assert.equal(h.context.binding.processId, leaseIdentity.processId);
  assert.equal(h.context.windowLease.live(), true); assert.equal(h.context.windowLease.get().current.handle, '2');
  assert.equal(h.context.windowLease.inputProof().rootHandle, '2');
  // 旧租约连同旧句柄一起作废：任何还拿着旧批注的后续步骤都不能再核验通过。
  assert.equal(oldLease.live(), false); assert.equal(oldLease.get().current.handle, '1');
  assert.equal(h.context.requiresFreshInputInspection, true, 'the new handle was never inspected');
});

test('a window the system rebuilt mid-run continues on a fresh lease instead of ending the round', async () => {
  const h = rebuiltHost(), controls = [], logs = []; let native = 0, captures = 0;
  h.sandbox.requestApi = async (_route, options) => { controls.push(JSON.parse(options.body)); return { ok: true }; };
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  h.sandbox.runWindowsInputScript = async () => { native += 1; return { ok: true }; };
  const capture = h.sandbox.captureComputerWindowObservation;
  h.sandbox.captureComputerWindowObservation = async (...args) => { captures += 1; return capture(...args); };
  const old = h.context.observation;
  await h.sandbox.pauseComputerAssist();
  assert.equal((await bounded(h.sandbox.resumeComputerAssist())).ok, true);
  assert.equal(h.context.binding.handle, '2'); assert.equal(h.context.binding.sourceId, 'window:2:0');
  assert.equal(h.context.windowLease.get().current.handle, '2');
  assert.ok(logs.some(line => line.includes('Computer window lease rebuilt')), logs.join(' | '));
  assert.equal(native, 0, 'recognising a rebuilt window issues no native input'); assert.equal(captures, 1);
  assert.equal(h.context.requiresFreshInputInspection, true);
  assert.equal(old.dataUrl, ''); assert.equal(h.context.mapping.fresh, true);
  assert.equal(controls.filter(row => row.operation === 'resume').length, 1);
  assert.equal(h.context.terminalStatus, undefined);
  // 下一次动作只能是重新观察：点/输入都被退回，不消耗步数，也不触碰原生层。
  h.request.generation = h.context.session.get().generation;
  const before = h.context.session.get().steps;
  for (const toolName of ['computer_click', 'computer_type_text']) {
    const refused = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5, text: '不应输入' }, { ...h.request, toolName }));
    assert.equal(refused.status, 'fresh_inspection_required', toolName);
    assert.equal(refused.stepConsumed, false, toolName);
    assert.match(refused.error, /computer_inspect_ui/, toolName);
  }
  assert.equal(h.context.session.get().steps, before); assert.equal(native, 0);
});

test('a rebuilt handle that lost the foreground is the same window, not another one', async () => {
  // 真机跨缩放搬窗时窗口常常不在前台（人在看工作台）：discover 读到的就是新句柄，先撞上那条「换了窗口」早退分支。
  // 那条分支必须同样能认出「同一个窗口被系统重建」，否则整轮还是以 lease_identity_changed 取消。
  const h = rebuiltHost(), controls = [], logs = []; let native = 0, focus = 0;
  h.native.row.foreground = false;
  h.sandbox.LEASE_FOREGROUND_RETRY_MS = 5;
  h.sandbox.requestApi = async (_route, options) => { controls.push(JSON.parse(options.body)); return { ok: true }; };
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  h.sandbox.runWindowsInputScript = async (mode) => {
    if (mode !== 'focus') { native += 1; return { ok: true }; }
    focus += 1; h.native.row.foreground = true; return { ok: true, foreground: true };
  };
  await h.sandbox.pauseComputerAssist();
  const resumed = await bounded(h.sandbox.resumeComputerAssist());
  assert.ok(logs.some(line => line.includes('Computer window lease rebuilt')), logs.join(' | '));
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(h.context.binding.handle, '2');
  assert.equal(h.context.binding.sourceId, 'window:2:0');
  assert.equal(h.context.windowLease.get().current.handle, '2');
  assert.ok(focus >= 1, 'the new handle was never brought back to the foreground');
  assert.equal(native, 0, 'recognising a rebuilt window issues no native click or text');
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(controls.filter(row => row.operation === 'resume').length, 1);
});
test('a re-capture refused on lease identity rebuilds the lease once and retries with no input', async () => {
  // 真机 run d50e414d6a8a：commit 当时还是通过的，拒绝发生在截图前那道租约核验上。
  // 修法不是放松任何一条判据，而是按「同一个窗口被重建」那套一模一样的守卫换一张新租约再拍。
  const h = leasedHost(), logs = [], captures = [];
  Object.assign(h.sandbox, { createComputerWindowLease,
    sameAppIdentity: require('./windows-app-identity').sameAppIdentity,
    readWindowLease: async () => leaseSnapshot(leaseRow()),
    watchOverlayTarget: () => ({ ready: Promise.resolve(true), stop() {} }) });
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  // 重建租约按标题找候选：真机那个窗口标题没变，这里也必须一致，否则 candidates=0 会掩盖真正的分支。
  h.native.row = { ...h.native.row, title: h.context.binding.title };
  const capture = h.sandbox.captureComputerWindowObservation;
  h.sandbox.captureComputerWindowObservation = async (id, options) => {
    captures.push(options.allowDisplayMove);
    return captures.length === 1
      ? { ok: false, status: 'target_changed', leaseStatus: 'lease_identity_changed' }
      : capture(id, options);
  };
  const oldLease = h.context.windowLease;
  await h.sandbox.pauseComputerAssist();
  const resumed = await bounded(h.sandbox.resumeComputerAssist());
  assert.equal(resumed.ok, true, JSON.stringify(resumed) + ' | ' + logs.join(' | '));
  assert.equal(captures.length, 2, 'exactly one rebuild, then one more capture');
  assert.deepEqual(captures, [true, true]);
  assert.ok(logs.some(entry => entry.includes('Computer window lease rebuilt')), logs.join(' | '));
  assert.notEqual(h.context.windowLease, oldLease);
  assert.equal(h.context.binding.handle, '1');
  assert.equal(h.calls.length, 0, 'rebuilding the lease never clicks or types');
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.terminalStatus, undefined);
});
test('a rebuilt handle with a native input already out defers observation instead of re-recognising it', async () => {
  const h = rebuiltHost(), logs = [], cancels = []; let native = 0, captures = 0;
  h.sandbox.log = (...values) => logs.push(values.join(' '));
  h.sandbox.runWindowsInputScript = async () => { native += 1; return { ok: true }; };
  h.sandbox.captureComputerWindowObservation = async () => { captures += 1; throw Error('must not recapture'); };
  h.sandbox.cancelComputerAssist = async (reason) => { cancels.push(reason); return { ok: true, cancelled: true }; };
  await bounded(h.sandbox.pauseComputerAssist('window_refresh'));
  h.context.inputInFlight = true; h.context.verifyingInput = true;
  const result = await bounded(h.sandbox.resumeLeaseComputerAssist(h.context, true, { verifyCompletedInput: true }));
  // 已发出的输入绝不重识别、绝不重放：这里只能交回观察，不能换租约。
  assert.equal(result.ok, false); assert.equal(result.paused, true); assert.equal(result.reobserveRequired, true);
  assert.equal(h.context.binding.handle, '1', 'the approved handle is never swapped while input is out');
  assert.equal(h.context.windowLease.get().current.handle, '1');
  assert.equal(native, 0); assert.equal(captures, 0); assert.deepEqual(cancels, []);
  assert.ok(!logs.some(line => line.includes('Computer window lease rebuilt')), logs.join(' | '));
});

test('a rebuilt look-alike with another title or another process instance is still fatal', async () => {
  for (const mode of ['title', 'process', 'input']) {
    const h = rebuiltHost(), logs = [], cancels = []; let native = 0, captures = 0;
    h.sandbox.log = (...values) => logs.push(values.join(' '));
    h.sandbox.runWindowsInputScript = async () => { native += 1; return { ok: true }; };
    h.sandbox.captureComputerWindowObservation = async () => { captures += 1; throw Error('must not recapture'); };
    h.sandbox.cancelComputerAssist = async (reason) => { cancels.push(reason); h.context.cancelled = true; return { ok: true, cancelled: true }; };
    if (mode === 'title') h.sandbox.getInspectableWindowSources = async () => [{ id: 'window:2:0', name: '另一个标题' }];
    if (mode === 'process') h.sandbox.readWindowAppIdentity = async (sourceId) => (sourceId === 'window:2:0'
      ? { ...leaseIdentity, processStarted: '987654321012345' } : leaseIdentity);
    await h.sandbox.pauseComputerAssist();
    if (mode === 'input') h.context.inputInFlight = true;
    assert.equal((await bounded(h.sandbox.resumeComputerAssist())).ok, false, mode);
    assert.equal(h.context.binding.handle, '1', mode); assert.equal(h.context.windowLease.get().current.handle, '1', mode);
    assert.notEqual(h.context.session.get().status, 'active', mode);
    assert.equal(native, 0, mode); assert.equal(captures, 0, mode);
    assert.ok(!logs.some(line => line.includes('Computer window lease rebuilt')), mode + ': ' + logs.join(' | '));
    if (mode === 'input') assert.deepEqual(cancels, [], 'an in-flight input is never cancelled silently here');
    else assert.ok(logs.some(line => line.includes('Computer window rebuild rejected')), mode + ': ' + logs.join(' | '));
  }
});

// —— 补测：确认动作的「恢复焦点证明 / 回执消费」与「继续」的置前重试循环 ——
// 只断言可观察输出：返回值、context.confirmationFailureReason / approvedFocusProof / confirmedTextFocus、
// 发布给用户的文案、回执 consume 次数，以及 runWindowsInputScript('focus') 的调用次数。
function restoredEditProof(runtimeId = 7) {
  return { runtimeId: [runtimeId], processId: 1, isPassword: false,
    controlTypeBase64: Buffer.from('ControlType.Edit').toString('base64'),
    labelBase64: Buffer.from('正文').toString('base64') };
}
function restoredEditHit(runtimeId = 7) {
  return { available: true, isPassword: false, enabled: true, readOnly: false, keyboardFocusable: true,
    runtimeId: [runtimeId], processId: 1,
    controlTypeBase64: Buffer.from('ControlType.Edit').toString('base64'),
    labelBase64: Buffer.from('正文').toString('base64') };
}
async function confirmRestoredTextFocus(h, restoredFocusTarget, { consume = () => true } = {}) {
  const messages = []; let consumed = 0;
  h.context.activeRequestId = h.request.requestId;
  h.sandbox.publishComputerAssistStatus = (_status, message) => messages.push(message);
  h.sandbox.dialog = { showMessageBox: async () => ({ response: 1 }) };
  h.sandbox.computerActionReviews = { preview: async () => ({}), isCurrent: () => true,
    consume: () => { consumed += 1; return consume(); }, cancel() {} };
  // 恢复焦点这一步由本机给出的焦点回执决定：它回来了，但那是不是同一个控件由证明判定。
  h.sandbox.runWindowsInputScript = async mode => (mode === 'focus'
    ? { ok: true, focusRestored: true, restoredFocusTarget } : { ok: true });
  const pending = bounded(h.sandbox.confirmComputerAction(h.context, '输入文本：你好',
    { label: '正文', focusRestoreProof: restoredEditProof(), restoreTextFocus: true }));
  return { result: await pending, messages, consumed: () => consumed };
}

test('confirm restoreTextFocus refuses the hand-over when the restored field is a different control', async () => {
  const h = host();
  const run = await confirmRestoredTextFocus(h, restoredEditHit(8));
  assert.equal(run.result, false);
  assert.equal(h.context.confirmationFailureReason, 'focus_restore_failed');
  assert.match(run.messages.join('\n'), /确认后的原输入框无法安全恢复/);
  assert.equal(h.context.approvedFocusProof, null);
  assert.equal(h.context.confirmedTextFocus, false);
  // 证明拦点在「恢复的那个控件不是批准的那个」：回执一次都没被消费，输入一次都没发出。
  assert.equal(run.consumed(), 0);
  assert.equal(h.calls.length, 0);
});

test('confirm restoreTextFocus stores the approved proof and marks the restored text focus', async () => {
  const h = host();
  const run = await confirmRestoredTextFocus(h, restoredEditHit(7));
  assert.equal(run.result, true);
  assert.deepEqual(h.context.approvedFocusProof, restoredEditProof());
  assert.equal(h.context.confirmedTextFocus, true);
  assert.equal(h.context.confirmationFailureReason, null);
  assert.equal(run.consumed(), 1);
  assert.ok(h.context.confirmedFocusExpiresAtMs > Date.now());
  assert.equal(h.calls.length, 0);
});

test('confirm refuses a receipt that can no longer be consumed even after the field focus was restored', async () => {
  const h = host();
  const run = await confirmRestoredTextFocus(h, restoredEditHit(7), { consume: () => false });
  assert.equal(run.result, false);
  // 焦点恢复本身是成功的（证明已入账），红的是回执不可再消费：重放拿不到第二次许可。
  assert.ok(h.context.approvedFocusProof);
  assert.equal(h.context.confirmedTextFocus, false);
  assert.equal(run.consumed(), 1);
  assert.equal(h.calls.length, 0);
});

// 非租约「继续」：真链路会自己把目标窗口置前，置前次数由 COMPUTER_RESUME_FOCUS_ATTEMPTS /
// COMPUTER_RESUME_FOCUS_INTERVAL_MS 收口，前台闸门不过就 150 毫秒一轮继续问。
async function resumeWithFocusLoop(h, { attempts, intervalMs, focusResult, gateOkAt }) {
  const focus = []; let gates = 0;
  h.sandbox.COMPUTER_RESUME_FOCUS_ATTEMPTS = attempts;
  h.sandbox.COMPUTER_RESUME_FOCUS_INTERVAL_MS = intervalMs;
  h.sandbox.runWindowsInputScript = async mode => { if (mode === 'focus') focus.push(mode); return mode === 'focus' ? focusResult : { ok: true }; };
  h.sandbox.inspectComputerTargetBinding = async (_binding, options) => {
    if (options?.requireForeground === false) return { ok: true };
    gates += 1;
    return gates < gateOkAt ? { ok: false, status: 'target_not_foreground', error: 'target_not_foreground' } : { ok: true };
  };
  assert.equal(h.sandbox.observeComputerInputSource(h.context, 0, { kind: 'mouse', flags: 0, extraInfo: 0 }), true);
  await h.context.pausePromise;
  const result = await bounded(h.sandbox.resumeComputerAssist());
  return { result, focus: focus.length, gates };
}

test('resume stops focusing at COMPUTER_RESUME_FOCUS_ATTEMPTS while the foreground gate keeps polling', async () => {
  const h = host();
  const run = await resumeWithFocusLoop(h, { attempts: 2, intervalMs: 0, gateOkAt: 5,
    focusResult: { ok: false, status: 'target_not_foreground', error: 'target_not_foreground' } });
  assert.equal(run.result.ok, true);
  assert.equal(run.focus, 2);
  assert.equal(run.gates, 5); // 置前停了，前台闸门仍在每一轮重问
  assert.equal(h.context.session.get().status, 'active');
});

test('resume stops focusing after a terminal refusal instead of spending the remaining attempts', async () => {
  const h = host();
  const run = await resumeWithFocusLoop(h, { attempts: 5, intervalMs: 0, gateOkAt: 4,
    focusResult: { ok: false, status: 'target_focus_denied', error: 'target_focus_denied' } });
  assert.equal(run.result.ok, true);
  assert.equal(run.focus, 1);
  assert.equal(run.gates, 4);
});

test('resume spaces focus retries by COMPUTER_RESUME_FOCUS_INTERVAL_MS', async () => {
  const h = host();
  const run = await resumeWithFocusLoop(h, { attempts: 5, intervalMs: 60000, gateOkAt: 4,
    focusResult: { ok: false, status: 'target_not_foreground', error: 'target_not_foreground' } });
  assert.equal(run.result.ok, true);
  assert.equal(run.focus, 1); // 间隔没到就不再置前，即使次数额度还剩
  assert.equal(run.gates, 4);
});
