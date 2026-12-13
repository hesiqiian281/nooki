'use strict';

// The owner displays no approval controls and never handles renderer IPC. Only
// Electron's native dialog can return a decision. It is not the workbench.
async function showComputerNativeConfirmation({ createOwner, showMessageBox, current = () => false }, options) {
  let owner, closed = false;
  const controller = new AbortController(), signal = options.signal;
  const dispose = () => {
    try { if (owner && !owner.isDestroyed()) { owner.hide(); owner.destroy(); } } catch { /* no permission */ }
  };
  const abort = () => { controller.abort(); dispose(); };
  if (signal?.aborted || !current()) return { response: 0 };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    owner = createOwner({ width: 440, height: 100, show: false, title: '电脑操作确认',
      alwaysOnTop: true, skipTaskbar: false, resizable: false, minimizable: false, maximizable: false,
      autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    owner.on('closed', () => { closed = true; controller.abort(); });
    await owner.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      '<!doctype html><meta charset="utf-8"><title>电脑操作确认</title><p>请在系统弹窗核对这一步操作。关闭此窗口将拒绝。</p>'));
    if (closed || signal?.aborted || !current()) return { response: 0 };
    owner.setAlwaysOnTop(true); owner.show(); owner.moveTop(); owner.focus();
    const answer = await showMessageBox(owner, { ...options, defaultId: 0, cancelId: 0, signal: controller.signal });
    if (closed || signal?.aborted || !current()) return { response: 0 };
    return { response: answer?.response === 1 ? 1 : 0 };
  } catch (error) {
    if (closed || signal?.aborted || !current()) return { response: 0 };
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    dispose();
  }
}
module.exports = { showComputerNativeConfirmation };
