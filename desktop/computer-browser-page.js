'use strict';
const { bindComputerBrowserEvidenceReader } = require('./computer-browser-scope');
const { createComputerBrowserTransport } = require('./computer-browser-transport');
const { createComputerBrowserResources } = require('./computer-browser-resources');
const { createComputerBrowserObservation } = require('./computer-browser-observation');

// Private adapter, installed only on the isolation manager's OWN session/view.
// HTTPS is served by a one-use bounded transport response, never Chromium net.
// Only bounded same-origin static assets are admitted; scripts/input stay denied.
function attachComputerBrowserPage({ scope, ses, wc, partition, close, network = {} }) {
  const url = scope.describe().url;
  let started = false, loaded = false;
  let stopped = false, resolveStopped;
  const stoppedLoading = new Promise(resolve => { resolveStopped = resolve; });
  let loading = false, checking = false, identity, resources;
  const stop = () => { void close(); return false; };
  const live = () => scope.live() && !wc.isDestroyed() && wc.session === ses && ses.isPersistent() === false;
  async function untilRevoked(operation) {
    let unsubscribe;
    try {
      return await Promise.race([
        new Promise((_, reject) => { unsubscribe = scope.onInvalidated(() => reject(new Error('revoked'))); }),
        Promise.resolve().then(operation),
      ]);
    } finally { unsubscribe?.(); }
  }
  function readEvidence() {
    try {
      if (!live() || !resources?.rootSource() || !resources.summary() || !loaded || !stopped || wc.isLoadingMainFrame() || wc.getURL() !== url) return null;
      const frame = wc.mainFrame;
      if (!frame || frame.detached || frame.parent !== null || frame.url !== url || frame.frames.length) return null;
      const evidence = { webContentsId: wc.id, partition, persistent: false, url: frame.url, isMainFrame: true,
        processId: frame.processId, routingId: frame.routingId, frameTreeNodeId: frame.frameTreeNodeId };
      if (identity && JSON.stringify(evidence) !== JSON.stringify(identity)) return null;
      return evidence;
    } catch { return null; }
  }
  if (!bindComputerBrowserEvidenceReader(scope, readEvidence)) throw new Error('evidence_binding');
  // Only a main-provided bounded resolver/client may be injected for fixtures.
  // Scope, contents id and actual session resolver cannot be replaced by options.
  if (!network || Array.isArray(network) || Object.keys(network).some(key =>
    !['resolveHost', 'openResponse', 'proxyEnvironment', 'now', 'resolveProxy'].includes(key))) throw new Error('network_options');
  const transport = createComputerBrowserTransport({ ...network, scope, webContentsId: wc.id,
    resolveProxy: network.resolveProxy || (value => ses.resolveProxy(value)) });
  if (!transport) throw new Error('transport');
  scope.onInvalidated(() => { identity = null; transport.close(); });
  resources = createComputerBrowserResources({ scope, transport, webContentsId: wc.id, readFrame: () => wc.mainFrame, live });

  // No default-session protocol registration, net.fetch or network fallback.
  ses.protocol.handle('https', incoming => resources.respond(incoming));
  ses.webRequest.onBeforeRequest((detail, callback) => {
    let allowed = false;
    try {
      allowed = live() && loading && started && resources.admit(detail);
    } catch { allowed = false; }
    callback({ cancel: !allowed });
    // Passive resources are denied without turning an image failure into a new
    // permission. Any unexpected main navigation terminates the task.
    if (!allowed && detail.resourceType === 'mainFrame') stop();
  });
  ses.webRequest.onBeforeSendHeaders((detail, callback) => {
    callback(resources.requestHeaders(detail));
  });
  ses.webRequest.onHeadersReceived((detail, callback) => {
    // Custom protocol responses in Electron 44 do not emit this hook. If a
    // runtime emits it, retain proven headers; never require fictitious hooks
    // or fall back to native networking when it is absent.
    callback(resources.responseHeaders(detail));
  });
  wc.on('did-start-navigation', detail => {
    if (!live() || !loading || started || detail.url !== url || detail.isMainFrame !== true
        || detail.isSameDocument !== false) { stop(); return; }
    started = true;
    if (!scope.navigationStarted(detail)) stop();
  });
  wc.on('did-finish-load', () => {
    if (!live() || !loading || !resources.rootSource() || loaded) { stop(); return; }
    loaded = true;
  });
  wc.on('did-stop-loading', () => {
    if (!live() || !loading) { stop(); return; }
    if (!loaded) return; // Initial about:blank may stop before our page completes.
    if (stopped) { stop(); return; }
    if (!resources.seal()) { stop(); return; }
    stopped = true; resolveStopped();
  });
  wc.on('did-fail-load', () => { stop(); });
  wc.on('did-fail-provisional-load', () => { stop(); });
  wc.on('frame-created', (_event, detail) => {
    if (detail?.frame?.parent !== null) stop();
  });
  async function check() {
    if (!live() || !identity || checking || !readEvidence()) return stop();
    checking = true;
    try { return await untilRevoked(() => scope.check()) === true && live() || stop(); }
    catch { return stop(); }
    finally { checking = false; }
  }
  const observation = createComputerBrowserObservation({ scope, check,
    readContext: () => {
      const frame = readEvidence(), source = resources.rootSource(), assets = resources.summary();
      return frame && source && assets ? { frame, documentDigest: source.digest, assets } : null;
    },
    subscribePaint: callback => {
      // The first queued paint after load may still contain the old blank
      // compositor surface. Drain it, request another frame in a later turn,
      // and only expose that new paint. Observation's original timeout applies.
      let first = true, subscribed = true;
      const repaint = () => setImmediate(() => { if (subscribed && live()) wc.invalidate(); });
      const listener = (_event, _rect, image) => {
        if (!subscribed || !live()) return;
        if (first) { first = false; repaint(); return; }
        // A load event/two paints do not guarantee compositor readiness. Do
        // not upload a wholly solid placeholder. Wait only within the existing
        // 5-second preview/original deadline; truly blank pages fail closed.
        try {
          const size = image?.getSize?.();
          if (!size || size.width < 1 || size.height < 1 || size.width > 1600 || size.height > 1200
              || typeof image.toBitmap !== 'function') { stop(); return; }
          const pixels = image.toBitmap();
          if (!Buffer.isBuffer(pixels) || pixels.length !== size.width * size.height * 4) { stop(); return; }
          let varied = false;
          for (let i = 4; i < pixels.length; i += 4) {
            if (pixels[i] !== pixels[0] || pixels[i + 1] !== pixels[1] || pixels[i + 2] !== pixels[2]) { varied = true; break; }
          }
          pixels.fill(0); // Own NativeImage bitmap copy, never its shared surface.
          if (!varied) { repaint(); return; }
          callback(image);
        } catch { stop(); }
      };
      wc.on('paint', listener); return () => { subscribed = false; wc.off('paint', listener); };
    },
    requestPaint: () => wc.invalidate(),
  });
  return Object.freeze({
    async load() {
      if (loading || !live()) return stop();
      loading = true;
      try {
        return await untilRevoked(async () => {
          if (await scope.begin() !== true || !live()) return stop();
          await wc.loadURL(url);
          // loadURL resolves at did-finish-load, before Electron 44 clears
          // isLoadingMainFrame. Wait for the real terminal event, bounded by
          // the SAME scope cancellation/deadline, not a guessed sleep.
          await stoppedLoading;
          await new Promise(resolve => setImmediate(resolve));
          if (!live() || !loaded || !resources.rootSource() || await scope.check({ initial: true }) !== true || !live()) return stop();
          identity = Object.freeze(readEvidence());
          return true;
        });
      } catch { return stop(); }
    },
    live: () => { if (identity && live() && readEvidence()) return true; return stop(); },
    check,
    preview: () => observation.preview(),
    resourceSummary: () => identity && live() && readEvidence() ? resources.summary() : null,
    summary: () => identity && live() && readEvidence() ? Object.freeze({ kind: 'browser-readonly-page',
      bytes: resources.rootSource().bytes, digest: resources.rootSource().digest,
      state: 'identity-verified', inputAllowed: false, modelAllowed: false }) : null,
  });
}
module.exports = { attachComputerBrowserPage };
