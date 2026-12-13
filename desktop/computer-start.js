'use strict';

// 电脑协助的一次性启动编排整段从 main.js 原样搬出：函数体除自由标识符改成注入的 deps 之外
// 逐字未动。依赖全部惰性注入 —— 注册时取值会把 electron 原生能力和主进程状态提前读一遍，
// 而这些分支只在真正开始任务时才需要。activeComputerAssist / computerNativeDialogDepth /
// computerStartupFocusInProgress 仍是 main.js 的模块级状态（别的清理与刷新路径要读写它们），
// 所以这三个用 getter + setter 成对注入，不把状态搬进本模块。
function createComputerStart(deps) {
async function startComputerAssist(payload, authorization = null) {
  if (!deps.backendReady || !deps.appToken) return { ok: false, error: '机器人服务尚未就绪；当前模型不可用。' };
  if (deps.systemScreenLocked || deps.quitting) return { ok: false, error: '系统已锁屏或应用正在退出。' };
  if (deps.computerOwnedDraftHost.isBusy() || deps.activeComputerAssist || deps.computerStartupFocusInProgress || deps.screenAnalysisRequestInProgress || deps.activeScreenAssistRun) {
    return { ok: false, error: '屏幕观察或电脑协助任务正在运行；请先停止当前任务。' };
  }
  const captureId = String(payload?.captureId || '');
  const task = typeof payload?.task === 'string' ? payload.task.trim() : '';
  const maxSteps = payload?.maxSteps;
  const maxDurationSeconds = payload?.maxDurationSeconds;
  const capture = deps.activeComputerTargetCapture;
  if (authorization && (!deps.computerV2Entry.isGrantCurrent(authorization)
      || capture?.binding?.v2Grant !== authorization
      || authorization.taskDigest !== deps.crypto.createHash('sha256').update(task).digest('hex')
      || authorization.maxSteps !== maxSteps || maxDurationSeconds > authorization.maxDurationSeconds)) {
    return { ok: false, error: '新版任务授权无效，没有开始操作。' };
  }
  if (!capture || capture.captureId !== captureId || capture.expiresAtMs <= Date.now() || capture.consumed || capture.starting) {
    deps.clearActiveComputerTargetCapture();
    return { ok: false, error: '目标窗口截图已过期或已使用；请重新选窗并截取。' };
  }
  if (!task || task.length > 1000 || !Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 40
      || !Number.isInteger(maxDurationSeconds) || maxDurationSeconds < 1 || maxDurationSeconds > 600) {
    return { ok: false, error: '请填写任务、1–40 步和 1–600 秒的有效上限。' };
  }
  if (!deps.mainWindow || deps.mainWindow.isDestroyed() || !deps.mainWindow.isVisible()) {
    return { ok: false, error: '请先保持工作台可见，再开始电脑协助。' };
  }
  let context = null, firstObservation = null, onAuthorizationAbort = null;
  const lifecycle = authorization ? deps.createComputerResourceLifecycle({ signal: authorization.signal,
    expiresAtMs: authorization.expiresAtMs, current: () => deps.computerV2Entry.isGrantCurrent(authorization)
      && !deps.systemScreenLocked && !deps.quitting && (!context || deps.activeComputerAssist === context && !context.cancelled) }) : null;
  const telemetry = deps.computerTaskTelemetry.begin();
  const finish = result => { telemetry?.finish(result); return result; };
  const wait = (operation, releaseLate) => lifecycle ? lifecycle.wait(operation, releaseLate) : operation();
  const measure = (stage, operation, releaseLate) => telemetry
    ? telemetry.measure(stage, () => wait(operation, releaseLate)) : wait(operation, releaseLate);
  try {
    const initialCheck = await measure('targetCheckMs', () => deps.inspectComputerTargetBinding(capture.binding, { requireForeground: false }));
    if (!initialCheck.ok) {
      deps.clearActiveComputerTargetCapture(capture);
      return finish({ ok: false, error: initialCheck.error || '目标窗口已变化，请重新截取。' });
    }
    capture.starting = true;
    deps.computerNativeDialogDepth += 1;
    let confirmation;
    try {
      confirmation = authorization ? { response: deps.computerV2Entry.isGrantCurrent(authorization) ? 0 : 1 }
        : await measure('confirmationMs', () => deps.dialog.showMessageBox(deps.mainWindow, {
      type: 'warning',
      title: '确认开始受限电脑协助',
      message: `授权鲸鱼娘在“${capture.binding.title}”中执行这项任务？`,
      detail: [
        `任务：\n${task}`,
        `上限：最多 ${maxSteps} 步或 ${maxDurationSeconds} 秒，以先到者为准。`,
        '工作台会把这一个窗口的初始截图及每步后的新截图发送给当前配置的模型服务商；截图与过程不写入聊天历史、附件库或长期记忆。',
        '窗口必须保持可见并在前台。本任务内经原生核实的搜索、定位、导航及普通草稿编辑可连续执行；用途不明的字段须确认，许可只在本任务同一字段和上下文中有效。发送、保存、提交、删除及含义不明的回车仍须确认；已核实搜索框回车属于搜索导航。付款/转账、密码、提权、命令、安装卸载、关机重启仍拒绝。',
        '切回工作台或桌宠会暂停；点击继续后会核验原窗口新位置并尝试自动置前、重拍，不能安全核验时停止。窗口变化、遮挡或结果不确定不会自动重试输入。输入一经发出无法撤回。',
        '请确认画面没有密码、验证码、支付信息、私聊或其他不希望交给模型服务商的数据。',
      ].join('\n\n'),
        buttons: ['开始这一次任务', '取消'], defaultId: 1, cancelId: 1, noLink: true,
      }));
    } finally {
      deps.computerNativeDialogDepth = Math.max(0, deps.computerNativeDialogDepth - 1);
    }
    if (confirmation.response !== 0 || deps.systemScreenLocked || (authorization && !deps.computerV2Entry.isGrantCurrent(authorization)) || capture !== deps.activeComputerTargetCapture
        || capture.expiresAtMs <= Date.now()) {
      deps.clearActiveComputerTargetCapture(capture);
      return finish({ ok: false, cancelled: true, error: '没有启动电脑协助。' });
    }
    const focusFallbackText = 'Windows 不允许安全地将目标窗口置于前台。';
    capture.consumed = true;
    const focusResult = authorization?.documentScope ? { ok: true } : await measure('focusMs', async () => {
      // A late native focus operation must keep the input gate busy until it
      // actually settles. Logical cancellation does not retract issued focus.
      // The flag covers the whole retry loop, not one attempt: the next attempt is
      // another issued focus, and the gate must not open between two of them.
      deps.computerStartupFocusInProgress = true;
      try {
        let lastResult = null;
        // Phase 1: a short burst covers the transient case (the window moved a little while the
        // confirmation dialog was up, or Windows refused the foreground once).
        for (let attempt = 1; ; attempt += 1) {
          const focused = await deps.attemptComputerStartupFocus(capture);
          if (focused.ok) return focused.result;
          lastResult = focused.result;
          if (focused.terminal) return { ok: false, error: deps.computerStartupFailureText(lastResult, focusFallbackText) };
          if (attempt >= deps.COMPUTER_STARTUP_FOCUS_ATTEMPTS) break;
          deps.log('Computer startup focus retry', 'attempt=' + attempt + '; reason='
            + deps.computerStartupFocusRetryReason(lastResult) + '; waitMs=' + deps.COMPUTER_STARTUP_FOCUS_RETRY_MS);
          await new Promise((resolve) => setTimeout(resolve, deps.COMPUTER_STARTUP_FOCUS_RETRY_MS));
          // Nothing was sent, but the lock, the capture and the permission may have moved on
          // during the wait; a stale retry stops here instead of reaching the helper again.
          if (deps.systemScreenLocked || capture.expiresAtMs <= Date.now()
              || (authorization && !deps.computerV2Entry.isGrantCurrent(authorization))) {
            return { ok: false, error: deps.computerStartupFailureText(lastResult, focusFallbackText) };
          }
        }
        // Phase 2: the quick retries are spent, so the hand is probably still on the title bar.
        // Park the startup behind a pause instead of failing the run.
        return await deps.awaitComputerStartupFocusSettle(capture, authorization, lastResult, focusFallbackText);
      } finally { deps.computerStartupFocusInProgress = false; }
    });
    if (!focusResult.ok || deps.systemScreenLocked || (authorization && !deps.computerV2Entry.isGrantCurrent(authorization))) {
      deps.clearActiveComputerTargetCapture(capture);
      return finish({ ok: false, ...(focusResult.cancelled ? { cancelled: true } : {}),
        error: focusResult.error || focusFallbackText });
    }
    firstObservation = await measure('firstFrameMs', () => deps.captureComputerWindowObservation(capture.binding.sourceId, {
      expectedBinding: capture.binding,
      expectedProcessId: capture.binding.processId,
      expectedTitle: capture.binding.title,
      requireForeground: true,
    }), value => { if (value?.observation) value.observation.dataUrl = ''; });
    if (!firstObservation.ok) {
      deps.clearActiveComputerTargetCapture(capture);
      return finish({ ok: false, error: deps.computerStartupFailureText(firstObservation, '前台截图无法与已授权目标匹配；没有开始任务。') });
    }
    const sessionId = deps.crypto.randomBytes(24).toString('hex');
    const observationToken = deps.crypto.randomBytes(24).toString('hex');
    const session = deps.createComputerAssistSession({
      sessionId,
      targetWindowId: capture.binding.sourceId,
      maxSteps,
      maxDurationSeconds,
      observationToken,
      ...(authorization ? { expiresAtMs: authorization.expiresAtMs } : {}),
    });
    if (!session) {
      firstObservation.observation.dataUrl = '';
      deps.clearActiveComputerTargetCapture(capture);
      return finish({ ok: false, error: '无法建立安全的电脑协助会话。' });
    }
    const abortController = new AbortController();
    context = {
      sessionId, session, task, binding: firstObservation.binding,
      goalEvidence: deps.preferences.computerTaskRoutingEnabled === true && !authorization?.documentScope
        ? deps.createComputerGoalEvidence({ sessionId, expiresAtMs: session.get().expiresAtMs }) : null,
      mapping: firstObservation.mapping, observation: firstObservation.observation,
      observationCapturedAtMs: Date.now(), observationToken,
      uiaSnapshotToken: '', activeRequestId: '', activeGeneration: 0, cancelled: false, cancelInitiated: false,
      preparing: true, rebindPending: '', rebindPromise: null, watcherRecoveries: 0, watcherFailedAtMs: 0,
      manualPauseReason: '', autoResumeTimer: null, stepRollbacks: 0, stepRefunds: 0, freshInspectionRefusals: 0,
      runValueWriteConsent: null,
      inputInFlight: false, pausePromise: null, pauseAcknowledged: false,
      inputMarker: deps.crypto.randomInt(1, 0x80000000),
      abortController, deadlineTimer: null, telemetry,
    };
    deps.clearActiveComputerTargetCapture(capture);
    deps.clearComputerSelectableWindows();
    deps.activeComputerAssist = context;
    if (authorization) context.authorization = authorization;
    // Anything that aborts the grant signal ends the task as well. Report who did it: the stack of
    // the abort listener includes the frame that called controller.abort(), and without it a pause
    // followed by cancel looked like the user pressed stop (2026-10-18 drag-during-preparation run).
    onAuthorizationAbort = () => {
      if (deps.activeComputerAssist !== context || context.cancelInitiated) return;
      const expiresInMs = authorization.expiresAtMs - Date.now();
      const frames = String(new Error('authorization_abort').stack || '').split('\n').slice(1, 5)
        .map(line => line.trim().replace(/^at\s+/, '')).join(' <- ');
      deps.log('Computer authorization aborted', `expiresInMs=${expiresInMs}; frames=${frames}`);
      void deps.cancelComputerAssist(expiresInMs <= 0 ? 'time_limit' : 'user_stopped');
    };
    authorization?.signal.addEventListener('abort', onAuthorizationAbort, { once: true });
    if (authorization?.signal.aborted) { await deps.cancelComputerAssist('time_limit'); return finish({ ok: false, cancelled: true }); }
    context.deadlineTimer = setTimeout(() => { if (deps.activeComputerAssist === context) void deps.cancelComputerAssist('time_limit'); }, Math.max(0, session.get().expiresAtMs - Date.now()));
    context.deadlineTimer.unref?.();
    let leaseInitialized = false;
    try { leaseInitialized = await measure('leaseMs', () => deps.initializeComputerWindowLease(context), () => deps.releaseComputerWindowLease(context))
      && await measure('leaseMs', () => deps.initializeComputerTaskApplications(context), () => deps.releaseComputerWindowLease(context)); } catch { deps.releaseComputerWindowLease(context); }
    if (!leaseInitialized) {
      const leaseFailure = context.leaseFailure || 'lease_initialization_failed';
      if (deps.activeComputerAssist === context) await deps.cancelComputerAssist('lease_initialization_failed');
      authorization?.signal.removeEventListener('abort', onAuthorizationAbort);
      deps.logComputerDiagnostic(context, 'task_result', { ok: false, reason: leaseFailure });
      return finish({ ok: false, error: deps.computerLeaseFailureMessage(leaseFailure) });
    }
    deps.publishComputerAssistStatus('running', '正在启用非激活目标标识；尚未请求模型。');
    const decorated = await measure('decorationMs', () => deps.computerOverlay.start(context.binding, session.get().expiresAtMs));
    if (!decorated || deps.activeComputerAssist !== context || context.cancelled || !['active'].includes(session.get().status)) {
      if (deps.activeComputerAssist === context) await deps.cancelComputerAssist('decoration_unavailable');
      authorization?.signal.removeEventListener('abort', onAuthorizationAbort);
      return finish({ ok: false, error: '目标标识无法安全启用，或准备已停止；没有请求模型或输入。' });
    }
    // 明确告知"任务已启动"，含目标与预算，便于用户确认任务真的开始了。
    deps.publishComputerAssistStatus('running',
      `任务已启动：目标「${context.binding?.title || '已批准窗口'}」；预算 ${maxSteps} 步 / ${maxDurationSeconds} 秒。正在等待模型判断第一步。`);
    deps.publishComputerTaskPreview(context);
    deps.log('Computer-assist task authorized', `maxSteps=${maxSteps}; maxDurationSeconds=${maxDurationSeconds}`);
    deps.logComputerDiagnostic(context, 'task_start', { generation: 0, remainingMs: Math.max(0, session.get().expiresAtMs - Date.now()) });
    let result;
    try {
      if (authorization?.documentScope && (!(await wait(() => authorization.documentScope.check())) || !(await wait(() => deps.computerV2Entry.verifyGrant(authorization))))) {
        throw new Error('document_scope_changed');
      }
      // 准备阶段按过「暂停」：停在这里等人点「继续」，醒来后重新算剩余时间并重新核验授权；
      // 等待期间被取消、安全停止或到期，走的是同一段取消分支，绝不会在被暂停的情况下发出 start 请求。
      if (context.preparationPaused) {
        deps.log('Computer preparation waiting for resume',
          'remainingSeconds=' + Math.max(0, Math.floor((session.get().expiresAtMs - Date.now()) / 1000)));
        await deps.waitForPreparationResume(context);
        if (deps.activeComputerAssist !== context || context.cancelled || context.terminalStatus) {
          throw new Error('preparation_paused_cancelled');
        }
        context.preparationPaused = false;
      }
      const remainingSeconds = Math.min(maxDurationSeconds, Math.floor((session.get().expiresAtMs - Date.now()) / 1000));
      if (remainingSeconds < 1 || deps.activeComputerAssist !== context || context.cancelled
          || session.get().status !== 'active' || authorization && !deps.computerV2Entry.isGrantCurrent(authorization)) {
        // Say WHY the task never reached the engine - a silent throw here used to surface as
        // the misleading "模型连接中断" and the user could not tell authorization expiry from
        // a network failure.
        deps.log('Computer task scope expired before start', `remainingSeconds=${remainingSeconds}; status=${session.get().status}`);
        throw new Error('task_scope_expired');
      }
      context.preparing = false;
      result = await measure('backendRequestMs', () => deps.requestApi('/app/api/computer/start', {
      method: 'POST',
      body: JSON.stringify({
        screenshot: context.observation.dataUrl,
        task,
        target_title: authorization?.documentScope ? '已批准文本窗口（仅当前可见区域）' : context.binding.title,
        session_id: sessionId,
        max_steps: maxSteps,
        max_duration_seconds: remainingSeconds,
        expires_at_ms: session.get().expiresAtMs,
        ...(authorization?.documentScope ? { observation_only: true } : {}),
        ...(context.goalEvidence ? { structured_coordination: true } : {}),
        ...(context.windowLease ? { window_lease_refresh: true } : {}),
        ...(context.applicationScopes ? { task_applications: [...context.applicationScopes.values()].map(row => ({ ref: row.ref, name: row.app.name })),
          active_app_ref: context.currentAppRef, text_transfer: true } : {}),
        ...(authorization ? { configuration_revision: authorization.recipient.revision } : {}),
      }),
      timeoutMs: Math.min(620_000, maxDurationSeconds * 1000 + 20_000),
      signal: abortController.signal,
    })); } catch (error) {
      // Distinguish "the authorization expired before the engine ever saw the task" from a
      // network break - both used to surface as the same misleading message - and from a stop
      // this process performed itself (the local abort of /app/api/computer/start).
      result = deps.computerTaskAbortResult(context, error);
      // 自己叫停时 error 是本进程 abort 抛出的，它的 message 不是诊断码；停止原因已由
      // stopComputerSessionForSafety 写过 task_stop，这里只标已注册的码，不让诊断退化成 unknown。
      const abortReason = error?.message === 'task_scope_expired' ? 'task_scope_expired'
        : (context.terminalStatus || context.cancelled) ? 'self_stopped' : error?.message;
      deps.logComputerDiagnostic(context, 'task_result', { ok: false, reason: abortReason, status: error?.name,
        cancelled: context.cancelled, uncertain: context.terminalStatus === 'uncertain' });
    }
    deps.logComputerDiagnostic(context, 'task_result', { ok: result?.ok, status: result?.status || result?.outcome,
      cancelled: context.cancelled, uncertain: context.terminalStatus === 'uncertain' || result?.uncertain === true,
      steps: session.get().steps });
    if (lifecycle && !lifecycle.live() && deps.activeComputerAssist === context) await deps.cancelComputerAssist('startup_stopped');
    if (authorization?.documentScope && result?.ok
        && (!(await wait(() => authorization.documentScope.check())) || !(await wait(() => deps.computerV2Entry.verifyGrant(authorization))))) {
      result = { ok: false, error: '结果返回时文档范围已失效；停止续接，不自动重试。' };
    }
    authorization?.signal.removeEventListener('abort', onAuthorizationAbort);
    if (deps.activeComputerAssist !== context || context.cancelled) {
      // A safety stop lands here: the session is cancelled, so the normal terminal
      // publish below never runs. Republish the recorded reason so the workbench shows
      // the actual cause (which policy tier stopped it) instead of a generic message.
      if (context.terminalStatus && context.lastSafetyMessage) {
        deps.publishComputerAssistStatus(context.terminalStatus, String(context.lastSafetyMessage).slice(0, 500));
      }
      return finish({ ok: false, cancelled: true, ...(context.terminalStatus === 'uncertain' ? { uncertain: true, status: 'uncertain' } : {}),
        error: context.lastSafetyMessage ? String(context.lastSafetyMessage).slice(0, 500) : '电脑协助已停止；已经发出的输入请手动核对。' });
    }
    clearTimeout(context.deadlineTimer);
    if (context.goalEvidence) {
      result = context.goalEvidence.finish(result, task, context.session.get().generation);
      context.goalEvidence.clear();
    }
    context.session.finish(['partial', 'needs_user'].includes(result?.outcome) ? result.outcome : result?.ok ? 'completed' : 'failed');
    context.inputSourceGate?.dispose(); context.inputMarker = 0;
    deps.releaseComputerWindowLease(context);
    if (context.observation) context.observation.dataUrl = '';
    context.observation = null;
    context.mapping = null;
    context.uiaSnapshotToken = '';
    deps.computerTaskPreview.clear(); deps.computerOverlay.dispose();
    deps.activeComputerAssist = null;
    // The safety stop records why it stopped in lastSafetyMessage, but the terminal
    // status used to publish only result.error, so the user saw a generic "安全策略拒绝
    // 了这一步" with no cause. Prefer the recorded reason when the session was stopped
    // by policy; fall back to the engine result otherwise.
    const terminalStatus = context.terminalStatus || (result?.outcome === 'partial' ? 'partial'
      : result?.outcome === 'needs_user' ? 'needs_user' : result?.uncertain ? 'uncertain' : result?.ok ? 'completed' : 'failed');
    const terminalMessage = result?.ok
      ? String(result.text || '电脑协助已结束。').slice(0, 500)
      : (context.terminalStatus && context.lastSafetyMessage
        ? String(context.lastSafetyMessage).slice(0, 500)
        : String(result?.error || '电脑协助失败或中断；请核对目标窗口。').slice(0, 500));
    deps.publishComputerAssistStatus(terminalStatus, terminalMessage);
    return finish(result);
  } catch {
    // A stop that lands while the startup is parked is not an uncertain preparation: nothing was in
    // flight there, the wait was the only thing outstanding, and it was cancelled by the stop.
    const stoppedWhileWaiting = capture.stoppedWhileWaiting || '';
    const focusUncertain = deps.computerStartupFocusInProgress && !stoppedWhileWaiting;
    if (context && deps.activeComputerAssist === context) await deps.cancelComputerAssist('startup_stopped');
    return finish({ ok: false, cancelled: true, ...(focusUncertain ? { uncertain: true, status: 'preparation_uncertain' } : {}),
      error: stoppedWhileWaiting ? deps.computerStartupStopText(stoppedWhileWaiting)
        : focusUncertain ? '置前请求可能已发出；准备已停止，请核对窗口，不会重试。' : '截图或会话准备已停止/到期，没有继续请求模型。' });
  } finally {
    telemetry?.finish({ ok: false });
    context?.goalEvidence?.clear();
    context?.fieldScopes?.clear();
    if (onAuthorizationAbort) authorization?.signal.removeEventListener('abort', onAuthorizationAbort);
    lifecycle?.dispose();
    if (firstObservation?.observation) firstObservation.observation.dataUrl = '';
    if (authorization) deps.clearActiveComputerTargetCapture(capture);
  }
}

  return {
    startComputerAssist,
  };
}

module.exports = { createComputerStart };
