'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { devReadRequested, createDevReadEntry } = require('./project-read-dev-entry');
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(launch, attachQuitListener = true) {
  const app = new EventEmitter(); app.isPackaged = false; app.quits = 0; app.quit = () => { app.quits++; };
  const handlers = new Map(), ipcMain = { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) };
  const trusted = {};
  const entry = createDevReadEntry({ enabled: true, app, ipcMain, isTrustedMainFrame: event => event === trusted, launch, attachQuitListener });
  const open = (...args) => handlers.get('project-read-dev:open')(trusted, ...args);
  const quit = () => { const event = { prevented: false, preventDefault() { this.prevented = true; } }; app.emit('before-quit', event); return event; };
  return { app, handlers, trusted, entry, open, quit };
}
test('developer entry requires both exact flags, source build and one opt-in', () => {
  for (const args of [[], ['--dev'], ['--dev-project-read-owned'], ['--dev', '--dev-project-read-owned=x'],
    ['--dev', '--dev-project-read-owned', '--dev-project-read-owned']]) assert.equal(devReadRequested({ packaged: false, args }), false);
  assert.equal(devReadRequested({ packaged: true, args: ['--dev', '--dev-project-read-owned'] }), false);
  assert.equal(devReadRequested({ args: ['--dev', '--dev-project-read-owned'] }), false);
  assert.equal(devReadRequested({ packaged: false, args: ['--dev', '--dev-project-read-owned'] }), true);
  assert.equal(createDevReadEntry({ get app() { throw Error('off touched app'); } }), null);
  assert.throws(() => createDevReadEntry({ enabled: true, app: { isPackaged: true }, isTrustedMainFrame: () => true }));
});
test('already-cancelled actual launcher reports not-started without creating a process', async () => {
  const { launchBodyUI } = require('../scripts/lib/project-read-body-launch.cjs');
  const abort = new AbortController(); abort.abort();
  assert.deepEqual(await launchBodyUI({ scenario: 'interactive', signal: abort.signal,
    onStage: () => { throw Error('must not allocate a stage'); } }),
  { exitCode: 0, taskOutcome: 'not_started', evidenceComplete: true, noProcessStarted: true });
  await assert.rejects(launchBodyUI({ scenario: 'arbitrary' }), /launch_request_invalid/);
});
test('foreign callers and payload arguments cannot choose a case/path/approval', async () => {
  let calls = 0; const f = fixture(async () => { calls++; });
  assert.equal(f.handlers.get('project-read-dev:open')({}).error, 'source_denied');
  assert.equal(f.handlers.get('project-read-dev:state')({}).enabled, false);
  for (const payload of [{ scenario: 'normal' }, { path: 'C:/Users' }, { approved: true }, undefined]) assert.equal(f.open(payload).error, 'source_denied');
  assert.equal(calls, 0); assert(await f.entry.dispose()); assert.equal(f.handlers.size, 0);
});
test('one pending launcher, fixed arguments, bounded public result and explicit next launch', async () => {
  let resolve, calls = 0, options;
  const f = fixture(value => { calls++; options = value; value.onStage('C:/secret'); value.onStage('project-read-r2c4-Ab12'); return new Promise(r => { resolve = r; }); });
  assert.equal(f.open().ok, true); assert.equal(f.open().error, 'already_open');
  await tick(); assert.equal(calls, 1); assert.equal(options.scenario, 'interactive'); assert.equal(options.quiet, true);
  assert.deepEqual(Object.keys(options).sort(), ['onStage', 'quiet', 'scenario', 'signal']);
  assert.equal(f.entry.state().stageName, 'project-read-r2c4-Ab12');
  resolve({ exitCode: 0, taskOutcome: 'body_captured', evidenceComplete: true, body: 'not forwarded' });
  await tick(); assert.equal(f.entry.state().outcome, 'body_captured'); assert.equal(f.entry.state().busy, false);
  assert.equal(JSON.stringify(f.entry.state()).includes('not forwarded'), false);
  assert.equal(f.open().ok, true); await tick(); resolve({ exitCode: 0, taskOutcome: 'not_started', evidenceComplete: true });
  await tick(); assert(await f.entry.dispose()); assert.equal(f.app.listenerCount('before-quit'), 0);
});
test('quit aborts once and waits for original launcher evidence before app.quit', async () => {
  let finish, aborted = 0; const f = fixture(options => { options.signal.addEventListener('abort', () => { aborted++; }); return new Promise(r => { finish = r; }); });
  f.open(); await tick(); assert.equal(f.quit().prevented, true); assert.equal(f.quit().prevented, true);
  assert.equal(aborted, 1); assert.equal(f.app.quits, 0); assert.equal(f.entry.state().busy, true);
  finish({ exitCode: 0, taskOutcome: 'cancelled', evidenceComplete: true }); await tick();
  assert.equal(f.app.quits, 1); assert.equal(f.quit().prevented, false); assert.equal(f.open().error, 'source_denied');
  assert(await f.entry.dispose());
});
test('main-managed quit gate prevents legacy teardown while its child is still pending', async () => {
  let finish, legacyCleanup = 0;
  const f = fixture(() => new Promise(resolve => { finish = resolve; }), false);
  assert.equal(f.app.listenerCount('before-quit'), 0);
  f.app.on('before-quit', event => { if (f.entry.beforeQuit(event)) return; legacyCleanup++; });
  f.open(); await tick(); assert.equal(f.quit().prevented, true); assert.equal(legacyCleanup, 0);
  finish({ exitCode: 0, evidenceComplete: true, taskOutcome: 'not_started' }); await tick();
  assert.equal(f.app.quits, 1); assert.equal(f.quit().prevented, false); assert.equal(legacyCleanup, 1);
  assert(await f.entry.dispose());
});
test('missing receipt, bad child code and thrown launch fail closed without retry or false quit', async () => {
  for (const result of [{ exitCode: 0, evidenceComplete: false }, { exitCode: 3, evidenceComplete: true }, null]) {
    const f = fixture(async () => result); f.open(); await tick();
    assert.equal(f.entry.state().phase, 'failed'); assert.equal(f.open().error, 'cleanup_unverified');
    assert.equal(f.quit().prevented, true); await tick(); assert.equal(f.app.quits, 0); assert.equal(await f.entry.dispose(), false);
  }
  const f = fixture(async () => { throw Error('own_ui_failed:project-read-r2c4-X:audit_failed'); });
  f.open(); await tick(); assert.equal(f.entry.state().error, 'audit_failed');
});
test('disposing during acceptance cancels the original pending launch and removes ports only after settle', async () => {
  let finish; const f = fixture(options => new Promise(r => { finish = () => { assert(options.signal.aborted); r({ exitCode: 0, evidenceComplete: true, taskOutcome: 'not_started' }); }; }));
  f.open(); await tick(); let disposed = false; const closing = f.entry.dispose().then(result => { disposed = result; });
  await tick(); assert.equal(disposed, false); assert.equal(f.handlers.size, 2); assert.equal(f.open().error, 'source_denied');
  finish(); await closing; assert.equal(disposed, true); assert.equal(f.handlers.size, 0);
});
test('preload exposes two no-argument methods, even if renderer passes a payload', async () => {
  let exposed; const invocations = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8'), {
    // preload 现在读 process.argv（日用通道标记），沙箱要提供 process
    process: { argv: ['electron.exe'], env: {}, versions: { electron: 'owned' } }, require: name => { assert.equal(name, 'electron'); return { contextBridge: { exposeInMainWorld: (_name, api) => { exposed = api; } },
      ipcRenderer: { invoke: (...args) => { invocations.push(args); return Promise.resolve({}); } } }; },
  });
  await exposed.openDevProjectRead({ path: 'arbitrary' }); await exposed.devProjectReadState('arbitrary');
  assert.deepEqual(invocations, [['project-read-dev:open'], ['project-read-dev:state']]);
});
function renderer(enabled, openOk = true) {
  const els = Object.fromEntries(['dev-project-read', 'dev-project-read-open', 'dev-project-read-status'].map(id => [id, { hidden: true, disabled: false, listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; } }]));
  let reads = 0, opens = 0, response = { enabled: true, phase: 'idle', busy: false }, unload;
  const timers = [], api = { state: async () => ({ devProjectReadEnabled: enabled }), devProjectReadState: async () => { reads++; return response; }, openDevProjectRead: async () => { opens++; return { ok: openOk }; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../ui/project-read-dev-entry.js'), 'utf8'), {
    window: { whaleApp: api, addEventListener: (_name, fn) => { unload = fn; } }, document: { getElementById: id => els[id] },
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: () => {},
  });
  return { els, timers, set: value => { response = value; }, unload: () => unload(), counts: () => ({ reads, opens }) };
}
test('renderer hides default entry without hitting unregistered channels', async () => {
  const f = renderer(false); await tick(); assert.equal(f.els['dev-project-read'].hidden, true); assert.deepEqual(f.counts(), { reads: 0, opens: 0 });
});
test('renderer does not erase an unconfirmed launch with a later idle status', async () => {
  const f = renderer(true, false); await tick(); await f.els['dev-project-read-open'].listeners.click();
  assert.equal(f.els['dev-project-read-open'].disabled, true);
  assert.match(f.els['dev-project-read-status'].textContent, /启动未获确认/);
});
test('renderer disables duplicate starts, retains failed cleanup and stops updating after pagehide', async () => {
  const f = renderer(true); await tick(); assert.equal(f.els['dev-project-read'].hidden, false);
  f.set({ phase: 'running', busy: true, stageName: 'project-read-r2c4-Ab12' }); await f.els['dev-project-read-open'].listeners.click();
  assert.equal(f.els['dev-project-read-open'].disabled, true); await f.els['dev-project-read-open'].listeners.click(); assert.equal(f.counts().opens, 1);
  f.set({ phase: 'failed', evidenceComplete: false, error: 'audit_failed' }); f.timers.shift()(); await tick();
  assert.match(f.els['dev-project-read-status'].textContent, /audit_failed/); assert.equal(f.els['dev-project-read-open'].disabled, true);
  const before = f.els['dev-project-read-status'].textContent; f.unload(); f.set({ phase: 'closed', busy: false });
  assert.equal(f.els['dev-project-read-status'].textContent, before);
});
test('main wiring keeps new require under explicit dev gate; source-launch ordinary delegate stays intact', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.match(main, /const DEV_PROJECT_READ_ENABLED = app.isPackaged === false && process.argv.includes\('--dev'\)/);
  assert.match(main, /if \(DEV_PROJECT_READ_ENABLED && !devProjectReadEntry\) \{\s+devProjectReadEntry = require\('\.\/project-read-dev-entry'\)/);
  assert.match(main, /get devProjectReadEnabled\(\) \{ return DEV_PROJECT_READ_ENABLED; \}/);
  assert(main.includes("app.on('before-quit', (event) => {\n    if (devProjectReadEntry?.beforeQuit(event)) return;\n    computerWorkbenchAttention.dispose();".replaceAll('\n', main.includes('\r\n') ? '\r\n' : '\n')));
  assert.match(main, /attachQuitListener: false/);
  const source = fs.readFileSync(path.join(__dirname, 'source-launch.js'), 'utf8');
  vm.runInNewContext(source, { module: { exports: {} }, process: { argv: ['electron.exe', '.'], env: {} },
    require: name => { assert.equal(name, './main'); return {}; } });
  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  assert.match(html, /id="dev-project-read"[^>]* hidden/);
});
