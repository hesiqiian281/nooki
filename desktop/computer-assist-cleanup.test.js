'use strict';

// Regression cover for the five robustness defects that used to judge a whole run dead (or leak its
// resources) when nothing had been sent to the machine. Every case here asserts the same rule from a
// different angle: no input was issued, so nothing may be terminal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const { createComputerAssistSession } = require('./computer-assist-session');
const { createComputerClarifications, normalizeClarification, isTaskStopChoice } = require('./computer-clarification');
const { actionReviewKey } = require('./computer-action-review');
const { classifyCommit, collectSubmitEvidence, submitEvidenceBinding, submitEvidenceSummary } = require('./computer-submit-evidence');
const { selectSubmitAdapter, adapterCapability } = require('./computer-submit-adapters');
const { buildGeometryDiagnostics, describeGeometryDiagnostics } = require('./computer-geometry-diagnostics');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const { validInputMarker, createComputerInputSourceGate } = require('./computer-input-source');
const { ACTION_LABELS, createComputerAssistProgress, computerProgressSession, waitForComputerState } = require('./computer-assist-progress');
const { computerTargetRiskReason, classifyComputerTarget, isUnlabelledEditTarget, requiresComputerActionConfirmation } = require('./computer-assist-policy');
const { isWindowControlPoint, pointerIssuedDiagnostic, observationFailureDiagnostic } = require('./computer-pointer-safety');
const { formatComputerDiagnostic } = require('./computer-diagnostics');
const fieldScopes = require('./computer-field-scopes');
const computerAudit = require('./computer-audit');
const { sliceBetween, sliceFrom } = require('../scripts/test-slice.cjs');
const { createComputerToolRequest } = require('./computer-tool-request');
const { createComputerToolRouter } = require('./computer-tool-router');
const { createComputerTargetBinding: createComputerTargetBindingModule } = require('./computer-target-binding');
const { createComputerAssistControl } = require('./computer-assist-control');
const { createComputerLeaseRebuild } = require('./computer-lease-rebuild');
const { createComputerInputJudgements } = require('./computer-input-judgements');
const { createComputerSessionResources } = require('./computer-session-resources');
const { createComputerAssistObserve } = require('./computer-assist-observe');
const { createComputerInputSupport } = require('./computer-input-support');

const mainPath = path.join(__dirname, 'main.js');
const source = fs.readFileSync(mainPath, 'utf8');
const toolRequestSource = fs.readFileSync(path.join(__dirname, 'computer-tool-request.js'), 'utf8');
const routerSource = fs.readFileSync(path.join(__dirname, 'computer-tool-router.js'), 'utf8');
const judgementSource = fs.readFileSync(path.join(__dirname, 'computer-input-judgements.js'), 'utf8');
// 输入是否已发出的判据搬进 desktop/computer-assist-observe.js：判定原文与它的调用点都从新家读。
const observeSource = fs.readFileSync(path.join(__dirname, 'computer-assist-observe.js'), 'utf8');
const functions = sliceBetween(source, 'function publishComputerTaskPreview', 'function registerIpc');

function host() {
  const sessionId = 'a'.repeat(48);
  const request = { runId: sessionId, requestId: 'c'.repeat(48), generation: 0, toolName: 'computer_click' };
  const context = {
    sessionId,
    session: createComputerAssistSession({ sessionId, targetWindowId: 'window:1:0', maxSteps: 8,
      maxDurationSeconds: 60, observationToken: 'b'.repeat(48) }),
    binding: { sourceId: 'window:1:0', title: '无害标靶', processId: 1, clientRect: {} },
    mapping: {}, observation: { dataUrl: 'data:image/jpeg;base64,initial' }, observationToken: 'b'.repeat(48),
    activeGeneration: 0, cancelled: false, inputInFlight: false, pausePromise: null, pauseAcknowledged: false,
    inputMarker: 123456, abortController: new AbortController(),
  };
  // Native input only ever lands here, so 'no key was pressed' is exactly 'calls is empty'.
  const calls = [];
  const logs = [];
  const sandbox = {
    ...require('./computer-format'),
    ...require('./computer-window-rules'), ...require('./computer-observation-tools'),
    ...fieldScopes,
    ...computerAudit,
    showComputerNativeConfirmation: async () => ({ response: 0 }),
    preferences: {},
    computerOwnedDraftHost: { isBusy: () => false, cancel: () => false },
    computerClarifications: createComputerClarifications(), normalizeClarification, isTaskStopChoice,
    computerActionReviews: { preview: async () => ({}), isCurrent: () => true, consume: () => true, cancel() {} },
    actionReviewKey,
    classifyCommit, collectSubmitEvidence, submitEvidenceBinding, submitEvidenceSummary,
    selectSubmitAdapter, adapterCapability, submitEvidenceReads: Object.freeze({}), pendingSubmitEvidence: null,
    buildGeometryDiagnostics, describeGeometryDiagnostics,
    computerTaskTelemetry: createComputerTaskTelemetry(),
    activeComputerAssist: context, activeComputerWebTask: null,
    activeDesktopToolRequest: { ...request, expiresAtMs: Date.now() + 60000 },
    mainWindow: null, tray: null, computerNativeDialogDepth: 0, quitting: false, systemScreenLocked: false,
    FIRST_FRAME_WAIT_MS: 20000, LEASE_AUTO_RELOCK_WAIT_MS: 15000,
    computerAssistProgress: createComputerAssistProgress(), crypto, ACTION_LABELS, computerProgressSession, waitForComputerState,
    validInputMarker, createComputerInputSourceGate,
    computerTaskPreview: { issue() {}, clear() {} },
    computerOverlay: { async start() { return true; }, async prepare() { return true; },
      async issued(kind, mapped) { this.action(kind, mapped, 'issued'); }, windows: () => [{}], phase() {}, action() {}, dispose() {} },
    desktopToolSnapshots: { clear() {} }, desktopToolTargets: { clear() {} },
    clearActiveComputerTargetCapture() {}, clearComputerSelectableWindows() {}, cancelActiveDesktopToolRequest() {},
    log: (...parts) => { logs.push(parts.filter((part) => typeof part === 'string').join(' ')); },
    inspectComputerTargetBinding: async () => ({ ok: true }),
    runWindowsAppHost: async () => ({ ok: false, status: 'denied' }),
    captureComputerWindowObservation: async () => ({ ok: true, binding: context.binding, mapping: {},
      observation: { dataUrl: 'data:image/jpeg;base64:new' } }),
    computerNativeTarget: () => ({}),
    mapComputerInputAction: () => ({ point: { screenX: 10, screenY: 10 } }),
    classifyComputerTarget, requiresComputerActionConfirmation, computerTargetRiskReason, isUnlabelledEditTarget,
    isWindowControlPoint, pointerIssuedDiagnostic, observationFailureDiagnostic, formatComputerDiagnostic,
    runWindowsInputScript: async (mode) => { if (mode === 'execute') calls.push(mode); return { ok: true }; },
    requestApi: async () => ({ ok: true }), backendReady: true, appToken: 'test',
    setTimeout, clearTimeout, Buffer, AbortController, createComputerAssistSession, createComputerResourceLifecycle,
    computerStartupFocusInProgress: false,
  };
  vm.createContext(sandbox); vm.runInContext(functions, sandbox);
  // 切进 vm 的 const/let 只活在全局词法环境里，不会成为 sandbox 的属性；电脑工具请求搬出切片后
  // 是经 deps 读这些常量的，所以必须显式取出来写进沙箱，否则读到的是 undefined。
  const lexicalConstants = ['FRESH_INSPECTION_REFUSAL_LIMIT', 'NAMED_REPROVE_LIMIT', 'NAMED_SCROLL_PLAN',
    'NAMED_SEARCH_SETTLE_MS', 'VALUE_WRITE_CONSENT_MS', 'ZERO_INPUT_REFUSALS',
    // 电脑工具路由搬出切片后要经 deps 读这两个切片内 const，否则回滚集合与续跑等待都是 undefined。
    'ZERO_INPUT_ROLLBACK_TOOLS', 'RESUME_PENDING_WAIT_MS',
    // 步骤结算搬进 desktop/computer-input-judgements.js 后也经 deps 读这个切片内 const（退回上限 6），
    // 不装进沙箱就是 undefined，D6 会把上限当成无上限、多退一次。
    'STEP_REFUND_LIMIT',
    // 输入是否已发出的判据搬进 desktop/computer-assist-observe.js 后也经 deps 读这个切片内 Set，
    // 不装进沙箱就是 undefined，deps.STEP_ROLLBACK_ISSUED_STATUSES.has 直接抛 TypeError。
    'STEP_ROLLBACK_ISSUED_STATUSES'];
  for (const name of lexicalConstants) sandbox[name] = vm.runInContext(name, sandbox);
  sandbox.executeComputerToolRequest = createComputerToolRequest(sandbox).executeComputerToolRequest;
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
  return { sandbox, context, request, calls, logs };
}

async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('fixture did not settle in 3 seconds')), 3000);
    })]);
  } finally { clearTimeout(timer); }
}

test('D1 an interrupted confirmation returns a zero-input refusal and never ends the run', () => {
  const h = host();
  const receipt = h.sandbox.confirmationInterruptedReceipt(h.context, 'computer_click');
  assert.equal(receipt.ok, false);
  assert.equal(receipt.status, 'cancelled');
  assert.equal(receipt.stepConsumed, false);
  assert.match(receipt.error, /没有发出任何输入/);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.session.get().status, 'active');
  assert.equal(h.calls.length, 0);
  assert.ok(h.logs.some((line) => line.includes('Computer confirmation interrupted') && line.includes('input=not_issued')));
  // The receipt is only reachable if nothing still throws: a throw after the dialog's finally block
  // leaves computerNativeDialogDepth at 0 and lands in the handler's tool_failed arm.
  assert.equal(/throw Error\('confirmation_interrupted'\)/.test(source), false);
  // 三处调用随电脑工具请求函数搬进 desktop/computer-tool-request.js、一处随路由函数搬进
  // desktop/computer-tool-router.js（两者都带 deps. 前缀），main.js 里一处不剩；
  // 合计仍是四处，少一处就等于某条收尾路径悄悄消失了。
  const sites = (source + '\n' + toolRequestSource + '\n' + routerSource)
    .match(/return (?:deps\.)?confirmationInterruptedReceipt\(context, request\.toolName\);/g) || [];
  assert.equal(sites.length, 4);
});

test('D2 the question catch keeps the helper status and message in the receipt and the log', async () => {
  const cases = [
    { thrown: Error('observation_changed'), expectStatus: 'observation_changed', expectMessage: null },
    { thrown: Object.assign(Error('恢复原输入框失败'), { status: 'focus_restore_failed' }),
      expectStatus: 'focus_restore_failed', expectMessage: '恢复原输入框失败' },
  ];
  for (const item of cases) {
    const h = host();
    h.request.toolName = 'computer_ask_user';
    h.sandbox.inspectComputerTargetBinding = async () => { throw item.thrown; };
    const pending = bounded(h.sandbox.askComputerTaskQuestion(h.context,
      { question: '要处理哪部分？', choices: ['标题', '正文'] }, h.request, h.context.observationToken));
    await new Promise((resolve) => setImmediate(resolve));
    const question = h.sandbox.computerClarifications.state();
    assert.ok(question, 'the question is published before the probe runs');
    h.sandbox.computerClarifications.answer({ sessionId: question.sessionId, questionRef: question.ref,
      choiceRef: question.choices[0].ref });
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'cancelled');
    assert.match(result.error, new RegExp(item.expectStatus));
    if (item.expectMessage) assert.match(result.error, new RegExp(item.expectMessage));
    assert.ok(h.logs.some((line) => line.includes('Computer question failed') && line.includes(item.expectStatus)),
      'the cause reaches the log instead of being swallowed');
    assert.equal(h.calls.length, 0, 'no native input on this path');
  }
});

test('D3 a thrown native probe rolls the step back instead of failing the run', async () => {
  const h = host();
  h.sandbox.inspectComputerTargetBinding = async () => { throw Error('spawn EINVAL'); };
  const first = await h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  assert.equal(first.ok, false);
  assert.equal(first.status, 'retry_after_rollback');
  assert.equal(first.stepConsumed, false);
  assert.match(first.error, /这次没有发出任何输入/);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.cancelled, false);
  assert.equal(h.calls.length, 0);
  assert.ok(h.logs.some((line) => line.includes('Computer native call failed') && line.includes('spawn EINVAL')));
  // The rollback demands a fresh inspection before the step may be retried; clearing the flag is what
  // a successful computer_inspect_ui does.
  h.context.requiresFreshInputInspection = false;
  const second = await h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  assert.equal(second.status, 'retry_after_rollback');
  assert.equal(h.calls.length, 0);
  // A spent budget is still a stop: the fix hands the step back, it does not swallow every crash.
  h.context.requiresFreshInputInspection = false;
  const third = await h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request);
  assert.equal(third.ok, false);
  assert.ok(h.context.terminalStatus, 'the third consecutive crash stops the run');
  assert.equal(h.calls.length, 0);
});

test('D4 a safety stop releases the deadline timer, the controllers, the mapping and the last screenshot', () => {
  const h = host();
  const cleared = [];
  h.sandbox.clearTimeout = (timer) => cleared.push(timer);
  const deadline = { unref() {} };
  h.context.deadlineTimer = deadline;
  h.context.resumeAbortController = new AbortController();
  h.context.actionWait = () => {};
  h.context.observation = { dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(64) };
  h.sandbox.stopComputerSessionForSafety(h.context, 'tool_failed', '动作核验失败。');
  assert.deepEqual(cleared, [deadline]);
  assert.equal(h.context.deadlineTimer, null);
  assert.equal(h.context.abortController.signal.aborted, true);
  assert.equal(h.context.resumeAbortController.signal.aborted, true);
  assert.equal(h.context.observation, null);
  assert.equal(h.context.mapping, null);
  assert.equal(h.context.actionWait, null);
  assert.equal(h.context.terminalStatus, 'blocked');
});

test('D4 the release itself never throws, so a stop always finishes its bookkeeping', () => {
  const h = host();
  h.sandbox.clearTimeout = () => { throw Error('timer store gone'); };
  h.context.deadlineTimer = 1;
  h.context.abortController = { abort() { throw Error('already disposed'); } };
  h.context.observation = Object.freeze({ dataUrl: 'data:image/jpeg;base64,kept' });
  assert.doesNotThrow(() => h.sandbox.releaseComputerSessionResources(h.context));
  assert.equal(h.context.mapping, null);
  assert.equal(h.context.actionWait, null);
});

test('D5 a landed input restores the rollback budget, a read-only success does not', () => {
  const h = host();
  h.context.stepRollbacks = 2;
  h.context.consumedActionToken = 'token-a';
  h.sandbox.settleComputerToolStep(h.context, { ok: true, status: 'observed' });
  assert.equal(h.context.stepRollbacks, 2, 'a screenshot must not launder a failure streak');
  assert.equal(h.context.consumedActionToken, '');
  h.context.consumedActionToken = 'token-b';
  h.sandbox.settleComputerToolStep(h.context, { ok: true, status: 'input_sent' });
  assert.equal(h.context.stepRollbacks, 0);
  const handedBack = h.sandbox.rollbackComputerStep(h.context, 'target_changed', '目标窗口变了。');
  assert.equal(handedBack.status, 'retry_after_rollback');
  assert.equal(h.context.stepRollbacks, 1, 'the budget really is usable again');
});

// 退款是免费的：什么都没发出去，步骤该还。但「免费」不等于「无限」——没有上限时步数与
// 工具调用上限都不再成立，唯一的真实上界退化成 600 秒墙钟。
test('D6 a refused step is handed back at most six times, then the step stays spent', () => {
  const h = host();
  const token = h.context.observationToken;
  h.context.nativeInputOutcome = 'not_issued';
  const receipts = [];
  for (let round = 1; round <= 7; round += 1) {
    assert.equal(h.context.session.consumeAction(token).ok, true, 'round ' + round + ' can consume');
    h.context.observationToken = token;
    h.context.consumedActionToken = token;
    receipts.push(h.sandbox.settleComputerToolStep(h.context, { ok: false, status: 'target_role_mismatch' }));
  }
  for (const receipt of receipts.slice(0, 6)) assert.equal(receipt.stepConsumed, false);
  assert.equal(h.context.stepRefunds, 6);
  assert.notEqual(receipts[6].stepConsumed, false, 'the seventh refusal keeps the step spent');
  assert.equal(h.context.session.get().steps, 1, 'the capped run still advances its own budget');
  assert.ok(h.logs.some((line) => line.includes('Computer step refund exhausted')
    && line.includes('refunds=6') && line.includes('max=6')));
});

test('D7 a landed input clears the refund budget as well as the rollback budget', () => {
  const h = host();
  h.context.stepRollbacks = 2;
  h.context.stepRefunds = 6;
  h.context.consumedActionToken = 'token-a';
  h.sandbox.settleComputerToolStep(h.context, { ok: true, status: 'input_sent' });
  assert.equal(h.context.stepRefunds, 0);
  assert.equal(h.context.stepRollbacks, 0);
});

test('D8 a status that may have sent input is never refunded, even with budget left', () => {
  const h = host();
  const token = h.context.observationToken;
  assert.equal(h.context.session.consumeAction(token).ok, true);
  h.context.consumedActionToken = token;
  h.context.nativeInputOutcome = 'not_issued';
  const receipt = h.sandbox.settleComputerToolStep(h.context, { ok: false, status: 'input_uncertain' });
  assert.notEqual(receipt.stepConsumed, false);
  assert.equal(h.context.stepRefunds || 0, 0);
  assert.equal(h.context.session.get().steps, 1);
});

test('D9 only the settle path hands a step back, and only with the token that step consumed', () => {
  // A refund without a token returns whatever token is still pending, and that one belongs to a step
  // some earlier request really spent. The desktop tool pump used to do exactly that.
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  // The pump now lives in its own module, so the tokenless-refund sweep has to read both files:
  // a refund without a token in the new home would otherwise slip past this test.
  const pumpSource = fs.readFileSync(require.resolve('./desktop-tool-pump'), 'utf8');
  const tokenless = (source + pumpSource + judgementSource).match(/refundAction\?\.\(\s*\)/g) || [];
  assert.deepEqual(tokenless, [], 'no refund call may leave the token out');
  const settle = sliceFrom(judgementSource, 'function settleComputerToolStep(');
  assert.match(settle.slice(0, 1600), /refundAction\?\.\(consumedToken\)/);
  const pump = sliceFrom(pumpSource, 'async function runDesktopToolPump()');
  assert.match(pump.slice(0, 12000), /session\?\.commitAction\?\.\(\)/);
  assert.doesNotMatch(pump.slice(0, 12000), /refundAction/);
});

test('E1 one predicate decides whether a step may be handed back, and it never clears issued input', () => {
  const h = host();
  const { computerStepInputIssued, zeroInputStepConsumed } = h.sandbox;
  assert.equal(typeof computerStepInputIssued, 'function');
  assert.equal(typeof zeroInputStepConsumed, 'function');
  // Nothing on the native path: an interrupted confirmation keeps the accounting it already made.
  h.context.nativeInputOutcome = 'not_issued';
  assert.equal(computerStepInputIssued(h.context, 'cancelled'), false);
  assert.equal(zeroInputStepConsumed(h.context, { stepConsumed: false }, 'cancelled', true), false);
  // A receipt that never cleared the step is left exactly as the caller accounted it.
  assert.equal(zeroInputStepConsumed(h.context, { ok: false, status: 'cancelled' }, 'paused', true), true);
  // Every issued status keeps the step charged, whatever a receipt claims.
  for (const status of ['input_sent', 'uncertain', 'input_uncertain', 'cancelled_after_input', 'post_action_observation_failed']) {
    assert.equal(computerStepInputIssued(h.context, status), true, status);
    assert.equal(zeroInputStepConsumed(h.context, { stepConsumed: false }, status, true), true, status);
  }
  // The native outcome stamped by the input path outranks a reassuring receipt status too.
  for (const outcome of ['pending', 'issued', 'uncertain']) {
    h.context.nativeInputOutcome = outcome;
    assert.equal(computerStepInputIssued(h.context, 'paused'), true, outcome);
    assert.equal(zeroInputStepConsumed(h.context, { stepConsumed: false }, 'paused', true), true, outcome);
  }
  // A context from before the field existed counts as issued: over-charging is the safe direction.
  delete h.context.nativeInputOutcome;
  assert.equal(computerStepInputIssued(h.context, 'paused'), true);
  assert.equal(zeroInputStepConsumed(h.context, { stepConsumed: false }, 'paused', true), true);
  // The settle gate and the pause arm ask the same function instead of restating the rule.
  assert.match(judgementSource, /if \(deps\.computerStepInputIssued\(context, result\.status\)\) return result;/);
  // 这条判定随暂停收尾路径搬进 desktop/computer-tool-router.js:90（模块里带 deps. 前缀）。
  assert.match(routerSource, /stepConsumed: (?:deps\.)?zeroInputStepConsumed\(context, outcome, 'paused', context\.stepConsumed\)/);
  assert.match(observeSource, /return context\?\.nativeInputOutcome !== 'not_issued';/);
  assert.equal(((observeSource + judgementSource + routerSource).match(/computerStepInputIssued\(context, /g) || []).length >= 3, true);
});

test('E2 a resume that never acknowledges ends in a bounded receipt instead of spinning forever', async () => {
  const h = host();
  // 等待预算搬进桌面工具路由后是经 deps 读的（main.js 里仍是 15000），这里把它压到 40ms：
  // 真实时钟在一次 50ms 轮询之后就跨过预算。伪造 Date/setTimeout 无从下手——两者都是模块自己的全局，
  // 沙箱上的替身跨不过模块边界；压预算走的仍是超预算收尾那一条路，断言一条没松。
  assert.match(source, /const RESUME_PENDING_WAIT_MS = 15000;/);
  h.sandbox.RESUME_PENDING_WAIT_MS = 40;
  let consumed = 0;
  h.context.session = {
    get: () => ({ status: 'resume_pending', generation: 0, steps: 0, expiresAtMs: Date.now() + 60000 }),
    consumeAction: () => { consumed++; return { ok: true, steps: 1 }; },
  };
  const receipt = await bounded(h.sandbox.handleComputerToolRequest({ x: 5, y: 5 }, h.request));
  assert.equal(receipt.ok, false);
  assert.equal(receipt.status, 'paused');
  assert.equal(receipt.stepConsumed, false);
  assert.match(receipt.error, /超过 15 秒/);
  assert.match(receipt.error, /没有发出任何输入/);
  assert.equal(consumed, 0, 'a wait that never settled spends no step');
  assert.equal(h.context.session.get().status, 'resume_pending');
  assert.equal(h.context.cancelled, false);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.calls.length, 0);
  assert.ok(h.logs.some((line) => line.includes('Computer resume wait timed out') && line.includes('ms=40')));
});

test('E3 a deadline cancel with nothing in flight records the expired terminal state', async () => {
  const h = host();
  const receipt = await bounded(h.sandbox.cancelComputerAssist('time_limit'));
  assert.equal(receipt.ok, true);
  assert.equal(receipt.cancelled, true);
  assert.equal(h.context.terminalStatus, 'expired', 'a spent deadline is a terminal state, not a silent fall-through');
  assert.equal(h.context.session.get().status, 'cancelled');
  assert.equal(h.context.cancelled, true);
  assert.equal(h.calls.length, 0);
  assert.equal(h.sandbox.activeComputerAssist, null);
  // Issued-but-unverified input keeps the stricter verdict, and a settled verdict is never overwritten.
  const issued = host(); issued.context.activationUnverified = true;
  await bounded(issued.sandbox.cancelComputerAssist('time_limit'));
  assert.equal(issued.context.terminalStatus, 'uncertain');
  const settled = host(); settled.context.terminalStatus = 'blocked';
  await bounded(settled.sandbox.cancelComputerAssist('user_stopped'));
  assert.equal(settled.context.terminalStatus, 'blocked');
  // The user-stop path it mirrors still lands on 'stopped'.
  const stopped = host();
  await bounded(stopped.sandbox.cancelComputerAssist('user_stopped'));
  assert.equal(stopped.context.terminalStatus, 'stopped');
});
// 剪贴板热键在两应用任务里被拒时什么都没发出去：它该是一次可退款的拒绝，不是停机。
// 停机是唯一一处把零输入拒绝升级成终止的地方，一次参数错误就能杀掉整段会话。
test('D10 a two-app clipboard refusal hands the step back instead of ending the run', () => {
  const h = host();
  const token = h.context.observationToken;
  assert.equal(h.context.session.consumeAction(token).ok, true);
  h.context.observationToken = token;
  h.context.consumedActionToken = token;
  h.context.nativeInputOutcome = 'not_issued';
  const receipt = h.sandbox.settleComputerToolStep(h.context, { ok: false, status: 'clipboard_scope_required', stepConsumed: false });
  assert.equal(receipt.stepConsumed, false);
  assert.equal(h.context.stepRefunds, 1);
  assert.equal(h.context.terminalStatus, undefined);
  assert.equal(h.context.session.get().steps, 0, 'the step really came back');
});
