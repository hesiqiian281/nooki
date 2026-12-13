'use strict';

// 电脑工具路由整段从 main.js 原样搬出（批次 4 第八刀）：从 handleComputerToolRequest 到
// performComputerNativeInput 的 11 个函数（工具请求总入口、应用目标风险与确认短语、焦点失败原因、
// 任务提问、观察工具依赖视图、元素文本工具、原生输入）一字未动，只有自由标识符改成注入的 deps。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值，否则会把主进程状态提前读一遍。
// 这 54 个名字在函数体里只读（0 处标识符赋值、0 处成员赋值），所以只需要 getter，没有 setter。
// 模块内部的互相调用（computerTargetConfirmationPhrase → computerTargetRiskPhrase、
// askComputerTaskQuestion → computerFocusFailureReason、performComputerElementTextTool → 四个风险助手）
// 直接调本模块函数名，不走 deps：它们就是这里的闭包，走 deps 会绕回 main.js 的同名绑定。
// 本模块与 desktop/computer-tool-request.js 是一个环：这里的 handleComputerToolRequest 调
// deps.executeComputerToolRequest，对方又通过 deps.performComputerElementTextTool /
// deps.performComputerNativeInput 回到这里 —— 两边都是惰性 getter，创建期不会互取值。

function createComputerToolRouter(deps) {
async function handleComputerToolRequest(args, request) {
  // Audit before any guard runs, so refused proposals are recorded too.
  deps.log('Computer step audit', deps.formatComputerStepAudit({ toolName: request.toolName, requestId: request.requestId, args }));
  const context = deps.activeComputerAssist;
  if (!context || context.cancelled || request.runId !== context.sessionId) {
    return { ok: false, status: 'cancelled', error: '任务已停止。' };
  }
  if (context.toolInFlight || context.inputInFlight) return { ok: false, status: 'busy', stepConsumed: false };
  const resumeWaitUntil = Date.now() + deps.RESUME_PENDING_WAIT_MS;
  while (deps.activeComputerAssist === context && !context.cancelled
      && context.session.get().status === 'resume_pending'
      && request.generation === context.session.get().generation) {
    if (Date.now() >= resumeWaitUntil) {
      deps.log('Computer resume wait timed out', `ms=${deps.RESUME_PENDING_WAIT_MS}; requestId=${String(request.requestId || '').slice(0, 12)}`);
      return { ok: false, status: 'paused', stepConsumed: false,
        error: '等待任务恢复超过 15 秒，这一步没有执行，也没有发出任何输入。请先确认任务已恢复（或重新开始）再重新提交这一步。' };
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (deps.activeComputerAssist !== context || context.cancelled) return { ok: false, status: 'cancelled' };
  if (context.toolInFlight || context.inputInFlight) return { ok: false, status: 'busy', stepConsumed: false };
  if (!['active', 'limit_reached', 'paused', 'pause_requested', 'resume_pending'].includes(context.session.get().status)) {
    return { ok: false, status: context.session.get().status, error: '任务授权已结束。' };
  }
  if (['paused', 'pause_requested', 'resume_pending'].includes(context.session.get().status)
      || request.generation !== context.session.get().generation) {
    return { ok: false, status: 'paused', stepConsumed: false, error: '旧提案已作废，等待新截图。' };
  }
  context.activeGeneration = request.generation;
  if (!deps.computerRequestIsCurrent(context, request.requestId) || !Number.isFinite(deps.activeDesktopToolRequest.expiresAtMs)) {
    return { ok: false, status: 'cancelled', stepConsumed: false };
  }
  context.stepConsumed = false;
  context.consumedActionToken = '';
  context.inputInFlight = false;
  context.nativeInputOutcome = 'not_issued';
  context.toolInFlight = true;
  // Fence only read/confirmation waits, NEVER an already-issued native input.
  // A pause aborts pre-input waits; post-input verification may settle the
  // paired action, but can never authorize another input or replenish budget.
  const controller = new AbortController();
  const abort = () => controller.abort();
  context.abortController?.signal.addEventListener('abort', abort, { once: true });
  if (context.abortController?.signal.aborted) abort();
  context.toolAbortController = controller;
  const scope = deps.createComputerResourceLifecycle({ signal: controller.signal,
    expiresAtMs: Math.min(context.session.get().expiresAtMs, deps.activeDesktopToolRequest?.expiresAtMs - 500),
    current: () => deps.activeComputerAssist === context && !context.cancelled && !deps.systemScreenLocked && !deps.quitting
      && deps.activeDesktopToolRequest?.requestId === request.requestId
      && deps.activeDesktopToolRequest?.runId === context.sessionId
      && (context.inputInFlight ? ['active', 'limit_reached', 'paused', 'pause_requested', 'resume_pending'].includes(context.session.get().status)
        : deps.computerRequestIsCurrent(context, request.requestId)),
  });
  context.actionWait = scope.wait;
  const diagnosticStarted = Date.now();
  deps.logComputerDiagnostic(context, 'tool_start', { tool: request.toolName, requestId: request.requestId,
    generation: request.generation, steps: context.session.get().steps,
    textUnits: typeof args?.text === 'string' ? args.text.length : undefined,
    remainingMs: Math.max(0, context.session.get().expiresAtMs - Date.now()) });
  let outcome;
  try {
    outcome = await (context.telemetry ? context.telemetry.measure('toolMs',
      () => deps.executeComputerToolRequest(args, request)) : deps.executeComputerToolRequest(args, request));
    deps.logComputerDiagnostic(context, 'tool_result', { tool: request.toolName, requestId: request.requestId,
      generation: request.generation, durationMs: Date.now() - diagnosticStarted, ok: outcome?.ok, status: outcome?.status,
      reason: outcome?.error, uncertain: outcome?.uncertain, inputInFlight: context.inputInFlight,
      cancelled: context.cancelled, hasObservation: Boolean(outcome?.observation),
      elementCount: Array.isArray(outcome?.elements) ? outcome.elements.length : undefined });
    if (!context.inputInFlight && !context.cancelled
        && deps.activeComputerAssist === context && (context.session.get().generation !== request.generation)
        && !context.terminalStatus) {
      context.uiaSnapshotToken = '';
      deps.desktopToolSnapshots.clear();
      outcome = { ok: false, status: 'paused',
        stepConsumed: deps.zeroInputStepConsumed(context, outcome, 'paused', context.stepConsumed),
        error: '未发出输入；旧提案已作废。' };
    }
  } catch (error) {
    // C4-δ 教训的同款：统一兜底会把具体原因吞掉。先落日志再分流。
    deps.logComputerDiagnostic(context, 'tool_throw', { tool: request.toolName, requestId: request.requestId,
      generation: request.generation, durationMs: Date.now() - diagnosticStarted,
      reason: error?.message, status: error?.name, inputInFlight: context.inputInFlight, cancelled: context.cancelled });
    if (context.inputInFlight) {
      deps.stopComputerSessionForSafety(context, 'input_uncertain', '输入后无法核对结果。');
      outcome = { ok: false, status: 'uncertain', uncertain: true, error: '输入结果不确定，已停止且不会重试。' };
    } else if (deps.activeComputerAssist !== context || context.cancelled) {
      outcome = { ok: false, status: 'cancelled',
        stepConsumed: deps.zeroInputCaughtStep(context, 'cancelled', context.stepConsumed) };
    } else if (context.session.get().generation !== request.generation && !context.terminalStatus) {
      outcome = { ok: false, status: 'paused',
        stepConsumed: deps.zeroInputCaughtStep(context, 'paused', context.stepConsumed) };
    } else if (deps.computerNativeDialogDepth > 0 || context.questionWait) {
      // 中断发生在确认/提问进行中（典型：任务时长在等用户点确认时耗尽）——输入未发出，
      // 不是核验失败。温和返回 cancelled：引擎按自身剩余预算决定收尾，不误终止会话。
      // 与 confirmationInterruptedReceipt 同口径：确认没点完、一个字符都没发出去，这一步不该记在账上。
      outcome = { ok: false, status: 'cancelled',
        stepConsumed: deps.computerStepInputIssued(context, 'cancelled') ? context.stepConsumed : false,
        error: '确认未完成（任务时长用尽或被中断）；没有发出输入。' };
    } else {
      deps.stopComputerSessionForSafety(context, 'tool_failed', '动作核验失败。');
      outcome = { ok: false, status: 'failed', error: '动作核验失败，没有继续操作。' };
    }
  } finally {
    scope.dispose();
    context.abortController?.signal.removeEventListener('abort', abort);
    if (context.toolAbortController === controller) { context.toolAbortController = null; context.actionWait = null; }
    context.commitEvidenceCheck = null;
    context.toolInFlight = false;
    context.inputInFlight = false;
    context.verifyingInput = false;
    if (deps.activeComputerAssist === context && context.session.get().status === 'pause_requested' && !context.terminalStatus) {
      context.session.settlePause();
      deps.publishComputerAssistStatus('paused', '后续动作已暂停。');
    }
  }
  // One door out: whatever this request decided, a refusal that never reached the input path
  // hands its step, tool slot and screenshot token back here instead of in each branch.
  return deps.settleComputerToolStep(context, outcome);
}

function computerApplicationTargetRisk(context, metadata) {
  // Prevent GUI Copy/Paste controls from bypassing the hotkey restriction.
  if (context.applicationScopes && /\b(copy|cut|paste|clipboard)\b|复制|剪切|粘贴|剪贴板/i.test(metadata?.label || '')) return 'blocked';
  return deps.classifyComputerTarget(metadata);
}

// The clipboard guard above answers 'blocked' for a label the policy word lists know
// nothing about, so `computerTargetRiskReason` returned '' and every hard-stop site -
// which filtered on `reason === 'irreversible'` - let a two-app GUI copy/paste control
// through without a dialog (2026-10-13). Give that verdict its own reason so the sites
// can stop on any 'blocked' verdict and still explain which one fired.
function computerApplicationTargetRiskReason(context, metadata) {
  if (context.applicationScopes
      && /\b(copy|cut|paste|clipboard)\b|复制|剪切|粘贴|剪贴板/i.test(metadata?.label || '')) return 'clipboard';
  return deps.computerTargetRiskReason(metadata);
}

// The three hit-testing paths (pixel hit test, UIA element, hotkey focus) used to hard
// stop the whole session the moment a target matched the sensitive-label policy. Because
// the patterns are broad substrings, an ordinary chat title or settings tab could kill a
// task that had done nothing wrong - and the user was never told why. A target is now
// only terminal when it is genuinely irreversible (credentials, payment, privilege,
// system command, install/remove, or an unlabelled edit field). Everything else is a
// confirmation the user can accept for that one step.
//
// `formatReason` renders the tier for the message without ever repeating the label: the
// label itself may contain private text, and this message reaches the progress log.
function computerTargetStopMessage(reason, phase) {
  if (reason === 'clipboard') return `坐标命中跨应用剪贴板控件（${phase}）；任务已停止。`;
  const tier = reason === 'irreversible' ? '不可逆' : '敏感';
  return `坐标命中${tier}目标（${phase}）；任务已停止。`;
}

// Returns a human-facing phrase naming the policy tier that matched, without echoing the
// label. Used in the confirmation dialog detail so the user can judge the step.
function computerTargetRiskPhrase(reason) {
  if (reason === 'irreversible') return '密码、付款、提权、系统命令或安装卸载这类不可逆动作';
  if (reason === 'clipboard') return '跨应用剪贴板搬运数据（复制/剪切/粘贴）';
  if (reason === 'sensitive') return '账户、安全或隐私这类敏感目标';
  if (reason === 'commit') return '保存、提交、发送或删除这类会改变内容的动作';
  if (reason === 'window_control') return '关闭、退出、最小化或最大化窗口的动作';
  if (reason === 'window_corner') return '窗口右上角区域（可能关闭或隐藏应用，尚不能确认按钮用途）';
  return '策略标记的目标';
}

// Same as above but aware of WHY the tier matched: an empty edit field is only
// sensitive because its purpose cannot be confirmed (it may be a password box), and
// telling the user "account/security" for a plain search box would be misleading.
function computerTargetConfirmationPhrase(target, reason) {
  if (reason === 'sensitive' && deps.isUnlabelledEditTarget(target)) {
    return '用途无法确认的输入框（可能是密码框，也可能是普通文本框）';
  }
  return computerTargetRiskPhrase(reason);
}

function computerFocusFailureReason(result) {
  const reasons = new Set(['target_focus_denied', 'target_changed', 'target_closed', 'target_not_visible',
    'target_geometry_changed', 'target_dpi_changed', 'target_geometry_missing', 'locked', 'timeout',
    'helper_failed', 'helper_unavailable', 'invalid_result', 'rejected']);
  return reasons.has(result?.error) ? result.error : reasons.has(result?.status) ? result.status : 'focus_unknown';
}

async function askComputerTaskQuestion(context, args, request, seenToken) {
  const binding = context.binding, generation = context.activeGeneration;
  const wait = context.actionWait || (operation => operation());
  const current = () => !context.toolAbortController?.signal.aborted
    && deps.computerRequestIsCurrent(context, request.requestId) && context.binding === binding
    && context.session.get().generation === generation && !context.manualPause;
  // A question is not permission and must never interrupt an in-flight input.
  if (!current() || context.inputInFlight || deps.systemScreenLocked) {
    deps.stopComputerSessionForSafety(context, 'question_stopped', '当前输入尚未结束或任务已失效；没有打开问题或继续输入。');
    return { ok: false, status: 'cancelled', stepConsumed: true, error: '当前状态不能安全提问。' };
  }
  let captured, focusProof = null;
  const questionText = [args?.question, ...(Array.isArray(args?.choices) ? args.choices : [])].filter(Boolean).join(' ');
  const scanRequest = /扫码|二维码|扫一扫|扫码登录/.test(String(questionText));
  context.questionWait = true;
  context.observationToken = ''; context.uiaSnapshotToken = ''; deps.desktopToolSnapshots.clear();
  if (context.observation) context.observation.dataUrl = '';
  context.observation = null; context.mapping = null;
  deps.computerTaskPreview.clear();
  try {
    if (context.authorization && !(await wait(() => deps.computerV2Entry.verifyGrant(context.authorization)))) throw Error('scope_changed');
    // Only a known native logical field can be restored across the interruption.
    // No coordinates, caller risk tags, or unknown-purpose grants are reused.
    if (!scanRequest && context.task && !context.applicationScopes && !context.authorization?.documentScope) {
      const ready = await wait(() => deps.inspectComputerTargetBinding(binding, { requireForeground: true }));
      if (!current() || !ready?.ok || context.inputInFlight || deps.systemScreenLocked) throw Error('question_stopped');
      const focused = await wait(() => deps.runWindowsInputScript('focusTest', deps.computerNativeTarget(binding), {
        action: { expectedWindowRect: binding.windowRect, expectedClientRect: binding.clientRect, expectedDpi: binding.dpi },
        timeoutMs: 3000,
      }));
      if (!current() || focused?.uncertain || context.inputInFlight || deps.systemScreenLocked
          || ['target_changed', 'target_geometry_changed', 'target_dpi_changed', 'locked'].includes(focused?.error || focused?.status)) throw Error('question_stopped');
      const proof = focused?.ok && focused.processId === binding.processId ? deps.computerFocusRestoreTarget(focused) : null;
      if (proof?.logicalFieldContext) focusProof = proof;
    }
    // 扫码登录等"需要用户动手"的提问单独用一个醒目阶段，避免用户不知道要做什么。
    deps.publishComputerAssistStatus(scanRequest ? 'scan_required' : 'needs_answer',
      scanRequest ? '请用手机扫描屏幕上的二维码完成登录；登录完成后在下方选择“我已扫码登录完成”，任务会从这里继续。'
        : '代理需要你补充选择；等待计入原任务期限，没有发出输入。');
    const response = await wait(() => deps.computerClarifications.ask(args, { sessionId: context.sessionId,
      requestId: request.requestId, generation, observationToken: seenToken,
      signal: context.toolAbortController?.signal || context.abortController.signal, current, waitForUserAction: scanRequest,
      expiresAtMs: Math.min(context.session.get().expiresAtMs, deps.activeDesktopToolRequest.expiresAtMs - 500) }));
    if (!response?.ok || !current()) throw Error('question_stopped');
    if (deps.isTaskStopChoice(response.selected)) {
      deps.stopComputerSessionForSafety(context, 'user_stopped', '你选择了停止任务；没有恢复输入或继续操作。');
      return { ok: false, status: 'cancelled', reason: 'user_stopped', stepConsumed: true, error: '用户选择停止任务，没有继续操作。' };
    }
    deps.publishComputerAssistStatus('needs_answer', '选择已收到；正在自动切回已批准的目标窗口并重新核验。');
    const until = Math.min(Date.now() + 15000, context.session.get().expiresAtMs, deps.activeDesktopToolRequest.expiresAtMs - 500);
    if (!current()) throw Error('question_stopped');
    const beforeFocus = await wait(() => deps.inspectComputerTargetBinding(binding, { requireForeground: true }));
    if (!beforeFocus.ok && beforeFocus.status !== 'target_not_foreground') {
      deps.log('Computer question target recheck', computerFocusFailureReason(beforeFocus));
      throw Error('target_changed');
    }
    if (!beforeFocus.ok && current()) {
      const focused = await wait(() => deps.runWindowsInputScript('focus', deps.computerNativeTarget(binding), {
        action: { expectedWindowRect: binding.windowRect, expectedClientRect: binding.clientRect, expectedDpi: binding.dpi },
        timeoutMs: Math.max(1, Math.min(5000, until - Date.now())),
      }));
      if (!current()) throw Error('question_stopped');
      if (!focused.ok) {
        const reason = computerFocusFailureReason(focused);
        deps.log('Computer question foreground restore', reason);
        if (focused.uncertain || !['target_focus_denied', 'rejected'].includes(reason)) throw Error('target_changed');
        deps.publishComputerAssistStatus('needs_answer', 'Windows未允许自动置前；请点一下原目标窗口，核验后继续。等待不延长期限。');
      }
    }
    let foreground = false;
    while (current() && Date.now() < until) {
      const checked = await wait(() => deps.inspectComputerTargetBinding(binding, { requireForeground: true }));
      if (checked.ok) { foreground = true; break; }
      if (checked.status !== 'target_not_foreground') {
        deps.log('Computer question target recheck', computerFocusFailureReason(checked));
        throw Error('target_changed');
      }
      await wait(() => new Promise(resolve => setTimeout(resolve, 100)));
    }
    if (!foreground || !current()) throw Error('target_not_foreground');
    if (context.authorization && !(await wait(() => deps.computerV2Entry.verifyGrant(context.authorization)))) throw Error('scope_changed');
    if (focusProof) {
      if (context.inputInFlight || deps.systemScreenLocked || !current()) throw Error('question_stopped');
      const started = Date.now();
      const restored = await wait(() => deps.runWindowsInputScript('focus', deps.computerNativeTarget(binding), {
        action: { expectedWindowRect: binding.windowRect, expectedClientRect: binding.clientRect, expectedDpi: binding.dpi,
          expectedFocusTarget: focusProof, ...deps.nativeFieldContextRequired(focusProof), expiresAtMs: until,
          ...(context.windowLease ? { lease: context.windowLease.inputProof() } : {}) },
        timeoutMs: Math.max(1, Math.min(5000, until - Date.now())),
      }));
      const safe = current() && Date.now() < until && !context.inputInFlight && !deps.systemScreenLocked && restored?.ok
        && restored.focusRestored === true && Boolean(deps.logicalFocusProof(focusProof, restored.restoredFocusTarget));
      deps.logComputerDiagnostic(context, 'focus_restore', { ok: Boolean(safe),
        reason: safe ? 'focus_restored' : restored?.error || 'focus_restore_failed', durationMs: Date.now() - started });
      if (!safe) throw Error('focus_restore_failed');
    }
    captured = await wait(() => deps.captureComputerWindowObservation(binding.sourceId, {
      expectedBinding: binding, expectedProcessId: binding.processId, expectedTitle: binding.title, requireForeground: true,
    }), value => { if (value?.observation) value.observation.dataUrl = ''; });
    if (captured?.ok && !deps.computerOverlay.windows().length
        && !(await wait(() => deps.computerOverlay.start(captured.binding, context.session.get().expiresAtMs)))) throw Error('decoration_unavailable');
    if (!current() || !captured?.ok || !(await wait(() => deps.inspectComputerTargetBinding(binding, { requireForeground: true }))).ok
        || (context.authorization && !(await wait(() => deps.computerV2Entry.verifyGrant(context.authorization))))
        || !current() || !deps.rotateComputerObservation(context, captured)) throw Error('observation_changed');
    deps.publishComputerAssistStatus('running', focusProof
      ? '答复仅补充原任务；已核验并恢复原逻辑字段，重拍同一窗口，旧坐标和控件引用作废。'
      : '答复仅补充原任务；已重拍同一窗口，旧坐标和控件引用作废。字段用途未核实时不猜测焦点。');
    return { ok: true, status: 'answered', selected: response.selected, observation: context.observation.dataUrl };
  } catch (error) {
    // A bare catch here dropped the cause of a whole family of native refusals (question_stopped,
    // target_changed, target_not_foreground, scope_changed, focus_restore_failed,
    // decoration_unavailable, observation_changed): the run stopped with a generic '提问或新观察已失效'
    // and nothing in the log said which check refused. Keep the code and the helper's own message in
    // both the receipt and the log.
    const failureStatus = String(error?.status || error?.message || 'question_failed').slice(0, 60);
    const failureMessage = String(error?.status && error?.message ? error.message : '').slice(0, 160);
    deps.log('Computer question failed', 'status=' + failureStatus + (failureMessage ? '; message=' + failureMessage : ''));
    deps.logComputerDiagnostic(context, 'tool_throw', { reason: failureStatus, step: 'question' });
    if (captured?.observation) captured.observation.dataUrl = '';
    if (deps.activeComputerAssist === context && !context.cancelled && context.session.get().generation === generation) {
      deps.stopComputerSessionForSafety(context, 'question_stopped', '提问过期、范围变化或未安全返回原窗口，后续动作已停止。');
    }
    return { ok: false, status: 'cancelled', stepConsumed: true,
      error: '提问或新观察已失效（' + failureStatus + (failureMessage ? '：' + failureMessage : '') + '），没有自动重试或发出输入。' };
  } finally { context.questionWait = false; deps.computerClarifications.cancel(context.sessionId); }
}

// 观察族已经切到 computer-observation-tools.js：这里集中列出它们要用到的本文件符号。
// 全部写成惰性 getter —— 走到哪个分支才解析哪个符号，与搬家前「自由变量按需解析」的语义一致，
// 因此测试沙箱不必为没有被触发的分支补齐依赖。
function computerObservationToolDeps() {
  return {
    get inspectComputerTargetBinding() { return deps.inspectComputerTargetBinding; },
    get stopComputerSessionForSafety() { return deps.stopComputerSessionForSafety; },
    get publishComputerAssistStatus() { return deps.publishComputerAssistStatus; },
    get captureComputerAssistNextObservation() { return deps.captureComputerAssistNextObservation; },
    get waitForComputerState() { return deps.waitForComputerState; },
    get captureComputerWindowObservation() { return deps.captureComputerWindowObservation; },
    get encodeComputerZoom() { return deps.encodeComputerZoom; },
    get encodeComputerObservation() { return deps.encodeComputerObservation; },
    get rotateComputerObservation() { return deps.rotateComputerObservation; },
    get desktopToolTargets() { return deps.desktopToolTargets; },
    get inspectDesktopToolUi() { return deps.inspectDesktopToolUi; },
    get nativeImage() { return deps.nativeImage; },
  };
}

async function performComputerElementTextTool(args, request, context, stillCurrent, wait) {
  if (['computer_invoke_element', 'computer_set_text', 'computer_transfer_text'].includes(request.toolName)) {
    const transferring = request.toolName === 'computer_transfer_text';
    const writing = request.toolName !== 'computer_invoke_element';
    if (transferring && !context.textFlow) {
      deps.stopComputerSessionForSafety(context, 'text_flow_scope_required', '本任务没有两应用文字传输范围。');
      return { ok: false, status: 'blocked', error: '仅两应用任务可以请求明确来源的文字传输；没有执行。' };
    }
    const snapshot = deps.desktopToolSnapshots.peek(context.uiaSnapshotToken);
    const element = snapshot?.elements?.get(args.ref);
    if (!snapshot || snapshot.sourceId !== context.binding.sourceId || !element) {
      deps.stopComputerSessionForSafety(context, 'uia_snapshot_rejected', 'UIA 控件引用无效；禁止退回坐标绕过。');
      return { ok: false, status: 'denied', error: 'UIA 控件引用失效；本次任务已停止，不会改用坐标绕过。' };
    }
    const metadata = { controlType: element.controlType, label: element.name, isPassword: element.isPassword };
    const risk = computerApplicationTargetRisk(context, metadata);
    deps.logComputerDiagnostic(context, 'target_policy', { tool: request.toolName, requestId: request.requestId,
      status: risk, reason: computerApplicationTargetRiskReason(context, metadata) });
    // Any 'blocked' verdict is terminal - including the two-app clipboard guard, which has
    // no matching policy word list and therefore no 'irreversible' reason.
    if (risk === 'blocked') {
      const blockedReason = computerApplicationTargetRiskReason(context, metadata);
      deps.stopComputerSessionForSafety(context, blockedReason === 'clipboard' ? 'uia_target_clipboard' : 'uia_target_irreversible',
        computerTargetStopMessage(blockedReason, 'UIA 控件路径'));
      return { ok: false, status: 'blocked', error: `${computerTargetStopMessage(blockedReason, 'UIA 控件路径')}不会改用坐标。` };
    }
    const riskReason = risk === 'confirm' ? deps.computerTargetRiskReason(metadata) : '';
    let transfer = null, proposal = null;
    const fields = () => ({ sourceAppRef: args.source_app_ref, targetAppRef: context.currentAppRef, requestId: request.requestId,
      generation: context.session.get().generation, snapshotToken: context.uiaSnapshotToken, ref: args.ref, text: args.text });
    if (transferring) {
      const receipt = await wait(() => deps.inspectComputerTextSource(context, args.source_app_ref));
      if (!stillCurrent() || !receipt || !(proposal = context.textFlow.propose(fields()))) {
        deps.stopComputerSessionForSafety(context, 'text_flow_source_rejected', '来源画面已过期、变化或不在任务内。');
        return { ok: false, status: 'blocked', error: '未取得另一批准应用的有效来源画面，不传输也不退回普通输入。' };
      }
      transfer = { receipt, source: context.applicationScopes.get(args.source_app_ref), destination: context.applicationScopes.get(context.currentAppRef) };
    }
    const sensitiveHit = riskReason === 'sensitive';
    if ((transferring || risk === 'confirm' || (context.applicationScopes && writing)) && !(await deps.confirmComputerAction(
      context, writing ? `输入文本：${args.text}` : '触发控件一次',
      { ...metadata, ...(riskReason ? { riskPhrase: computerTargetConfirmationPhrase(metadata, riskReason) } : {}) }, transfer,
    ))) {
      if (!stillCurrent()) return deps.confirmationInterruptedReceipt(context, request.toolName);
      deps.stopComputerSessionForSafety(context, sensitiveHit ? 'sensitive_target_declined' : 'extra_confirmation_declined',
        sensitiveHit ? `你拒绝了这一步：目标是${computerTargetConfirmationPhrase(metadata, 'sensitive')}；任务已停止。` : '用户拒绝了额外确认；任务已停止。');
      return { ok: false, status: 'cancelled', error: '已拒绝这一步；本次电脑协助已停止。' };
    }
    if (!stillCurrent()) return { ok: false, status: 'paused', error: '尚未发出输入，任务已暂停。' };
    await wait(() => deps.computerOverlay.prepare(request.toolName, null));
    if (!stillCurrent()) return { ok: false, status: 'paused', error: '提示期间任务已停止，没有控件输入。' };
    if (transferring && (!(await wait(() => deps.inspectComputerTextSource(context, args.source_app_ref))) || !stillCurrent()
        || !context.textFlow.consume(proposal, fields()))) {
      deps.stopComputerSessionForSafety(context, 'text_flow_consent_changed', '确认后来源、正文、目标或代际变化。');
      return { ok: false, status: 'blocked', error: '文字传输确认已失效，没有写入，也不会自动重试。' };
    }
    if (context.commitEvidenceCheck && !(await context.commitEvidenceCheck())) {
      deps.stopComputerSessionForSafety(context, 'submit_evidence_changed', '提交证据变化；旧许可已撤销，没有触发控件。');
      return { ok: false, status: 'blocked', error: '确认后提交证据变化，已停止；请重新核对，不会自动重试。' };
    }
    const actionResult = await deps.handleDesktopToolAction({
      snapshot_token: context.uiaSnapshotToken, ref: args.ref, text: args.text,
    }, writing ? 'setValue' : 'invoke', request.requestId, {
      requireConfirmation: false, mayExecute: stillCurrent, computerBinding: context.binding, wait,
      onInputIssued: () => { context.inputStartedAtMs = Date.now(); context.inputInFlight = true; context.nativeInputOutcome = 'pending'; deps.publishComputerAssistStatus('running', writing
        ? '准备控件写入；不模拟鼠标轨迹。' : '准备控件触发；不模拟鼠标轨迹。'); },
    });
    context.nativeInputOutcome = actionResult.ok ? 'issued'
      : actionResult.uncertain || actionResult.status === 'uncertain'
        || context.inputInFlight && actionResult.uncertain !== false && !['rejected', 'denied'].includes(actionResult.status)
        ? 'uncertain' : 'not_issued';
    context.uiaSnapshotToken = '';
    if (!actionResult.ok) {
      if (!context.inputInFlight && context.session.get().generation !== request.generation) {
        return { ok: false, status: 'paused', stepConsumed: true };
      }
      // A refusal that never reached the input path (bad ref, control kind that cannot be
      // invoked, one-shot collision) costs nothing yet: hand the model a fresh frame so it
      // can re-aim with the right tool instead of ending the whole task.
      const rolledBackUia = context.inputInFlight || actionResult.uncertain === true ? null
        : deps.rollbackComputerStep(context, actionResult.status || 'uia_rejected', actionResult.error);
      if (rolledBackUia) return rolledBackUia;
      deps.stopComputerSessionForSafety(context, actionResult.status || 'uia_rejected', actionResult.error);
      return {
        ...actionResult,
        error: `${actionResult.error || 'UIA 安全检查拒绝此操作。'}本次任务已停止，不会退回坐标绕过。`,
      };
    }
    if (context.cancelled || deps.activeComputerAssist !== context) {
      deps.stopComputerSessionForSafety(context, 'input_uncertain', '控件输入已发出但任务已停止，不会继续复拍。');
      return { ok: false, status: 'uncertain', uncertain: true };
    }
    context.verifyingInput = true;
    deps.publishComputerAssistStatus(context.session.get().status === 'pause_requested' ? 'pause_requested' : 'running', '控件输入已发出，正在复拍核验；尚未确认任务成功。', request.toolName);
    if (!['paused', 'pause_requested', 'resume_pending'].includes(context.session.get().status)) await wait(() => deps.computerOverlay.issued(request.toolName, null));
    const next = await deps.captureComputerAssistNextObservation(context);
    if (!next.ok) {
      // 输入已经发出：先让并发的租约自愈走完，再复拍一次，拿不到新帧才停。
      const recovered = await deps.recoverComputerPostInputObservation(context, request.toolName, next);
      if (recovered) return recovered;
      deps.log('Computer post-input observation failed', `tool=${request.toolName}; reason=${deps.observationFailureDiagnostic(next)}`);
      deps.stopComputerSessionForSafety(context, 'post_action_observation_failed', next.error);
      return { ok: false, status: 'uncertain', uncertain: true,
        error: '动作已发出，但无法核验同一目标的新状态；已停止，不会重试。如果刚才按了回车并弹出新窗口，请手动按 ESC 关掉它，改为点击下拉结果里的目标项。' };
    }
    return next.paused ? { ok: false, status: 'paused', stepConsumed: true }
      : { ok: true, status: 'input_sent', observation: next.observation };
  }
  return null;
}

async function performComputerNativeInput({ args, request, context, mapped, targetMetadata, refAimed, stillCurrent, wait }) {
  if (!stillCurrent()) return { ok: false, status: 'cancelled', error: '电脑协助已停止；没有发出该动作。' };
  deps.publishComputerAssistStatus('running', `准备${deps.ACTION_LABELS[request.toolName] || '动作'}；输入尚未发出。`, request.toolName);
  if (!mapped.useConfirmedFocus) await wait(() => deps.computerOverlay.prepare(request.toolName, mapped));
  if (!stillCurrent()) return { ok: false, status: 'cancelled', error: '提示期间任务已停止，没有发出动作。' };
  if (context.commitEvidenceCheck && !(await context.commitEvidenceCheck())) {
    deps.stopComputerSessionForSafety(context, 'submit_evidence_changed', '提交证据变化；旧许可已撤销，没有发出输入。');
    return { ok: false, status: 'blocked', error: '确认后提交证据变化，已停止；请重新核对，不会自动重试。' };
  }
  if (!stillCurrent()) return { ok: false, status: 'cancelled', error: '提交核验期间任务已停止，没有发出输入。' };
  context.inputStartedAtMs = Date.now(); context.inputInFlight = true; context.nativeInputOutcome = 'pending';
  deps.publishComputerAssistStatus('running', '正在执行已核验的原子动作。', request.toolName);
  // The native helper reads screen coordinates as `point.x/point.y` (`start`/`end` for
  // drags). mapNormalizedPoint projects to {imageX,imageY,screenX,screenY}, so the
  // execute payload must be re-keyed here: without this the helper evaluates
  // $action.point.x as $null -> 0, moves the cursor to (0,0) and refuses every single
  // click with point_outside_client, even though the very same point passed hitTest.
  const nativePoint = point => ({ x: point.screenX, y: point.screenY });
  // Anonymous shape log: confirmation_target_invalid also covers point/proof
  // cardinality mismatches. Keep the host counts; the PowerShell array contract
  // needs its own actual-source regression, not just JavaScript payload tests.
  if (mapped.expectedTargets) {
    deps.log('Computer execute payload', `type=${String(mapped.type || '')}; tool=${request.toolName}`
      + `; expectedTargets=${mapped.expectedTargets.length}; hasPoint=${Boolean(mapped.point)}`
      + `; hasStart=${Boolean(mapped.start)}; hasEnd=${Boolean(mapped.end)}`);
  }
  const executeAction = { ...mapped,
    ...(mapped.point ? { point: nativePoint(mapped.point) } : {}),
    ...((mapped.start && mapped.end) ? { start: nativePoint(mapped.start), end: nativePoint(mapped.end) } : {}),
    ...(context.windowLease ? { lease: context.windowLease.inputProof() } : {}) };
  const input = () => deps.runWindowsInputScript('execute', deps.computerNativeTarget(context.binding), {
    action: executeAction,
    timeoutMs: request.toolName === 'computer_drag' ? mapped.durationMs + 2500 : 10_000,
  });
  const executed = await (context.telemetry ? context.telemetry.measure('nativeInputMs', input) : input());
  context.nativeInputOutcome = executed.ok ? 'issued'
    : executed.uncertain || executed.status === 'uncertain' ? 'uncertain' : 'not_issued';
  if (mapped.useConfirmedFocus) deps.log('Computer confirmed-focus text',
    `textUnits=${mapped.text.length}; pointerIssued=false; outcome=${context.nativeInputOutcome}`);
  if (executed.ok || executed.uncertain || executed.status === 'uncertain') {
    const diagnostic = mapped.useConfirmedFocus ? null : deps.pointerIssuedDiagnostic(request.toolName, args, mapped, context.mapping, context.binding);
    if (diagnostic) deps.log('Computer pointer issued or uncertain', `${diagnostic}; outcome=${executed.ok ? 'issued' : 'uncertain'}`);
  }
  if (!executed.ok) {
    const diagnostic = mapped.useConfirmedFocus ? null : deps.pointerIssuedDiagnostic(request.toolName, args, mapped, context.mapping, context.binding);
    if (diagnostic) deps.log('Computer pointer rejected', diagnostic);
    // The native helper reports every refusal as `rejected` and puts the real cause in
    // `error`. Record it through the same anonymous diagnosis the hitTest path uses, so a
    // refusal can be explained instead of inferred, and decide on that cause rather than
    // on the generic status - otherwise the "stop the task" branch below could never fire.
    const executedReason = typeof executed.error === 'string' ? executed.error : '';
    const executedPoint = mapped.point || mapped.start || null;
    if (!mapped.useConfirmedFocus) deps.publishComputerGeometryDiagnostics(context, executedReason,
      { imageX: executedPoint?.imageX, imageY: executedPoint?.imageY,
        screenX: executedPoint?.screenX, screenY: executedPoint?.screenY }, executed.geometry);
    if (executed.uncertain || executed.status === 'uncertain') {
      deps.stopComputerSessionForSafety(context, 'input_uncertain', executed.error);
      return { ok: false, status: 'uncertain', uncertain: true, error: '动作结果无法确认；请手动检查目标窗口，不要重试。' };
    }
    const stoppingCodes = ['target_changed', 'target_geometry_changed', 'target_not_foreground', 'point_obscured',
      'text_target_not_safe', 'target_focus_changed', 'confirmation_target_changed', 'field_scope_changed'];
    // The native helper puts the real cause in `error` for a plain `rejected`, but the input
    // worker reports its own status (`helper_unavailable`) and puts the sentence in `error`.
    // A status that is itself a known refusal code wins, so that death is not read as a
    // one-off message and does not fall through to the stop branch below.
    const executedCode = deps.ZERO_INPUT_REFUSALS[executed.status] ? executed.status : executedReason || executed.status;
    const executedText = deps.ZERO_INPUT_REFUSALS[executedCode] || executed.error;
    if (deps.ZERO_INPUT_ROLLBACK_TOOLS.has(request.toolName) && deps.ZERO_INPUT_REFUSALS[executedCode]) {
      // 这些码都是原生在打字/按键之前 throw 的：没有任何输入落地，所以退回一步（退还步数与截图
      // token + 要求重新 computer_inspect_ui，不擅自重拍）比判死整轮更诚实——run a00423c77116 就是打字没落地被判死，
      // run e5315db29e8b 则是点击被判死。输入一旦落地（status=input_sent）或可能落地（uncertain）
      // 走的是上面的 uncertain 分支，绝不回到这里。
      const rolledBack = deps.rollbackComputerStep(context, executedCode, executedText);
      if (rolledBack) return rolledBack;
    }
    if (mapped.expectedTargets || stoppingCodes.some(code => code === executed.status || code === executedReason)) {
      deps.stopComputerSessionForSafety(context, executedCode, executedText);
    }
    return { ok: false, status: executed.status || 'rejected', error: executedCode === 'text_target_not_safe'
      ? '无法靠上可写、非敏感的输入框，这一步已退回重试过，仍未对准，已停止且没有打字。请在原应用手动输入；不使用未知控件绕过安全校验。'
      : executedText || "Windows 输入助手拒绝了本次动作。" };
  }
  if (context.cancelled || deps.activeComputerAssist !== context) {
    deps.stopComputerSessionForSafety(context, 'cancelled_after_input', '动作已发出；用户停止后不会继续读取或操作。');
    return { ok: false, status: 'uncertain', uncertain: true, error: '动作已发出但电脑协助已停止；请手动核对目标状态。' };
  }
  context.verifyingInput = true;
  // 发送键（回车）单独给回执，便于用户确认"消息是否真的发出去了"。
  const searchEnter = request.toolName === 'computer_hotkey' && mapped.ordinaryFieldScope?.role === 'search_query'
    && String(args?.combo || '').toUpperCase() === 'ENTER';
  const sendKeyInjected = !searchEnter && request.toolName === 'computer_hotkey'
    && ['ENTER', 'CTRL+ENTER'].includes(String(args?.combo || '').toUpperCase());
  deps.publishComputerAssistStatus(context.session.get().status === 'pause_requested' ? 'pause_requested' : 'running',
    searchEnter ? '查询回车已发出，正在复拍核对搜索结果。'
      : sendKeyInjected ? '发送键（回车）已确认并注入，正在复拍核对是否送达。' : '动作已发出，正在复拍核对。');
  if (!mapped.useConfirmedFocus && !['paused', 'pause_requested', 'resume_pending'].includes(context.session.get().status)) await wait(() => deps.computerOverlay.issued(request.toolName, mapped));
  const next = await deps.captureComputerAssistNextObservation(context);
  if (!next.ok) {
    // 输入已经发出：先让并发的租约自愈走完，再复拍一次，拿不到新帧才停。
    const recovered = await deps.recoverComputerPostInputObservation(context, request.toolName, next);
    if (recovered) return recovered;
    deps.log('Computer post-input observation failed', `tool=${request.toolName}; searchEnter=${searchEnter}; reason=${deps.observationFailureDiagnostic(next)}`);
    // A search-box Enter can open the application's own web-search window, which takes the
    // foreground away from the target. Name that cause instead of a bare failure.
    const hint = searchEnter
      ? '如果刚才那次回车打开了新窗口（例如微信「搜一搜」），请手动按 ESC 关掉它，再点击下拉结果里的目标项，不要重复回车。'
      : '如果刚才按了回车并弹出新窗口，请手动按 ESC 关掉它，改为点击下拉结果里的目标项。';
    deps.stopComputerSessionForSafety(context, 'post_action_observation_failed', next.error);
    return { ok: false, status: 'uncertain', uncertain: true,
      error: `动作已发出，但无法核验同一目标的新状态；已停止，不会重试。${hint}` };
  }
  return next.paused ? { ok: false, status: 'paused', stepConsumed: true }
    : { ok: true, status: 'input_sent',
      // Host-observed click receipt: what the point actually landed on (structural control
      // type only - never the label, which for edits IS the content) and where it landed on
      // screen. The model uses this to correct its aim on the next decision.
      ...(request.toolName !== 'computer_hotkey' ? { hit: {
        control_type: targetMetadata?.controlType || 'unknown',
        ...(refAimed ? { ref: refAimed.ref } : {}),
        ...(mapped.point ? { screen_x: Math.round(mapped.point.screenX), screen_y: Math.round(mapped.point.screenY) } : {}),
      } } : {}),
      observation: next.observation };
}


  return {
    askComputerTaskQuestion,
    computerApplicationTargetRisk,
    computerApplicationTargetRiskReason,
    computerFocusFailureReason,
    computerObservationToolDeps,
    computerTargetConfirmationPhrase,
    computerTargetRiskPhrase,
    computerTargetStopMessage,
    handleComputerToolRequest,
    performComputerElementTextTool,
    performComputerNativeInput,
  };
}

module.exports = { createComputerToolRouter };
