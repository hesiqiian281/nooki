'use strict';
// Executes the real new bootstrap/entry with real app/profile/IPC in an owned hidden process.
const electron = require('electron');
const { app, BrowserWindow, ipcMain } = electron;
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..'), args = process.argv.slice(2);
assert.equal(args.length, 3); assert.equal(args[0], '--authorized-source-entry');
const lane = args[1], output = path.resolve(args[2]); assert(['hidden', 'visible-port', 'crash'].includes(lane));
assert.equal(path.dirname(path.dirname(output)), path.join(ROOT, '.runtime-cache'));
assert(/^source-entry-[A-Za-z0-9]+$/.test(path.basename(path.dirname(output)))); assert.equal(path.basename(output), lane);
assert.equal(fs.realpathSync(output), output); assert(!fs.lstatSync(output).isSymbolicLink());
assert.equal(fs.realpathSync(require('node:os').tmpdir()), fs.realpathSync(path.join(output, 'temp')));
const policy = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/local-task-fixture-import-edges.json'), 'utf8'));
const allowed = new Set(Object.keys(policy.imports).map(file => path.resolve(ROOT, file)));
const events = [], exitRequests = [], windows = [], channels = new Set(), order = [], cases = [];
const originalLoad = Module._load, originalLock = app.requestSingleInstanceLock.bind(app), originalExit = app.exit.bind(app);
const originalHandle = ipcMain.handle.bind(ipcMain), originalRemove = ipcMain.removeHandler.bind(ipcMain);
let showSuppressed = 0, nativeVisibilityViolations = 0, handle, failure = null;
const emit = (event, fields = {}) => process.stdout.write(JSON.stringify({ event, lane, ts: Date.now(), ...fields }) + '\n');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, ms = 10000) { const end = Date.now() + ms; while (!await fn()) { if (Date.now() >= end) throw new Error('owned_entry_wait_timeout'); await delay(30); } }
class OwnedWindow extends BrowserWindow {
  constructor(settings) {
    super({ ...settings, show: false, focusable: false, skipTaskbar: true,
      webPreferences: { ...settings.webPreferences, offscreen: true, backgroundThrottling: false } });
    this.nativeVisible = this.isVisible.bind(this); windows.push(this);
    this.show = () => { showSuppressed++; }; // Never show, move or focus a user window.
    this.on('show', () => { nativeVisibilityViolations++; }); this.on('focus', () => { nativeVisibilityViolations++; });
  }
}
app.requestSingleInstanceLock = () => {
  const paths = Object.fromEntries(['userData', 'sessionData', 'crashDumps', 'logs'].map(key => [key, app.getPath(key)]));
  for (const file of Object.values(paths)) assert.equal(path.dirname(path.dirname(file)), path.join(output, 'temp'));
  assert.equal(app.isReady(), false); order.push({ stage: 'lock', ready: app.isReady(), paths });
  return originalLock();
};
app.exit = code => { exitRequests.push(code); emit('exit-requested', { code }); };
ipcMain.handle = (channel, fn) => {
  assert(['local-task:fixture-state', 'local-task:fixture-start', 'local-task:fixture-cancel', 'local-task:fixture-clear'].includes(channel)); channels.add(channel);
  originalHandle(channel, (event, ...payload) => {
    const result = fn(event, ...payload);
    if (events.length < 300) events.push({ channel, phase: result.phase, reason: result.reason,
      mainFrame: event.senderFrame === event.sender.mainFrame, at: Date.now() });
    return result;
  });
};
ipcMain.removeHandler = channel => { channels.delete(channel); originalRemove(channel); };
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return { app, BrowserWindow: OwnedWindow, session: electron.session, ipcMain, powerMonitor: electron.powerMonitor };
  const resolved = Module._resolveFilename(request, parent, isMain);
  if (typeof resolved === 'string' && resolved.startsWith(ROOT + path.sep) && !resolved.includes(path.sep + 'node_modules' + path.sep)) {
    if (!allowed.has(resolved)) throw new Error('unreviewed_source_dependency');
  }
  return originalLoad.call(this, request, parent, isMain);
};
process.argv = [process.argv[0], ROOT, '--local-task-fixture-diagnostics'];
const beforeReady = app.isReady(); assert.equal(beforeReady, false);
// Synchronous require BEFORE yielding to Electron ready; no sampler handshake can postpone this step.
const pending = require('../desktop/source-launch');
emit('waiting', { pid: process.pid });
const watchdog = setTimeout(() => originalExit(1), 100000);
const page = path.join(ROOT, 'ui/local-task-fixture.html');
async function check(name, run) { emit('case-begin', { name }); const detail = await run(); cases.push({ name, passed: true, ...detail }); emit('case-end', { name }); }
async function main() {
  handle = await pending; assert(handle && typeof handle.shutdown === 'function');
  const win = windows[0]; assert.equal(windows.length, 1);
  await until(() => fs.existsSync(path.join(output, 'sampler-ready')));
  const marker = path.join(output, 'sampler-ready'); assert.equal(fs.readFileSync(marker, 'utf8'), 'go'); fs.unlinkSync(marker);
  const js = code => win.webContents.executeJavaScript(code);
  const state = () => js('globalThis.localFixture.state()');
  const start = async n => { const s = await state(); return js(`globalThis.localFixture.start(${JSON.stringify({ documentRef: s.documentRef, intentId: n.toString(16).padStart(32, '0') })})`); };
  emit('renderer-ready', { pid: win.webContents.getOSProcessId() }); await delay(1600);
  await check('actual-bootstrap-before-ready-lock-without-business-main', async () => {
    assert.equal(order.length, 1); assert.equal(order[0].ready, false); assert.equal(channels.size, 4);
    assert(!Object.keys(require.cache).some(file => /[\\/]desktop[\\/](main|backend-bridge|backend-lifecycle|data-location|preferences|desktop-tool-pump)\.js$/.test(file)));
    assert.equal(handle.diagnostics().host.acceptedRuns, 0); assert.equal(win.nativeVisible(), false);
    const prefs = win.webContents.getLastWebPreferences();
    for (const key of ['sandbox', 'contextIsolation', 'webSecurity']) assert.equal(prefs[key], true);
    assert.equal(prefs.nodeIntegration, false); assert.equal(await js('typeof require'), 'undefined');
    return { beforeReady, lockBeforeReady: true, normalBusinessLoaded: false, accepted: 0 };
  });
  await check('real-hidden-window-refuses-fixed-read', async () => {
    const s = await state(); assert.equal(s.reason, 'unavailable'); assert.equal(s.documentRef, null);
    assert.equal(handle.diagnostics().host.acceptedRuns, 0);
    const callerLoaded = Object.keys(require.cache).some(file => file.endsWith('local-task-fixture-caller.contract.js'));
    assert.equal(callerLoaded, false);
    return { nativeVisible: win.nativeVisible(), callerLoaded };
  });
  if (lane === 'visible-port') {
    // Explicit test substitution only: the real window stays hidden; production available() is unchanged.
    win.isVisible = () => true;
    await js('Object.defineProperty(document,"visibilityState",{configurable:true,value:"visible"});document.dispatchEvent(new Event("visibilitychange"));true');
    await js('document.getElementById("query").click()'); // Fresh metadata query; never a read replay.
    await check('production-page-with-substituted-visibility-real-preload-IPC-C1', async () => {
      await until(async () => !await js('document.getElementById("start").disabled'));
      await js('document.getElementById("start").click()');
      await until(async () => (await state()).phase === 'succeeded');
      await until(async () => (await js('document.getElementById("detail").textContent')).includes('439'));
      assert.equal((await state()).byteCount, 439); assert.equal(win.nativeVisible(), false);
      await js('document.getElementById("clear").click()'); await until(async () => (await state()).phase === 'cleared');
      assert.equal(await js('document.getElementById("start").disabled'), true);
      return { byteCount: 439, realC1: true, nativeVisible: false, visibilitySubstituted: true };
    });
    await check('actual-source-profile-refresh-preserves-process-eight-cap', async () => {
      for (let n = 2; n <= 8; n++) {
        await win.loadFile(page); const row = await start(n); assert.equal(row.phase, 'running');
        await until(async () => (await state()).phase === 'succeeded');
      }
      await win.loadFile(page); assert.equal((await start(9)).reason, 'process_limit');
      assert.equal(handle.diagnostics().host.acceptedRuns, 8); return { accepted: 8, ninthDenied: true, visibilitySubstituted: true };
    });
  }
  await check(lane === 'crash' ? 'real-renderer-crash-exits-after-cleanup' : 'real-window-close-exits-after-cleanup', async () => {
    if (lane === 'crash') {
      const gone = new Promise(resolve => win.webContents.once('render-process-gone', (_e, detail) => resolve(detail.reason)));
      win.webContents.forcefullyCrashRenderer(); assert.equal(await gone, 'crashed');
    } else win.close();
    await until(() => exitRequests.length > 0); assert.deepEqual(exitRequests, [0]);
    const d = handle.diagnostics(); assert.equal(d.window, 0); assert.equal(d.hooks, 0); assert.equal(d.registered, false);
    for (const key of ['inFlight', 'retainedCallers', 'retainedPromises', 'retainedTimers']) assert.equal(d.host[key], 0);
    assert.equal(channels.size, 0); assert.equal(BrowserWindow.getAllWindows().length, 0);
    return { exitCode: exitRequests[0], diagnostics: d };
  });
}
void main().catch(error => { failure = error.stack; }).finally(async () => {
  try { if (handle) await handle.shutdown(); } catch { failure ||= 'final_cleanup_failed'; }
  Module._load = originalLoad;
  const result = { lane, passed: !failure && nativeVisibilityViolations === 0, failure, cases, events, order,
    showSuppressed, nativeVisibilityViolations, exitRequests, cleanup: handle?.diagnostics() || null,
    electronVersion: process.versions.electron, electronPid: process.pid, realModelCalls: 0, desktopInputs: 0,
    visibilitySubstituted: lane === 'visible-port', boundary: 'Actual bootstrap/entry/profile/IPC/C1 and hidden close/crash. Positive visible UI uses a declared availability substitution; real visible user acceptance remains pending.' };
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
  clearTimeout(watchdog); originalExit(result.passed ? 0 : 1);
});
