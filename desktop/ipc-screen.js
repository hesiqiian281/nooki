'use strict';
// 屏幕观察四个通道（显示器列表 / 截图 / 分析 / 清取景）。分析这条要读大量模块级状态，
// 依赖全部走 getter；activeScreenAssistRun 与 screenAnalysisRequestInProgress 另有 setter
// （finally 里必须复位，否则下一次分析永远被判成「已在运行」）。
function registerScreenIpc(ipcMain, deps) {
  const { isTrustedMainFrame, getDisplayOptions, captureScreenForDisplay, clearActiveScreenCapture,
    analyzeScreenCapture, createScreenAssistStatus, sendBoundedScreenAnalysisPayload, requestApi,
    dialog, log, computerOwnedDraftHost, computerV2Entry } = deps;
  ipcMain.handle('screen:displays', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '屏幕观察请求来源无效。' };
    return { ok: true, displays: getDisplayOptions() };
  });

  ipcMain.handle('screen:capture', async (event, displayIdValue) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '屏幕截图请求来源无效。' };
    return captureScreenForDisplay(displayIdValue);
  });
  ipcMain.handle('screen:analyze', async (event, payload) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '截图分析请求来源无效。' };
    if (computerOwnedDraftHost.isBusy()) return { ok: false, error: '请先结束本地临时草稿，再开始屏幕分析。' };
    if (deps.activeComputerAssist || computerV2Entry.isBusy() || deps.screenAnalysisRequestInProgress) {
      return { ok: false, error: '当前已有屏幕分析或电脑协助任务；请先停止后再试。' };
    }
    const requestedCaptureId = String(payload?.captureId || '');
    const initialCapture = deps.activeScreenCapture;
    const wantsTools = payload?.allowDesktopTools === true;
    const verificationRun = wantsTools && initialCapture?.captureId === requestedCaptureId
      ? { captureId: requestedCaptureId, displayId: initialCapture.displayId, actionStatus: '' }
      : null;
    if (verificationRun && deps.activeScreenAssistRun) {
      return { ok: false, error: '已有一次屏幕协助正在运行，请等它结束后再试。' };
    }
    deps.screenAnalysisRequestInProgress = true;
    if (verificationRun) deps.activeScreenAssistRun = verificationRun;
    try {
      return await analyzeScreenCapture({
      captureId: payload?.captureId,
      question: payload?.question,
      allowDesktopTools: wantsTools,
      getCapture: () => deps.activeScreenCapture,
      isLocked: () => deps.systemScreenLocked,
      isBackendReady: () => Boolean(deps.backendReady && deps.appToken),
      confirm: async (capture, { allowDesktopTools = false } = {}) => {
        const confirmation = await dialog.showMessageBox(deps.mainWindow, {
          type: 'warning',
          title: '发送屏幕截图给模型分析？',
          message: `即将发送“${capture.displayLabel}”的这一张截图。`,
          detail: [
            '截图会发送给当前配置的模型服务商；其处理方式受服务商隐私政策约束。应用不会把截图写入本地聊天历史、附件库或长期记忆。',
            allowDesktopTools
              ? '你已选择桌面协助：所选显示器上的窗口标题、控件标签和可访问的界面文字也可能发送给模型（输入框内容与密码不会提供）；模型最多提出一次白名单低风险按钮操作，每次操作还会单独弹出本机确认。不会键盘输入、写文本或进行坐标点击。'
              : '当前为仅分析模式，不会检查应用控件或操作电脑。',
            '请先确认画面不含密码、验证码、支付信息、私聊或其他不希望外传的内容。',
          ].join('\n\n'),
          buttons: ['发送并分析', '取消'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        const approved = confirmation.response === 0;
        log(approved ? 'Screen analysis confirmation approved' : 'Screen analysis confirmation cancelled',
          `display=${capture.displayLabel}; desktopTools=${allowDesktopTools}`);
        return approved;
      },
      clearCapture: clearActiveScreenCapture,
      notifySubmitted: (capture) => {
        log('Screen analysis request submitted', `display=${capture?.displayLabel || 'unknown'}`);
        if (deps.mainWindow && !deps.mainWindow.isDestroyed()) deps.mainWindow.webContents.send('screen:submitted');
      },
      onState: (status) => {
        const payload = createScreenAssistStatus(status);
        if (payload && deps.mainWindow && !deps.mainWindow.isDestroyed()) {
          deps.mainWindow.webContents.send('screen:assist-status', payload);
        }
      },
      getActionStatus: () => (deps.activeScreenAssistRun === verificationRun ? verificationRun?.actionStatus : '') || '',
      captureVerification: async (displayId) => {
        if (!verificationRun || deps.activeScreenAssistRun !== verificationRun
            || displayId !== verificationRun.displayId) {
          return { ok: false, error: '屏幕协助上下文已失效；没有改拍其他显示器。' };
        }
        if (!deps.mainWindow || deps.mainWindow.isDestroyed() || !deps.mainWindow.isVisible()) {
          return { ok: false, error: '工作台已隐藏；没有自动重拍。请重新打开后手动检查目标画面。' };
        }
        return captureScreenForDisplay(displayId);
      },
      send: ({ screenshot, question, allowDesktopTools, displayId }) => sendBoundedScreenAnalysisPayload(
        { screenshot, question, allowDesktopTools, displayId },
        {
          getLimits: () => requestApi('/app/api/screen/limits'),
          post: (body) => requestApi('/app/api/screen/analyze', { method: 'POST', body }),
          onMeasured: ({ bytes, limit }) => log('Screen analysis request size', `bytes=${bytes} limit=${limit}`),
        },
      ),
      });
    } finally {
      if (deps.activeScreenAssistRun === verificationRun) deps.activeScreenAssistRun = null;
      deps.screenAnalysisRequestInProgress = false;
    }
  });
  ipcMain.handle('screen:clear-capture', (event, captureIdValue) => {
    if (!isTrustedMainFrame(event)) return false;
    const captureId = String(captureIdValue || '');
    if (!captureId || deps.activeScreenCapture?.captureId === captureId) clearActiveScreenCapture();
    return true;
  });
}

module.exports = { registerScreenIpc };
