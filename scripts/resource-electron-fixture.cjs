'use strict';
// Opt-in real Electron fixture; never imports desktop/main.js or a real backend.
const { app, BrowserWindow, session, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createComputerBrowserIsolation } = require('../desktop/computer-browser-isolation');
const { createComputerResourceAuthorizer } = require('../desktop/computer-resource-authorization');
const { createComputerBrowserScope } = require('../desktop/computer-browser-scope');
const { createComputerTaskPreview } = require('../desktop/computer-task-preview');
const { ownedElectronResponse } = require('./resource-electron-response.cjs');
const { comparisonMode, runComparisonFixture } = require('./electron-session-comparison.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const emit = (event, fields = {}) => process.stdout.write(JSON.stringify({ curveEvent: event, ts: Date.now(), ...fields }) + '\n');
const args = process.argv.slice(2);
assert.equal(args[0], '--authorized-hidden-fixture');
assert([2, 4].includes(args.length));
const comparison = comparisonMode(args.slice(2), 'electron');
const cache = path.resolve(__dirname, '..', '.runtime-cache');
const output = path.resolve(args[1]);
assert(/^electron-curve-[A-Za-z0-9]+$/.test(path.basename(output)) && path.dirname(output) === cache);
assert(fs.statSync(output).isDirectory());
const profile = path.join(output, 'profile');
fs.mkdirSync(profile);
app.setPath('userData', profile); app.setPath('sessionData', profile);
fs.mkdirSync(path.join(profile, 'crash-dumps'));
app.setPath('crashDumps', path.join(profile, 'crash-dumps'));
app.setAppLogsPath(path.join(output, 'logs'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.on('window-all-closed', () => {});
const watchdog = setTimeout(() => app.exit(1), 120000);
const url = 'https://www.microsoft.com/'; // Identity only. All response bytes are fixed below; no DNS/HTTP.

async function scopeForFixture() {
  const state = { appRef: 'a'.repeat(48), generation: 1, snapshotToken: 'b'.repeat(48),
    policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64), active: true };
  const expiresAtMs = Date.now() + 30000;
  const authorizer = createComputerResourceAuthorizer({ appRefs: [state.appRef], expiresAtMs,
    policyRevision: state.policyRevision, recipientRevision: state.recipientRevision,
    getContext: () => state, confirm: async () => true });
  const row = await authorizer.prepareUrl(url);
  const fields = { resourceRef: row.resourceRef, requestId: '1'.repeat(48), appRef: state.appRef,
    generation: 1, snapshotToken: state.snapshotToken };
  return createComputerBrowserScope({ authorizer, grant: await authorizer.authorize(fields), fields, expiresAtMs,
    current: () => true, verifyTask: async () => true, consumeStep: () => true, readEvidence: async () => null });
}

async function main() {
  await app.whenReady();
  // Even unrelated startup/default-session requests in THIS fixture are denied.
  session.defaultSession.webRequest.onBeforeRequest((_detail, callback) => callback({ cancel: true }));
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  const preview = createComputerTaskPreview();
  let currentWindow, visibilityViolations = 0, responses = 0;
  const manager = createComputerBrowserIsolation({
    fromPartition: (partition, options) => session.fromPartition(partition, options),
    createWindow(options) {
      assert.equal(options.show, false); assert.equal(options.focusable, false); assert.equal(options.skipTaskbar, true);
      const win = new BrowserWindow(options); currentWindow = win;
      for (const event of ['show', 'focus']) win.on(event, () => { visibilityViolations++; });
      return win;
    },
  });
  const stages = [];
  const prepareOwned = scope => manager.preparePage(scope, {
    resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
    resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    openResponse: async options => {
      assert.equal(options.url, url); responses++;
      return ownedElectronResponse();
    },
  });
  emit('electron-ready', { electronPid: process.pid, electronVersion: process.versions.electron });
  try {
    if (comparison) {
      await runComparisonFixture({ mode: comparison, app, BrowserWindow, session, manager, prepareOwned, scopeForFixture, emit });
      return;
    }
    for (const scenario of ['normal', 'window-destroy', 'renderer-crash', 'scope-cancel', 'normal-recovery']) {
      emit('begin', { scenario });
      const scope = await scopeForFixture();
      const view = await prepareOwned(scope);
      assert(view?.live(), 'real isolated page must load before fault injection');
      assert.equal(currentWindow.isVisible(), false); assert.equal(currentWindow.isFocused(), false);
      // Native title IPC may arrive just after the page identity/load contract settles.
      // Wait for that fixture readiness rather than treating the temporary URL title as a crash.
      const titleDeadline = Date.now() + 2500;
      while (currentWindow.webContents.getTitle() !== 'Owned resource fixture' && Date.now() < titleDeadline && view.live()) await delay(25);
      assert.equal(currentWindow.webContents.getTitle(), 'Owned resource fixture');
      const rendererPid = currentWindow.webContents.getOSProcessId(); assert(rendererPid > 0);
      emit('renderer-ready', { scenario, rendererPid });
      // Generated bitmap only; never capturePage/desktopCapturer/user screenshots.
      const generated = nativeImage.createFromBitmap(Buffer.alloc(16, 255), { width: 2, height: 2 }).toJPEG(60);
      assert(preview.issue({ dataUrl: 'data:image/jpeg;base64,' + generated.toString('base64'), imageWidth: 2, imageHeight: 2 },
        { expiresAtMs: Date.now() + 20000 }).active);
      await delay(4000); // Fixture-only observation dwell; not product task latency.
      let crashReason = null;
      if (scenario === 'window-destroy') currentWindow.destroy();
      else if (scenario === 'renderer-crash') {
        const gone = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('owned_renderer_did_not_exit')), 6000);
          currentWindow.webContents.once('render-process-gone', (_event, detail) => { clearTimeout(timer); resolve(detail); });
        });
        currentWindow.webContents.forcefullyCrashRenderer();
        crashReason = (await gone).reason;
        assert.equal(crashReason, 'crashed');
      } else if (scenario === 'scope-cancel') scope.invalidate();
      const cleaned = await view.close(); preview.clear();
      assert.equal(cleaned.ok, true);
      assert.equal(view.live(), false);
      assert.deepEqual(preview.diagnostics(), { frames: 0, timers: 0, retainedDataUrlChars: 0 });
      const diagnostics = manager.diagnostics();
      for (const key of ['activeViews', 'windows', 'cleaning', 'pendingNativeCleanup']) assert.equal(diagnostics[key], 0, key);
      assert.equal(manager.status().reason, 'ready');
      assert.equal(BrowserWindow.getAllWindows().length, 0);
      assert.equal(visibilityViolations, 0);
      const stage = { scenario, passed: true, rendererPid, crashReason, diagnostics,
        preview: preview.diagnostics(), generatedPreview: true, shownOrFocused: visibilityViolations };
      stages.push(stage); emit('end', stage);
      await delay(3000);
    }
    // Complete the existing production cap, never reset it or create a replacement manager.
    for (let index = 6; index <= 8; index++) {
      emit('begin', { scenario: 'quota-' + index });
      const scope = await scopeForFixture();
      const view = await prepareOwned(scope); assert(view?.live());
      await delay(2000);
      assert.equal((await view.close()).ok, true);
      emit('end', { scenario: 'quota-' + index, passed: true, diagnostics: manager.diagnostics() });
      await delay(1200);
    }
    const before = manager.diagnostics(), deniedScope = await scopeForFixture();
    const denied = await prepareOwned(deniedScope); deniedScope.invalidate();
    assert.equal(denied, null); assert.equal(manager.status().reason, 'profile_limit');
    assert.equal(before.windows, 0); assert.equal(manager.diagnostics().windows, 0);
    assert.equal(manager.diagnostics().profiles, 8);
    assert.equal(responses, 8); assert.equal(visibilityViolations, 0);
    const quota = { profiles: 8, ninthDenied: true, windowsBefore: before.windows, windowsAfter: manager.diagnostics().windows, responses };
    emit('quota-verified', { quota });
    await delay(2500);
    assert.equal((await manager.dispose()).ok, true);
    const result = { passed: true, stages, responses, quota, electronPid: process.pid, electronVersion: process.versions.electron,
      realModelCalls: 0, realSiteRequests: 0, desktopInputs: 0, userWindowScans: 0, screenshots: 0,
      productionIsolationModule: true, productionPreviewModule: true, installedAcceptance: false,
      boundary: 'Actual hidden Electron/session/renderer and production isolation/preview; response/consent synthetic. Not main.js, UIA, WeChat or whole-workbench acceptance.' };
    fs.writeFileSync(path.join(output, 'fixture-result.json'), JSON.stringify(result, null, 2));
    emit('electron-result', { result });
  } finally {
    preview.clear(); await manager.dispose(); clearTimeout(watchdog);
  }
}
main().then(() => app.exit(0), error => { emit('failure', { reason: error.message.slice(0, 600) }); app.exit(1); });
