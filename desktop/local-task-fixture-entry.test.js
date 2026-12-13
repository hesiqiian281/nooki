'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createFixtureUiHostForTest } = require('../scripts/lib/local-task-fixture-ui-host.contract');
const { registerFixtureUiIpc } = require('../scripts/lib/local-task-fixture-ui-ipc.contract');
const { success } = require('../scripts/fixtures/local-task-fixture-ui-test-ports.cjs');
const SOURCE = fs.readFileSync(path.join(__dirname, 'local-task-fixture-entry.js'), 'utf8');
async function setup(options = {}) {
  const app = new EventEmitter(), power = new EventEmitter(), handlers = new Map(), windows = [], calls = [];
  let ready = false, valid = true, callerRuns = 0, host, prematureQuit = false;
  app.isReady = () => ready;
  app.requestSingleInstanceLock = () => { calls.push('lock'); return options.lock !== false; };
  app.commandLine = { appendSwitch: name => calls.push(name) };
  app.whenReady = async () => { ready = true; };
  app.exit = code => calls.push('exit:' + code);
  power.getSystemIdleState = () => options.idle || 'active';
  function ses() {
    const value = new EventEmitter(); value.isPersistent = () => false;
    value.webRequest = { onBeforeRequest(fn) { value.request = fn; } };
    for (const name of ['setPermissionCheckHandler', 'setPermissionRequestHandler', 'setDevicePermissionHandler', 'setDisplayMediaRequestHandler']) value[name] = fn => { value[name + 'Port'] = fn; };
    for (const name of ['closeAllConnections', 'clearStorageData', 'clearCache', 'clearHostResolverCache']) value[name] = async () => {
      calls.push(name); if (options.cleanupError === name) throw new Error('PRIVATE');
    };
    return value;
  }
  const session = { defaultSession: ses(), fromPartition() { session.owned = ses(); return session.owned; } };
  class Window extends EventEmitter {
    constructor(prefs) {
      super(); this.prefs = prefs; this.visible = false; this.minimized = false; this.destroyed = false; windows.push(this);
      this.webContents = new EventEmitter(); const wc = this.webContents;
      Object.assign(wc, { id: 1, isDestroyed: () => this.destroyed, isLoadingMainFrame: () => false,
        getURL: () => wc.mainFrame.url, setWindowOpenHandler: fn => { wc.openHandler = fn; },
        mainFrame: { parent: null, detached: false, processId: 10, routingId: 20, url: '' } });
    }
    setMenu() {} isDestroyed() { return this.destroyed; } isVisible() { return this.visible; } isMinimized() { return this.minimized; }
    show() { this.visible = true; this.emit('show'); }
    destroy() { this.destroyed = true; this.emit('closed');
      if (!app.listenerCount('window-all-closed')) prematureQuit = true;
      else app.emit('window-all-closed');
    }
    async loadFile(file) {
      if (options.loadFail) throw new Error('PRIVATE');
      this.webContents.mainFrame.url = require('node:url').pathToFileURL(file).href;
      this.emit('ready-to-show');
    }
  }
  const ipc = { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) };
  const receipt = {};
  const admission = { verifyFixtureLaunch: (r, a) => valid && r === receipt && a === app,
    revokeFixtureLaunch() { valid = false; } };
  const module = { exports: {} };
  vm.runInNewContext(SOURCE, { module, __dirname, process: { stderr: { write() {} } }, URL, Promise, setTimeout, clearTimeout,
    require(name) {
      if (name === 'electron') return { app, BrowserWindow: Window, session, ipcMain: ipc, powerMonitor: power };
      if (name === '../scripts/lib/local-task-fixture-launch.contract') return admission;
      if (name === '../scripts/lib/local-task-fixture-ui-host.contract') return { createFixtureUiHost(settings) {
        // Convert only the VM-created options container to this test realm; preserve all live getters/functions.
        host = createFixtureUiHostForTest({ ...settings }, { createCaller() { return { run: async () => { callerRuns++; return success(); }, cancel() {}, ownerGone() {}, configChanged() {} }; } }); return host;
      } };
      if (name === '../scripts/lib/local-task-fixture-ui-ipc.contract') return { registerFixtureUiIpc };
      if (['node:crypto', 'node:path', 'node:url'].includes(name)) return require(name);
      throw new Error('Unexpected dependency ' + name);
    },
  });
  const pending = module.exports.startFixtureDiagnostic(options.badReceipt ? {} : receipt);
  const h = { pending, app, power, session, handlers, windows, calls, admission, receipt,
    state() { const win = windows[0]; return handlers.get('local-task:fixture-state')({ sender: win.webContents, senderFrame: win.webContents.mainFrame }); },
    invoke(method, args) { const win = windows[0]; return handlers.get('local-task:fixture-' + method)({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, args); },
    host: () => host, runs: () => callerRuns, prematureQuit: () => prematureQuit, revoke: () => { valid = false; } };
  return h;
}
test('C2-3B entry creates only secure independent window, four channels and no automatic read', async () => {
  const h = await setup(), handle = await h.pending, win = h.windows[0];
  assert.equal(h.calls[0], 'lock'); assert.equal(h.windows.length, 1); assert.equal(h.handlers.size, 4);
  assert.equal(h.runs(), 0); assert.equal(h.state().phase, 'ready');
  for (const key of ['sandbox', 'contextIsolation', 'webSecurity']) assert.equal(win.prefs.webPreferences[key], true);
  assert.equal(win.prefs.webPreferences.nodeIntegration, false); assert.equal(win.webContents.openHandler().action, 'deny');
  assert((await handle.shutdown()).ok); assert.equal(h.handlers.size, 0); assert.equal(win.destroyed, true);
  assert.equal(handle.diagnostics().hooks, 0);
});
test('C2-3B invalid receipt or lock failure creates no window or IPC', async () => {
  for (const options of [{ badReceipt: true }, { lock: false }]) {
    const h = await setup(options); await assert.rejects(h.pending, /diagnostic_(admission_invalid|lock_denied)/);
    assert.equal(h.handlers.size, 0); assert.equal(h.windows.length, 0);
  }
});
test('C2-3B actual availability getter rejects hidden/minimized/locked and uses a fresh document after restoration', async () => {
  const h = await setup(), handle = await h.pending, win = h.windows[0];
  win.visible = false; assert.equal(h.state().reason, 'unavailable');
  win.visible = true; win.minimized = true; assert.equal(h.state().reason, 'unavailable');
  win.minimized = false; h.power.emit('lock-screen'); assert.equal(h.state().reason, 'unavailable');
  h.power.emit('unlock-screen'); win.webContents.emit('did-start-navigation', {}, '', false, true);
  assert.equal(h.state().phase, 'ready'); assert.equal(h.runs(), 0); await handle.shutdown();
});
test('C2-3B same-URL refresh revokes refs and hide never replays the accepted read', async () => {
  const h = await setup(), handle = await h.pending, win = h.windows[0], first = h.state();
  const row = h.invoke('start', { documentRef: first.documentRef, intentId: 'e'.repeat(32) }); assert.equal(row.phase, 'running');
  await h.host().drain(); assert.equal(h.state().phase, 'succeeded'); assert.equal(h.runs(), 1);
  win.emit('hide'); assert.notEqual(h.state().phase, 'succeeded');
  win.webContents.emit('did-start-navigation', {}, first.documentRef, false, true);
  const fresh = h.state(); assert.notEqual(fresh.documentRef, first.documentRef); assert.equal(h.runs(), 1);
  assert.equal(h.invoke('cancel', { documentRef: first.documentRef, runId: row.runId }).reason, 'stale_document'); await handle.shutdown();
});
test('C2-3B session allowlist permits only fixed page assets and denies external URLs and file variants', async () => {
  const h = await setup(), handle = await h.pending;
  const page = require('node:url').pathToFileURL(path.resolve(__dirname, '../ui/local-task-fixture.html')).href;
  for (const [url, expected] of [[page, false], [page + '?x=1', true], ['https://example.com/', true], ['file:///PRIVATE', true]]) {
    let result; h.session.owned.request({ url }, value => { result = value; }); assert.equal(result.cancel, expected);
  }
  assert.equal(h.session.owned.setPermissionCheckHandlerPort(), false);
  let denied; h.session.owned.setPermissionRequestHandlerPort(null, null, value => { denied = value; }); assert.equal(denied, false);
  await handle.shutdown();
});
test('C2-3B revoked profile refuses read; shutdown is idempotent and releases lifecycle listeners', async () => {
  const h = await setup(), handle = await h.pending; h.revoke(); assert.equal(h.state().reason, 'unavailable');
  const first = handle.shutdown(), again = handle.shutdown(); assert.equal(first, again);
  const result = await first; assert(result.ok); assert.equal(h.runs(), 0); assert.equal(h.handlers.size, 0);
  assert.equal(h.app.listenerCount('before-quit'), 0); assert.equal(h.power.listenerCount('lock-screen'), 0);
});
test('C2-3B page-load failure cleans IPC/owner and returns fixed error', async () => {
  const h = await setup({ loadFail: true }); await assert.rejects(h.pending, /^Error: diagnostic_initialization_failed$/);
  assert.equal(h.handlers.size, 0); assert.equal(h.windows[0].destroyed, true); assert.equal(h.runs(), 0);
});
test('C2-3B session cleanup failure is not reported as complete', async () => {
  const h = await setup({ cleanupError: 'clearCache' }), handle = await h.pending;
  const result = await handle.shutdown(); assert.equal(result.ok, false); assert(result.reasons.includes('session_cleanup_failed'));
  assert.equal(result.window, 0); assert.equal(h.handlers.size, 0);
});
test('C2-3B last-window destruction retains quit listeners until asynchronous session cleanup settles', async () => {
  const h = await setup(), handle = await h.pending;
  let release; const wait = new Promise(resolve => { release = resolve; });
  h.session.owned.clearCache = () => wait;
  const closing = handle.shutdown(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.prematureQuit(), false); assert(h.app.listenerCount('window-all-closed') > 0);
  release(); await closing; assert.equal(h.app.listenerCount('window-all-closed'), 0);
});
