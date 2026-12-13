'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { EventEmitter } = require('node:events');
const { createOfflineSemanticBrowser, loadFixedPlaywright, PLAYWRIGHT_VERSION, MAX_PROFILES } = require('./computer-web-playwright');
const { createSemanticBrowserAuthorizer, isSemanticBrowserScope } = require('./computer-web-semantic-scope');
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function envelope(index = 1) { return { requestId: index.toString(16).padStart(48, '0'), task: '检查公开网页', url: 'https://example.com/',
  maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000 }; }
async function grant(raw = envelope()) { return createSemanticBrowserAuthorizer({ confirm: async () => true, current: () => true }).authorize(raw); }
function driverFixture() {
  const calls = [], page = new EventEmitter(), context = new EventEmitter(), browser = new EventEmitter();
  let url = 'about:blank';
  page.url = () => url; page.changeURL = value => { url = value; page.emit('framenavigated'); };
  page.close = async () => { calls.push('page-close'); page.emit('close'); };
  context.route = async (pattern, callback) => { context.requestGuard = callback; calls.push(['route', pattern]); };
  context.routeWebSocket = async (pattern, callback) => { context.socketGuard = callback; calls.push(['websocket', pattern]); };
  context.newPage = async () => { context.emit('page', page); return page; };
  context.close = async () => { calls.push('context-close'); };
  browser.newContext = async options => { calls.push(['context-options', options]); return context; };
  browser.close = async () => { calls.push('browser-close'); browser.emit('disconnected'); };
  const driver = { launch: async options => { calls.push(['launch-options', options]); return browser; } };
  return { driver, page, context, browser, calls };
}
test('R3a lazy fixed SDK loader rejects missing/wrong versions without installation or browser launch', () => {
  const events = [], chromium = { launch() { throw Error('must not launch'); } };
  assert.equal(loadFixedPlaywright({ load: () => { throw Error('missing'); } }), null);
  assert.equal(loadFixedPlaywright({ load: key => { events.push(key); return { version: '1.62.0' }; } }), null);
  assert.deepEqual(events, ['playwright-core/package.json']);
  assert.equal(loadFixedPlaywright({ load: key => key.endsWith('package.json') ? { version: PLAYWRIGHT_VERSION } : { chromium } }), chromium);
});
test('R3a offline consent is exact true, immutable, main branded, once claimable and never network/input approval', async () => {
  let proposal, active = true;
  const authorizer = createSemanticBrowserAuthorizer({ current: () => active, confirm: async value => { proposal = value; return true; } });
  const scope = await authorizer.authorize(envelope());
  assert.ok(isSemanticBrowserScope(scope)); assert.equal(isSemanticBrowserScope({ ...scope }), false);
  assert.equal(proposal.operation, 'browser-offline-prepare'); assert.equal(proposal.modelUpload, false); assert.equal(proposal.network, false);
  assert.equal(Object.isFrozen(proposal), true); assert.equal(scope.claim(), true); assert.equal(scope.claim(), false);
  assert.equal(await authorizer.authorize(envelope()), null);
  active = false; assert.equal(scope.live(), false); scope.revoke();
  for (const response of [false, 1, 'true', { approved: true }]) {
    const issuer = createSemanticBrowserAuthorizer({ current: () => true, confirm: async () => response });
    assert.equal(await issuer.authorize(envelope()), null);
  }
});
test('R3a malformed/expired/extended/secret URL scopes cannot ask or construct a browser', async () => {
  let asked = 0;
  const issuer = createSemanticBrowserAuthorizer({ current: () => true, confirm: async () => { asked++; return true; } });
  for (const patch of [{ approved: true }, { requestId: '../x' }, { maxSteps: 41 }, { maxSteps: true }, { maxDurationSeconds: 601 },
    { expiresAtMs: Date.now() - 1 }, { expiresAtMs: Date.now() + 700000 }, { url: 'file:///C:/data' },
    { url: 'https://127.0.0.1/' }, { url: 'https://example.com/?password=x' }, { task: '' }]) {
    assert.equal(await issuer.authorize({ ...envelope(), ...patch }), null);
  }
  assert.equal(asked, 0);
});
test('R3a cancelled/hung native consent returns promptly and late approval cannot revive grant', async () => {
  const pending = deferred(), entered = deferred();
  const issuer = createSemanticBrowserAuthorizer({ current: () => true, confirm: async () => { entered.resolve(); return pending.promise; } });
  const run = issuer.authorize(envelope()); await entered.promise;
  assert.equal(issuer.isBusy(), true); assert.equal(await issuer.authorize(envelope(2)), null);
  issuer.cancel(); assert.equal(await run, null); pending.resolve(true); await turn();
  assert.equal(issuer.isBusy(), false); assert.equal(await issuer.authorize(envelope()), null);
});
test('R3a independent headed browser has sandbox, private context and deny-only guards, no exposed page methods', async () => {
  const h = driverFixture(), manager = createOfflineSemanticBrowser({ driver: h.driver, current: () => true });
  const resource = await manager.prepare(await grant()); assert.ok(resource);
  const launch = h.calls.find(row => row[0] === 'launch-options')[1], context = h.calls.find(row => row[0] === 'context-options')[1];
  assert.equal(launch.headless, false); assert.equal(launch.chromiumSandbox, true);
  assert.equal(launch.executablePath, undefined); assert.equal(launch.userDataDir, undefined); assert.equal(launch.channel, undefined);
  assert.equal(launch.args.some(value => /remote-debugging-port|no-sandbox|load-extension/.test(value)), false);
  assert.equal(context.offline, true); assert.equal(context.javaScriptEnabled, false); assert.equal(context.serviceWorkers, 'block');
  assert.deepEqual(context.permissions, []); assert.equal(context.acceptDownloads, false); assert.equal(context.storageState, undefined);
  let aborted, socketClosed = false;
  await h.context.requestGuard({ abort: reason => { aborted = reason; } }); h.context.socketGuard({ close: () => { socketClosed = true; } });
  assert.equal(aborted, 'blockedbyclient'); assert.equal(socketClosed, true);
  assert.deepEqual(Object.keys(resource).sort(), ['close', 'kind', 'live']); assert.equal(resource.live(), true);
  assert.equal(manager.diagnostics().activeSlots, 1); assert.equal((await resource.close()).ok, true);
  assert.equal(manager.diagnostics().activeSlots, 0); assert.equal(manager.diagnostics().nativePending, 0);
  assert.equal(h.calls.filter(row => row === 'browser-close').length, 1);
});
test('R3a missing runtime, forged/consumed scope or unsafe host cannot launch', async () => {
  assert.equal(createOfflineSemanticBrowser().diagnostics().reason, 'runtime_unavailable');
  const h = driverFixture(), manager = createOfflineSemanticBrowser({ driver: h.driver, current: () => true });
  assert.equal(await manager.prepare({ live: () => true, claim: () => true }), null);
  const scope = await grant(); scope.claim(); assert.equal(await manager.prepare(scope), null);
  assert.equal(await createOfflineSemanticBrowser({ driver: h.driver }).prepare(await grant(envelope(2))), null);
  assert.equal(h.calls.length, 0);
});
test('R3a popup/worker/download/dialog/filechooser/navigation/crash stop their own browser only', async () => {
  for (const event of ['popup', 'worker', 'download', 'dialog', 'filechooser', 'navigation', 'crash', 'serviceworker']) {
    const h = driverFixture(), manager = createOfflineSemanticBrowser({ driver: h.driver, current: () => true });
    const scope = await grant(), resource = await manager.prepare(scope); let cancelled = 0;
    if (event === 'popup') h.context.emit('page', { close: async () => { cancelled++; } });
    else if (event === 'download') h.page.emit(event, { cancel: async () => { cancelled++; } });
    else if (event === 'dialog') h.page.emit(event, { dismiss: async () => { cancelled++; } });
    else if (event === 'navigation') h.page.changeURL('https://example.com/');
    else if (event === 'serviceworker') h.context.emit(event);
    else h.page.emit(event);
    assert.equal(resource.live(), false); await resource.close(); assert.equal(scope.live(), false);
    assert.equal(manager.diagnostics().activeSlots, 0); assert.equal(manager.diagnostics().nativePending, 0);
    if (['popup', 'download', 'dialog'].includes(event)) assert.equal(cancelled, 1);
  }
});
test('R3a concurrent starts and repeated scope claims cannot create a second browser', async () => {
  const h = driverFixture(), manager = createOfflineSemanticBrowser({ driver: h.driver, current: () => true });
  const scope = await grant(), pending = deferred(); h.driver.launch = () => pending.promise;
  const preparing = manager.prepare(scope); await turn();
  assert.equal(await manager.prepare(await grant(envelope(2))), null);
  pending.resolve(h.browser); const resource = await preparing; await resource.close();
  assert.equal(await manager.prepare(scope), null);
});
test('R3a cancellation during unreturned launch retains native ownership and drains late browser, no automatic retry', async () => {
  const h = driverFixture(), pending = deferred(); h.driver.launch = () => pending.promise;
  const manager = createOfflineSemanticBrowser({ driver: h.driver, current: () => true }), scope = await grant();
  const preparing = manager.prepare(scope); await turn(); scope.revoke();
  assert.equal(await preparing, null); assert.equal(manager.diagnostics().nativePending, 1);
  assert.equal(manager.diagnostics().activeSlots, 1); assert.equal(manager.diagnostics().reason, 'cleanup_failed');
  assert.equal(await manager.prepare(await grant(envelope(2))), null);
  pending.resolve(h.browser); await turn(); await turn();
  assert.ok(h.calls.includes('browser-close')); assert.equal(manager.diagnostics().nativePending, 0);
  assert.equal(manager.diagnostics().reason, 'cleanup_failed');
});
test('R3a context startup failure releases owned browser and no permissive fallback exists', async () => {
  const h = driverFixture(); h.browser.newContext = async () => { throw Error('failed'); };
  const manager = createOfflineSemanticBrowser({ driver: h.driver, current: () => true });
  assert.equal(await manager.prepare(await grant()), null);
  assert.ok(h.calls.includes('browser-close')); assert.equal(manager.diagnostics().nativePending, 0);
});
test('R3a cleanup timeout never frees hung native slot for another session', async () => {
  const h = driverFixture(), pending = deferred(), timers = new Map(); let id = 0;
  const manager = createOfflineSemanticBrowser({ driver: h.driver, current: () => true,
    setTimer: (callback, ms) => { timers.set(++id, { callback, ms }); return id; }, clearTimer: value => timers.delete(value) });
  const resource = await manager.prepare(await grant()); h.browser.close = () => pending.promise;
  const closing = resource.close(); await turn();
  [...timers.values()].find(row => row.ms === 2000).callback();
  assert.equal((await closing).ok, false); assert.equal(manager.diagnostics().activeSlots, 1);
  assert.equal(await manager.prepare(await grant(envelope(2))), null);
  pending.resolve(); await turn(); assert.equal(manager.diagnostics().nativePending, 0);
  assert.equal(manager.diagnostics().reason, 'cleanup_failed');
});
test('R3a bounded process profile quota and exit close do not touch system browser or reset quota', async () => {
  const h = driverFixture(), manager = createOfflineSemanticBrowser({ driver: h.driver, current: () => true });
  // A fresh fake native browser per launch, avoiding accumulated native listeners.
  h.driver.launch = async () => driverFixture().browser;
  for (let index = 1; index <= MAX_PROFILES; index++) {
    const resource = await manager.prepare(await grant(envelope(index))); assert.ok(resource); await resource.close();
  }
  assert.equal(manager.diagnostics().reason, 'profile_limit');
  assert.equal(await manager.prepare(await grant(envelope(9))), null);
  assert.equal((await manager.dispose()).ok, true); assert.equal(manager.diagnostics().reason, 'exiting');
});
test('R3a modules remain unwired: no production capability or dependency silently turns online', () => {
  const { computerTaskCapabilities } = require('./computer-capabilities');
  assert.equal(computerTaskCapabilities(true).routes.find(row => row.id === 'browser-control').status, 'unsupported');
  const fs = require('node:fs'), main = fs.readFileSync(require.resolve('./main'), 'utf8');
  assert.doesNotMatch(main, /require\(['"]\.\/computer-web-playwright/);
  assert.equal(require('../package.json').dependencies?.['playwright-core'], undefined);
});
