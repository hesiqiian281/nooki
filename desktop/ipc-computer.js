'use strict';
// 电脑协助的 27 个 IPC 通道整组从 main.js 搬出（批次 4 · 步 4）。
// 依赖约定与其它 ipc-*.js 一致：函数在注册时解构；模块级状态一律走 deps.X
// （main.js 用 getter 传，调用时才读），只有 activeComputerTargetCapture 与
// computerTargetCaptureExpiryTimer 会被处理器赋值，因此另配 setter。
const path = require('node:path');
const crypto = require('node:crypto');
// 准备/续接返回失败（而非抛异常）时也必须收敛界面状态：否则界面会永远停在「正在运行」上、
// 把「发送并执行」锁死 —— 这正是用户反复遇到的「任务起不来」根因。
// preparation_question 表示还等着用户选应用（进行中的交互），busy 表示另有任务在跑，都不收敛。
// 原来这两个函数是 registerIpc 内部的嵌套 const；先提升为 main.js 顶层，现在随这组 IPC 一起搬进本模块。
function keepPreparationPending(result) {
  return Boolean(result) && (result.code === 'preparation_question' || result.code === 'busy');
}

function settlePreparationResult(deps, context, result) {
  if (!result || result.ok === true || keepPreparationPending(result)) return result;
  // 诊断：把失败码与原因落到日志，避免「界面一句话、日志查不到」。
  deps.logComputerDiagnostic(context, 'task_prepare', { ok: false, reason: result.code, status: result.status,
    uncertain: result.uncertain === true });
  deps.publishComputerAssistStatus(result.uncertain ? 'uncertain' : 'failed',
    String(result.error || '任务未开始或已停止；可以修改后重新发送。').slice(0, 500));
  return result;
}

function registerComputerIpc(ipcMain, deps) {
  const { isTrustedMainFrame, isTrustedPetFrame, requestApi, publishComputerAssistStatus, cancelComputerAssist,
    startComputerAssist, pauseComputerAssist, resumeComputerAssist, getDisplayOptions, createMainWindow,
    restoreDeferredWindows, refreshComputerTargetWindowList, clearComputerSelectableWindows,
    clearActiveComputerTargetCapture, captureComputerWindowObservation, computerAuthorizationPath,
    collectComputerResourceDiagnostics } = deps;
  ipcMain.handle('computer:v2-diagnostics', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '电脑协助诊断请求来源无效。' };
    return deps.computerTaskDiagnostics({ preferences: deps.preferences, implementationStage: 'B6m-pointer-foundation', locked: deps.systemScreenLocked, exiting: deps.quitting,
      runtimeResources: typeof collectComputerResourceDiagnostics === 'function' ? collectComputerResourceDiagnostics() : undefined,
      busy: Boolean(deps.activeComputerAssist || deps.computerV2Entry.isBusy() || deps.activeScreenAssistRun || deps.screenAnalysisRequestInProgress), backendReady: deps.backendReady });
  });
  ipcMain.handle('computer:v2-settings', async (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const policy = deps.computerAuthorization.readAuthorizationPolicy(computerAuthorizationPath());
    const recipient = deps.computerAuthorization.normalizeRecipient((await requestApi('/app/api/status', { timeoutMs: 5000 }))?.computer_assist);
    const webReadiness = deps.computerBrowserIsolation.status();
    const semanticBrowserReadiness = typeof deps.computerSemanticHost !== 'undefined' ? deps.computerSemanticHost.status() : null;
    return { ok: true, enabled: deps.preferences.computerAssistV2Enabled === true,
      taskRouting: deps.computerTaskCapabilities(deps.preferences.computerTaskRoutingEnabled, semanticBrowserReadiness),
      semanticBrowserReadiness,
      ready: Boolean(recipient && policy.apps.length && policy.recipientRevision === recipient.revision && deps.preferences.computerAssistV2Enabled),
      webReadiness,
      webReady: Boolean(webReadiness.available && recipient && /^[a-f0-9]{48}$/.test(policy.revision) && deps.preferences.computerAssistV2Enabled),
      apps: policy.apps.map(row => ({ id: row.id, name: row.name, canLaunch: Boolean(row.launch),
        canOpenText: path.win32.basename(row.imagePath).toLowerCase() === 'notepad++.exe' })),
      recipient: recipient?.recipient || '', model: recipient?.model || '', visionTools: 'unverified' };
  });
  ipcMain.handle('computer:v2-discover', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    return deps.computerV2Entry.discover();
  });
  ipcMain.handle('computer:v2-configure', (event, ref) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    deps.computerOwnedDraftHost.invalidate();
    if (typeof ref === 'string') return deps.computerV2Entry.configure(ref);
    if (!ref || typeof ref !== 'object' || Array.isArray(ref) || Object.keys(ref).some(key => !['ref', 'allowLaunch', 'alias'].includes(key))
        || typeof ref.ref !== 'string' || typeof ref.allowLaunch !== 'boolean') return { ok: false, error: '配置请求无效。' };
    return deps.computerV2Entry.configure(ref.ref, { allowLaunch: ref.allowLaunch, alias: ref.alias });
  });
  ipcMain.handle('computer:v2-register-file', (event, options = {}) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => key !== 'alias')) return { ok: false, error: '登记请求无效。' };
    return deps.computerV2Entry.registerFile(options);
  });
  ipcMain.handle('computer:v2-revoke', async (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    await cancelComputerAssist('permission_revoked');
    return deps.computerV2Entry.revoke();
  });
  ipcMain.handle('computer:v2-start', async (event, payload) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      const result = await deps.computerV2Entry.start(payload);
      if (result?.ok && result.localOnly && !deps.activeComputerAssist) publishComputerAssistStatus('completed', result.text);
      if (!result?.ok && !deps.activeComputerAssist) publishComputerAssistStatus(result?.uncertain ? 'uncertain' : result?.cancelled ? 'stopped' : 'failed', result?.error || '没有开始电脑任务。');
      return result;
    } catch { publishComputerAssistStatus('failed', '任务准备失败，没有继续执行。'); return { ok: false, error: '任务准备失败，请检查授权和服务状态。' }; }
  });
  ipcMain.handle('computer:v2-prepare-task', async (event, payload) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try { return settlePreparationResult(deps, deps.activeComputerAssist, await deps.computerV2Entry.prepareTask(payload)); }
    catch { publishComputerAssistStatus('uncertain', '任务准备或执行中断，请核对实际结果，没有自动重试。'); return { ok: false, uncertain: true, error: '任务准备或执行中断，请核对实际结果，没有自动重试。' }; }
  });
  ipcMain.handle('computer:v2-answer-preparation', async (event, payload) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    deps.computerOwnedDraftHost.invalidate();
    try { return settlePreparationResult(deps, deps.activeComputerAssist, await deps.computerV2Entry.answerPreparation(payload)); }
    catch { publishComputerAssistStatus('uncertain', '任务续接中断，请核对实际结果，不要直接重试。'); return { ok: false, uncertain: true, error: '任务续接中断，请核对实际结果，不要直接重试。' }; }
  });
  ipcMain.handle('computer:v2-cancel-preparation', (event, requestId) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    if (typeof requestId !== 'string' || !/^[a-f0-9]{48}$/.test(requestId)) return { ok: false, error: '任务标识无效。' };
    return deps.computerV2Entry.cancelPreparation(requestId);
  });
  ipcMain.handle('computer:web-task-view', event => {
    if (!isTrustedMainFrame(event)) return { ok: false };
    return { ok: true, view: deps.computerSemanticHost.publicState() };
  });
  ipcMain.handle('computer:question-state', event => {
    if (!isTrustedMainFrame(event)) return { ok: false };
    return { ok: true, question: deps.computerClarifications.state() };
  });
  ipcMain.handle('computer:answer-question', (event, value) => {
    if (!isTrustedMainFrame(event)) return { ok: false };
    return deps.computerClarifications.answer(value);
  });
  ipcMain.handle('computer:action-review-state', event => {
    if (!isTrustedMainFrame(event)) return { ok: false };
    const review = deps.computerActionReviews.state();
    return { ok: true, review, evidence: review ? deps.pendingSubmitEvidence : null };
  });
  ipcMain.handle('computer:ack-action-review', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false };
    // Old renderer versions must fail closed, not create a second approval path.
    return { ok: false };
  });
  ipcMain.handle('computer:action-review-evidence-state', event => {
    if (!isTrustedMainFrame(event)) return { ok: false };
    return { ok: true, evidence: deps.computerActionReviews.state() ? deps.pendingSubmitEvidence : null };
  });
  ipcMain.handle('computer:status', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '电脑协助状态请求来源无效。' };
    const context = deps.activeComputerAssist;
    // Keep finite terminal results; only ownerless live residue is converged to stopped.
    const hasOwner = Boolean(context || deps.computerV2Entry.isBusy() || deps.activeComputerWebTask?.current?.() === true);
    return { ok: true, ...deps.readComputerAssistStatus(deps.computerAssistProgress,
      deps.computerProgressSession(context?.session.get(), context?.authorization)
        || deps.activeComputerWebTask?.progress || deps.computerV2Entry.intentProgress?.(), hasOwner) };
  });
  ipcMain.handle('computer:task-preview', event => {
    if (!isTrustedMainFrame(event)) return { ok: false };
    if (deps.activeComputerWebTask?.current() && !deps.systemScreenLocked && !deps.quitting) return deps.computerTaskPreview.get();
    const context = deps.activeComputerAssist;
    if (!context || context.cancelled || context.terminalStatus || deps.systemScreenLocked || deps.quitting
        || !['active', 'limit_reached'].includes(context.session.get().status)
        || (context.authorization && !deps.computerV2Entry.isGrantCurrent(context.authorization))) return deps.computerTaskPreview.clear();
    return deps.computerTaskPreview.get();
  });
  ipcMain.handle('computer:clear-preview', event => {
    if (!isTrustedMainFrame(event)) return { ok: false };
    if (deps.activeComputerWebTask?.current()) deps.computerV2Entry.cancel();
    return deps.computerTaskPreview.clear();
  });
  ipcMain.handle('computer:pause', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '暂停请求来源无效。' };
    return pauseComputerAssist();
  });
  ipcMain.handle('computer:resume', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '继续请求来源无效。' };
    return resumeComputerAssist();
  });
  ipcMain.handle('computer:list-windows', async (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '电脑协助窗口请求来源无效。' };
    if (deps.activeComputerAssist || deps.systemScreenLocked || deps.computerV2Entry.isBusy()) return { ok: false, error: '电脑协助正在运行或系统已锁屏。' };
    try { return { ok: true, windows: await refreshComputerTargetWindowList() }; }
    catch (error) { clearComputerSelectableWindows(); return { ok: false, error: error.message || '无法读取可选择的应用窗口。' }; }
  });
  ipcMain.handle('computer:capture', async (event, sourceIdValue) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '电脑协助截图请求来源无效。' };
    if (deps.activeComputerAssist || deps.screenAnalysisRequestInProgress || deps.systemScreenLocked || deps.computerV2Entry.isBusy()) {
      return { ok: false, error: '屏幕分析或电脑协助正在运行，当前不能截取目标窗口。' };
    }
    const sourceId = String(sourceIdValue || '');
    const selected = deps.computerSelectableWindows.get(sourceId);
    if (!selected || deps.computerSelectableWindowsExpiresAtMs <= Date.now()) {
      clearComputerSelectableWindows();
      return { ok: false, error: '窗口列表已过期；请刷新并重新选择。' };
    }
    clearActiveComputerTargetCapture();
    const captured = await captureComputerWindowObservation(sourceId, {
      expectedTitle: selected.name,
      expectedDisplayId: selected.displayId,
      requireForeground: false,
    });
    if (!captured.ok) return captured;
    const captureId = crypto.randomBytes(18).toString('hex');
    const expiresAtMs = Date.now() + 60_000;
    deps.activeComputerTargetCapture = {
      captureId, sourceId, binding: captured.binding, mapping: captured.mapping,
      observation: captured.observation, dataUrl: captured.observation.dataUrl,
      capturedAtMs: Date.now(), expiresAtMs, consumed: false,
    };
    deps.computerTargetCaptureExpiryTimer = setTimeout(() => {
      if (deps.activeComputerTargetCapture?.captureId === captureId) clearActiveComputerTargetCapture();
    }, 60_000);
    deps.computerTargetCaptureExpiryTimer.unref?.();
    return {
      ok: true,
      captureId,
      title: captured.binding.title,
      displayLabel: getDisplayOptions().find((display) => display.id === captured.binding.displayId)?.label || '已核验显示器',
      previewDataUrl: captured.observation.dataUrl,
      expiresInSeconds: 60,
    };
  });
  ipcMain.handle('computer:clear-capture', (event, captureIdValue) => {
    if (!isTrustedMainFrame(event)) return false;
    const captureId = String(captureIdValue || '');
    if (!captureId || deps.activeComputerTargetCapture?.captureId === captureId) clearActiveComputerTargetCapture();
    return true;
  });
  ipcMain.handle('computer:start', async (event, payload) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '电脑协助启动请求来源无效。' };
    if (deps.computerV2Entry.isBusy()) return { ok: false, error: '新版电脑任务正在准备或运行。' };
    return startComputerAssist(payload);
  });
  ipcMain.handle('computer:cancel', async (event, payload) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '电脑协助停止请求来源无效。' };
    const origin = ['toolbar', 'question_cancel', 'review_cancel', 'answer_failure'].includes(payload?.origin) ? payload.origin : 'unknown';
    return cancelComputerAssist('user_stopped', origin);
  });
  ipcMain.handle('computer:open-panel', (event) => {
    if (!isTrustedMainFrame(event) && !isTrustedPetFrame(event)) return false;
    restoreDeferredWindows({ refreshLockState: true });
    if (!deps.mainWindow || deps.mainWindow.isDestroyed()) createMainWindow();
    deps.mainWindow.show();
    deps.mainWindow.focus();
    const sendOpen = () => {
      if (deps.mainWindow && !deps.mainWindow.isDestroyed()) deps.mainWindow.webContents.send('computer:open-panel');
    };
    if (deps.mainWindow.webContents.isLoading()) deps.mainWindow.webContents.once('did-finish-load', sendOpen);
    else sendOpen();
    return true;
  });
}

module.exports = { registerComputerIpc };
