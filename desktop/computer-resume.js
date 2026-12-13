'use strict';

// 「继续」的两个续跑函数从 main.js 原样搬出：重拍租约后的续跑，和点「继续」时把目标窗口
// 自己置前、重新观察再放行。行为逐字等价，只有自由标识符改成注入的 deps。
// 依赖全部惰性注入：原生对象与主进程状态只在真正用到时才取值 —— 注册时取值会让 vm 沙箱
// 在未触发的分支上抛 ReferenceError。这两个函数都不改写任何模块级状态，因此没有 setter。
function createComputerResume(deps) {
async function resumeLeaseComputerAssistRaw(context, automatic = false, { verifyCompletedInput = false } = {}) {
  // Only the successful native-input verification branch may renew while its
  // paired tool request is still outstanding. No retry or second input occurs.
  const verifiedHelperReturned = verifyCompletedInput && context.verifyingInput === true && context.inputInFlight === true;
  if (deps.activeComputerAssist !== context || context.cancelled || !context.pauseAcknowledged
      || ((context.inputInFlight || context.toolInFlight) && !verifiedHelperReturned)
      || (automatic && context.manualPause)) return { ok: false };
  if (context.rebindPending) {
    const pending = context.rebindPending;
    context.rebindPending = '';
    // The authorized window is gone. Take over its same-process replacement
    // before the lease or the session generation is used again; the loop below
    // still re-focuses and re-captures, so no stale frame survives.
    deps.log('Computer window rebind on resume', 'cause=resume_' + pending);
    if (!(await deps.rebindComputerApplicationWindow(context, 'resume_' + pending, { requireForeground: false }))) {
      // 改绑失败不等于窗口不会回来（应用可能还在重启）：把待办放回去，下一次点「继续」
      // 仍然先找接替窗口，而不是拿这个已经死掉的租约去跑恢复循环。
      context.rebindPending = pending;
      if (context.manualPause && !context.cancelled) {
        return { ok: false, paused: true, error: '目标窗口还没回来：同一应用里暂时找不到接替窗口，仍然暂停；等窗口出现后再点一次「继续」。' };
      }
      await deps.rejectComputerLeaseRecovery(context);
      return { ok: false, error: '目标窗口已关闭，同一应用里没有可接替的窗口；任务已停止，没有沿用旧坐标。' };
    }
  }
  if (!context.windowLease.live() || !context.session.beginResume()) {
    return { ok: false, error: '没法继续：窗口租约已失效，或这次暂停还没落定；请重新选择窗口再发一次任务。' };
  }
  if (!automatic) { context.manualPause = false; context.manualPauseReason = ''; }
  // 自动重锁（不是「已发出输入的核验」，也没有输入在飞）遇到目标不在前台时不再判死整轮：
  // 先在预算内重新读租约 + 重新置前；预算用完仍不在前台就转成暂停（manualPause），会话还活着，
  // 用户把窗口切回前台点「继续」即可接着做，已发出的输入不会被重放。
  const relaxForeground = automatic && !verifyCompletedInput && !context.inputInFlight && !context.verifyingInput;
  // 正在核验已发出的输入（verifyingInput，输入本身已经没有 native helper 在跑）时，用户拖动窗口
  // 让它一时不在前台同样是几百毫秒到几秒的事：给一份更短、更窄的宽限，落点仍是暂停而不是判死。
  // 输入还在 native 手里（inputInFlight / verifiedHelperReturned）那一路保持原样：只许暂停或 uncertain。
  const verifyForeground = automatic && !verifyCompletedInput && !relaxForeground;
  const foregroundGrace = relaxForeground || verifyForeground;
  // 用户点了「继续」之后的重锁同样是零输入：高亮框起不来、复拍拿不到帧、控制面拒绝这类瞬时失败
  // 不该把整轮判死（2026-10-20 run 7771de62b4bf 就是这样被取消的）。手动这条路不额外延长时间，
  // 只把落点从「取消整轮」改成「保持暂停，把窗口摆好再点继续」。
  const manualGrace = !automatic && !verifyCompletedInput && !context.inputInFlight && !context.verifyingInput;
  const pauseGrace = foregroundGrace || manualGrace;
  const graceReasons = verifyForeground ? deps.LEASE_VERIFY_FOREGROUND_REASONS : deps.LEASE_TRANSIENT_FOREGROUND_REASONS;
  const generation = context.session.get().generation;
  const current = () => deps.activeComputerAssist === context && !context.cancelled && !context.manualPause && !deps.systemScreenLocked && !deps.quitting
    && context.session.get().generation === generation && context.session.get().status === 'resume_pending' && context.windowLease.live();
  deps.publishComputerAssistStatus('resume_pending', '旧提案已作废；正在核验原窗口并重拍，不重复已发出的输入。');
  const resumeBudgetMs = foregroundGrace
    ? Math.min(verifyForeground ? deps.LEASE_VERIFY_FOREGROUND_BUDGET_MS : 15000, deps.LEASE_FOREGROUND_RETRY_BUDGET_MS) : 15000;
  const until = Math.min(Date.now() + resumeBudgetMs, context.session.get().expiresAtMs);
  const resumeScope = deps.createComputerResumeWait(context, generation), wait = resumeScope.wait;
  let focusAttempted = false;
  let rebuildAttempted = false;
  let transientFailure = '';
  let loggedForeground = '';
  let focusNoticeShown = false;
  // 这条循环以前有十几处静默 break：2026-10-20 那次日志里 resume_check 全是 ok、8 秒就整轮取消，
  // 事后完全无法复盘是哪一处退出的。现在每个出口都必须留下名字；可恢复的出口同时置 transientFailure，
  // 让它落到循环后的「转暂停」分支而不是判死整轮。
  const stopResume = (reason, recoverable) => {
    deps.logComputerDiagnostic(context, 'resume_check', { ok: false, reason, generation });
    if (pauseGrace) transientFailure = recoverable ? reason : '';
  };
  // 保持暂停时要说清是哪种瞬时失败，别一律说成「不在前台」。
  const pauseText = reason => (reason === 'overlay_failed'
    ? '目标窗口上的高亮框这次没能起来（窗口跨两块缩放不同的屏幕时最容易出现）；把它切到前台点「继续」，任务不会自己重放已发的输入。'
    : reason === 'capture_failed'
      ? '目标窗口这次没拍到画面；把窗口摆稳点「继续」，任务不会自己重放已发的输入。'
      : reason === 'binding_changed' || reason === 'control_resume_failed'
        ? '目标窗口刚才还在变；等它停稳点「继续」，任务不会自己重放已发的输入。'
        : '目标窗口不在前台：把它切回前台后点「继续」，任务不会自己重放已发的输入。');
  while (current() && Date.now() < until) {
    if (!deps.sameDisplayFingerprint(context.binding.displayFingerprint, deps.getComputerDisplaySnapshot())) {
      deps.logComputerDiagnostic(context, 'resume_check', { ok: false, reason: 'display_changed', generation }); break;
    }
    if (!(await wait(() => deps.computerV2Entry.verifyGrant(context.authorization)))) {
      deps.logComputerDiagnostic(context, 'resume_check', { ok: false, reason: 'task_scope_expired', generation }); break;
    }
    // Manual resume anchors to the last approved HWND, not whichever app is
    // foreground now. Re-read geometry before focus; old coordinates stay dead.
    let first = await wait(() => deps.readComputerWindowLease(context, { discover: automatic }));
    if (!current()) return { ok: false, cancelled: true };
    let identity = await wait(signal => deps.readWindowAppIdentity(first.ok ? first.target.sourceId : context.binding.sourceId, { signal,
      scriptPath: deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-app-identity.ps1') : deps.path.join(__dirname, 'windows-app-identity.ps1') }));
    if (!current()) return { ok: false, cancelled: true };
    if (first.ok && !first.target.foreground) {
      // 换了窗口/实例不是瞬时失败：自动重锁同样不跟随，照旧 break 并 reject。
      if (first.target.handle !== context.binding.handle) {
        deps.logComputerDiagnostic(context, 'resume_check', { ok: false, reason: 'lease_identity_changed', generation });
        // 自动重锁按 discover 读租约，句柄被系统重建时这里先看到新句柄（窗口还常不在前台）：
        // 身份与标题仍是同一个窗口就换租约重来，真是别的窗口照旧不跟随。
        if (!verifiedHelperReturned && !rebuildAttempted) {
          rebuildAttempted = true;
          const rebuilt = await deps.adoptRebuiltComputerWindowLease(context, { wait });
          if (!current()) break;
          if (rebuilt.ok) continue;
        }
        transientFailure = ''; break;
      }
      // 带着已发出输入的核验来的（verifyCompletedInput）不许重试置前：那一路只允许保持暂停或 uncertain。
      if (automatic && !foregroundGrace) { stopResume('input_in_flight', false); break; }
      const candidate = context.windowLease.focusCandidate(first, identity);
      if (!candidate.ok) {
        deps.logComputerDiagnostic(context, 'resume_check', { ok: false, reason: candidate.status, generation });
        if (!(foregroundGrace && graceReasons.has(candidate.status))) { stopResume(candidate.status, manualGrace && graceReasons.has(candidate.status)); break; }
        transientFailure = candidate.status;
        await new Promise(resolve => setTimeout(resolve, deps.LEASE_FOREGROUND_RETRY_MS));
        continue;
      }
      // 核验期间也要允许重新置前，否则用户拖走的窗口永远回不来。
      if (!focusAttempted || foregroundGrace) {
        focusAttempted = true;
        const t = first.target;
        if (!focusNoticeShown) { focusNoticeShown = true; deps.publishComputerAssistStatus('resume_pending', '已核验原窗口身份和新位置；正在自动置前，再取新画面继续。'); }
        const focused = await wait(() => deps.runWindowsInputScript('focus', { handle: t.handle, processId: t.processId, title: t.title }, {
          action: { expectedWindowRect: t.windowRect, expectedClientRect: t.clientRect, expectedDpi: t.dpi,
            lease: context.windowLease.inputProof() }, timeoutMs: Math.max(1, Math.min(5000, until - Date.now())),
        }));
        const focusReason = focused.ok ? 'ok' : deps.computerFocusFailureReason(focused);
        deps.logComputerDiagnostic(context, 'resume_check', { mode: 'focus', ok: focused.ok, reason: focusReason, generation });
        if (!current()) return { ok: false, cancelled: true };
        if (!focused.ok && (focused.uncertain || !['target_focus_denied', 'rejected'].includes(focusReason))) {
          // 置前被系统拒绝/超时这类瞬时失败：还有预算就再试一次，别把整轮判死。
          if (!(foregroundGrace && graceReasons.has(focusReason))) { stopResume(focusReason, manualGrace && graceReasons.has(focusReason)); break; }
          transientFailure = focusReason;
          await new Promise(resolve => setTimeout(resolve, deps.LEASE_FOREGROUND_RETRY_MS));
          continue;
        }
      }
      first = await wait(() => deps.readComputerWindowLease(context));
      if (!current()) return { ok: false, cancelled: true };
      if (!first.ok) { stopResume('lease_unavailable', true); break; }
      if (!first.target.foreground) {
        if (loggedForeground !== 'target_not_foreground') {
          loggedForeground = 'target_not_foreground';
          deps.logComputerDiagnostic(context, 'resume_check', { ok: false, reason: 'target_not_foreground', generation });
        }
        transientFailure = 'target_not_foreground';
        // 手动「继续」按原来的 150ms 等用户自己切回来；自动重锁/核验宽限按固定节奏重试置前，最多到 until。
        await new Promise(resolve => setTimeout(resolve, foregroundGrace ? deps.LEASE_FOREGROUND_RETRY_MS : 150));
        continue;
      }
      transientFailure = ''; loggedForeground = '';
    }
    const inputStartedAtMs = verifiedHelperReturned ? context.inputStartedAtMs : undefined;
    let check = context.windowLease.evaluate(first, identity, { inputStartedAtMs });
    deps.logComputerDiagnostic(context, 'resume_check', { ok: check.ok, reason: check.ok ? 'ok' : check.status, generation });
    if (check.status === 'popup_not_causal' && verifiedHelperReturned && Date.now() < inputStartedAtMs + 2000) {
      await new Promise(resolve => setTimeout(resolve, 150)); continue; // Let the bounded native event queue arrive.
    }
    // 点击之后微信换窗（新窗口抢走前台）时租约按设计拒绝跟随，但输入已经发出去了：
    // 保持暂停等用户点「继续」，重拍而不重放，别用 uncertain 判死整轮（同 :3395 的处理）。
    if (!check.ok && check.status === 'lease_identity_changed' && verifiedHelperReturned
        && deps.deferComputerPostInputObservation(context)) return { ok: false, paused: true, reobserveRequired: true };
    if (!current()) break;
    if (!check.ok) {
      // 句柄被系统重建（跨缩放显示器搬窗）时，只有没有任何输入在飞才按"同一个窗口被重建"重建租约，
      // 然后回到循环顶部用新租约重读、重新置前、重拍、继续——下面这段收尾一字不改。
      // 一次恢复只重建一次：新句柄仍报身份变化就按原来的出口处理，不许在这里空转重建租约。
      if (check.status === 'lease_identity_changed' && !verifiedHelperReturned && !rebuildAttempted) {
        rebuildAttempted = true;
        const rebuilt = await deps.adoptRebuiltComputerWindowLease(context, { wait });
        if (!current()) break;
        if (rebuilt.ok) continue;
      }
      // 前台/焦点类瞬时失败还有预算就回循环顶部重读租约 + 重新置前；
      // 预算用尽（或本来就不是瞬时）统一在这里留下出口名字，再决定是暂停还是判死。
      const transient = foregroundGrace && graceReasons.has(check.status);
      if (transient && Date.now() < until) {
        transientFailure = check.status;
        await new Promise(resolve => setTimeout(resolve, deps.LEASE_FOREGROUND_RETRY_MS));
        continue;
      }
      stopResume(check.status, transient);
      break;
    }
    if (check.confirmationRequired && !(await deps.confirmComputerPopupScope(context, first, current, inputStartedAtMs, check.creationSequence, wait))) { stopResume('popup_confirmation_declined', false); break; }
    await new Promise(resolve => setTimeout(resolve, 300));
    const second = await wait(() => deps.readComputerWindowLease(context, { discover: true }));
    if (!current()) break;
    if (!second.ok) { stopResume('lease_unavailable', true); break; }
    if (deps.frameKey(first) !== deps.frameKey(second)) continue; // Wait for settling within the original bounded deadline.
    const windows = await wait(() => deps.getInspectableWindowSources({ fresh: true }));
    const source = windows.find(row => deps.parseWindowSourceHandle(row.id) === second.target.handle && row.name === second.target.title);
    if (!current()) break;
    if (deps.findBlockedWindowSource(windows, deps.preferences.screenBlockedWindowKeywords)) { stopResume('window_blocked', false); break; }
    if (!source) { stopResume('window_source_unavailable', true); break; }
    if (!context.windowLease.commit(second, identity, { inputStartedAtMs, confirmed: check.confirmationRequired,
      expectedCreationSequence: check.creationSequence }).ok) { stopResume('lease_commit_failed', true); break; }
    const provisional = Object.freeze({ ...context.binding, sourceId: source.id, handle: second.target.handle, title: second.target.title });
    // 暂停期间你把窗口拖到了另一块屏（缩放不同）：身份、标题、客户区像素尺寸都没变，
    // 只是 displayId/dpi 变了。这一帧马上就是全新截图，旧坐标不会复用，所以允许跨屏重锚；
    // 拿到新帧之后的两处核验（下面 :227/:233）仍然按默认口径，任何漂移都要重拍。
    const captured = await wait(() => deps.captureComputerWindowObservation(source.id, { leaseBinding: provisional,
      expectedProcessId: identity.processId, expectedTitle: second.target.title, requireForeground: true,
      allowDisplayMove: true }),
      captured => { if (captured?.observation) captured.observation.dataUrl = ''; });
    resumeScope.track(captured.observation);
    if (!captured.ok || !current()) {
      if (captured.observation) captured.observation.dataUrl = '';
      deps.logComputerDiagnostic(context, 'resume_check', { ok: false, reason: captured.status || 'capture_failed', generation });
      if (current() && verifiedHelperReturned && second.target.handle === context.binding.handle
          && second.target.handle === context.windowLease.root.handle
          && ['target_changed', 'capture_failed', 'mapping_failed', 'busy'].includes(captured.status)
          && deps.deferComputerPostInputObservation(context)) return { ok: false, paused: true, reobserveRequired: true };
      // 抓不到新画面一律算瞬时（没有发出任何输入，暂停比判死安全）：具体 status 已在上一条日志里。
      // 真机 2026-10-23 run d50e414d6a8a：跨屏搬窗之后 commit 还是通过的，真正拒绝的是截图前
      // 那道租约核验（evaluate 报 lease_identity_changed）——重拍永远拿不到帧，用户点几次「继续」
      // 都是同一句。这时按 :168 那套一模一样的守卫重建一次租约（身份、标题、进程、可见性、
      // 授权范围一条都不放宽，而且没有任何输入在飞），再回循环顶部用新租约重读、重新置前、重拍。
      // 一次恢复只重建一次：新租约仍旧过不去就按原来的出口暂停，不在这里空转。
      if (current() && !verifiedHelperReturned && !rebuildAttempted && captured.leaseStatus === 'lease_identity_changed') {
        rebuildAttempted = true;
        const rebuilt = await deps.adoptRebuiltComputerWindowLease(context, { wait });
        if (!current()) break;
        if (rebuilt.ok) continue;
      }
      if (current() && (relaxForeground || manualGrace)) transientFailure = 'capture_failed';
      break;
    }
    deps.computerOverlay.dispose();
    // 高亮框起不来是零输入失败，而且多半是上一扇框还没拆干净：给一次重试再判定。
    let overlayReady = false;
    for (let attempt = 1; attempt <= 2 && !overlayReady && current(); attempt++) {
      overlayReady = Boolean(await wait(() => deps.computerOverlay.start(captured.binding, context.session.get().expiresAtMs)));
      if (!overlayReady && attempt < 2 && current()) await new Promise(resolve => setTimeout(resolve, deps.LEASE_FOREGROUND_RETRY_MS));
    }
    if (!overlayReady || !current()) {
      captured.observation.dataUrl = '';
      const overlayFailure = typeof deps.computerOverlay.failureReason === 'function' ? deps.computerOverlay.failureReason() : '';
      deps.log('Computer overlay unavailable', 'reason=' + (overlayFailure || 'unknown'));
      stopResume('overlay_failed', true); break;
    }
    if (!current() || !(await wait(() => deps.inspectComputerTargetBinding(captured.binding, { requireForeground: true }))).ok || !current()) {
      captured.observation.dataUrl = ''; stopResume('binding_changed', true); break;
    }
    const response = await wait(signal => deps.requestApi('/app/api/computer/control', { method: 'POST', signal,
      body: JSON.stringify({ session_id: context.sessionId, generation, operation: 'resume',
        reason: second.target.handle !== context.binding.handle ? 'window_scope' : automatic ? 'window_refresh' : 'user', observation: captured.observation.dataUrl }), timeoutMs: 5000 }));
    if (!response?.ok || !current() || !(await wait(() => deps.inspectComputerTargetBinding(captured.binding, { requireForeground: true }))).ok
        || !current() || !context.session.resume(deps.crypto.randomBytes(24).toString('hex'), generation, captured.binding.sourceId)) {
      captured.observation.dataUrl = ''; stopResume('control_resume_failed', true); break;
    }
    if (context.observation) context.observation.dataUrl = '';
    context.binding = captured.binding; context.mapping = captured.mapping; context.observation = captured.observation;
    context.observationToken = context.session.get().observationToken; context.observationCapturedAtMs = Date.now();
    context.pausePromise = null; context.pauseAcknowledged = false;
    if (!deps.recordComputerTextObservation(context)) { await deps.rejectComputerLeaseRecovery(context); return { ok: false }; }
    deps.publishComputerAssistStatus('running', '当前授权窗口新观察帧已核验，模型将重新判断下一步。'); deps.publishComputerTaskPreview(context);
    return { ok: true };
  }
  // 预算用尽却一次失败都没记到（例如画面一直在变、frameKey 始终对不上）同样是瞬时：
  // 保持暂停交回用户，而不是判死整轮。
  if (!transientFailure && foregroundGrace && Date.now() >= until && !context.cancelled && !context.terminalStatus) {
    stopResume('resume_timeout', true);
  }
  if (context.manualPause && !context.cancelled) return { ok: false, paused: true };
  // 自动重锁 / 核验输入期间的宽限：前台/焦点这类瞬时失败把重试预算用完了，就保持暂停把它交回用户
  // （切回前台点「继续」即可接着做，不重放已发出的输入），而不是判死整轮。身份/显示器/授权/
  // 弹窗因果这些非瞬时分支在循环里已经 break（transientFailure 为空），照旧 reject。
  if (pauseGrace && transientFailure && !context.cancelled && !context.terminalStatus
      && deps.activeComputerAssist === context && !context.manualPause
      && context.session.get().generation === generation
      && ['resume_pending', 'paused', 'pause_requested'].includes(context.session.get().status)) {
    context.session.settlePause();
    context.session.deferResume();
    context.manualPause = true;
    context.manualPauseReason = transientFailure;
    context.observationToken = ''; context.uiaSnapshotToken = '';
    if (context.observation) context.observation.dataUrl = '';
    deps.computerTaskPreview.clear(); deps.desktopToolSnapshots.clear();
    deps.logComputerDiagnostic(context, 'pause_state', { ok: false, reason: transientFailure,
      status: context.session.get().status, generation });
    deps.publishComputerAssistStatus('paused', pauseText(transientFailure));
    return { ok: false, paused: true };
  }
  await deps.rejectComputerLeaseRecovery(context);
  return { ok: false, error: '原窗口或重拍租约无法安全核验；已停止，没有沿用旧坐标。' };
}

async function resumeComputerAssist() {
  // 每次点「继续」都留一条：连点几次、当时卡在哪个状态，日志要能直接回答，不靠猜。
  deps.log('Computer resume requested', 'hasContext=' + (deps.activeComputerAssist ? 1 : 0) + '; alreadyWaiting=' + (deps.activeComputerAssist?.resumeWaitScope ? 1 : 0) + '; status=' + (deps.activeComputerAssist?.session?.get?.().status || 'none'));
  // 停在「窗口正在移动」上的准备阶段还没有任务上下文：唤醒等待里的置前循环就是「继续」的全部含义，
  // 不伪造 session、不走 resume_pending，也不重放任何输入。
  if (!deps.activeComputerAssist && deps.activeComputerStartupWait) {
    deps.activeComputerStartupWait.wake();
    return { ok: true };
  }
  const context = deps.activeComputerAssist;
  if (context?.authorization?.documentScope) {
    await deps.cancelComputerAssist('document_resume_denied');
    return { ok: false, error: '只读新文档任务不能恢复旧范围，请重新发起。' };
  }
  // 准备阶段按下的暂停没有引擎会话可恢复：这里只清标记并放行准备流程，
  // 绝不走 resume_pending / resumeLeaseComputerAssist（那时还没请求过模型）。
  // 必须排在 windowLease 分支前面：准备阶段可能已经拿到窗口租约。
  if (context?.preparing && context.preparationPaused) {
    context.preparationPaused = false;
    const resumePreparation = context.resolvePreparationPause;
    context.resolvePreparationPause = null;
    context.preparationPausePromise = null;
    deps.publishComputerAssistStatus('running', '准备阶段已继续：正在请求模型并准备发出输入。');
    deps.log('Computer preparation resumed', 'reason=user_resumed');
    if (resumePreparation) resumePreparation();
    return { ok: true, resumed: true };
  }
  if (context?.windowLease) return deps.resumeLeaseComputerAssist(context);
  if (!context || context.cancelled || !context.pauseAcknowledged || context.inputInFlight) {
    return { ok: false, error: '任务尚未安全暂停或已结束。' };
  }
  // 连点两次「继续」不该报错：第一次已经进入等待循环，第二次只是同一件事。
  if (context.resumeWaitScope) return { ok: true };
  if (!context.session.beginResume()) return { ok: false, error: '任务尚未安全暂停或已结束。' };
  const generation = context.session.get().generation;
  deps.publishComputerAssistStatus('resume_pending', '正在把目标窗口切到前台并重新观察…');
  const until = Math.min(Date.now() + 15_000, context.session.get().expiresAtMs);
  const scope = deps.createComputerResumeWait(context, generation), wait = scope.wait;
  // 2026-10-20 真机 T2：点「继续」的人此刻正看着工作台，目标窗口必然不在前台，原来只能靠
  // 人手在 15 秒内切回去。这里和开始任务、确认后恢复、多应用租约共用同一个 focus 原语
  // 自己置前——只置前，不发任何输入；置前失败也只是继续轮询，前台闸门一个都不松。
  let focusAttempts = 0, nextFocusAt = 0, focusBlocked = false;
  try {
  while (Date.now() < until && deps.activeComputerAssist === context && !context.cancelled
      && context.session.get().status === 'resume_pending') {
    if (!focusBlocked && focusAttempts < deps.COMPUTER_RESUME_FOCUS_ATTEMPTS && Date.now() >= nextFocusAt) {
      focusAttempts += 1;
      nextFocusAt = Date.now() + deps.COMPUTER_RESUME_FOCUS_INTERVAL_MS;
      // 暂停期间你拖过窗口，录制矩形就过期了；focus 原语按矩形逐像素比对，所以先重读几何。
      // 只有纯移动会被重新锚定（describeComputerTargetDrift 决定），换窗仍按 terminal 处理。
      const holder = { binding: context.binding };
      const focused = await wait(() => deps.attemptComputerStartupFocus(holder));
      if (holder.binding !== context.binding) context.binding = holder.binding;
      deps.logComputerDiagnostic(context, 'resume_check', { mode: 'focus', ok: focused.ok === true,
        reason: focused.ok === true ? 'ok' : deps.computerFocusFailureReason(focused.result), generation });
      focusBlocked = focused.terminal === true;
    }
    // 同一个理由：这一支下面紧跟着就是全新截图，跨屏移动允许重锚；截图之后只用新 binding。
    const checked = await wait(() => deps.inspectComputerTargetBinding(context.binding, { requireForeground: true, allowDisplayMove: true }));
    if (checked.ok) {
      if (checked.displayChanged) deps.logComputerDiagnostic(context, 'resume_check', { ok: true, reason: 'display_reanchored', generation });
      const captured = await wait(() => deps.captureComputerWindowObservation(context.binding.sourceId, {
        expectedBinding: context.binding, expectedProcessId: context.binding.processId,
        expectedTitle: context.binding.title, requireForeground: true, allowDisplayMove: true,
      }), captured => { if (captured?.observation) captured.observation.dataUrl = ''; });
      scope.track(captured.observation);
      if (!captured.ok) {
        await deps.cancelComputerAssist(captured.status || 'resume_capture_failed');
        return { ok: false, error: captured.error || '继续时重新截图失败；任务已停止。' };
      }
      if (deps.activeComputerAssist !== context || context.cancelled
          || context.session.get().generation !== generation || context.session.get().status !== 'resume_pending') {
        captured.observation.dataUrl = '';
        return { ok: false, cancelled: true };
      }
      if (!deps.computerOverlay.windows().length) {
        const decorated = await wait(() => deps.computerOverlay.start(captured.binding, context.session.get().expiresAtMs));
        if (!decorated || deps.activeComputerAssist !== context || context.cancelled || context.session.get().generation !== generation) {
          captured.observation.dataUrl = ''; await deps.cancelComputerAssist('decoration_unavailable');
          return { ok: false, error: '目标标识无法恢复，没有继续任务。' };
        }
      }
      // Keep the local input gate closed until the Python agent acknowledges this generation.
      const response = await wait(signal => deps.requestApi('/app/api/computer/control', {
        method: 'POST', signal, body: JSON.stringify({ session_id: context.sessionId, generation,
          operation: 'resume', observation: captured.observation.dataUrl }), timeoutMs: 5000,
      }));
      if (!response?.ok || deps.activeComputerAssist !== context || context.cancelled
          || !context.session.resume(deps.crypto.randomBytes(24).toString('hex'), generation)) {
        captured.observation.dataUrl = '';
        await deps.cancelComputerAssist('resume_not_acknowledged');
        return { ok: false, error: '继续握手未完成；任务已停止。' };
      }
      if (context.observation) context.observation.dataUrl = '';
      context.observation = captured.observation;
      context.binding = captured.binding;
      context.mapping = captured.mapping;
      context.observationCapturedAtMs = Date.now();
      context.observationToken = context.session.get().observationToken;
      context.pausePromise = null;
      context.pauseAcknowledged = false;
      deps.publishComputerAssistStatus('running', '已取得新窗口截图，正在重新判断下一步。');
      deps.publishComputerTaskPreview(context);
      return { ok: true };
    }
    if (checked.status !== 'target_not_foreground') {
      await deps.cancelComputerAssist(checked.status || 'target_changed');
      return { ok: false, error: checked.error || '目标已变化；请重新选窗授权。' };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (deps.activeComputerAssist === context && context.session.get().status === 'resume_pending') {
    // No model was resumed; retain the acknowledged pause generation.
    context.session.pause('resume_focus_timeout');
    context.pausePromise = null;
    context.pauseAcknowledged = false;
    await deps.pauseComputerAssist('resume_focus_timeout');
  }
  return { ok: false, error: '尚未切回原目标，任务保持暂停。' };
  } catch {
    if (deps.activeComputerAssist === context && !context.cancelled && context.session.get().generation === generation) {
      void deps.cancelComputerAssist('resume_verification_failed');
    }
    return { ok: false, error: '恢复已取消或核验超时，没有继续输入。' };
  } finally { scope.dispose(); if (context.resumeWaitScope === scope) context.resumeWaitScope = null; }
}

  return {
    resumeLeaseComputerAssistRaw,
    resumeComputerAssist,
  };
}

module.exports = { createComputerResume };
