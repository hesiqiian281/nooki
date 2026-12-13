'use strict';

// confirmComputerAction 从 main.js 原样搬出：确认卡片、原生弹窗、切回核验与回执消费的行为不做任何改动。
// 依赖由主进程注入：会被重新赋值的状态走 getter + setter，原生对象与其余依赖走惰性 getter ——
// 注册时取值会让 vm 沙箱在未触发的分支上抛 ReferenceError。
function createComputerConfirmAction(deps) {
async function confirmComputerAction(context, action, target, transfer = null) {
  context.confirmationFailureReason = null;
  context.approvedFocusProof = null;
  context.confirmedTextFocus = false;
  const requestId = context.activeRequestId, generation = context.activeGeneration, binding = context.binding;
  // Commit-class steps carry host read-back evidence as well. A contradiction stops
  // this step before the native dialog; a missing read-back stays explicitly
  // unreadable. Neither outcome ever becomes a guess, and neither widens permission.
  const commit = deps.classifyCommit(action, target);
  const collected = commit ? deps.collectComputerSubmitEvidence(context, commit, target) : null;
  // Await only when a reader actually ran, so a step that cannot be read back keeps
  // the exact C3b1 confirmation timing (no extra microtask).
  const submit = collected && typeof collected.then === 'function' ? await collected : collected;
  if (submit?.contradiction) {
    deps.publishComputerAssistStatus('running', '这一步的读回证据自相矛盾；已停止，没有发出输入。');
    return false;
  }
  const submitBinding = submit ? deps.submitEvidenceBinding(submit.evidence) : null;
  const submitSummary = submit ? Object.freeze({ commit: submit.commit.kind, evidence: deps.submitEvidenceSummary(submit.evidence) }) : null;
  const evidenceKey = deps.actionReviewKey(action, binding, target, transfer, submitBinding);
  const current = () => deps.computerRequestIsCurrent(context, requestId)
    && !context.toolAbortController?.signal.aborted && context.session.get().generation === generation
    && context.activeGeneration === generation && context.binding === binding
    && deps.actionReviewKey(action, binding, target, transfer, submitBinding) === evidenceKey;
  if (!current()) { deps.log('Computer confirmation declined', 'request no longer current at confirmation start'); return false; }
  const wait = context.actionWait || (operation => operation());
  const settleRestoredTarget = async receipt => {
    if (!current() || context.inputInFlight || deps.systemScreenLocked) return false;
    const cannotRestore = () => {
      if (current()) {
        context.confirmationFailureReason = 'focus_restore_failed';
        deps.publishComputerAssistStatus('running', '确认后的原输入框无法安全恢复；没有输入，不会改用其他字段。');
      }
      return false;
    };
    if (target?.focusRestoreProof) {
      const started = Date.now();
      const restored = await wait(() => deps.runWindowsInputScript('focus', deps.computerNativeTarget(binding), {
        action: { expectedWindowRect: binding.windowRect, expectedClientRect: binding.clientRect, expectedDpi: binding.dpi,
          expectedFocusTarget: target.focusRestoreProof, ...deps.nativeFieldContextRequired(target.focusRestoreProof), expiresAtMs: reviewDeadline,
          ...(context.windowLease ? { lease: context.windowLease.inputProof() } : {}) },
        timeoutMs: Math.max(1, Math.min(5000, reviewDeadline - Date.now())),
      }));
      deps.logComputerDiagnostic(context, 'focus_restore', { ok: restored.ok && restored.focusRestored === true,
        reason: restored.ok && restored.focusRestored === true ? 'focus_restored' : restored.error || restored.status,
        durationMs: Date.now() - started });
      if (!current() || !restored.ok || restored.focusRestored !== true) {
        return cannotRestore();
      }
      if (target.focusRestoreProof.logicalFieldContext) {
        const proof = deps.logicalFocusProof(target.focusRestoreProof, restored.restoredFocusTarget);
        if (!proof) return cannotRestore();
        context.approvedFocusProof = proof;
      }
      if (target.restoreTextFocus) {
        const proof = deps.restoredTextFocusProof(target.focusRestoreProof, restored.restoredFocusTarget);
        if (!proof) return cannotRestore();
        context.approvedFocusProof = proof;
      }
      const checked = await wait(() => deps.inspectComputerTargetBinding(binding, { requireForeground: true }));
      if (!current() || !checked.ok || deps.systemScreenLocked) return cannotRestore();
      // Hotkeys have no coordinates to re-project. Obtain a fresh guarded frame
      // without replacing the request's binding/token or recycling old proof.
      const fresh = await wait(() => deps.captureComputerWindowObservation(binding.sourceId, {
        expectedBinding: binding, expectedProcessId: binding.processId, expectedTitle: binding.title, requireForeground: true,
      }), value => { if (value?.observation) value.observation.dataUrl = ''; });
      try {
        if (!current() || !fresh?.ok || !fresh.observation?.dataUrl || deps.systemScreenLocked) return cannotRestore();
      } finally { if (fresh?.observation) fresh.observation.dataUrl = ''; }
    }
    if (!(await recheckSubmit()) || !current() || context.inputInFlight || deps.systemScreenLocked
        || !deps.computerActionReviews.consume(receipt, evidenceKey)) return false;
    if (commit) context.commitEvidenceCheck = recheckSubmit;
    if (target.restoreTextFocus && context.approvedFocusProof) context.confirmedTextFocus = true;
    context.confirmedFocusExpiresAtMs = reviewDeadline;
    return true;
  };
  const recheckSubmit = async () => {
    if (!current()) return false;
    if (!commit) return true;
    const fresh = await wait(() => deps.collectComputerSubmitEvidence(context, commit, target));
    if (!current() || fresh?.contradiction
        || deps.actionReviewKey(action, binding, target, transfer, deps.submitEvidenceBinding(fresh?.evidence)) !== evidenceKey) {
      deps.publishComputerAssistStatus('running', '确认后读回证据变化或不可核实；本次许可作废，没有发送或保存。');
      return false;
    }
    return true;
  };
  const detail = [
    ...(transfer ? [`来源应用：${transfer.source.app.name}\n来源窗口：${transfer.receipt.binding.title}`,
      `来源画面时间：${new Date(transfer.receipt.capturedAtMs).toLocaleTimeString()}（60 秒内有效）`,
      `目标应用：${transfer.destination.app.name}\n仅写入下方明确控件，不保存或发送。`,
      '这是模型根据已批准画面转写/整理的文字，不是从控件原值或剪贴板复制；无法保证转写正确，请逐字核对正文。'] : []),
    `目标窗口：${context.binding.title}`,
    `操作：${action}`,
    target?.label ? `控件：${target.label}` : '',
    target?.pointDetail ? `屏幕像素位置：${target.pointDetail}` : '',
    target?.actionDetail ? `动作参数：${target.actionDetail}` : '',
    action.startsWith('输入文本') ? `内容：\n${action.slice(5)}` : '',
    ...(submitSummary ? [
      submitSummary.evidence?.recipient?.grade === 'verified'
        ? `接收方读回：窗口「${submitSummary.evidence.recipient.window}」控件「${submitSummary.evidence.recipient.control}」；标签仅证明控件存在，请核对实际对象。`
        : '接收方：本机未核实，不把目标标签当作收件人证据。',
      submitSummary.evidence?.body?.grade === 'verified'
        ? `正文读回一致：${submitSummary.evidence.body.units} 字符，摘要 ${submitSummary.evidence.body.digest}；仍请在原窗口核对全文。`
        : '正文：本机未读回完整内容，请在原窗口核对。',
      submitSummary.evidence?.destination?.grade === 'verified'
        ? `保存目的地：${submitSummary.evidence.destination.path}` : '保存目的地：本机未核实或不适用。',
    ] : []),
    target?.riskPhrase ? `策略标记：这一步的目标看起来属于${target.riskPhrase}；只有你确认后才执行这一次。` : '',
    '',
    '这一步会直接影响目标应用；拒绝后本次电脑协助立即停止。',
    `授权截止：${new Date(context.session.get().expiresAtMs).toLocaleTimeString()}；弹窗不会延长预算。`,
  ].filter(Boolean).join('\n');
  const options = {
    type: 'warning', title: target?.fieldPurposeScope ? '确认输入框用途' : target?.riskPhrase ? '确认这一步敏感操作？' : '额外确认这一步电脑操作？',
    message: target?.fieldPurposeScope ? '确认这个输入框用于普通文字编辑？允许后，本任务在同一输入框里的文字输入不再逐步确认；字段或窗口一变就重新确认。'
      : transfer ? '允许把这段模型转写文字从指定来源传到指定目标？'
      : target?.riskPhrase ? `这一步命中了${target.riskPhrase}的策略标记。确认只对这一步有效，要继续吗？`
        : '此操作可能保存、提交、发送或改变重要内容。', detail,
    buttons: ['拒绝并停止', target?.fieldPurposeScope ? '允许本任务此框普通编辑' : '仅允许这一步'], defaultId: 0, cancelId: 0, noLink: true,
  };
  deps.computerTaskPreview.clear(); deps.computerOverlay.phase('confirming');
  // The human window, not a permission widening: the request budget still bounds this.
  const reviewDeadline = Math.min(Date.now() + 150000, context.session.get().expiresAtMs, deps.activeDesktopToolRequest.expiresAtMs - 500);
  deps.publishComputerAssistStatus('running', `请在本机弹窗确认一次；工作区仅展示核对信息，无需再点继续。当前最多剩余 ${Math.max(0, Math.floor((reviewDeadline - Date.now()) / 1000))} 秒，含切回目标和核验时间；超时不执行。`);
  let receipt;
  context.reviewWait = true;
  // Published by the ledger's publish callback alongside the card, so the card and
  // its evidence are always delivered by the same update and can never be mismatched.
  deps.pendingSubmitEvidence = submitSummary;
  try {
    deps.publishComputerAssistStatus('needs_review', submit
      ? '工作区展示接收方/正文/目的地证据；只在本机弹窗批准或拒绝这一步。'
      : '工作区展示拟执行动作；只在本机弹窗批准或拒绝这一步。');
    receipt = await wait(() => deps.computerActionReviews.preview({ action, windowTitle: binding.title,
      controlLabel: target?.label || '', proposedText: action.startsWith('输入文本：') ? action.slice(5) : null,
      sourceLabel: transfer ? `${transfer.source.app.name} → ${transfer.destination.app.name}` : '' }, {
      sessionId: context.sessionId, requestId, generation, observationToken: context.observationToken,
      evidenceKey, current, signal: context.toolAbortController?.signal || context.abortController.signal,
      expiresAtMs: reviewDeadline,
    }));
    if (!receipt) {
      // Receipt is null only for expiry/abort/dismissal of the card - a user refusal
      // happens later, in the native dialog, and is reported separately below.
      deps.log('Computer confirmation declined', 'host preview expired or cancelled');
      deps.publishComputerAssistStatus('running', '本次核对证据已失效；没有发出输入。');
      return false;
    }
    if (!current() || !deps.computerActionReviews.isCurrent(receipt, evidenceKey)) {
      deps.log('Computer confirmation declined', 'task state changed while the review card was open');
      deps.publishComputerAssistStatus('running', '确认期间任务状态已变化；核对结果作废，没有发出输入。');
      return false;
    }
    const answer = await wait(async signal => {
      deps.computerNativeDialogDepth += 1;
      try {
        // Small temporary foreground owner, not the whole workbench. The native
        // modal remains the sole default-refuse approval entry.
        return await deps.showComputerNativeConfirmation({ createOwner: config => new deps.BrowserWindow(config),
          showMessageBox: (owner, value) => owner ? deps.dialog.showMessageBox(owner, value) : deps.dialog.showMessageBox(value),
          current }, { ...options, signal });
      } finally {
        // A native dialog ignoring AbortSignal still owns the busy gate until
        // it really closes. A late positive answer grants nothing.
        deps.computerNativeDialogDepth = Math.max(0, deps.computerNativeDialogDepth - 1);
      }
    });
    if (answer.response !== 1) {
      deps.log('Computer confirmation declined', 'user declined in the native dialog');
      deps.publishComputerAssistStatus('running', '你在弹窗选择了拒绝；没有发出输入。');
      return false;
    }
    if (!current() || !deps.computerActionReviews.isCurrent(receipt, evidenceKey)) {
      deps.log('Computer confirmation declined', 'task state changed after the native dialog was accepted');
      deps.publishComputerAssistStatus('running', '弹窗确认后任务状态已变化；没有发出输入。');
      return false;
    }
    // Automatic foreground restore (2026-10-12). The confirmation flow itself pulls the
    // user away from the target window (workspace review card + native dialog), so asking
    // them to switch back by hand was redundant and a frequent cause of "declined" stops -
    // and it made the single-window path stricter than the multi-app switch, which already
    // activates its target automatically (see refreshComputerWindowLease / computerAppHost).
    // This uses the same primitive the task start uses: windows-input.ps1 -Mode focus calls
    // SetForegroundWindow, re-checks ForegroundIs, and - only when that is refused - taps ALT
    // once and retries, the same bounded fallback windows-app-host.ps1 takes. One ALT down/up
    // pair carries no character and no pointer event, so no permission is widened, and the full
    // verification chain below is unchanged.
    deps.publishComputerAssistStatus('running', '已确认这一步；正在把目标窗口切回前台并核验。');
    // NOTE: never name this `target` - the enclosing block already reads the `target`
    // parameter (review card fields), and a block-scoped `let target` here would put it
    // in the temporal dead zone for that earlier read, silently killing the review card.
    let recheck = await wait(() => deps.inspectComputerTargetBinding(binding, { requireForeground: true }));
    if (!recheck.ok && recheck.status === 'target_not_foreground') {
      const focused = await wait(() => deps.runWindowsInputScript('focus', deps.computerNativeTarget(binding), {
        action: {
          expectedWindowRect: binding.windowRect,
          expectedClientRect: binding.clientRect,
          expectedDpi: binding.dpi,
        },
      }));
      if (!focused.ok) deps.log('Computer foreground restore', `auto focus refused: ${deps.computerFocusFailureReason(focused)}`);
      recheck = await wait(() => deps.inspectComputerTargetBinding(binding, { requireForeground: true }));
    }
    if (recheck.ok) {
      return await settleRestoredTarget(receipt);
    }
    if (recheck.status !== 'target_not_foreground') {
      deps.log('Computer confirmation declined', `target recheck failed after confirmation: ${recheck.status}`);
      deps.publishComputerAssistStatus('running', '切回核验时窗口身份或几何已变化；没有发出输入。');
      return false;
    }
    // The automatic restore did not hold (e.g. Windows refused while focusing an
    // unrelated window). Fall back to the manual guidance with the same grace window; the
    // step still fails closed if nobody switches back.
    deps.log('Computer foreground restore', 'auto focus did not restore the target; waiting for manual switch-back');
    deps.publishComputerAssistStatus('running', '自动切回前台未成功；请在 30 秒内点一下目标窗口把它切回前台，核验后执行；超时未切回将不执行。');
    const until = Math.min(Date.now() + 30_000, context.session.get().expiresAtMs);
    while (Date.now() < until && current()) {
      recheck = await wait(() => deps.inspectComputerTargetBinding(binding, { requireForeground: true }));
      if (recheck.ok) {
        return await settleRestoredTarget(receipt);
      }
      if (recheck.status !== 'target_not_foreground') {
        deps.log('Computer confirmation declined', `target recheck failed after confirmation: ${recheck.status}`);
        deps.publishComputerAssistStatus('running', '切回核验时窗口身份或几何已变化；没有发出输入。');
        return false;
      }
      await wait(() => new Promise((resolve) => setTimeout(resolve, 150)));
    }
    deps.log('Computer confirmation declined', 'target window was not foregrounded within the grace window');
    deps.publishComputerAssistStatus('running', '已确认这一步，但没有在 30 秒内切回目标窗口；没有发出输入。');
    return false;
  } catch (error) {
    const interrupted = error && error.message ? String(error.message).slice(0, 120) : 'unknown';
    // A deadline fence is not a refusal: nothing was issued and nobody answered. Keep it
    // separate so the stop message cannot claim the operator declined.
    if (interrupted === 'resource_expired') context.confirmationFailureReason = 'review_expired';
    deps.log('Computer confirmation declined', `interrupted: ${interrupted}`);
    return false;
  }
  finally { context.reviewWait = false; deps.pendingSubmitEvidence = null; deps.computerActionReviews.cancel(context.sessionId); }
}
  return { confirmComputerAction };
}

module.exports = { createComputerConfirmAction };
