'use strict';
const { isSemanticBrowserScope } = require('./computer-web-semantic-scope');
// npm registry metadata reviewed 2026-10-07. This does NOT attest local files.
const PLAYWRIGHT_VERSION = '1.63.0';
const PUBLISHED_INTEGRITY = 'sha512-rYCsBF/M5HjUch52bbtVONEFjv6Xu8sm8h72dNlR5bzIE1fvC/bxgspzkjSfU+MweEMmPM8KJebG6nnyxo5mCg==';
const MAX_PROFILES = 8, CLEANUP_MS = 2000;
function loadFixedPlaywright({ load = require } = {}) {
  // Legacy offline fixture helper only, not a distribution integrity gate.
  // Production remains unwired; package version alone never attests a runtime.
  try {
    const metadata = load('playwright-core/package.json');
    if (metadata.version !== PLAYWRIGHT_VERSION) return null;
    const driver = load('playwright-core');
    return driver?.chromium && typeof driver.chromium.launch === 'function' ? driver.chromium : null;
  } catch { return null; }
}

// Separate driver, never Electron CDP/Chrome profiles. Production is not wired in R3a.
// Every browser request is aborted; there is deliberately NO network-unlock API.
function createOfflineSemanticBrowser({ driver = null, current = () => false,
  setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let active = null, profiles = 0, healthy = true, disposed = false, nativePending = 0;
  function diagnostics() {
    const reason = disposed ? 'exiting' : !healthy ? 'cleanup_failed' : active ? 'busy'
      : profiles >= MAX_PROFILES ? 'profile_limit' : !driver?.launch ? 'runtime_unavailable' : 'ready';
    return Object.freeze({ reason, available: reason === 'ready', activeSlots: active ? 1 : 0,
      nativePending, profiles, maxProfiles: MAX_PROFILES, offline: true });
  }
  function release(job) {
    if (job.closed && job.cleanupDone && job.pending === 0 && active === job) active = null;
  }
  function track(job, operation) {
    job.pending++; nativePending++;
    return Promise.resolve().then(operation).finally(() => { job.pending--; nativePending--; release(job); });
  }
  async function nativeClose(job, resource) {
    if (!resource) return;
    try { await track(job, () => resource.close()); } catch { healthy = false; }
  }
  function bounded(job, operation, cleanupLate) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const abort = () => { if (!settled) { settled = true; reject(Error('stopped')); } };
      job.controller.signal.addEventListener('abort', abort, { once: true });
      if (job.closed || !job.scope.live() || current() !== true) {
        abort(); job.controller.signal.removeEventListener('abort', abort); return;
      }
      track(job, operation).then(value => {
        job.controller.signal.removeEventListener('abort', abort);
        if (settled || job.closed || !job.scope.live() || current() !== true) {
          if (cleanupLate) void cleanupLate(value);
          if (!settled) { settled = true; reject(Error('stopped')); }
          return;
        }
        settled = true; resolve(value);
      }, error => {
        job.controller.signal.removeEventListener('abort', abort);
        if (!settled) { settled = true; reject(error); }
      });
    });
  }
  function close(job) {
    if (job.cleanup) return job.cleanup;
    job.closed = true; job.controller.abort(); clearTimer(job.timer); job.unsubscribe?.();
    // Assign before native callbacks can synchronously re-enter close.
    job.cleanup = Promise.resolve().then(async () => {
      job.scope.revoke();
      const closing = Promise.all([nativeClose(job, job.context), nativeClose(job, job.browser)]);
      let timer;
      const drained = await Promise.race([closing.then(() => true), new Promise(resolve => {
        timer = setTimer(() => resolve(false), CLEANUP_MS);
      })]); clearTimer(timer);
      if (!drained || job.pending > 0) healthy = false;
      job.context = null; job.browser = null; job.page = null; job.cleanupDone = true; release(job);
      return Object.freeze({ ok: drained && healthy && job.pending === 0 });
    });
    return job.cleanup;
  }
  async function prepare(scope) {
    if (!diagnostics().available || current() !== true || !isSemanticBrowserScope(scope)
        || !scope.live() || !scope.claim()) return null;
    const job = { scope, controller: new AbortController(), pending: 0, closed: false, cleanupDone: false,
      browser: null, context: null, page: null, cleanup: null };
    active = job; profiles++;
    job.timer = setTimer(() => { void close(job); }, Math.max(1, scope.remainingMs())); job.timer.unref?.();
    job.unsubscribe = scope.onRevoked(() => { void close(job); });
    try {
      job.browser = await bounded(job, () => driver.launch({ headless: false, chromiumSandbox: true, timeout: Math.min(15000, scope.remainingMs()),
        args: ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] }),
        value => nativeClose(job, value));
      job.browser.on('disconnected', () => { void close(job); });
      job.context = await bounded(job, () => job.browser.newContext({ acceptDownloads: false, serviceWorkers: 'block',
        javaScriptEnabled: false, permissions: [], ignoreHTTPSErrors: false, viewport: { width: 1024, height: 720 },
        bypassCSP: false, offline: true }), value => nativeClose(job, value));
      await bounded(job, () => job.context.route('**/*', route => route.abort('blockedbyclient')));
      if (typeof job.context.routeWebSocket !== 'function') throw Error('websocket_guard_missing');
      await bounded(job, () => job.context.routeWebSocket('**/*', socket => socket.close()));
      job.context.on('serviceworker', () => { void close(job); });
      job.context.on('page', page => {
        if (job.creatingPage && !job.page) job.page = page;
        else if (job.page !== page) { void nativeClose(job, page); void close(job); }
      });
      job.creatingPage = true;
      const page = await bounded(job, () => job.context.newPage(), value => nativeClose(job, value));
      job.creatingPage = false;
      if (job.page && job.page !== page) throw Error('unexpected_page');
      job.page = page;
      page.on('close', () => { void close(job); });
      page.on('crash', () => { void close(job); });
      page.on('worker', () => { void close(job); });
      page.on('download', item => { void track(job, () => item.cancel()).catch(() => { healthy = false; }); void close(job); });
      page.on('dialog', dialog => { void track(job, () => dialog.dismiss()).catch(() => { healthy = false; }); void close(job); });
      page.on('filechooser', () => { void close(job); });
      page.on('framenavigated', () => { if (page.url() !== 'about:blank') void close(job); });
      if (!scope.live() || job.closed || page.url() !== 'about:blank' || current() !== true) throw Error('scope_changed');
      // No Page/Context/Browser/CDP object or screenshot method is exposed.
      return Object.freeze({ kind: 'semantic-browser-offline', live: () => {
        const valid = !job.closed && scope.live() && current() === true;
        if (!valid) void close(job); return valid;
      }, close: () => close(job) });
    } catch { await close(job); return null; }
  }
  return Object.freeze({ prepare, diagnostics, dispose: async () => {
    disposed = true; return active ? close(active) : Object.freeze({ ok: healthy && nativePending === 0 });
  } });
}
module.exports = { createOfflineSemanticBrowser, loadFixedPlaywright, PLAYWRIGHT_VERSION, PUBLISHED_INTEGRITY, MAX_PROFILES };
