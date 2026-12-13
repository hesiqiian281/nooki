'use strict';

// 电脑协助的两个生命周期控制函数整段从 main.js 原样搬出（批次 4 第十一刀）：
// pauseComputerAssist（main.js 3126-3211）与 cancelComputerAssist（4028-4118）两段不连续，
// 函数体一字未动，只有自由标识符改成注入的 deps。依赖全部惰性注入 —— 工厂创建时一个都不取值，
// 否则会把主进程状态（activeComputerAssist 这个单任务槽、tray、appToken 等）提前读一遍。
// 27 个自由标识符里只有 activeComputerAssist 在段内会被赋值（取消收尾要把单任务槽置空），
// 所以它 getter + setter 成对，其余 26 个只有 getter。
// 段内互调（pauseComputerAssist 里那 3 处 cancelComputerAssist）直接调本模块函数名，不走 deps：
// 走 deps 会绕回 main.js 的同名绑定，暂停与取消就不再是同一条收尾路径了。
// 周边常量（COMPUTER_RESUME_FOCUS_ATTEMPTS / COMPUTER_RESUME_FOCUS_INTERVAL_MS / RESUME_PENDING_WAIT_MS
// / COMPUTER_STARTUP_* 等）留在 main.js —— 这两个函数一个都不读，所以这里没有常量依赖。

function createComputerAssistControl(deps) {
async function pauseComputerAssist(reason = 'user_paused') {
  const context = deps.activeComputerAssist;
  if (!context || context.cancelled) return { ok: false, error: '没有可暂停的任务。' };
  if (context.authorization?.documentScope) {
    await cancelComputerAssist('document_observation_stopped');
    return { ok: false, error: '只读新文档任务已停止；恢复须重新选择文本并确认截图范围。' };
  }
  // The engine session is only registered by /app/api/computer/start, which runs after the window
  // lease is locked. Asking it to freeze a session it has never seen answers 409, and that used to
  // cancel the whole task as "pause_not_acknowledged" (2026-10-18: a pause while the window was
  // being dragged to the second screen killed the run before it started). Nothing has been issued
  // yet, so skipping the pause is safe: the next foreground check pauses the task properly.
  if (context.preparing === true) {
    // 准备阶段按「暂停」要真的是暂停：置标记并挂一个 promise，准备流程走到 start 请求之前
    // 自己停在这里等人点「继续」。这里不碰引擎会话（原因见上面那段 409 注释），也不复用
    // manualPause/beginResume 那一套语义——那时引擎还没见过这个任务。
    // 2026-10-21 真机 run 9a4b34b88962：开始后 2 秒内点暂停，准备要 2~5 秒，旧实现在这里
    // 整轮 cancel，界面表现为「失败/已取消」。
    if (reason === 'user_paused') {
      // 连点两次「暂停」不该换掉已在等的那一个 promise，否则第一次的等待永远醒不过来。
      if (context.preparationPausePromise) return { ok: true, paused: true, deferred: true };
      context.preparationPaused = true;
      context.preparationPausePromise = new Promise((resolvePreparationPause) => {
        context.resolvePreparationPause = resolvePreparationPause;
      });
      deps.log('Computer pause during preparation deferred', 'reason=user_paused');
      deps.publishComputerAssistStatus('paused', '已在准备阶段暂停；点「继续」才会请求模型、发出输入。');
      return { ok: true, paused: true, deferred: true };
    }
    deps.log('Computer pause skipped during preparation', `reason=${reason}`);
    return { ok: true, deferred: true };
  }
  if (context.windowLease && !['window_refresh', 'application_switch'].includes(reason)) {
    context.manualPause = true;
    // 记住是谁把任务按住的：人自己按「暂停」= 他要离开，自动继续绝不许猜；其余原因
    // （切走工作台、窗口被焦点抢走）只说明「现在不能动」，窗口回来后可以自己接上。
    context.manualPauseReason = reason;
  }
  if (context.session.get().status === 'resume_pending') {
    context.pausePromise = null; context.pauseAcknowledged = false;
    context.resumeAbortController?.abort();
  }
  if (context.pausePromise) return context.pausePromise;
  const state = context.session.pause(reason, context.inputInFlight);
  if (!['paused', 'pause_requested'].includes(state.status)) return { ok: false, error: '任务已结束。' };
  deps.logComputerDiagnostic(context, 'pause_state', { reason, status: state.status, generation: state.generation,
    inputInFlight: context.inputInFlight, remainingMs: Math.max(0, state.expiresAtMs - Date.now()) });
  if (!context.inputInFlight) context.toolAbortController?.abort();
  context.observationToken = '';
  context.uiaSnapshotToken = '';
  context.requiresFreshInputInspection = true;
  deps.desktopToolSnapshots.clear();
  deps.publishComputerAssistStatus(state.status, ['window_refresh', 'lease_focus_lost'].includes(reason)
    ? '目标窗口被移动或被切到后台：已冻结旧坐标与提案，正在自动重新锁定；请把该窗口切回前台（最多 60 秒）。'
    : '已冻结后续动作；继续前需切回原目标并重新观察。');
  context.pausePromise = (async () => {
    context.abortController ||= new AbortController();
    const scope = deps.createComputerResourceLifecycle({ signal: context.abortController.signal,
      expiresAtMs: Math.min(Date.now() + 5000, state.expiresAtMs),
      current: () => deps.activeComputerAssist === context && !context.cancelled && !deps.systemScreenLocked && !deps.quitting
        && context.session.get().generation === state.generation
        && ['paused', 'pause_requested'].includes(context.session.get().status),
    });
    try {
      const response = await scope.wait(signal => deps.requestApi('/app/api/computer/control', {
        method: 'POST', body: JSON.stringify({ session_id: context.sessionId, generation: state.generation, operation: 'pause' }),
        timeoutMs: 5000, signal,
      }));
      if (deps.activeComputerAssist !== context || context.cancelled || context.session.get().generation !== state.generation) return { ok: false, cancelled: true };
      if (!response?.ok) {
        deps.log('Computer pause not acknowledged', `status=${response?.status || 'unknown'}`);
        void cancelComputerAssist('pause_not_acknowledged');
        return { ok: false, error: '后台未确认暂停；已停止任务。' };
      }
      context.pauseAcknowledged = true;
      return { ok: true };
    } catch (error) {
      deps.log('Computer pause handshake aborted', `name=${error?.name || 'unknown'}`);
      if (deps.activeComputerAssist === context && !context.cancelled && context.session.get().generation === state.generation) {
        void cancelComputerAssist('pause_not_acknowledged');
      }
      return { ok: false, error: '暂停握手已取消或超时；不会继续输入。' };
    } finally { scope.dispose(); }
  })();
  return context.pausePromise;
}

async function cancelComputerAssist(reason = 'user_stopped', stopOrigin = 'internal') {
  const browserOpenIssued = typeof deps.computerV2Entry !== 'undefined'
    && deps.computerV2Entry.intentProgress?.()?.targetDisplayName === '系统默认浏览器（仅打开网址）'
    && deps.computerV2Entry.intentProgress?.()?.steps > 0;
  if (typeof deps.computerSemanticHost !== 'undefined') deps.computerSemanticHost.cancel();
  deps.computerClarifications.cancel();
  deps.computerActionReviews.cancel();
  const ownedDraftCancelled = deps.computerOwnedDraftHost.cancel(reason);
  deps.computerTaskPreview.clear(); deps.computerOverlay.dispose();
  // Cancelling the entry aborts the grant signal, and the abort listener calls this function again
  // with "user_stopped". Mark the decision first so the nested call is a no-op instead of
  // overwriting the real reason in the diagnostics (2026-10-18: a pause refused while the task was
  // still preparing was reported as the user stopping the task).
  if (deps.activeComputerAssist && !deps.activeComputerAssist.cancelled) deps.activeComputerAssist.cancelInitiated = true;
  const preparingCancelled = typeof deps.computerV2Entry !== 'undefined' && deps.computerV2Entry.cancel();
  const context = deps.activeComputerAssist;
  if (!context) {
    // 停在「窗口正在移动」上的准备阶段也没有上下文：先叫停等待对象，让置前循环立刻退出、不再发出
    // 任何置前请求，再按停止收尾。:5979 已经中止授权，这一步必须在同一次同步执行里做完。
    const parkedWait = deps.activeComputerStartupWait;
    if (parkedWait) { parkedWait.cancel(reason); deps.clearActiveComputerTargetCapture(parkedWait.capture); }
    if (preparingCancelled) deps.publishComputerAssistStatus(browserOpenIssued ? 'uncertain' : reason === 'time_limit' ? 'expired' : 'stopped',
      browserOpenIssued ? '网址打开请求可能已经发出；已停止，不自动重试，请自行查看浏览器。'
        : reason === 'user_stopped' ? '你已停止任务：本次停留在准备阶段，没有发出任何输入。'
          : '任务准备已停止，未发出输入。');
    // 没有活动任务时也必须给出终止反馈：否则界面会一直停在上一轮任务的残留状态上，
    // 用户点"立即停止"看起来毫无反应（观察到的真实问题）。
    else deps.publishComputerAssistStatus('stopped', reason === 'user_stopped'
      ? '当前没有正在运行的任务（上一次任务已结束或在应用重启前中止）；已清空上一次任务的显示。'
      : '当前没有正在运行的任务；已清空上一次任务的显示。');
    return { ok: true, cancelled: Boolean(preparingCancelled || ownedDraftCancelled) };
  }
  deps.stopAutoResume(context, 'cancelled');
  if (context.cancelled) return context.cancelPromise || { ok: true, cancelled: true };
  const issuedUnverified = context.inputInFlight || context.activationUnverified === true;
  deps.logComputerDiagnostic(context, 'task_cancel', { reason, origin: stopOrigin, status: issuedUnverified ? 'uncertain' : 'stopped',
    generation: context.session?.get?.()?.generation, inputInFlight: context.inputInFlight });
  if (issuedUnverified) context.terminalStatus = 'uncertain';
  // A cancel that leaves nothing in flight still ends the task: without a terminal state the run
  // falls through to the generic 'cancelled' abort and the reason (deadline / user stop) is lost.
  // The issued-input verdict written above always wins, and an already settled safety verdict
  // (uncertain / blocked / stopped) is never overwritten here.
  else if (!context.terminalStatus && ['time_limit', 'user_stopped'].includes(reason)) {
    context.terminalStatus = reason === 'time_limit' ? 'expired' : 'stopped';
  }
  context.telemetry?.finish({ ok: false, cancelled: ['user_stopped', 'time_limit'].includes(reason),
    uncertain: issuedUnverified || context.terminalStatus === 'uncertain' });
  context.cancelled = true;
  context.fieldScopes?.clear();
  context.inputSourceGate?.dispose(); context.inputMarker = 0;
  deps.releaseComputerWindowLease(context);
  context.session.cancel(reason);
  clearTimeout(context.deadlineTimer);
  context.abortController?.abort();
  context.toolAbortController?.abort();
  context.resumeAbortController?.abort();
  if (context.observation) context.observation.dataUrl = '';
  context.observation = null;
  context.mapping = null;
  context.uiaSnapshotToken = '';
  deps.clearActiveComputerTargetCapture();
  deps.clearComputerSelectableWindows();
  deps.desktopToolTargets.clear();
  deps.desktopToolSnapshots.clear();
  const sessionId = context.sessionId;
  deps.cancelActiveDesktopToolRequest(reason);
  deps.publishComputerAssistStatus(issuedUnverified ? 'uncertain' : reason === 'time_limit' ? 'expired' : 'stopped',
    issuedUnverified ? '输入或置前已发出且结果尚未核实；已阻断后续动作，请手动核对目标窗口。'
      : reason === 'user_stopped' ? '你已停止任务：后续动作已阻断；已经发出的输入无法撤回，请核对目标窗口。'
        : '电脑协助已停止。');
  context.cancelPromise = (async () => {
    if (deps.backendReady && deps.appToken && sessionId) {
      const scope = deps.createComputerResourceLifecycle({ signal: new AbortController().signal,
        expiresAtMs: Date.now() + 5000, current: () => true });
      try {
        const response = await scope.wait(signal => deps.requestApi('/app/api/computer/cancel', {
          method: 'POST', body: JSON.stringify({ session_id: sessionId }), timeoutMs: 5000, signal,
        }));
        if (!response?.ok) deps.log('Computer-assist cancellation was not acknowledged', response?.error || 'unknown error');
      } catch { deps.log('Computer-assist cancellation acknowledgement timed out or failed'); }
      finally { scope.dispose(); }
    }
    // Keep the single-task slot occupied until any already-issued helper returns.
    while (context.inputInFlight) await new Promise((resolve) => setTimeout(resolve, 50));
    context.goalEvidence?.clear();
    if (deps.activeComputerAssist === context) deps.activeComputerAssist = null;
    if (deps.tray && !deps.tray.isDestroyed()) deps.tray.setContextMenu(deps.buildTrayMenu());
    return { ok: true, cancelled: true };
  })();
  return context.cancelPromise;
}

  return {
    pauseComputerAssist,
    cancelComputerAssist,
  };
}

module.exports = { createComputerAssistControl };
