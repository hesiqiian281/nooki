'use strict';
const crypto = require('node:crypto');
const { isComputerBrowserScope } = require('./computer-browser-scope');
const { attachComputerBrowserPage } = require('./computer-browser-page');
const MAX_PROFILES = 8;
const CLEANUP_TIMEOUT_MS = 2000;

// Own hidden views only: prepare stays offline; preparePage uses the separate
// bounded read-only protocol adapter. Never reuse a real browser profile, model,
// clipboard, input or Chromium network fallback.
function createComputerBrowserIsolation({ fromPartition, createWindow, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let active = false, profiles = 0, healthy = true;
  let disposed = false, closeActive = null, cleaning = 0, pendingNativeCleanup = 0, windows = 0;
  const used = new WeakSet();
  function status() {
    const reason = disposed ? 'exiting' : !healthy ? 'cleanup_failed' : active ? 'busy' : profiles >= MAX_PROFILES ? 'profile_limit'
      : typeof fromPartition !== 'function' || typeof createWindow !== 'function' ? 'unavailable' : 'ready';
    const messages = { ready: '只读页面可准备；本次网址和截图仍须分别确认。', busy: '只读页面正在使用或清理，请等待结束。',
      profile_limit: '本次运行的只读页面配额已满，请正常退出工作台再启动；不会清理你的浏览器数据。',
      cleanup_failed: '前一次只读页面清理未完整确认，本实例停止再开页面；请正常退出工作台后重新启动。',
      unavailable: '只读页面组件不可用，请检查应用运行环境。', exiting: '只读页面宿主正在退出，不再创建页面。' };
    return Object.freeze({ available: reason === 'ready', reason, message: messages[reason], profiles, maxProfiles: MAX_PROFILES });
  }
  async function prepare(scope, pageNetwork) {
    if (disposed || !isComputerBrowserScope(scope) || !scope.live() || active || !healthy || profiles >= MAX_PROFILES
        || typeof fromPartition !== 'function' || typeof createWindow !== 'function') return null;
    active = true;
    let ses, win, page, closed = false, cleanup, timer, unsubscribe, windowCounted = false;
    function uncountWindow() { if (windowCounted) { windowCounted = false; windows--; } }
    const partition = 'whale-browser-' + crypto.randomBytes(24).toString('hex');
    async function close() {
      if (cleanup) return cleanup;
      closed = true;
      cleaning++;
      // Assign the promise before destroy/invalidate can synchronously emit closed/abort.
      // Defer native stop/destroy until Electron's navigation callback has fully
      // unwound. A microtask can run inside its native stack and deadlock stop().
      cleanup = new Promise(resolve => setImmediate(resolve)).then(async () => {
        let clean = true;
        if (win && !win.isDestroyed()) {
          try { win.webContents.stop(); } catch { clean = false; }
          try { win.destroy(); } catch { clean = false; }
        }
        if (win?.isDestroyed()) uncountWindow();
        else if (win) clean = false;
        // Let Chromium process view destruction before touching its session.
        // A resolved destroy()/closed event does not mean native teardown IPC
        // has drained; entering session cleanup in that same turn can stall.
        await new Promise(resolve => setImmediate(resolve));
        // Replace page closures with inert deny handlers before unhandling our
        // protocol. Never reset to Chromium's permissive/default network path.
        if (ses) for (const method of ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']) {
          try { ses.webRequest[method]((_details, callback) => callback({ cancel: true })); } catch { clean = false; }
        }
        const operations = ses ? ['closeAllConnections', 'clearStorageData', 'clearCache', 'clearHostResolverCache'] : [];
        // Also release registration after partial adapter construction failure.
        // This is our validated private session; unknown/shared sessions never reach here.
        if (pageNetwork !== undefined) operations.unshift('unhandle');
        for (const method of operations) {
          let deadline;
          const operation = Promise.resolve().then(() => method === 'unhandle' ? ses.protocol.unhandle('https') : ses[method]());
          pendingNativeCleanup++;
          const tracked = operation.then(value => { pendingNativeCleanup--; return value; }, error => { pendingNativeCleanup--; throw error; });
          try { await Promise.race([tracked,
            new Promise((_, reject) => { deadline = setTimer(() => reject(Error('cleanup_timeout')), CLEANUP_TIMEOUT_MS); })]); }
          catch { clean = false; }
          finally { clearTimer(deadline); }
        }
        if (!clean) healthy = false;
        cleaning--; active = false; if (closeActive === close) closeActive = null;
        page = null; if (!win || win.isDestroyed()) win = null; ses = null;
        return { ok: clean };
      });
      clearTimer(timer); unsubscribe?.(); scope.invalidate();
      return cleanup;
    }
    closeActive = close;
    try {
      const candidate = fromPartition(partition, { cache: false }); profiles++;
      // Never clear a persistent/shared/unknown session on validation failure.
      if (!candidate || used.has(candidate) || candidate.isPersistent() !== false) {
        healthy = false; throw new Error('not_isolated');
      }
      ses = candidate;
      used.add(ses);
      // Install default-deny policies before constructing any renderer.
      ses.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: true }));
      ses.webRequest.onBeforeSendHeaders((_details, callback) => callback({ cancel: true }));
      ses.webRequest.onHeadersReceived((_details, callback) => callback({ cancel: true }));
      ses.setPermissionCheckHandler(() => false);
      ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      ses.setDevicePermissionHandler(() => false);
      ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
      ses.on('will-download', (event, item) => { event.preventDefault(); try { item.cancel(); } catch { /* no download */ } });
      win = createWindow({ width: 960, height: 720, show: false, focusable: false, skipTaskbar: true,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
          nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, javascript: false, webSecurity: true,
          allowRunningInsecureContent: false, webviewTag: false, plugins: false, devTools: false, spellcheck: false,
          ...(pageNetwork !== undefined ? { offscreen: true, backgroundThrottling: false } : {}),
          navigateOnDragDrop: false, safeDialogs: true, disableDialogs: true, autoplayPolicy: 'user-gesture-required' } });
      windows++; windowCounted = true;
      const wc = win.webContents;
      if (wc.session !== ses || !scope.bind({ webContentsId: wc.id, partition, persistent: ses.isPersistent() })) throw new Error('wrong_view');
      if (pageNetwork !== undefined) wc.setFrameRate(10); // Bounded readonly offscreen painting, not an input capability.
      win.setMenu(null);
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      const deny = event => { event.preventDefault(); void close(); };
      for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview', 'before-input-event', 'before-mouse-event']) wc.on(event, deny);
      const fatal = ['did-navigate-in-page', 'render-process-gone', 'unresponsive'];
      if (pageNetwork === undefined) fatal.push('did-start-navigation');
      for (const event of fatal) wc.on(event, () => { void close(); });
      wc.on('login', (event, _info, _auth, callback) => {
        event.preventDefault(); try { if (typeof callback === 'function') callback(); } finally { void close(); }
      });
      win.on('closed', () => { uncountWindow(); void close(); });
      unsubscribe = scope.onInvalidated(() => { void close(); });
      timer = setTimer(() => { void close(); }, Math.max(1, scope.remainingMs()));
      timer.unref?.();
      if (closed || !scope.live()) throw new Error('scope_expired');
      if (pageNetwork !== undefined) {
        page = attachComputerBrowserPage({ scope, ses, wc, partition, close, network: pageNetwork });
        if (await page.load() !== true || closed) throw new Error('page_failed');
        return Object.freeze({ kind: 'browser-readonly-page', live: page.live, check: page.check,
          summary: page.summary, resourceSummary: page.resourceSummary, preview: page.preview, close });
      }
      // No raw window/session object is returned or serializable, and no transport unlock method exists.
      return Object.freeze({ kind: 'browser-prepared-offline', live: () => {
        if (!closed && scope.live() && win && !win.isDestroyed()) return true;
        void close(); return false;
      }, close });
    } catch { await close(); return null; }
  }
  function diagnostics() { return Object.freeze({ activeViews: active ? 1 : 0, windows, cleaning, pendingNativeCleanup, profiles }); }
  function dispose() { disposed = true; return closeActive ? closeActive() : Promise.resolve({ ok: healthy && windows === 0 && pendingNativeCleanup === 0 }); }
  return Object.freeze({ status, diagnostics, dispose, prepare: scope => prepare(scope), preparePage: (scope, network = {}) => prepare(scope, network) });
}
module.exports = { createComputerBrowserIsolation, MAX_PROFILES };
