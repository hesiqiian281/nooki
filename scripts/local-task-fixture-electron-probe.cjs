'use strict';
// Opt-in self-owned hidden harness. Never starts the application main, backend, model or tool pumps.
const { app, BrowserWindow, session, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { createFixtureUiHost, createFixtureUiHostForTest } = require('./lib/local-task-fixture-ui-host.contract');
const { registerFixtureUiIpc } = require('./lib/local-task-fixture-ui-ipc.contract');
const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
assert.equal(args.length, 3); assert.equal(args[0], '--owned-c2-fixture');
const lane = args[1], output = path.resolve(args[2]);
assert(['disabled', 'public', 'lifecycle'].includes(lane));
assert(/^c2-electron-[A-Za-z0-9]+$/.test(path.basename(path.dirname(output))));
assert.equal(path.dirname(path.dirname(output)), path.join(ROOT, '.runtime-cache'));
assert.equal(path.basename(output), lane);
assert.equal(fs.realpathSync(output), output); assert(!fs.lstatSync(output).isSymbolicLink());
const temp = path.join(output, 'temp');
assert.equal(fs.realpathSync(require('node:os').tmpdir()), fs.realpathSync(temp));
const profile = path.join(output, 'profile'); fs.mkdirSync(profile);
app.setPath('userData', profile); app.setPath('sessionData', profile);
fs.mkdirSync(path.join(profile, 'crash-dumps')); app.setPath('crashDumps', path.join(profile, 'crash-dumps'));
app.setAppLogsPath(path.join(output, 'logs'));
app.commandLine.appendSwitch('disable-background-networking'); app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-features', 'MediaRouter');
app.on('window-all-closed', () => {});
const file = path.join(__dirname, 'fixtures/local-task-fixture-diagnostic.html'), url = pathToFileURL(file).href;
const allowedFiles = new Set([file, path.join(ROOT, 'ui/local-task-fixture-diagnostic.js'),
  path.join(__dirname, 'fixtures/local-task-fixture-diagnostic-page.js')].map(p => pathToFileURL(p).href));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const emit = (event, fields = {}) => process.stdout.write(JSON.stringify({ event, ts: Date.now(), lane, ...fields }) + '\n');
const result = { lane, passed: false, cases: [], rendererPids: [], shownOrFocused: 0, networkDenied: 0, networkAllowed: 0,
  electronPid: process.pid, electronVersion: process.versions.electron, realC1: true,
  delayedC1ReturnPort: lane === 'lifecycle', productionEntry: false, installedAcceptance: false };
let window = null, host, unregister, ownedSession, barrier = null, heldState = null, lastEvent = null;
let policy = 'fixture-policy-v1', available = true, dropStartResponse = false;
const windows = new Set(), hooks = new Map(), channels = new Set(), traces = [];
const watchdog = setTimeout(() => { emit('watchdog'); app.exit(1); }, 110000);
function protect(ses) {
  ses.webRequest.onBeforeRequest((detail, callback) => {
    const allow = allowedFiles.has(detail.url); if (!allow) result.networkDenied++;
    if (allow && /^https?:/.test(detail.url)) result.networkAllowed++;
    callback({ cancel: !allow });
  });
  ses.setPermissionCheckHandler(() => false);
  ses.setPermissionRequestHandler((_wc, _p, callback) => callback(false));
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  ses.on('will-download', (event, item) => { event.preventDefault(); item.cancel(); });
}
function listen(emitter, name, fn, list) { emitter.on(name, fn); list.push([emitter, name, fn]); }
function detach(win) { for (const [emitter, name, fn] of hooks.get(win) || []) emitter.removeListener(name, fn); hooks.delete(win); }
async function createWindow({ foreign = false, subframes = false } = {}) {
  const win = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, width: 700, height: 500,
    webPreferences: { session: ownedSession, preload: path.join(__dirname, 'fixtures/local-task-fixture-diagnostic-preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: subframes,
      webSecurity: true, devTools: false, spellcheck: false, offscreen: true, backgroundThrottling: false } });
  windows.add(win); const list = []; hooks.set(win, list);
  if (!foreign) window = win;
  win.setMenu(null); win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['show', 'focus']) listen(win, event, () => { result.shownOrFocused++; }, list);
  for (const event of ['will-navigate', 'will-attach-webview']) listen(win.webContents, event, e => e.preventDefault(), list);
  if (!subframes) listen(win.webContents, 'will-frame-navigate', e => e.preventDefault(), list);
  if (!foreign) {
    listen(win.webContents, 'did-start-navigation', (_event, _url, _inPlace, main) => { if (main) host.invalidate('document_changed'); }, list);
    listen(win.webContents, 'did-start-loading', () => host.invalidate('document_changed'), list);
    listen(win.webContents, 'render-process-gone', () => host.invalidate('owner_gone'), list);
    listen(win, 'hide', () => host.invalidate('hidden'), list);
    listen(win, 'close', () => host.invalidate('owner_gone'), list);
  }
  listen(win, 'closed', () => {
    if (window === win) { host.invalidate('owner_gone'); window = null; }
    windows.delete(win); detach(win);
  }, list);
  await win.loadFile(file);
  assert.equal(win.isVisible(), false); assert.equal(win.isFocused(), false);
  const pid = win.webContents.getOSProcessId(); assert(pid > 0); result.rendererPids.push(pid);
  const prefs = win.webContents.getLastWebPreferences();
  for (const key of ['sandbox', 'contextIsolation', 'webSecurity']) assert.equal(prefs[key], true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(await win.webContents.executeJavaScript('typeof require'), 'undefined');
  assert.equal(await win.webContents.executeJavaScript('typeof process'), 'undefined');
  emit('renderer-ready', { rendererPid: pid, foreign, subframes });
  await delay(1600); // Own PID sampler coverage, not application performance.
  return win;
}
const js = code => window.webContents.executeJavaScript(code);
const state = () => js('globalThis.localFixture.state()');
const call = (name, payload) => js(`globalThis.localFixture.${name}(${payload ? JSON.stringify(payload) : ''})`);
const start = async n => { const s = await state(); return call('start', { documentRef: s.documentRef, intentId: n.toString(16).padStart(32, '0') }); };
async function reload() { await window.loadFile(file); return state(); }
async function check(name, run) {
  const input = host.diagnostics(); emit('case-begin', { name });
  const evidence = await run();
  const row = { name, passed: true, before: input, after: host.diagnostics(), ...evidence };
  result.cases.push(row); emit('case-end', { name, evidence: row });
}
function cleanCounts() {
  const d = host.diagnostics(); for (const key of ['inFlight', 'retainedCallers', 'retainedPromises', 'retainedTimers']) assert.equal(d[key], 0, key);
}
async function publicLane() {
  await createWindow({ subframes: true });
  await check('real-preload-main-frame-and-foreign-sources', async () => {
    const ready = await state(); assert.equal(ready.phase, 'ready'); const before = host.diagnostics().acceptedRuns;
    const foreign = await createWindow({ foreign: true });
    assert.equal((await foreign.webContents.executeJavaScript('globalThis.localFixture.state()')).reason, 'source_invalid');
    foreign.destroy();
    await js('new Promise(resolve => { const frame = document.createElement("iframe"); frame.onload = () => resolve(true); frame.src = location.href; document.body.append(frame); })');
    const frame = window.webContents.mainFrame.frames.find(f => f.parent !== null); assert(frame);
    assert.equal(await frame.executeJavaScript('typeof globalThis.localFixture'), 'object');
    const rejected = await frame.executeJavaScript('globalThis.localFixture.state()'); assert.equal(rejected.reason, 'source_invalid');
    assert.equal(host.diagnostics().acceptedRuns, before);
    await js('document.querySelector("iframe").remove()');
    return { mainReady: true, sameUrlForeignWindowDenied: true, sameUrlIframeDenied: true, zeroStarts: before === 0 };
  });
  await check('real-public-C1-and-UI-clear-no-replay', async () => {
    await js('globalThis.fixtureClient.refresh()');
    await js('document.getElementById("start").click()');
    await host.drain();
    await delay(1200); // Real renderer single-flight polling, hidden fixture active policy only.
    const s = await state(); assert.equal(s.phase, 'succeeded'); assert.equal(s.byteCount, 439);
    assert.equal(await js('globalThis.fixtureClient.snapshot().phase'), 'succeeded');
    assert.match(await js('document.getElementById("status").textContent'), /439/);
    assert.deepEqual(await js('Object.keys(globalThis.localFixture)'), ['state', 'start', 'cancel', 'clear']);
    await js('globalThis.fixtureClient.clear()'); assert.equal((await state()).phase, 'cleared');
    const before = host.diagnostics().acceptedRuns;
    await js('globalThis.fixtureClient.start()'); assert.equal(host.diagnostics().acceptedRuns, before);
    cleanCounts(); return { byteCount: s.byteCount, clearRetainsQuota: true, client: await js('globalThis.fixtureClient.diagnostics()') };
  });
  await check('same-URL-reload-rejects-old-ref-and-captured-event', async () => {
    const old = await state(), captured = lastEvent;
    const fresh = await reload(); assert.notEqual(fresh.documentRef, old.documentRef);
    assert.equal(host.diagnostics().acceptedRuns, 1);
    const payload = { documentRef: old.documentRef, intentId: 'a'.repeat(32) };
    assert.equal((await call('start', payload)).reason, 'stale_document');
    assert.notEqual(host.start(captured, payload).phase, 'running');
    return { sameURL: true, refChanged: true, noAutomaticStart: true };
  });
  await check('public-process-eight-start-cap-survives-refresh', async () => {
    for (let n = 2; n <= 8; n++) {
      if (n > 2) await reload();
      const row = await start(n); assert.equal(row.phase, 'running'); await host.drain();
      assert.equal((await state()).phase, 'succeeded'); cleanCounts();
    }
    await reload(); assert.equal((await start(9)).reason, 'process_limit');
    assert.equal(host.diagnostics().acceptedRuns, 8); return { accepted: 8, ninthDenied: true };
  });
}
async function lifecycleLane() {
  await createWindow();
  for (const [index, scenario] of ['cancel', 'reload', 'navigate-away', 'renderer-crash', 'close', 'policy-change', 'availability-loss', 'lost-and-reordered-response'].entries()) {
    await check(scenario, async () => {
      if (!window) await createWindow(); else if (index) await reload();
      available = true;
      barrier = { entered: deferred(), release: deferred() };
      let s;
      if (scenario === 'lost-and-reordered-response') {
        await js('globalThis.fixtureClient.refresh()'); dropStartResponse = true;
        await js('globalThis.fixtureClient.start()'); s = await state();
        assert.equal(host.diagnostics().acceptedRuns, index + 1);
      } else s = await start(index + 1);
      assert.equal(s.phase, 'running');
      const c1 = await barrier.entered.promise;
      assert.equal(c1.phase, 'real-C1-finished'); assert.equal(c1.byteCount, 439);
      assert.equal(host.diagnostics().inFlight, 1);
      const target = { documentRef: s.documentRef, runId: s.runId };
      let evidence = { actualC1FinishedBeforeFault: true, controlledReturnBarrier: true };
      if (scenario === 'cancel') {
        assert.equal((await call('cancel', target)).phase, 'stopping');
        assert.equal((await call('clear', target)).reason, 'busy');
      } else if (scenario === 'reload') {
        const fresh = await reload(); assert.notEqual(fresh.documentRef, s.documentRef);
        assert.equal((await call('cancel', target)).reason, 'stale_document');
      } else if (scenario === 'navigate-away') {
        await window.loadURL('about:blank');
        assert.equal((await state()).reason, 'source_invalid');
      } else if (scenario === 'renderer-crash') {
        const gone = new Promise(resolve => window.webContents.once('render-process-gone', (_event, detail) => resolve(detail.reason)));
        window.webContents.forcefullyCrashRenderer(); evidence.crashReason = await gone; assert.equal(evidence.crashReason, 'crashed');
      } else if (scenario === 'close') {
        const old = window; const closed = new Promise(resolve => old.once('closed', resolve)); old.close(); await closed; assert.equal(window, null);
      } else if (scenario === 'policy-change') {
        policy = 'fixture-policy-v2'; host.invalidate('policy_changed');
      } else if (scenario === 'availability-loss') {
        available = false; host.invalidate('locked'); // Synthetic policy event, never lock the user's machine.
      } else {
        await js('globalThis.fixtureClient.refresh()');
        heldState = { entered: deferred(), release: deferred(), used: false };
        const pending = js('globalThis.fixtureClient.refresh()');
        await heldState.entered.promise;
        await js('globalThis.fixtureClient.cancel()');
        barrier.release.resolve(); await host.drain();
        await js('globalThis.fixtureClient.cancel()'); await js('globalThis.fixtureClient.clear()');
        heldState.release.resolve(); await pending;
        assert.equal(await js('globalThis.fixtureClient.snapshot().phase'), 'cleared');
        evidence.client = await js('globalThis.fixtureClient.diagnostics()'); heldState = null;
      }
      if (scenario !== 'lost-and-reordered-response') {
        assert.equal(host.diagnostics().inFlight, 1); // Pending is not cleanup success.
        barrier.release.resolve(); await host.drain();
      }
      cleanCounts();
      if (window && !['renderer-crash', 'navigate-away', 'availability-loss'].includes(scenario)) {
        const final = await state(); assert.notEqual(final.phase, 'succeeded'); assert.equal(final.byteCount, undefined);
        evidence.phase = final.phase; evidence.reason = final.reason;
      }
      if (scenario === 'renderer-crash' || scenario === 'navigate-away') { await reload(); assert.equal((await state()).phase, 'ready'); }
      available = true; barrier = null;
      return evidence;
    });
  }
}
async function main() {
  await app.whenReady(); protect(session.defaultSession);
  ownedSession = session.fromPartition('owned-c2-' + require('node:crypto').randomBytes(16).toString('hex'), { cache: false });
  assert.equal(ownedSession.isPersistent(), false); protect(ownedSession);
  const options = { enabled: lane !== 'disabled', ownedProfileReady: true, expectedDocumentURL: url,
    getWindow: () => window, available: () => available, busy: () => false, getPolicyRevision: () => policy };
  host = lane === 'lifecycle' ? createFixtureUiHostForTest(options, { createCaller(options) {
    const caller = require('./lib/local-task-fixture-caller.contract').createFixtureCaller(options);
    return { async run() {
      const raw = await caller.run(); assert.equal(raw.exitCode, 0);
      const gate = barrier; gate.entered.resolve({ phase: 'real-C1-finished', byteCount: raw.view.byteCount });
      await gate.release.promise; return raw;
    }, cancel: () => caller.cancel(), ownerGone: () => caller.ownerGone(), configChanged: () => caller.configChanged() };
  } }) : createFixtureUiHost(options);
  const adapter = {
    handle(channel, fn) { channels.add(channel); ipcMain.handle(channel, async (event, ...payload) => {
      const projected = fn(event, ...payload);
      if (traces.length < 256) traces.push({ channel, main: event.senderFrame === event.sender.mainFrame,
        sameSender: event.sender === window?.webContents, phase: projected.phase, reason: projected.reason, at: Date.now() });
      if (event.sender === window?.webContents && event.senderFrame === event.sender.mainFrame) lastEvent = event;
      if (dropStartResponse && channel === 'local-task:fixture-start') { dropStartResponse = false; throw new Error('synthetic_response_loss'); }
      if (heldState && !heldState.used && channel === 'local-task:fixture-state') {
        const hold = heldState; hold.used = true; hold.entered.resolve(); await hold.release.promise;
      }
      return projected;
    }); },
    removeHandler(channel) { ipcMain.removeHandler(channel); channels.delete(channel); },
  };
  unregister = registerFixtureUiIpc(adapter, host);
  if (lane === 'disabled') {
    await createWindow(); await check('default-off-real-IPC-zero-C1', async () => {
      const s = await state(); assert.equal(s.phase, 'disabled'); assert.equal(s.documentRef, null);
      assert.equal((await call('start', { documentRef: 'a'.repeat(32), intentId: 'b'.repeat(32) })).phase, 'disabled');
      assert(!Object.keys(require.cache).some(p => /local-task-(fixture-caller|scope|audit-journal)\.contract/.test(p)));
      assert.equal(fs.readdirSync(temp).filter(f => f.startsWith('whale-l0-c1-')).length, 0);
      return { c1Loaded: false, journals: 0, accepted: 0 };
    });
  } else if (lane === 'public') await publicLane(); else await lifecycleLane();
  assert.equal(result.shownOrFocused, 0); assert.equal(result.networkAllowed, 0);
  result.passed = true;
}
async function cleanup() {
  barrier?.release.resolve(); heldState?.release.resolve();
  if (unregister) await unregister(); else if (host) await host.dispose();
  for (const win of [...windows]) if (!win.isDestroyed()) win.destroy();
  window = null; lastEvent = null;
  if (ownedSession) for (const method of ['closeAllConnections', 'clearStorageData', 'clearCache', 'clearHostResolverCache']) await ownedSession[method]();
  assert.equal(windows.size, 0); assert.equal(hooks.size, 0); assert.equal(channels.size, 0);
  assert.equal(BrowserWindow.getAllWindows().length, 0); if (host) cleanCounts();
  result.cleanup = { windows: windows.size, hooks: hooks.size, channels: channels.size, getWindowCleared: window === null, host: host?.diagnostics() };
}
// GUI Electron on Windows need not consume piped stdin. A one-shot marker lives only in the owned run root.
async function launch() {
  let code = 0;
  try {
    const deadline = Date.now() + 15000;
    const marker = path.join(output, 'sampler-ready');
    while (!fs.existsSync(marker)) { if (Date.now() >= deadline) throw new Error('owned_sampler_handshake_timeout'); await delay(50); }
    assert.equal(fs.readFileSync(marker, 'utf8'), 'go'); fs.unlinkSync(marker);
    emit('handshake-complete'); await main();
  }
  catch (error) { code = 1; result.passed = false; result.failure = String(error.stack); }
  finally {
    try { await cleanup(); } catch (error) { code = 1; result.passed = false; result.cleanupFailure = String(error.stack); }
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ ...result, traces }, null, 2));
    emit('result', { passed: result.passed, cases: result.cases.length }); clearTimeout(watchdog);
    app.exit(code);
  }
}
emit('waiting', { pid: process.pid });
void launch();
