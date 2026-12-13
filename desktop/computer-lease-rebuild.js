'use strict';

// 窗口租约的获取 / 释放 / 重建这一族 7 个函数整段从 main.js 原样搬出（批次 4 第十二刀）：
// releaseComputerWindowLease（main.js 2540-2546）、recoverLostComputerWindow（2629-2668）、
// adoptMovedComputerWindow（2718-2761）、initializeComputerWindowLease（2779-2840）、
// refreshComputerWindowLease（2979-3000）、adoptRebuiltComputerWindowLease（3009-3068）、
// awaitComputerStartupFocusSettle（4087-4123），函数体一字未动，只有自由标识符改成注入的 deps。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值，否则会把主进程状态（activeComputerAssist 这个单任务槽、
// activeComputerStartupWait 这个启动等待句柄、computerV2Entry 的授权视图）提前读一遍。
// 43 个自由标识符里只有 activeComputerStartupWait 在段内会被赋值（新等待顶替旧等待、收尾时置空），
// 所以它 getter + setter 成对，其余 42 个只有 getter。
// 段内互调直接调本模块函数名，不走 deps：recoverLostComputerWindow 与 initializeComputerWindowLease
// 里那 4 处 releaseComputerWindowLease、initializeComputerWindowLease 里 1 处 adoptMovedComputerWindow ——
// 走 deps 会绕回 main.js 的同名绑定（那是注入块里的空 const），租约就不再是同一条释放路径了。
// 周边常量（AUTO_RESUME_FIRST_DELAY_MS 2551 / REBIND_DEFERRED_STATUSES 2777 /
// REBUILT_WINDOW_CANDIDATE_LIMIT 3008 / LEASE_AUTO_RELOCK_WAIT_MS / COMPUTER_STARTUP_SETTLE_BUDGET_MS /
// COMPUTER_STARTUP_SETTLE_INTERVAL_MS）留在 main.js —— 这一个函数族经 deps 读它们。

function createComputerLeaseRebuild(deps) {
function releaseComputerWindowLease(context) {
  context?.authorization?.documentScope?.invalidate();
  context?.textFlow?.clear();
  for (const scope of context?.applicationScopes?.values() || []) { scope.lease.invalidate(); scope.watch?.stop(); }
  context?.windowLease?.invalidate(); context?.leaseWatch?.stop();
  if (context) context.leaseReady = false;
}

// 租约说「窗口没了」有两种情况：应用自己换了主窗（可以改绑继续），或窗口真的被关掉（必须停）。
// 改绑只在这条恢复通道里发生，且每次只跑一份；判断依据在 rebindComputerApplicationWindow 里。
function recoverLostComputerWindow(context, cause) {
  if (deps.activeComputerAssist !== context || context.cancelled || context.terminalStatus) return Promise.resolve(false);
  if (context.rebindPromise) return context.rebindPromise;
  if (context.inputInFlight || context.toolInFlight || context.verifyingInput) {
    deps.log('Computer window recovery skipped', 'reason=input_in_flight; cause=' + cause);
    releaseComputerWindowLease(context);
    return deps.cancelComputerAssist(cause).then(() => false);
  }
  if (deps.REBIND_DEFERRED_STATUSES.has(context.session.get().status)) {
    // Paused: the run may not touch the screen right now, and the window that
    // died is not the one the resume handshake would focus. Remember the loss and
    // rebind when the task resumes instead of ending the run here.
    if (context.rebindPending !== cause) {
      context.rebindPending = cause;
      deps.log('Computer window rebind deferred', 'state=' + context.session.get().status + '; cause=' + cause);
      deps.publishComputerAssistStatus('resume_pending', '目标窗口已关闭；窗口回来后会自动找接替窗口、重拍画面并接着做，旧截图作废，不会重放已经发出的输入。');
      // 这是一次「等人」的暂停：用户多半正在别的应用里登录/操作，不看工作台就不知道
      // 要点「继续」。工作台已经在前台时 syncComputerNotification 自己会 dismiss，不会打扰。
      deps.syncComputerNotification('needs_review', '目标窗口已关闭；任务已暂停，窗口回来后会自动继续，不用手动点「继续」。');
    }
    // 登录成功时微信会自己换出主窗，人往往还在微信里或手机上：窗口一回来就自己接上，
    // 倒计时 0.6 秒（AUTO_RESUME_COUNTDOWN_MS）并把「立即停止」留在界面上；人按过暂停（user_paused）的路径不会走到这里。
    // 每次都重挂（已有定时器时 scheduleAutoResume 自己 no-op）：窗口真的在修的时候
    // watcher 会反复报同一个 cause，只挂一次会被后面那几次忘掉。
    deps.scheduleAutoResume(context, deps.AUTO_RESUME_FIRST_DELAY_MS);
    return Promise.resolve(true);
  }
  deps.publishComputerAssistStatus('resume_pending', '目标窗口被关闭；正在同一应用里寻找接替窗口并重拍，旧截图作废，不会重放已经发出的输入。');
  context.rebindPromise = (async () => {
    const rebound = await deps.rebindComputerApplicationWindow(context, cause);
    if (rebound) return true;
    if (deps.activeComputerAssist !== context || context.cancelled) return false;
    releaseComputerWindowLease(context);
    await deps.cancelComputerAssist(cause);
    return false;
  })().finally(() => { context.rebindPromise = null; });
  return context.rebindPromise;
}

// 用户拖窗口正好落在读租约快照和建租约后复检之间时，复检必然对不上：租约把几何钉死在快照上。
// 这里只接受同一个窗口只是挪了位置（HWND／进程／显示器／客户区尺寸都不变）：重新读几何、重钉租约帧，
// 并用同一张截图重算屏幕映射；任何一条不成立都返回 false，让上层照旧失败（宁停不错位）。
async function adoptMovedComputerWindow(context) {
  const before = context.binding;
  const reject = reason => { deps.log('Computer window adoption rejected', 'reason=' + reason); return false; };
  const leaseScript = deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-window-lease.ps1')
    : deps.path.join(__dirname, 'windows-window-lease.ps1');
  const identityScript = deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-app-identity.ps1')
    : deps.path.join(__dirname, 'windows-app-identity.ps1');
  const inspected = await deps.runWindowsInputScript('inspect', deps.computerNativeTarget(before));
  if (!inspected.ok) return reject('inspect_failed');
  if (inspected.foreground !== true) return reject('not_foreground');
  const moved = deps.createComputerTargetBinding({
    source: { id: before.sourceId, name: before.title, displayId: before.displayId },
    inspection: inspected, imageWidth: before.imageWidth, imageHeight: before.imageHeight,
    displays: deps.getComputerDisplaySnapshot(),
  });
  if (!moved) return reject('binding_unusable');
  if (moved.handle !== before.handle || moved.processId !== before.processId
      || moved.displayId !== before.displayId || !deps.sameWindowTitle(moved.title, before.title)) return reject('different_window');
  // Resizing would invalidate the screenshot mapping; only a pure move can be adopted here.
  if (moved.clientRect.width !== before.clientRect.width
      || moved.clientRect.height !== before.clientRect.height) return reject('client_resized');
  if (deps.sameRect(moved.windowRect, before.windowRect) && deps.sameRect(moved.clientRect, before.clientRect)) return reject('not_moved');
  const snapshot = await deps.readWindowLease(before.handle, before.processId, {
    targetHandle: before.handle, signal: context.authorization?.signal, scriptPath: leaseScript,
  });
  if (!snapshot.ok) return reject('lease_unreadable');
  if (snapshot.target.handle !== before.handle || snapshot.target.processId !== before.processId
      || !snapshot.target.foreground || !deps.sameWindowTitle(snapshot.target.title, before.title)) return reject('lease_target_changed');
  const identity = await deps.readWindowAppIdentity(before.sourceId, { signal: context.authorization?.signal, scriptPath: identityScript });
  if (!deps.sameAppIdentity(identity, before.v2Identity)) return reject('identity_changed');
  if (!context.windowLease?.commit(snapshot, identity)?.ok) return reject('lease_rejected');
  const mapping = deps.resolveCaptureMapping({ imageWidth: moved.imageWidth, imageHeight: moved.imageHeight,
    windowRect: moved.windowRect, clientRect: moved.clientRect });
  if (!mapping) return reject('mapping_unusable');
  context.binding = Object.freeze({ ...moved, v2Identity: before.v2Identity, v2Grant: before.v2Grant, v2Lease: context.windowLease });
  context.mapping = mapping;
  deps.log('Computer window adopted', 'dx=' + (moved.windowRect.x - before.windowRect.x)
    + '; dy=' + (moved.windowRect.y - before.windowRect.y)
    + '; client=' + moved.clientRect.width + 'x' + moved.clientRect.height);
  return true;
}

async function initializeComputerWindowLease(context) {
  if (!context.authorization) return true; // v1 retains exact fixed binding.
  // A dozen conditions used to collapse into one bare `return false`, so the host could only
  // report "lease_initialization_failed" and two real failures on 2026-10-14 were
  // undiagnosable. Record the first condition that failed as an enum code instead.
  const fail = reason => { context.leaseFailure = reason; return false; };
  const snapshot = await deps.readWindowLease(context.binding.handle, context.binding.processId, {
    targetHandle: context.binding.handle, signal: context.authorization.signal,
    scriptPath: deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-window-lease.ps1')
      : deps.path.join(__dirname, 'windows-window-lease.ps1'),
  });
  if (deps.activeComputerAssist !== context || context.cancelled || !deps.computerV2Entry.isGrantCurrent(context.authorization)) return fail('window_lease_scope_lost');
  if (!snapshot.ok) return fail('window_lease_unreadable');
  if (snapshot.target.handle !== context.binding.handle) return fail('window_lease_handle_changed');
  if (!deps.sameWindowTitle(snapshot.target.title, context.binding.title)) return fail('window_lease_title_changed');
  if (!snapshot.target.foreground) return fail('window_lease_not_foreground');
  if (snapshot.target.dpi !== context.binding.dpi) return fail('window_lease_dpi_changed');
  // 真机 04:44:01 一轮任务只因用户把窗口拖向第二个屏幕就在这里被判死（task_cancel
  // reason=lease_initialization_failed → window_lease_rect_changed），当时一个输入都没有发出。
  // 纯平移不改变截图到屏幕的映射尺度，把绑定重锚到实时矩形就够；宽高变了映射就失效，照旧失败。
  const liveWindowRect = snapshot.target.windowRect, liveClientRect = snapshot.target.clientRect;
  const windowMoved = !deps.sameRect(liveWindowRect, context.binding.windowRect);
  const clientMoved = !deps.sameRect(liveClientRect, context.binding.clientRect);
  const windowResized = windowMoved && !deps.isPureWindowMove(context.binding.windowRect, liveWindowRect);
  const clientResized = clientMoved && !deps.isPureWindowMove(context.binding.clientRect, liveClientRect);
  if (windowResized || clientResized) return fail(clientResized ? 'window_lease_client_changed' : 'window_lease_rect_changed');
  if (windowMoved || clientMoved) {
    const movedMapping = deps.resolveCaptureMapping({ imageWidth: context.binding.imageWidth,
      imageHeight: context.binding.imageHeight, windowRect: liveWindowRect, clientRect: liveClientRect });
    if (!movedMapping) return fail(windowMoved ? 'window_lease_rect_changed' : 'window_lease_client_changed');
    deps.log('Computer binding reanchored before lease', 'dx=' + (liveWindowRect.x - context.binding.windowRect.x)
      + '; dy=' + (liveWindowRect.y - context.binding.windowRect.y)
      + '; client=' + liveClientRect.width + 'x' + liveClientRect.height);
    context.mapping = movedMapping;
    context.binding = Object.freeze({ ...context.binding, windowRect: liveWindowRect, clientRect: liveClientRect });
  }
  context.windowLease = deps.createComputerWindowLease({ root: snapshot.root, identity: context.binding.v2Identity,
    expiresAtMs: Math.min(context.authorization.expiresAtMs, context.session.get().expiresAtMs), allowPopups: !context.authorization.documentScope });
  if (!context.windowLease) return fail('window_lease_create_failed');
  context.binding = Object.freeze({ ...context.binding, v2Lease: context.windowLease });
  context.leaseWatch = deps.watchComputerApplicationLease(context, context.windowLease, context.binding);
  if (!(await context.leaseWatch.ready)) { releaseComputerWindowLease(context); return fail('window_lease_watch_not_ready'); }
  if (deps.activeComputerAssist !== context || context.cancelled) { releaseComputerWindowLease(context); return fail('window_lease_scope_lost'); }
  let recheck = await deps.inspectComputerTargetBinding(context.binding, { requireForeground: true });
  if (!recheck.ok) {
    // 拖动窗口正好落在这两步之间：租约把几何钉死在快照上，复检必然对不上。
    deps.log('Computer lease recheck failed', 'status=' + recheck.status + '; adopting=1');
    if (await adoptMovedComputerWindow(context)) {
      recheck = await deps.inspectComputerTargetBinding(context.binding, { requireForeground: true });
    }
  }
  if (!recheck.ok) {
    // 微信先显示登录窗、登录后销毁它再显示主窗：同一进程实例的另一个主窗可以接替。
    deps.log('Computer lease recheck failed', 'status=' + recheck.status + '; rebinding=1');
    if (await deps.rebindComputerApplicationWindow(context, 'lease_recheck')) {
      recheck = await deps.inspectComputerTargetBinding(context.binding, { requireForeground: true });
    }
  }
  if (!recheck.ok) { releaseComputerWindowLease(context); return fail('window_lease_recheck_failed'); }
  context.leaseReady = true;
  return true;
}

function refreshComputerWindowLease(context) {
  if (context.authorization?.documentScope) { void deps.cancelComputerAssist('document_window_changed'); return Promise.resolve({ ok: false }); }
  if (context !== deps.activeComputerAssist || !context.windowLease?.live() || context.cancelled || context.terminalStatus
      || context.manualPause || context.leaseRecoveryPromise || context.leaseRenewing) return context.leaseRecoveryPromise || Promise.resolve({ ok: false });
  // pause() invalidates tokens/generation synchronously, before any await.
  const paused = deps.pauseComputerAssist('window_refresh');
  context.leaseRecoveryPromise = (async () => {
    if (!(await paused).ok) return { ok: false, error: '暂停没有落定，所以没有重锁窗口；任务保持当前状态。' };
    // 目标被移动/切走后的自动重锁宽限：15 秒对"用户正在别的窗口做事"太短，
    // 延长到 60 秒（仍受任务截止约束，且每步都会重新核验身份与几何）。
    const until = Math.min(Date.now() + deps.LEASE_AUTO_RELOCK_WAIT_MS, context.session.get().expiresAtMs);
    while ((context.toolInFlight || context.inputInFlight) && Date.now() < until && !context.cancelled && !context.terminalStatus) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (context.manualPause || context.cancelled || context.terminalStatus || context.toolInFlight || context.inputInFlight) {
      return { ok: false, error: '这次没有自动恢复：任务已暂停、已结束，或还有输入在处理中。' };
    }
    return deps.resumeLeaseComputerAssist(context, true);
  })().catch(async () => { if (deps.activeComputerAssist === context) await deps.cancelComputerAssist('lease_refresh_failed'); return { ok: false }; })
    .finally(() => { context.leaseRecoveryPromise = null; });
  return context.leaseRecoveryPromise;
}

async function adoptRebuiltComputerWindowLease(context, { wait = operation => operation() } = {}) {
  const before = context?.binding;
  const refused = [];
  // 已经发出的输入绝不许借这条路重识别或重放：调用方先拦一次，这里是最后一道。
  if (context?.inputInFlight || context?.verifyingInput || context?.toolInFlight) return { ok: false, refusal: 'input_in_flight' };
  if (!before?.sourceId || !before.handle || !before.title || !before.v2Identity) return { ok: false, refusal: 'no_binding' };
  if (context.authorization?.documentScope) return { ok: false, refusal: 'document_scope' };
  // 多应用任务的目标由 applicationScopes 记账，换句柄会绕开那份账：这一轮保持原来的出口。
  if (context.applicationScopes?.size) return { ok: false, refusal: 'multi_app' };
  if (!context.windowLease?.live()) return { ok: false, refusal: 'lease_dead' };
  const leaseScript = deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-window-lease.ps1')
    : deps.path.join(__dirname, 'windows-window-lease.ps1');
  const identityScript = deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-app-identity.ps1')
    : deps.path.join(__dirname, 'windows-app-identity.ps1');
  let windows;
  // 列窗口与屏蔽名单是同一条既有闸门：受保护窗口在列时它直接抛错，这里一律 fail closed。
  try { windows = await deps.getInspectableWindowSources({ fresh: true }); } catch { return { ok: false, refusal: 'window_list_failed' }; }
  if (!Array.isArray(windows)) return { ok: false, refusal: 'window_list_failed' };
  if (deps.findBlockedWindowSource(windows, deps.preferences.screenBlockedWindowKeywords)) return { ok: false, refusal: 'window_blocked' };
  const candidates = windows.filter(row => deps.parseWindowSourceHandle(row.id) && deps.sameWindowTitle(row.name, before.title))
    .slice(0, deps.REBUILT_WINDOW_CANDIDATE_LIMIT);
  for (const row of candidates) {
    if (deps.activeComputerAssist !== context || context.cancelled || context.terminalStatus) return { ok: false, refusal: 'not_active' };
    const handle = deps.parseWindowSourceHandle(row.id);
    try {
      // 同进程实例才算"同一个窗口被重建"：processId、processStarted、可执行文件指纹全部相等。
      const actualIdentity = await wait(signal => deps.readWindowAppIdentity(row.id, { signal, scriptPath: identityScript }));
      if (!deps.sameAppIdentity(actualIdentity, before.v2Identity)) { refused.push('identity'); continue; }
      const snapshot = await wait(signal => deps.readWindowLease(handle, actualIdentity.processId,
        { targetHandle: handle, signal, scriptPath: leaseScript }));
      if (!snapshot?.ok) { refused.push('snapshot_' + String(snapshot?.status || 'unavailable')); continue; }
      if (snapshot.root.handle !== handle || snapshot.target.handle !== handle) { refused.push('handle'); continue; }
      if (snapshot.root.processId !== actualIdentity.processId || snapshot.target.processId !== actualIdentity.processId) { refused.push('process'); continue; }
      if (!deps.sameWindowTitle(snapshot.target.title, before.title)) { refused.push('title'); continue; }
      if (snapshot.target.enabled === false || snapshot.target.visible === false) { refused.push('surface'); continue; }
      // 策略等级与首次批准逐字一致：弹窗许可只跟授权范围走，不因换句柄放宽。
      const lease = deps.createComputerWindowLease({ root: snapshot.root, identity: actualIdentity,
        allowPopups: !context.authorization.documentScope,
        expiresAtMs: Math.min(context.authorization.expiresAtMs, context.session.get().expiresAtMs) });
      if (!lease) { refused.push('lease'); continue; }
      const bound = Object.freeze({ ...before, sourceId: row.id, handle, title: snapshot.target.title,
        v2Identity: actualIdentity, v2Lease: lease });
      const watch = deps.watchComputerApplicationLease(context, lease, bound);
      if (!(await watch.ready) || !lease.live()) { watch.stop?.(); lease.invalidate(); refused.push('watch'); continue; }
      if (deps.activeComputerAssist !== context || context.cancelled || context.terminalStatus) {
        watch.stop?.(); lease.invalidate(); return { ok: false, refusal: 'not_active' };
      }
      const previousLease = context.windowLease, previousWatch = context.leaseWatch;
      context.windowLease = lease; context.leaseWatch = watch; context.binding = bound; context.leaseReady = true;
      previousWatch?.stop?.(); previousLease?.invalidate();
      // 新句柄这副画面上没有任何控件身份被核验过：下一次工具调用只能是重新观察。
      context.requiresFreshInputInspection = true;
      deps.log('Computer window lease rebuilt', 'cause=lease_identity_changed; from=' + before.sourceId + '; to=' + row.id
        + '; title=' + String(snapshot.target.title || '').slice(0, 40));
      return { ok: true, snapshot, identity: actualIdentity, source: row };
    } catch { refused.push('wait'); }
  }
  deps.log('Computer window rebuild rejected', 'candidates=' + candidates.length + '; refused=' + refused.join(','));
  return { ok: false, refusal: candidates.length ? 'no_candidate' : 'no_match' };
}

// The quick retries are spent, which on the real machine meant the user was still dragging the
// window (04:43:39.697 attempt=1 → 04:43:42.340 give-up: three attempts inside 2.6 s). Park the
// startup instead of ending the run: publish the pause the 「继续」 button can wake, then keep
// re-aiming on the settle interval until the window stops moving, the budget runs out, the user
// stops the task, or the task's own guards trip. Nothing is sent while it waits.
async function awaitComputerStartupFocusSettle(capture, authorization, lastResult, fallbackText) {
  const wait = deps.createComputerStartupWait(capture);
  if (deps.activeComputerStartupWait) deps.activeComputerStartupWait.cancel('superseded');
  deps.activeComputerStartupWait = wait;
  const giveUp = result => {
    const text = deps.computerStartupFailureText(result, fallbackText);
    // The user has been looking at a pause, not at a failure: say what happened where the pause was.
    deps.publishComputerAssistStatus('failed', text);
    return { ok: false, error: text };
  };
  try {
    deps.log('Computer startup settle wait', 'reason=' + deps.computerStartupFocusRetryReason(lastResult)
      + '; budgetMs=' + deps.COMPUTER_STARTUP_SETTLE_BUDGET_MS + '; intervalMs=' + deps.COMPUTER_STARTUP_SETTLE_INTERVAL_MS);
    deps.publishComputerAssistStatus('paused', '目标窗口正在移动或位置变了；把它放好，点「继续」或等它停下来，我们会重新定位后再开始。这次没有发出任何输入。');
    const deadline = Date.now() + deps.COMPUTER_STARTUP_SETTLE_BUDGET_MS;
    for (;;) {
      await wait.sleep();
      if (wait.cancelled) return { ok: false, cancelled: true, error: deps.computerStartupStopText(wait.reason) };
      if (deps.systemScreenLocked || capture.expiresAtMs <= Date.now()
          || (authorization && !deps.computerV2Entry.isGrantCurrent(authorization))) return giveUp(lastResult);
      if (Date.now() >= deadline) return giveUp(lastResult);
      const focused = await deps.attemptComputerStartupFocus(capture);
      if (focused.ok) return focused.result;
      lastResult = focused.result;
      if (focused.terminal) return giveUp(lastResult);
      deps.log('Computer startup settle retry', 'reason=' + deps.computerStartupFocusRetryReason(lastResult)
        + '; remainingMs=' + Math.max(0, deadline - Date.now()));
    }
  } finally {
    if (deps.activeComputerStartupWait === wait) deps.activeComputerStartupWait = null;
  }
}

  return {
    releaseComputerWindowLease,
    recoverLostComputerWindow,
    adoptMovedComputerWindow,
    initializeComputerWindowLease,
    refreshComputerWindowLease,
    adoptRebuiltComputerWindowLease,
    awaitComputerStartupFocusSettle,
  };
}

module.exports = { createComputerLeaseRebuild };
