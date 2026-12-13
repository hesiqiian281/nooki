'use strict';

// A separate sandboxed WebContents: no application preload, token injection or Node.
function createNapcatPanel({ BrowserWindow, Menu, parent, origin, enabled }) {
  let panel = null, selected = '', disposed = false;
  const allowed = (url, base) => {
    try {
      const target = new URL(url);
      return target.origin === base && !target.username && !target.password
        && (target.pathname === '/webui' || target.pathname.startsWith('/webui/'));
    } catch { return false; }
  };
  const close = () => { if (panel && !panel.isDestroyed()) panel.destroy(); panel = null; selected = ''; };
  async function open() {
    const owner = parent();
    if (disposed || !enabled() || !owner || owner.isDestroyed()) return { ok: false, error: '请先启用 QQ 通道并关联 NapCat。' };
    const base = origin();
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base) || !allowed(base + '/webui/', base)) return { ok: false, error: 'NapCat 面板地址无效。' };
    if (selected !== base) close();
    if (panel && !panel.isDestroyed()) { panel.show(); panel.focus(); return { ok: true }; }
    selected = base;
    const win = new BrowserWindow({ parent: owner, width: 1060, height: 740, show: false,
      skipTaskbar: true, title: 'QQ / NapCat 面板', webPreferences: {
        nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
        partition: 'whalebuddy-napcat-panel',
      } });
    panel = win;
    win.setMenu(null);
    const session = win.webContents.session;
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    session.webRequest.onBeforeRequest((details, callback) => {
      try {
        const url = new URL(details.url);
        callback({ cancel: !(['http:', 'ws:'].includes(url.protocol)
          && url.hostname === '127.0.0.1' && url.port === new URL(base).port
          && !url.username && !url.password) });
      } catch { callback({ cancel: true }); }
    });
    const stopDownload = event => event.preventDefault();
    session.on('will-download', stopDownload);
    const guard = (event, url) => { if (!allowed(url || event.url, base)) event.preventDefault(); };
    win.webContents.on('will-navigate', guard);
    win.webContents.on('will-redirect', guard);
    win.webContents.on('will-frame-navigate', event => { if (!event.isMainFrame) event.preventDefault(); });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    require('./chat-context-menu').installEditingMenu(win, Menu);
    win.once('ready-to-show', () => { if (!disposed && panel === win) win.show(); });
    win.on('closed', () => { session.removeListener('will-download', stopDownload); if (panel === win) panel = null; });
    try { await win.loadURL(base + '/webui/'); return { ok: true }; }
    catch { close(); return { ok: false, error: 'NapCat 面板未响应；请先检查 NapCat 是否正在运行。' }; }
  }
  return { open, close, dispose() { disposed = true; close(); } };
}
module.exports = { createNapcatPanel };
