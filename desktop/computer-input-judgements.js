'use strict';

// 电脑输入判据与收尾族六个函数整段从 main.js 原样搬出（批次 4 第十八刀）：
// 确认弹窗观察范围（main.js 2451-2479，29 行）、按控制引用解析瞄准点（2666-2698，33 行）、
// 提交证据采集（2886-2918，33 行）、安全停会话（2944-2961，18 行）、零输入步是否已消耗（3001-3004，4 行）、
// 收尾结算（3171-3201，31 行）。六段在 main.js 里互不相邻，函数体一字未动，只有自由标识符改成注入的 deps。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值：computerTaskPreview / computerOverlay / activeComputerAssist
// 都是主进程的运行时槽，取值那一刻就会把「现在这一轮是谁」拍死。
// 24 个自由标识符里只有 computerNativeDialogDepth 在段内既读又写（弹窗计数自增 / 回落），所以它
// getter + setter 成对；其余 23 个只读，只有 getter；只写 0 个。
// 六个函数之间没有任何互调（互相引用 0 处），所以这里没有「段内互调直呼本名」的情形。
// 留在 main.js 的邻居照旧经 deps 读：readComputerWindowLease / frameKey / dialog / mainWindow /
// releaseComputerWindowLease / releaseComputerSessionResources / computerStepInputIssued /
// logComputerDiagnostic / log / STEP_REFUND_LIMIT 常量等。
// Math / Date / Promise / setTimeout / Object / Number / Array / String 不注入，按运行时全局直接用。

function createComputerInputJudgements(deps) {
async function confirmComputerPopupScope(context, snapshot, current, inputStartedAtMs, creationSequence, wait = operation => operation()) {
  // This is screenshot-scope approval, never an action/submit approval.
  deps.computerTaskPreview.clear(); deps.computerOverlay.phase('confirming');
  try {
    if (!current()) return false;
    const options = { type: 'warning', title: '允许观察同应用的新弹窗？',
      message: '已核验本次动作之后创建的普通弹窗。',
      detail: `原应用：${context.windowLease.root.title}\n弹窗：${snapshot.target.title}\n仅回传此弹窗的新截图；不截取窗口之间的桌面。\n保存、提交、发送等操作仍须另行确认。确认后请切回此弹窗；取消将停止任务。`,
      buttons: ['停止任务', '允许本任务观察此弹窗'], defaultId: 0, cancelId: 0, noLink: true };
    const answer = await wait(async signal => {
      deps.computerNativeDialogDepth++;
      try { return deps.mainWindow && !deps.mainWindow.isDestroyed()
        ? await deps.dialog.showMessageBox(deps.mainWindow, { ...options, signal }) : await deps.dialog.showMessageBox({ ...options, signal }); }
      finally { deps.computerNativeDialogDepth = Math.max(0, deps.computerNativeDialogDepth - 1); }
    });
    if (answer.response !== 1 || !current()) return false;
    const until = Math.min(Date.now() + 10000, context.session.get().expiresAtMs);
    while (current() && Date.now() < until) {
      const fresh = await wait(() => deps.readComputerWindowLease({ ...context.binding, handle: snapshot.target.handle }));
      if (fresh.ok && fresh.target.foreground) {
        const check = context.windowLease.evaluate(fresh, context.binding.v2Identity, { inputStartedAtMs });
        return deps.frameKey(fresh) === deps.frameKey(snapshot) && check.ok && check.creationSequence === creationSequence;
      }
      if (!fresh.ok) return false;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return false;
  } catch { return false; }
}

// Resolve a control ref against the same one-shot snapshot computer_invoke_element uses. Every
// refusal names its cause and reaches no input path, so the caller can hand the step back instead
// of ending the run. The element's own name and control type stay the only policy evidence, so a
// ref can never look harmless by landing the point on some container instead.
function refAimedComputerTarget(context, args) {
  if (!args || !Object.hasOwn(args, 'ref')) return null;
  if (Object.hasOwn(args, 'x') || Object.hasOwn(args, 'y') || Object.hasOwn(args, 'target_text')) {
    return { code: 'element_ref_conflict' };
  }
  const elementRef = Number.isInteger(args.ref) && args.ref >= 1 && args.ref <= 250 ? args.ref : 0;
  const token = context.uiaSnapshotToken;
  const snapshot = elementRef && typeof token === 'string' && token ? deps.desktopToolSnapshots.peek(token) : null;
  const element = elementRef && snapshot ? snapshot.elements?.get(elementRef) : null;
  if (!element || snapshot.sourceId !== context.binding?.sourceId) {
    return { code: 'element_ref_missing', ref: elementRef };
  }
  // 两种拒绝必须分开：控件被禁用是「现在不可写」，几何算不出点是「主机量不到它的位置」，
  // 模型对这两件事的正确反应不同（换控件 / 重新取画面），合成一个码时只剩重试这条路。
  if (element.enabled !== true) {
    return { code: 'element_ref_disabled', ref: elementRef, detail: 'disabled', rect: element.rect };
  }
  const clientRect = context.binding?.clientRect;
  const imageRect = context.mapping?.screenRect;
  const failure = deps.computerElementPointFailure(element, clientRect, imageRect);
  const point = failure === null ? deps.computerElementNormalizedPoint(element, clientRect, imageRect) : null;
  if (!point) {
    return { code: 'element_ref_geom_unavailable', ref: elementRef, rect: element.rect,
      detail: failure || 'point_out_of_range' };
  }
  return { ref: elementRef, point,
    metadata: { controlType: element.controlType, label: element.name, isPassword: element.isPassword === true,
      // Control identity of the snapshot element, so the hit test below can prove the point
      // still belongs to this control. Evidence only: nothing here grants an input.
      runtimeId: Array.isArray(element.runtimeId) ? element.runtimeId : null,
      processId: Number.isInteger(element.processId) ? element.processId
        : (Number.isInteger(context.binding?.processId) ? context.binding.processId : null) } };
}

// Submit evidence for one commit-class step. The read-back scope is the already
// verified application grant; when no authorized binding exists the adapter carries
// no read-back source and every class stays explicitly unreadable. Nothing is ever
// guessed from the window title or a control label.
// Reads with no reader configured return synchronously, so the confirmation timing of
// a step that cannot be read back is unchanged.
function collectComputerSubmitEvidence(context, commit, target) {
  // Everything is built inside the guard: this must degrade to "no evidence", never
  // throw. An escaping error here would surface as a misleading 'failed' step and stop
  // a task that had nothing wrong with it.
  try {
    const app = typeof context.currentAppRef === 'string' ? context.applicationScopes?.get(context.currentAppRef) : null;
    const binding = context.binding;
    const identity = binding?.v2Identity;
    // Only a window whose application instance was already verified and authorized is
    // ever read back; without one the reader is handed no scope at all.
    const authorized = binding && identity && typeof identity.processStarted === 'string'
      && Number.isInteger(binding.processId) && Number.isInteger(identity.processId)
      && binding.processId === identity.processId && typeof binding.handle === 'string'
      && Array.isArray(binding.runtimeId) && typeof binding.title === 'string';
    // The deadline is whichever ends first, read defensively: a task request that is
    // absent or carries no real deadline means there is no bounded scope to read under,
    // so the reader is handed nothing and the class stays explicitly unreadable.
    const taskExpiry = deps.activeDesktopToolRequest?.expiresAtMs;
    const sessionExpiry = context.session?.get?.()?.expiresAtMs;
    const expiresAtMs = Number.isFinite(taskExpiry) && Number.isFinite(sessionExpiry)
      ? Math.min(sessionExpiry, taskExpiry - 500) : null;
    const scope = authorized && Number.isFinite(expiresAtMs) ? Object.freeze({ root: Object.freeze({ handle: binding.handle,
      processId: binding.processId, runtimeId: binding.runtimeId, title: binding.title }),
      identity: Object.freeze({ processId: identity.processId, processStarted: identity.processStarted }),
      expiresAtMs }) : null;
    const adapter = deps.selectSubmitAdapter({ imagePath: identity?.imagePath, rootClass: binding?.rootClass,
      processId: identity?.processId, processStarted: identity?.processStarted });
    return deps.collectSubmitEvidence({ commit, adapter, reads: deps.submitEvidenceReads, capability: deps.adapterCapability, readContext: scope,
      snapshot: { appName: app?.app?.name || '', windowTitle: binding?.title || '',
        controlLabel: typeof target?.label === 'string' ? target.label : '', isPassword: target?.isPassword === true },
      signal: context.toolAbortController?.signal || context.abortController?.signal });
  } catch { return Object.freeze({ commit, evidence: null, contradiction: null }); }
}

function stopComputerSessionForSafety(context, reason, message) {
  context.fieldScopes?.clear();
  deps.computerActionReviews.cancel(context.sessionId);
  context.inputSourceGate?.dispose(); context.inputMarker = 0;
  deps.releaseComputerWindowLease(context);
  const owned = deps.activeComputerAssist === context;
  if (owned) { deps.computerTaskPreview.clear(); deps.computerOverlay.dispose(); }
  context.session.cancel(reason);
  context.terminalStatus = reason === 'user_stopped' ? 'stopped'
    : reason.includes('uncertain') || ['post_action_observation_failed', 'cancelled_after_input'].includes(reason) ? 'uncertain' : 'blocked';
  deps.logComputerDiagnostic(context, 'task_stop', { reason, status: context.terminalStatus,
    inputInFlight: context.inputInFlight, uncertain: context.terminalStatus === 'uncertain', steps: context.session.get().steps });
  context.telemetry?.finish({ ok: false, uncertain: context.terminalStatus === 'uncertain' });
  context.uiaSnapshotToken = '';
  if (owned) { deps.desktopToolSnapshots.clear(); deps.desktopToolTargets.clear(); }
  context.lastSafetyMessage = String(message || '').slice(0, 400);
  deps.releaseComputerSessionResources(context);
}

function zeroInputStepConsumed(context, receipt, status, consumed) {
  if (receipt && receipt.stepConsumed === false && !deps.computerStepInputIssued(context, status)) return false;
  return consumed === true;
}

// A refused receipt used to be the only trigger for handing the step back, and it lived in the
// desktop-tool pump. Every branch that forgot the flag still burned a step AND left the one-use
// screenshot token cleared, so the model's retry on the same picture came back
// 'stale_observation' - a status the engine cannot recover from - and the whole run ended as a
// protocol error. Settle once, for every branch: a receipt that is not ok and issued no input
// hands back exactly the action this request consumed, and says so in its own stepConsumed.
// Nothing that reached the input path can be refunded: those statuses also stop the session, and
// a stopped session refuses every refund.
function settleComputerToolStep(context, result) {
  const consumedToken = context?.consumedActionToken || '';
  if (context) context.consumedActionToken = '';
  if (!result || typeof result !== 'object') return result;
  // The rollback budget is per failure streak, not per task: a step that actually landed proves the
  // model re-inspected and aimed at the right thing again, so the two hand-backs are available once
  // more. Only an input that really went out counts - a read-only ok:true (screenshot, inspect) must
  // not launder a failure streak into a fresh budget.
  if (context && result.ok === true && result.status === 'input_sent') { context.stepRollbacks = 0; context.stepRefunds = 0; }
  if (result.ok === true || result.stepConsumed === true || !consumedToken) return result;
  if (deps.computerStepInputIssued(context, result.status)) return result;
  if ((context.stepRefunds || 0) >= deps.STEP_REFUND_LIMIT) {
    deps.log('Computer step refund exhausted', `status=${String(result.status || 'unknown').slice(0, 40)}; refunds=${context.stepRefunds}; max=${deps.STEP_REFUND_LIMIT}`);
    return result;
  }
  try {
    const refund = context.session?.refundAction?.(consumedToken);
    if (!refund || refund.ok !== true) {
      deps.log('Computer step refund refused', `status=${String(result.status || 'unknown').slice(0, 40)}; reason=${String(refund?.status || 'unknown')}`);
      return result;
    }
    result.stepConsumed = false;
    context.stepConsumed = false;
    context.stepRefunds = (context.stepRefunds || 0) + 1;
    deps.log('Computer action step refunded', `status=${String(result.status || 'unknown').slice(0, 40)}; steps=${refund.steps}; token=restored`);
  } catch (error) {
    // A refund is bookkeeping, never a reason to lose the receipt: say it failed and go on.
    deps.log('Computer step refund failed', String(error?.message || error).slice(0, 120));
  }
  return result;
}

  return {
    confirmComputerPopupScope,
    refAimedComputerTarget,
    collectComputerSubmitEvidence,
    stopComputerSessionForSafety,
    zeroInputStepConsumed,
    settleComputerToolStep,
  };
}

module.exports = { createComputerInputJudgements };
