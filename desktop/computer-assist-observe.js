// 电脑协助观测与状态发布族五个函数整段从 main.js 原样搬出（批次 4 第二十二刀）：
// 状态发布（原 2038-2059，22 行）、应用租约观察（2198-2221，24 行）、准备期续等（2341-2350，10 行）、
// 输入已发出（2691-2694，4 行）与输入后延时观察（2812-2828，17 行）。五段不连续，函数体一字未动，
// 只有自由标识符改成注入的 deps。依赖全部惰性注入 —— 工厂创建时一个都不取值，否则会把主进程状态
// （activeComputerAssist 这个单任务槽、quitting、systemScreenLocked 等）提前读一遍。
// 段内没有一个自由标识符会被赋值（只有对注入对象成员的调用，如 computerTaskPreview.clear()），
// 所以全部只有 getter，没有 setter。段内唯一那处互调直接调本模块函数名，不走 deps：走 deps 会绕回
// main.js 的同名绑定，而 main.js 里已经没有那段实现，取到的是 undefined。
// 刻意不写 use strict：搬过来的段里有两处对 context.observation / context.observationToken 的裸赋值，
// 严格模式下遇到冻结对象会抛错，而 main.js 是脚本作用域，没有严格模式。
// 本注释同样刻意不写任何声明原文（像 function 名字( 这种）：测试拿那种文本当 vm 切片锚点，
// 注释里再出现一次会被 indexOf 先命中，切出半截代码。

function createComputerAssistObserve(deps) {
function publishComputerAssistStatus(status, message = '', actionKind = '') {
  const context = deps.activeComputerAssist;
  const state = deps.computerProgressSession(context?.session.get(), context?.authorization);
  if (['paused', 'pause_requested', 'resume_pending', 'stopping'].includes(status)) {
    deps.computerTaskPreview.clear(); deps.computerOverlay.phase('paused');
  } else if (!['resolving', 'launching', 'activating', 'running'].includes(status)) {
    deps.computerTaskPreview.clear(); deps.computerOverlay.dispose();
  }
  const payload = deps.computerAssistProgress.publish(status, message, context ? {
    ...state,
    targetDisplayName: context.authorization?.documentScope ? '已批准文本窗口（只读）' : context.binding.title,
  } : deps.activeComputerWebTask?.progress || (typeof deps.computerV2Entry !== 'undefined' ? deps.computerV2Entry.intentProgress?.() : null), actionKind);
  if (deps.mainWindow && !deps.mainWindow.isDestroyed()) {
    try { deps.mainWindow.webContents.send('computer:assist-status', payload); }
    catch (error) { deps.log('Computer-assist status notification failed', error.message); }
  }
  if (deps.tray && !deps.tray.isDestroyed()) deps.tray.setContextMenu(deps.buildTrayMenu());
  if (typeof deps.petWindow !== 'undefined' && deps.petWindow && !deps.petWindow.isDestroyed()) {
    deps.petWindow.webContents.send('computer:assist-status', { status, message: '' });
  }
  deps.syncComputerNotification(status, message);
}

function observeComputerApplicationLease(context, lease, native) {
  if (deps.activeComputerAssist !== context || context.cancelled) return;
  // Inactive applications retain their lifecycle watches, not screenshot authority.
  // 应用自己换掉主窗（登录窗→主窗、重启 UI）时，先在同一进程实例里找接替窗口，再谈停止。
  if (!lease.observeEvents(native.events || [])) { void deps.recoverLostComputerWindow(context, 'lease_events_lost'); return; }
  if (native.locked) { deps.releaseComputerWindowLease(context); void deps.cancelComputerAssist('lease_target_destroyed'); return; }
  if (!native.alive) { void deps.recoverLostComputerWindow(context, 'lease_target_destroyed'); return; }
  const application = [...(context.applicationScopes?.values() || [])].find(scope => scope.lease === lease);
  if (application) context.textFlow?.observe(application.ref, native);
  if (context.windowLease !== lease || !context.leaseReady || deps.computerNativeDialogDepth > 0
      || context.leaseRenewing || context.leaseRecoveryPromise || context.questionWait || context.reviewWait) return;
  if (context.binding.handle !== lease.root.handle && !native.foreground) return;
  if (context.authorization?.documentScope) {
    if (!native.visible || !native.foreground || native.title !== context.binding.title || native.dpi !== context.binding.dpi
        || !deps.sameRect(native.windowRect, context.binding.windowRect) || !deps.sameRect(native.clientRect, context.binding.clientRect)) {
      void deps.cancelComputerAssist('document_window_changed');
    }
    return;
  }
  if (!native.visible) { void deps.pauseComputerAssist('lease_focus_lost'); return; }
  if (!native.foreground || context.binding.handle !== lease.root.handle) { void deps.refreshComputerWindowLease(context); return; }
  // 这里只认窗口面本身：dpi 与两个矩形。handle/pid/class/runtimeId 由这条监视流钉死 —— 它只观察
  // 一个句柄、一个进程实例，句柄重建会先走上面的 lease_events_lost / lease_target_destroyed，
  // 所以能在这个包里变的只有这三项。
  if (native.dpi !== context.binding.dpi
      || !deps.sameRect(native.windowRect, context.binding.windowRect) || !deps.sameRect(native.clientRect, context.binding.clientRect)) {
    void deps.refreshComputerWindowLease(context); return;
  }
  // 只剩标题变了（记事本 / Word 一输入就加 "*"）：窗口没变，跟着改绑定的显示标题，
  // 不暂停、不重锁。标题里的敏感词仍由租约按当前快照的标题拒绝（computer-window-lease.js evaluate）。
  if (native.title !== context.binding.title) {
    deps.log('Computer target title updated', 'from=' + String(context.binding.title || '') + '; to=' + String(native.title || ''));
    context.binding = Object.freeze({ ...context.binding, title: native.title });
  }
}

// 准备阶段的暂停要能被打断：取消、安全停止、到期都会 abort 这个 controller，
// 等待必须跟着醒来，否则准备流程会永远挂着、界面停在 paused 上。
function waitForPreparationResume(context) {
  const signal = context.abortController ? context.abortController.signal : null;
  const pausePromise = context.preparationPausePromise || Promise.resolve();
  if (!signal || signal.aborted) return Promise.resolve();
  return new Promise((resolveWait) => {
    const wake = () => { signal.removeEventListener('abort', wake); resolveWait(); };
    signal.addEventListener('abort', wake, { once: true });
    pausePromise.then(wake, wake);
  });
}

// "Did this step put anything on the input path?" is asked in exactly one place. Either the status
// itself says input may be out there, or this request moved nativeInputOutcome off the not_issued
// baseline that handleComputerToolRequest stamps at its start (pending/issued/uncertain all mean the
// native path was reached). Anything unrecognised counts as issued: charging one step too many is
// cheap, replaying input that already landed is not.
function computerStepInputIssued(context, status) {
  if (deps.STEP_ROLLBACK_ISSUED_STATUSES.has(String(status || ''))) return true;
  return context?.nativeInputOutcome !== 'not_issued';
}

function deferComputerPostInputObservation(context) {
  if (deps.activeComputerAssist !== context || context.cancelled || context.terminalStatus || deps.systemScreenLocked || deps.quitting
      || !context.verifyingInput || !context.inputInFlight || !context.pauseAcknowledged || !context.windowLease?.live()
      || context.binding.handle !== context.windowLease.root.handle
      || !deps.computerV2Entry.isGrantCurrent(context.authorization)) return false;
  context.session.settlePause();
  if (!context.session.deferResume()) return false;
  context.manualPause = true;
  context.manualPauseReason = 'post_input_reobserve';
  context.observationToken = ''; context.uiaSnapshotToken = '';
  if (context.observation) context.observation.dataUrl = '';
  deps.computerTaskPreview.clear(); deps.desktopToolSnapshots.clear();
  deps.logComputerDiagnostic(context, 'resume_check', { ok: false, reason: 'post_input_reobserve_pending',
    generation: context.session.get().generation, inputInFlight: true });
  publishComputerAssistStatus('paused', '动作已发出，但移动后的画面尚未核实；已保持暂停。请将原窗口完整置于屏幕内，点击继续重新定位和观察，不会重放输入。');
  return true;
}

  return {
    publishComputerAssistStatus,
    observeComputerApplicationLease,
    waitForPreparationResume,
    computerStepInputIssued,
    deferComputerPostInputObservation,
  };
}

module.exports = { createComputerAssistObserve };
