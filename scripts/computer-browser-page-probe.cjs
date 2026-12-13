'use strict';
// Real Electron renderer + self-owned CONNECT/TLS fixture. No real website,
// account/profile, input, model or production launch flags are involved.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const http = require('node:http'), https = require('node:https'), net = require('node:net'), tls = require('node:tls');
const { spawnSync } = require('node:child_process');
const { app, BrowserWindow, session, nativeImage } = require('electron');
const { createComputerResourceAuthorizer } = require('../desktop/computer-resource-authorization');
const { createComputerBrowserScope } = require('../desktop/computer-browser-scope');
const { createComputerBrowserIsolation } = require('../desktop/computer-browser-isolation');
const { createBrowserHttpClient } = require('../desktop/computer-browser-http');
const { takeComputerBrowserPreview } = require('../desktop/computer-browser-observation');
const { createComputerBrowserWorkflow } = require('../desktop/computer-browser-workflow');
const { encodeComputerObservation } = require('../desktop/computer-observation');
const base = path.join(__dirname, '..', '.runtime-cache'); fs.mkdirSync(base, { recursive: true });
const out = fs.mkdtempSync(path.join(base, 'browser-page-native-'));
const profile = path.join(out, 'fixture-profile'); fs.mkdirSync(profile);
app.setPath('userData', profile); app.setPath('sessionData', profile);
app.disableHardwareAcceleration(); // Fixture-only, not a production fix or sandbox relaxation.
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {});
const sockets = new Set(), events = []; let web, proxy, active, win, connects = 0, gets = 0;
events.push = (...rows) => {
  const count = Array.prototype.push.apply(events, rows);
  fs.writeFileSync(path.join(out, 'events.json'), JSON.stringify(events, null, 2));
  return count;
};
let finished = false, nativePageRenderingVerified = false, painted;
let resolvePaint;
const paintedPage = new Promise(resolve => { resolvePaint = resolve; });
const track = socket => { sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => sockets.delete(socket)); };
async function fixtureScope() {
  const state = { appRef: 'a'.repeat(48), generation: 1, snapshotToken: 'b'.repeat(48),
    policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64), active: true };
  const expiresAtMs = Date.now() + 15000;
  const auth = createComputerResourceAuthorizer({ appRefs: [state.appRef], expiresAtMs,
    policyRevision: state.policyRevision, recipientRevision: state.recipientRevision,
    getContext: () => state, confirm: async () => true }); // Synthetic fixture consent.
  const row = await auth.prepareUrl('https://www.microsoft.com/');
  const fields = { resourceRef: row.resourceRef, requestId: '1'.repeat(48), appRef: state.appRef,
    generation: 1, snapshotToken: state.snapshotToken };
  return createComputerBrowserScope({ authorizer: auth, grant: await auth.authorize(fields), fields, expiresAtMs,
    current: () => true, verifyTask: async () => true, consumeStep: () => true, readEvidence: async () => null });
}
async function main() {
  const generated = spawnSync(process.env.BROWSER_PROBE_PWSH || 'pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File',
    path.join(__dirname, 'computer-browser-tls-fixture.ps1')], { windowsHide: true, shell: false, encoding: 'utf8', timeout: 10000, maxBuffer: 32768 });
  if (generated.status !== 0 || generated.error) throw Error('Ephemeral fixture certificate generation failed');
  const certificate = JSON.parse(generated.stdout.trim());
  const staticMode = process.env.BROWSER_PROBE_STATIC === '1';
  const css = 'html,body{margin:0;background:white}div,img.g{width:160px;height:160px;float:left}.r{background:#ff0000}.g{background:#00ff00}.b{background:#0000ff}';
  const body = Buffer.from('<!doctype html><html><head><title>Fixture Readonly Page</title>'
    + (staticMode ? '<link rel="stylesheet" href="/style.css">' : '<style>' + css + '</style>')
    + '</head><body><div class=r></div>' + (staticMode ? '<img class=g src="/green.png">' : '<div class=g></div>')
    + '<div class=b></div><script>document.body.style.background="black";fetch("https://bad.example/")</script><img src="https://bad.example/denied.png"></body></html>');
  const green = nativeImage.createFromBitmap(Buffer.from([0, 255, 0, 255]), { width: 1, height: 1 }).toPNG();
  const routes = { '/': [body, 'text/html; charset=utf-8'], '/style.css': [Buffer.from(css), 'text/css'], '/green.png': [green, 'image/png'] };
  web = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    gets++; assert.equal(req.method, 'GET'); assert.ok(routes[req.url]); assert.equal(req.headers.host, 'www.microsoft.com');
    assert.equal(req.headers.cookie, undefined); assert.equal(req.headers.authorization, undefined);
    const [content, mime] = routes[req.url];
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': content.length, 'Set-Cookie': 'fixture=never-forward' });
    res.end(content);
  });
  web.on('connection', track); web.on('tlsClientError', () => {});
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
  proxy = http.createServer((_req, res) => { res.writeHead(405); res.end(); }); proxy.on('connection', track);
  proxy.on('connect', (req, socket, head) => {
    connects++; assert.equal(req.url, '1.1.1.1:443'); assert.equal(head.length, 0);
    const upstream = net.connect(web.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); socket.pipe(upstream); upstream.pipe(socket);
    });
    track(upstream); socket.once('close', () => upstream.destroy()); upstream.once('close', () => socket.destroy());
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  await app.whenReady();
  const manager = createComputerBrowserIsolation({
    fromPartition(partition, options) {
      const ses = session.fromPartition(partition, options);
      for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']) {
        const install = ses.webRequest[name].bind(ses.webRequest);
        ses.webRequest[name] = handler => install((detail, callback) => {
          events.push({ event: name, url: detail.url, type: detail.resourceType, id: detail.id,
            contentsId: detail.webContentsId, initiator: detail.initiatorOrigin, uploadCount: detail.uploadData?.length,
            hasFrame: !!detail.frame, sameFrame: win && detail.frame === win.webContents.mainFrame,
            root: detail.frame?.parent === null, method: detail.method, uploadType: typeof detail.uploadData });
          return handler(detail, result => {
            events.push({ event: name + '-result', cancel: result.cancel === true }); callback(result);
          });
        });
      }
      const handle = ses.protocol.handle.bind(ses.protocol);
      ses.protocol.handle = (scheme, handler) => handle(scheme, incoming => {
        events.push({ event: 'protocol', url: incoming.url, method: incoming.method, bodyNull: incoming.body === null,
          initiator: incoming.initiatorOrigin }); return handler(incoming);
      });
      for (const name of ['closeAllConnections', 'clearStorageData', 'clearCache', 'clearHostResolverCache']) {
        const original = ses[name].bind(ses);
        ses[name] = async () => { events.push({ event: name + '-start' }); await original(); events.push({ event: name + '-end' }); };
      }
      return ses;
    },
    createWindow(options) {
      win = new BrowserWindow(options);
      const originalStop = win.webContents.stop.bind(win.webContents), originalDestroy = win.destroy.bind(win);
      win.webContents.stop = () => { events.push({ event: 'stop-start' }); originalStop(); events.push({ event: 'stop-end' }); };
      win.destroy = () => { events.push({ event: 'destroy-start' }); originalDestroy(); events.push({ event: 'destroy-end' }); };
      win.webContents.setFrameRate(10);
      win.webContents.startPainting();
      win.webContents.on('paint', (_detail, _rectangle, image) => {
        if (image.isEmpty()) return;
        const size = image.getSize(), pixels = image.toBitmap();
        if (!events.some(row => row.event === 'first-paint')) {
          events.push({ event: 'first-paint', size, bitmapBytes: pixels.length, firstPixel: [...pixels.subarray(0, 4)] });
          fs.writeFileSync(path.join(out, 'first-paint.png'), image.toPNG());
        }
        if (size.width < 480 || size.height < 160 || pixels.length !== size.width * size.height * 4) return;
        const pixel = x => [...pixels.subarray((80 * size.width + x) * 4, (80 * size.width + x) * 4 + 3)];
        if (JSON.stringify([pixel(80), pixel(240), pixel(400)]) !== JSON.stringify([[0, 0, 255], [0, 255, 0], [255, 0, 0]])) return;
        painted = image; resolvePaint();
      });
      const isLoading = win.webContents.isLoadingMainFrame.bind(win.webContents);
      win.webContents.isLoadingMainFrame = () => {
        const loading = isLoading(), frame = win.webContents.mainFrame;
        events.push({ event: 'native-read', loading, url: frame.url, root: frame.parent === null,
          detached: frame.detached, frames: frame.frames.length, processId: frame.processId, routingId: frame.routingId,
          frameTreeNodeId: frame.frameTreeNodeId });
        return loading;
      };
      for (const name of ['did-start-navigation', 'did-finish-load', 'did-fail-load', 'render-process-gone', 'frame-created',
        'will-navigate', 'will-frame-navigate', 'will-redirect', 'before-input-event', 'before-mouse-event', 'unresponsive']) {
        win.webContents.on(name, (detail, arg) => events.push({ event: name, url: detail?.url, main: detail?.isMainFrame,
          sameDocument: detail?.isSameDocument, argument: typeof arg === 'number' ? arg : undefined,
          exitCode: arg?.exitCode, reason: arg?.reason,
          childFrame: name === 'frame-created' ? arg?.frame?.parent !== null : undefined }));
      }
      return win;
    },
  });
  const client = createBrowserHttpClient({ tlsConnect: options => tls.connect({ ...options, ca: certificate.cert }) });
  const network = { openResponse: client.open, proxyEnvironment: () => ({}),
    resolveProxy: async () => `PROXY 127.0.0.1:${proxy.address().port}`,
    resolveHost: async () => [{ address: '1.1.1.1', family: 4 }] };
  if (process.env.BROWSER_PROBE_WORKFLOW === '1') {
    const expiryMode = process.env.BROWSER_PROBE_CONFIRMATION === 'expire';
    let steps = 0, approvals = 0, answers = 0, localDigest, previewCleared = false, confirmationStarted, confirmationAborted = false;
    const crypto = require('node:crypto');
    const workflow = createComputerBrowserWorkflow({
      onFailure: error => { events.push({ event: 'workflow-failure', stack: error.stack }); },
      confirmOpen: async () => { approvals++; return true; }, // Synthetic fixture consent, never real user approval.
      preparePage: async scope => { active = await manager.preparePage(scope, network); return active; },
      encodePreview: bytes => encodeComputerObservation(nativeImage.createFromBuffer(bytes), nativeImage.createFromBuffer),
      showPreview: observation => {
        localDigest = crypto.createHash('sha256').update(observation.dataUrl).digest('hex');
        fs.writeFileSync(path.join(out, 'workflow-preview.jpg'), Buffer.from(observation.dataUrl.split(',')[1], 'base64'));
        if (expiryMode) {
          const image = nativeImage.createFromBuffer(Buffer.from(observation.dataUrl.split(',')[1], 'base64'));
          const size = image.getSize(), pixels = image.toBitmap(); assert.ok(size.width >= 480 && size.height >= 160);
          for (const [x, color] of [[80, [0, 0, 255]], [240, [0, 255, 0]], [400, [255, 0, 0]]]) {
            const offset = (80 * size.width + x) * 4;
            color.forEach((value, i) => assert.ok(Math.abs(pixels[offset + i] - value) < 8, 'expiry fixture color'));
          }
          nativePageRenderingVerified = true;
        }
      },
      clearPreview: () => { previewCleared = true; },
      confirmObservation: async value => {
        approvals++; assert.equal(value.imageDigest, localDigest); assert.equal(approvals, 2);
        assert.equal((await win.webContents.session.cookies.get({})).length, 0);
        assert.equal(value.signal.aborted, false);
        if (expiryMode) {
          confirmationStarted = Date.now();
          return new Promise(resolve => value.signal.addEventListener('abort', () => {
            confirmationAborted = true; resolve(false);
          }, { once: true })); // Mock dialog, REAL 15-second child deadline.
        }
        return true;
      },
      analyze: async payload => {
        answers++; assert.equal(payload.observation_source, 'browser'); assert.equal(payload.observation_only, true);
        assert.equal(payload.max_steps, 1); assert.equal(payload.configuration_revision, 'd'.repeat(64));
        assert.equal(payload.tools, undefined); assert.equal(payload.url, undefined);
        assert.equal(crypto.createHash('sha256').update(payload.screenshot).digest('hex'), localDigest);
        assert.equal(win.isVisible(), false); assert.equal(win.webContents.getLastWebPreferences().sandbox, true);
        assert.equal(win.webContents.getLastWebPreferences().javascript, false);
        const image = nativeImage.createFromBuffer(Buffer.from(payload.screenshot.split(',')[1], 'base64'));
        const size = image.getSize(), pixels = image.toBitmap(); assert.ok(size.width >= 480 && size.height >= 160);
        for (const [x, color] of [[80, [0, 0, 255]], [240, [0, 255, 0]], [400, [255, 0, 0]]]) {
          const offset = (80 * size.width + x) * 4;
          color.forEach((value, i) => assert.ok(Math.abs(pixels[offset + i] - value) < 8, 'JPEG fixture color'));
        }
        nativePageRenderingVerified = true;
        return { ok: true, text: 'Fixture single-frame answer (no real model)' };
      },
      cancelModel: async () => { throw Error('unexpected cancellation of successful fixture'); },
    });
    const result = await workflow({ request: { resource: 'web-page-observe', url: 'https://www.microsoft.com/',
      task: 'Describe the fixture color blocks', maxSteps: 3 }, recipient: { revision: 'd'.repeat(64), model: 'fixture' },
      policyRevision: 'c'.repeat(48), expiresAtMs: Date.now() + (expiryMode ? 30000 : 15000), signal: new AbortController().signal,
      current: () => true, verifyTask: async () => true, consumeStep: () => ++steps <= 3 });
    if (expiryMode) {
      assert.equal(result.ok, false); assert.match(result.error, /确认.*过期/); assert.equal(steps, 2); assert.equal(answers, 0);
      assert.equal(confirmationAborted, true); assert.ok(Date.now() - confirmationStarted >= 14000);
      assert.ok(Date.now() - confirmationStarted < 18000, 'did not wait for original 30s task deadline');
    } else { assert.equal(result.ok, true, result.error); assert.equal(steps, 3); assert.equal(answers, 1); }
    assert.equal(approvals, 2);
    assert.equal(previewCleared, true); assert.equal(win.isDestroyed(), true);
    assert.equal(gets, staticMode ? 3 : 1); assert.equal(connects, gets);
    assert.equal(manager.status().reason, 'ready'); assert.equal(manager.status().profiles, 1);
    return { passed: true, singleFrameWorkflowVerified: !expiryMode, confirmationExpiryVerified: expiryMode,
      confirmationElapsedMs: expiryMode ? Date.now() - confirmationStarted : undefined,
      childSignalAbortVerified: expiryMode && confirmationAborted, syntheticConsentCount: approvals, syntheticAnswerCount: answers,
      jpegPixelsAndDigestVerified: true, cleanupVerified: true, boundedStaticResourcesVerified: staticMode };
  }
  const scope = await fixtureScope();
  active = await manager.preparePage(scope, network);
  assert.ok(active, 'readonly page preparation failed'); assert.equal(await active.check(), true);
  assert.equal(active.summary().bytes, body.length); assert.equal(scope.permitsTool('observe'), false);
  assert.equal(win.webContents.getTitle(), 'Fixture Readonly Page');
  assert.equal(win.isVisible(), false); assert.equal(win.webContents.getLastWebPreferences().javascript, false);
  assert.equal(win.webContents.getLastWebPreferences().sandbox, true);
  // Await an actual offscreen paint, not a sleep/capture before compositor ready.
  await paintedPage;
  const image = painted;
  assert.equal(image.isEmpty(), false); const size = image.getSize(), pixels = image.toBitmap();
  assert.ok(size.width >= 480 && size.height >= 160);
  for (const [x, color] of [[80, [0, 0, 255]], [240, [0, 255, 0]], [400, [255, 0, 0]]]) {
    const offset = (80 * size.width + x) * 4;
    assert.deepEqual([...pixels.subarray(offset, offset + 3)], color, 'own fixture color block');
  }
  fs.writeFileSync(path.join(out, 'fixture-page.png'), image.toPNG()); nativePageRenderingVerified = true;
  const preview = await active.preview(); assert.ok(preview, 'fresh local paint preview missing');
  assert.equal(preview.modelAllowed, false);
  const local = takeComputerBrowserPreview(preview, { scope }); assert.ok(local);
  assert.equal(local.context.assets.count, staticMode ? 3 : 1);
  const localImage = nativeImage.createFromBuffer(local.body), localSize = localImage.getSize(), localPixels = localImage.toBitmap();
  assert.ok(localSize.width >= 480 && localSize.height >= 160);
  for (const [x, color] of [[80, [0, 0, 255]], [240, [0, 255, 0]], [400, [255, 0, 0]]]) {
    const offset = (80 * localSize.width + x) * 4;
    assert.deepEqual([...localPixels.subarray(offset, offset + 3)], color, 'fresh local preview fixture color');
  }
  fs.writeFileSync(path.join(out, 'local-preview.png'), local.body); local.body.fill(0);
  assert.equal(takeComputerBrowserPreview(preview, { scope }), null);
  assert.equal(await active.check(), true); assert.equal(connects, staticMode ? 3 : 1); assert.equal(gets, staticMode ? 3 : 1);
  assert.equal(active.resourceSummary().count, staticMode ? 3 : 1);
  assert.equal((await win.webContents.session.cookies.get({})).length, 0);
  // An actual second load closes the one-use page. No mouse/keyboard input.
  const revoked = new Promise(resolve => scope.onInvalidated(resolve));
  void win.webContents.loadURL('https://www.microsoft.com/other').catch(() => {});
  // Electron may leave the loadURL promise pending when we destroy its view;
  // await the actual scope revocation, never that abandoned native promise.
  await revoked;
  assert.equal(active.live(), false); const cleanup = await active.close(); assert.equal(win.isDestroyed(), true);
  return { passed: true, actualLoopbackConnectTls: true, nativeIdentityVerified: true,
    titleAndColorBlocksVerified: true, boundedStaticResourcesVerified: staticMode, localPreviewVerified: true,
    responseCookieNotStored: true, secondNavigationClosed: true, cleanupVerified: cleanup.ok };
}
async function finish(result) {
  if (finished) return; finished = true; clearTimeout(timeout);
  try { await active?.close(); } catch { /* retain original failure */ }
  for (const socket of sockets) socket.destroy();
  await Promise.all([web, proxy].filter(Boolean).map(server => new Promise(resolve => server.close(resolve))));
  const evidence = { ...result, fixtureOnly: true, productionEndToEnd: false, electronVersion: process.versions.electron,
    nativePageRenderingVerified, events, pinnedConnectRequests: connects, fixtureGetRequests: gets,
    publicWebsiteRequests: 0, userProfileReads: 0, userInputs: 0, userWindowCaptures: 0, modelCalls: 0,
    certificateStoreWrites: 0, hardwareAccelerationDisabledForProbeOnly: true };
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(evidence, null, 2));
  process.stdout.write(JSON.stringify({ passed: evidence.passed, nativePageRenderingVerified,
    error: evidence.error, evidencePath: path.join(out, 'result.json') }) + '\n');
  app.exit(result.passed ? 0 : 1);
}
const timeout = setTimeout(() => { void finish({ passed: false, error: 'Native page probe timed out' }); }, 25000);
main().then(result => finish(result)).catch(error => finish({ passed: false, error: error.message }));
