'use strict';
// 控件读取/操作这五个通道：来源校验、锁屏与并发闸门都在这里。
// activeComputerAssist / systemScreenLocked / uiaScanInProgress / uiaActionInProgress 是会被重赋值的
// 模块级状态，所以 deps 给 getter（读）与 setter（uiaScanInProgress 要在 finally 里复位）。
function registerUiaIpc(ipcMain, deps) {
  const { isTrustedMainFrame, getInspectableWindowSources, parseWindowSourceHandle, inspectWindowWithUia,
    toPublicUiaSnapshot, handleUiaActionRequest, uiaSnapshots, computerV2Entry } = deps;
  ipcMain.handle('uia:windows', async (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '窗口列表请求来源无效。' };
    uiaSnapshots.clear();
    try {
      const windows = await getInspectableWindowSources();
      return { ok: true, windows };
    } catch (error) {
      return { ok: false, error: error.message || '无法读取应用窗口列表。' };
    }
  });
  ipcMain.handle('uia:inspect', async (event, sourceIdValue) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '控件检查请求来源无效。' };
    if (deps.activeComputerAssist || computerV2Entry.isBusy()) return { ok: false, error: '电脑任务正在准备或运行，请先停止。' };
    uiaSnapshots.clear();
    if (deps.systemScreenLocked) return { ok: false, error: '系统已锁屏，控件查看与操作已暂停。解锁后请重新扫描。' };
    if (typeof sourceIdValue !== 'string' || sourceIdValue.length > 100) {
      return { ok: false, error: '所选窗口无效；请刷新列表后重试。' };
    }
    if (deps.uiaScanInProgress || deps.uiaActionInProgress) return { ok: false, error: '当前已有控件读取或操作任务，请稍等。' };
    deps.uiaScanInProgress = true;
    try {
      // 动作前解析目标必须现枚举：下面紧跟着就可能发出 UIA 输入（写值/点击）。
      const windows = await getInspectableWindowSources({ fresh: true });
      const target = windows.find((item) => item.id === sourceIdValue);
      if (!target) return { ok: false, error: '窗口已关闭或受隐私保护；请刷新列表。' };
      const handle = parseWindowSourceHandle(target.id);
      if (!handle) return { ok: false, error: '系统没有提供安全可识别的窗口句柄。' };
      const result = await inspectWindowWithUia(handle);
      if (!result.ok) return result;
      if (deps.systemScreenLocked) return { ok: false, error: '扫描期间系统已锁屏；结果已丢弃。' };
      // 动作后的复查同理：窗口在这次扫描期间可能已经变了，只认当场读到的列表。
      const currentWindows = await getInspectableWindowSources({ fresh: true });
      const currentTarget = currentWindows.find((item) => item.id === sourceIdValue);
      if (!currentTarget || currentTarget.name !== target.name) {
        return { ok: false, error: '检查期间目标窗口发生变化；结果已丢弃，请重新选择。' };
      }
      const scan = result.snapshot;
      const actionSnapshot = {
        sourceId: currentTarget.id,
        electronTitle: currentTarget.name,
        handle,
        uiaTitle: scan.window.title,
        processId: scan.window.processId,
        elements: new Map(scan.elements.map((element) => [element.ref, element])),
      };
      const snapshotId = uiaSnapshots.issue(actionSnapshot);
      const publicSnapshot = toPublicUiaSnapshot(scan, currentTarget.name);
      if (!publicSnapshot) {
        uiaSnapshots.clear();
        return { ok: false, error: '控件信息格式无效，操作已拒绝。' };
      }
      return {
        ok: true,
        snapshotId,
        snapshot: publicSnapshot,
      };
    } catch (error) {
      return { ok: false, error: error.message || '只读控件检查失败。' };
    } finally {
      deps.uiaScanInProgress = false;
    }
  });
  ipcMain.handle('uia:discard', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false };
    uiaSnapshots.clear();
    return { ok: true };
  });
  ipcMain.handle('uia:invoke', async (event, payload) => {
    return handleUiaActionRequest(event, payload, 'invoke');
  });
  ipcMain.handle('uia:set-text', async (event, payload) => {
    return handleUiaActionRequest(event, payload, 'setValue');
  });
}

module.exports = { registerUiaIpc };
