'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createLocalAgentAppLifecycle: create } = require('./local-agent-app-lifecycle');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const { createBackendLifecycle } = require('./backend-lifecycle');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

function fixture() {
  const app = new EventEmitter(), powerMonitor = new EventEmitter(), backend = new EventEmitter();
  backend.pid = 400; backend.exitCode = null; backend.signalCode = null;
  const contents = new EventEmitter(), window = new EventEmitter(), mainUrl = 'file:///owned/index.html';
  let visible = true, loading = false;
  const frame = { parent: null, url: mainUrl };
  Object.assign(contents, { mainFrame: frame, getURL: () => mainUrl, isDestroyed: () => false,
    isLoadingMainFrame: () => loading });
  Object.assign(window, { webContents: contents, isDestroyed: () => false, isVisible: () => visible });
  const adapter = create({ enabled: true, window, backend, powerMonitor, app, mainUrl, isCurrent: () => true });
  const event = { sender: contents, senderFrame: frame };
  return { app, powerMonitor, backend, contents, window, adapter, event, frame,
    visible: value => { visible = value; }, loading: value => { loading = value; } };
}
test('default disabled reads no host or backend ports', () => {
  const options = { get window() { throw Error('unexpected read'); }, get backend() { throw Error('unexpected read'); } };
  assert.deepEqual(create(options), { enabled: false, code: 'disabled' });
});
test('same URL reload invalidates prior document lease and rejects frame impostors', () => {
  const f = fixture(), events = [];
  f.adapter.subscribeSafety(reason => events.push(reason));
  assert.equal(f.adapter.documentLease(f.event), null);
  f.contents.emit('did-finish-load'); const first = f.adapter.documentLease(f.event);
  assert(first); assert.equal(f.adapter.documentLease({ ...f.event, senderFrame: { ...f.frame } }), null);
  assert.equal(f.adapter.documentLease({ ...f.event, sender: new EventEmitter() }), null);
  f.contents.mainFrame = { ...f.frame };
  assert.equal(f.adapter.documentLease({ ...f.event, senderFrame: f.contents.mainFrame }), null);
  f.contents.mainFrame = f.frame;
  f.loading(true); f.contents.emit('did-start-loading');
  assert.equal(f.adapter.documentLease(f.event), null); f.loading(false); f.contents.emit('did-finish-load');
  assert.notEqual(f.adapter.documentLease(f.event), first); assert.deepEqual(events, ['frame_changed']);
  f.backend.emit('close'); f.adapter.dispose();
});
for (const [name, fire, reason] of [
  ['navigation', f => f.contents.emit('did-start-navigation', {}, 'file:///owned/index.html', false, true), 'frame_changed'],
  ['renderer crash', f => f.contents.emit('render-process-gone'), 'frame_changed'],
  ['hidden', f => f.window.emit('hide'), 'hidden'],
  ['lock', f => f.powerMonitor.emit('lock-screen'), 'locked'],
  ['quit', f => f.app.emit('before-quit'), 'quitting'],
  ['backend exit', f => f.backend.emit('exit'), 'backend_exited'],
  ['backend replacement', f => f.adapter.backendStopping(), 'backend_changed'],
  ['migration', f => f.adapter.migrationStarting(), 'migrating'],
]) test('lifecycle revokes synchronously: ' + name, () => {
  const f = fixture(), events = []; f.contents.emit('did-finish-load');
  const old = f.adapter.documentLease(f.event); assert(old);
  f.adapter.subscribeSafety(value => events.push(value)); fire(f);
  assert.equal(f.adapter.documentLease(f.event), null); assert.equal(events[0], reason);
  f.backend.emit('close'); f.adapter.dispose();
});
test('lock then unlock never revives old lease', () => {
  const f = fixture(); f.contents.emit('did-finish-load'); const old = f.adapter.documentLease(f.event);
  f.powerMonitor.emit('lock-screen'); f.powerMonitor.emit('unlock-screen');
  assert.equal(f.adapter.documentLease(f.event), null);
  f.window.emit('show'); assert.notEqual(f.adapter.documentLease(f.event), old);
  f.backend.emit('close'); f.adapter.dispose();
});
test('show after renderer crash or navigation cannot revive an unloaded document', () => {
  for (const kind of ['crash', 'navigation']) {
    const f = fixture(); f.contents.emit('did-finish-load'); assert(f.adapter.documentLease(f.event));
    if (kind === 'crash') f.contents.emit('render-process-gone');
    else f.contents.emit('did-start-navigation', {}, 'file:///owned/index.html', false, true);
    f.window.emit('show'); assert.equal(f.adapter.documentLease(f.event), null);
    f.contents.emit('did-finish-load'); assert(f.adapter.documentLease(f.event));
    f.backend.emit('close'); f.adapter.dispose();
  }
});
test('backend error/exit cannot fabricate actual close or release observer', async () => {
  const f = fixture(); let done = false; f.adapter.ownerExit.then(() => { done = true; });
  f.backend.emit('error', Error('synthetic')); f.backend.emit('exit');
  await Promise.resolve(); assert.equal(done, false);
  const state = f.adapter.dispose(); assert.equal(state.backendClosed, false); assert.equal(state.listeners, 1);
  f.backend.emit('close'); await f.adapter.ownerExit; assert.equal(done, true);
  assert.equal(f.adapter.dispose().listeners, 0);
});
test('another backend object with the same PID cannot settle the bound backend', async () => {
  const f = fixture(), replacement = new EventEmitter(); replacement.pid = f.backend.pid;
  let done = false; f.adapter.ownerExit.then(() => { done = true; });
  replacement.emit('close'); await Promise.resolve(); assert.equal(done, false);
  f.adapter.backendStopping(); assert.equal(f.adapter.status().stopped, true);
  f.backend.emit('close'); await f.adapter.ownerExit; assert.equal(done, true);
  f.adapter.dispose();
});
test('stopping an actual backend lifecycle revokes before clearing its app token', async () => {
  const events = [], backend = { exitCode: 0 }; let token = 'owned-token';
  const deps = { localAgentLifecycle: { backendStopping() { events.push(['stop', token]); } },
    computerOwnedDraftHost: { invalidate() {} }, clearBackendRecovery() {}, cancelActiveDesktopToolRequest() {},
    activeComputerAssist: false, backend, hasExited: () => true,
    set appToken(value) { events.push(['token', value]); token = value; },
    set backendReady(_value) {}, set backendReadySince(_value) {} };
  const lifecycle = createBackendLifecycle(deps);
  assert.equal(await lifecycle.stopManagedBackend(), true);
  assert.deepEqual(events, [['stop', 'owned-token'], ['token', '']]);
});
test('already-loaded document adoption checks the host and never revives old frame', () => {
  const f = fixture(); assert.equal(f.adapter.adoptLoadedDocument(), true);
  const old = f.adapter.documentLease(f.event); assert(old);
  f.contents.emit('did-start-navigation', {}, 'file:///owned/index.html', false, true);
  f.loading(true); assert.equal(f.adapter.adoptLoadedDocument(), false);
  assert.equal(f.adapter.documentLease(f.event), null);
  f.loading(false); f.contents.emit('did-finish-load'); assert.notEqual(f.adapter.documentLease(f.event), old);
  f.backend.emit('close'); f.adapter.dispose();
});
test('actual main mount is inert by default and binds the current host when explicitly exercised', () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const begin = source.indexOf('function attachLocalAgentLifecycle() {');
  const end = source.indexOf('\nasync function restartBackend()', begin);
  assert(begin >= 0 && end > begin);
  const mountSource = source.slice(begin, end);
  let imports = 0;
  const disabled = { LOCAL_AGENT_LIFECYCLE_ENABLED: false, localAgentLifecycleBlocked: false,
    require() { imports++; throw Error('disabled import'); } };
  vm.runInNewContext(mountSource + '\nattachLocalAgentLifecycle();', disabled);
  assert.equal(imports, 0);

  const f = fixture(); f.powerMonitor.getSystemIdleState = () => 'active';
  const mainUrl = pathToFileURL(path.resolve(__dirname, '..', 'ui', 'index.html')).href;
  f.contents.getURL = () => mainUrl; f.frame.url = mainUrl;
  const ctx = { LOCAL_AGENT_LIFECYCLE_ENABLED: true, localAgentLifecycleBlocked: false,
    LOCAL_AGENT_NATIVE_AUDIT_HOST_ENABLED: false, localAgentAuditHost: null,
    localAgentLifecycle: null, localAgentBoundWindow: null, localAgentBoundBackend: null,
    mainWindow: f.window, backend: f.backend, backendReady: true, quitting: false,
    dataMigrationInProgress: false, systemScreenLocked: false, powerMonitor: f.powerMonitor,
    app: f.app, pathToFileURL, path, __dirname,
    require(name) { assert.equal(name, './local-agent-app-lifecycle'); imports++; return require(name); } };
  vm.runInNewContext(mountSource + '\nattachLocalAgentLifecycle();', ctx);
  assert.equal(imports, 1); assert(ctx.localAgentLifecycle.documentLease(f.event));
  ctx.backend = { pid: f.backend.pid, exitCode: null, signalCode: null };
  assert.equal(ctx.localAgentLifecycle.documentLease(f.event), null);
  vm.runInNewContext('attachLocalAgentLifecycle();', ctx);
  assert.equal(ctx.localAgentLifecycleBlocked, true); // old backend has not closed
  f.backend.emit('close'); f.adapter.dispose(); ctx.localAgentLifecycle.dispose();
});
test('partial listener registration rolls back and fails closed', () => {
  const f = fixture(); f.backend.emit('close'); f.adapter.dispose();
  const original = f.window.on; f.window.on = function(name, callback) {
    original.call(this, name, callback); if (name === 'show') throw Error('partial registration'); return this;
  };
  assert.throws(() => create({ enabled: true, window: f.window, backend: f.backend,
    powerMonitor: f.powerMonitor, app: f.app, mainUrl: 'file:///owned/index.html', isCurrent: () => true }), /registration_failed/);
  assert.equal(f.window.listenerCount('show'), 0); assert.equal(f.contents.listenerCount('did-start-loading'), 0);
});

test('actual main stages the private audit host with its logs root and no public caller path', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert(source.includes('const LOCAL_AGENT_NATIVE_AUDIT_HOST_ENABLED = false;'));
  const begin = source.indexOf('function attachLocalAgentLifecycle() {'), end = source.indexOf('\nasync function restartBackend()', begin);
  const f = fixture(), root = path.resolve(__dirname, '..');
  const mainUrl = pathToFileURL(path.join(root, 'ui/index.html')).href;
  f.contents.getURL = () => mainUrl; f.frame.url = mainUrl;
  f.app.isPackaged = false; f.app.getAppPath = () => root;
  f.powerMonitor.getSystemIdleState = () => 'active';
  let chosenArgs;
  const ctx = { LOCAL_AGENT_LIFECYCLE_ENABLED: true, LOCAL_AGENT_NATIVE_AUDIT_HOST_ENABLED: true,
    localAgentLifecycleBlocked: false, localAgentLifecycle: null, localAgentAuditHost: null,
    localAgentBoundWindow: null, localAgentBoundBackend: null, mainWindow: f.window, backend: f.backend,
    backendReady: true, quitting: false, dataMigrationInProgress: false, systemScreenLocked: false,
    powerMonitor: f.powerMonitor, app: f.app, pathToFileURL, path, __dirname,
    appDataDir: 'D:\\owned-audit-app',
    resolvePython: () => ({ command: 'owned-python.exe', args: [], version: '3.13.0', launchMode: 'script' }),
    spawn(_command, args) { chosenArgs = args; throw Error('owned partial-launch fixture'); }, require };
  vm.runInNewContext(source.slice(begin, end) + '\nattachLocalAgentLifecycle();', ctx);
  assert(ctx.localAgentAuditHost?.enabled);
  const schema = require('./local-agent-runtime/messages.contract');
  const config = require('../scripts/fixtures/local-agent-session.fixture.json').configuration;
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }),
    getContext: () => ({ frame: ctx.localAgentLifecycle.documentLease(f.event), backend: f.backend,
      recipient: { kind: 'text-metadata', ...schema.configuration(config) }, policyRevision: config.policyRevision,
      networkRevision: config.networkRevision, locked: false, visible: true, backendReady: true,
      busy: false, quitting: false, migrating: false }),
    confirm: async () => ({ response: 0 }), subscribeSafety: callback => ctx.localAgentLifecycle.subscribeSafety(callback),
  } });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  const session = candidate.createTextSession(owner, { configuration: () => config, execute: async () => ({}) });
  const result = await ctx.localAgentAuditHost.open({ parents: candidate.parents, owner, session, event: f.event });
  assert.equal(result.code, 'audit_host_unavailable');
  assert.equal(chosenArgs[2], path.join(ctx.appDataDir, 'logs'));
  assert.equal(ctx.localAgentAuditHost.status().busy, true);
  candidate.parents.close(); ctx.localAgentAuditHost.dispose();
  f.backend.emit('close'); f.adapter.dispose(); ctx.localAgentLifecycle.dispose();
});

test('actual main migration setter latches revocation across a completed or failed migration', () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const setter = source.split(/\r?\n/).find(line => line.includes('set dataMigrationInProgress(value) {')).trim().replace(/,$/, '');
  for (const enabled of [false, true]) {
    const f = fixture(); f.contents.emit('did-finish-load');
    const lease = f.adapter.documentLease(f.event), events = [];
    f.adapter.subscribeSafety(reason => events.push(reason));
    const ctx = { dataMigrationInProgress: false, LOCAL_AGENT_LIFECYCLE_ENABLED: enabled, localAgentLifecycle: f.adapter };
    vm.runInNewContext(`const port = { ${setter} }; port.dataMigrationInProgress = true; port.dataMigrationInProgress = false;`, ctx);
    assert.equal(ctx.dataMigrationInProgress, false);
    assert.deepEqual(events, enabled ? ['migrating'] : []);
    assert.equal(f.adapter.documentLease(f.event), enabled ? null : lease);
    assert.equal(f.adapter.status().migrating, enabled);
    f.backend.emit('close'); f.adapter.dispose();
  }
});
test('real candidate parent rejects late approval after same-URL reload', async () => {
  const f = fixture(), root = path.resolve(__dirname, '..'); let confirm;
  f.contents.emit('did-finish-load');
  const host = {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }),
    getContext: () => ({ frame: f.adapter.documentLease(f.event), backend: f.backend,
      recipient: { kind: 'text-metadata', origin: 'https://model.invalid', model: 'synthetic', revision: 'a'.repeat(64) },
      policyRevision: 'p1', networkRevision: 'n1', locked: false, visible: true,
      backendReady: true, busy: false, quitting: false, migrating: false }),
    confirm: () => new Promise(resolve => { confirm = resolve; }),
    subscribeSafety: callback => f.adapter.subscribeSafety(callback),
  };
  const candidate = createLocalAgentCandidate({ enabled: true, host });
  const starting = candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' });
  f.loading(true); f.contents.emit('did-start-loading'); f.loading(false); f.contents.emit('did-finish-load');
  assert.equal((await starting).code, 'frame_changed');
  assert.equal(candidate.parents.status().phase, 'cleanup_pending');
  confirm({ response: 0 }); await Promise.resolve(); await Promise.resolve();
  assert.equal(candidate.parents.status().code, 'frame_changed');
  assert.equal(candidate.parents.status().phase, 'closed');
  candidate.parents.close(); f.backend.emit('close'); f.adapter.dispose();
});
