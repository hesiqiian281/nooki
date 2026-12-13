'use strict';
// Unique source-only assembly bridge. The ordinary workbench never imports this module.
const { app, BrowserWindow, session, ipcMain, powerMonitor } = require('electron');
const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { verifyFixtureLaunch, revokeFixtureLaunch } = require('../scripts/lib/local-task-fixture-launch.contract');
const { createFixtureUiHost } = require('../scripts/lib/local-task-fixture-ui-host.contract');
const { registerFixtureUiIpc } = require('../scripts/lib/local-task-fixture-ui-ipc.contract');
let started = false;

async function startFixtureDiagnostic(receipt) {
  if (started || !verifyFixtureLaunch(receipt, app) || app.isReady() !== false) throw new Error('diagnostic_admission_invalid');
  started = true;
  if (!app.requestSingleInstanceLock()) { revokeFixtureLaunch(receipt); throw new Error('diagnostic_lock_denied'); }
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-features', 'MediaRouter');
  let win = null, ses = null, host = null, unregister = null, closing = null, exitRequested = false, locked = true;
  let deniedRequests = 0, allowedRequests = 0;
  const hooks = [];
  const page = path.resolve(__dirname, '..', 'ui/local-task-fixture.html');
  const pageUrl = pathToFileURL(page).href;
  const allow = new Set(['local-task-fixture.html', 'local-task-fixture.css', 'local-task-fixture-page.js', 'local-task-fixture-diagnostic.js']
    .map(file => pathToFileURL(path.resolve(__dirname, '..', 'ui', file)).href));
  function listen(emitter, event, fn) { emitter.on(event, fn); hooks.push([emitter, event, fn]); }
  const available = () => Boolean(!closing && !locked && verifyFixtureLaunch(receipt, app) && win && !win.isDestroyed()
    && win.isVisible() && !win.isMinimized());
  function protect(s, files) {
    s.webRequest.onBeforeRequest((detail, done) => {
      const allowed = files.has(detail.url); if (allowed) allowedRequests++; else deniedRequests++;
      done({ cancel: !allowed });
    });
    s.setPermissionCheckHandler(() => false);
    s.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    s.setDevicePermissionHandler(() => false);
    s.setDisplayMediaRequestHandler((_request, done) => done({}));
    listen(s, 'will-download', (event, item) => { event.preventDefault(); item.cancel(); });
  }
  function diagnostics() {
    return Object.freeze({ closing: Boolean(closing), window: win && !win.isDestroyed() ? 1 : 0,
      hooks: hooks.length, registered: Boolean(unregister), available: available(), locked,
      deniedRequests, allowedRequests, host: host?.diagnostics() || null });
  }
  function shutdown() {
    if (closing) return closing;
    // Assign before asynchronous work or destroy events can re-enter shutdown.
    closing = Promise.resolve().then(async () => {
      const failures = [];
      host?.invalidate('disabled'); revokeFixtureLaunch(receipt);
      try { if (unregister) await unregister(); else if (host) await host.dispose(); }
      catch { failures.push('ipc_or_host_cleanup_failed'); }
      unregister = null;
      if (win && !win.isDestroyed()) win.destroy(); win = null;
      if (ses) {
        for (const method of ['closeAllConnections', 'clearStorageData', 'clearCache', 'clearHostResolverCache']) {
          let timer;
          try { await Promise.race([ses[method](), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('cleanup_pending')), 2000); })]); }
          catch { failures.push('session_cleanup_failed'); }
          finally { clearTimeout(timer); }
        }
        ses = null;
      }
      // Removing these before destroying the last window lets Electron quit before awaited session cleanup.
      for (const [emitter, event, fn] of hooks.splice(0)) emitter.removeListener(event, fn);
      const d = host?.diagnostics();
      if (d && ['inFlight', 'retainedCallers', 'retainedPromises', 'retainedTimers'].some(key => d[key] !== 0)) failures.push('host_cleanup_pending');
      return Object.freeze({ ok: failures.length === 0, reasons: [...new Set(failures)], ...diagnostics() });
    });
    return closing;
  }
  function quit() {
    if (exitRequested) return; exitRequested = true;
    void shutdown().then(result => app.exit(result.ok ? 0 : 3), () => app.exit(3));
  }
  try {
    listen(app, 'before-quit', event => { event.preventDefault(); quit(); });
    listen(app, 'window-all-closed', quit);
    await app.whenReady();
    if (!verifyFixtureLaunch(receipt, app)) throw new Error('diagnostic_profile_changed');
    protect(session.defaultSession, new Set());
    ses = session.fromPartition('whale-local-fixture-' + crypto.randomBytes(16).toString('hex'), { cache: false });
    if (ses.isPersistent()) throw new Error('diagnostic_session_invalid');
    protect(ses, allow);
    try { locked = !['active', 'idle'].includes(powerMonitor.getSystemIdleState(1)); } catch { locked = true; }
    listen(powerMonitor, 'lock-screen', () => { locked = true; host?.invalidate('locked'); });
    listen(powerMonitor, 'unlock-screen', () => { locked = false; }); // No automatic read/retry/re-arming of the document.
    host = createFixtureUiHost({ enabled: true, ownedProfileReady: true, expectedDocumentURL: pageUrl,
      getWindow: () => win, available, busy: () => false, getPolicyRevision: () => 'source-fixture-v1' });
    unregister = registerFixtureUiIpc(ipcMain, host);
    win = new BrowserWindow({ width: 700, height: 480, minWidth: 520, minHeight: 360, show: false,
      backgroundColor: '#101720', title: '鲸鱼娘 · 本地夹具诊断',
      webPreferences: { session: ses, preload: path.join(__dirname, 'local-task-fixture-preload.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: false, spellcheck: false } });
    win.setMenu(null); win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    listen(win.webContents, 'will-navigate', (event, url) => { if (url !== pageUrl) event.preventDefault(); });
    listen(win.webContents, 'will-frame-navigate', event => { if (!event.isMainFrame || event.url !== pageUrl) event.preventDefault(); });
    listen(win.webContents, 'will-attach-webview', event => event.preventDefault());
    listen(win.webContents, 'did-start-navigation', (_e, _url, _sameDocument, main) => { if (main) host.invalidate('document_changed'); });
    listen(win.webContents, 'did-start-loading', () => { if (win?.webContents.isLoadingMainFrame()) host.invalidate('document_changed'); });
    listen(win.webContents, 'render-process-gone', () => { host.invalidate('owner_gone'); quit(); });
    listen(win, 'hide', () => host.invalidate('hidden'));
    listen(win, 'minimize', () => host.invalidate('hidden'));
    listen(win, 'close', event => { event.preventDefault(); host.invalidate('owner_gone'); quit(); });
    listen(win, 'closed', () => { win = null; host.invalidate('owner_gone'); quit(); });
    await win.loadFile(page);
    if (!closing && verifyFixtureLaunch(receipt, app)) win?.show();
    return Object.freeze({ shutdown, diagnostics }); // Main-private handle; never passed through preload/IPC.
  } catch {
    await shutdown(); throw new Error('diagnostic_initialization_failed');
  }
}
module.exports = { startFixtureDiagnostic };
