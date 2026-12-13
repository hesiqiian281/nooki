'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { createWebRuntimeBinding, baselineValid } = require('./computer-web-runtime-binding');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { createWebSiteAuthorizer, siteContextOptions } = require('./computer-web-site-scope');
const { createWebTaskHost } = require('./computer-web-task-host');
const { createSemanticNavigationBrowser } = require('./computer-web-navigation');
const { ARGS } = require('./computer-web-runtime-loader');
const opts = () => ({ headless: false, chromiumSandbox: true, timeout: 1000, args: [...ARGS] });
const baseline = () => ({ root: path.resolve('fixture/artifact'), manifestPath: path.resolve('fixture/manifest.json'),
  reviewedManifestSha256: 'a'.repeat(64), usage: 'local-fixture', distributionApproved: false });
const grant = n => createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({
  requestId: String(n).padStart(48, '0'), task: '本地夹具', url: 'https://example.com/', search: null,
  maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: Date.now() + 60000 });
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function fixture(extra = {}) {
  let occupied = false, closed = 0, factories = 0, live; const calls = [];
  const native = { close: async () => { closed++; occupied = false; }, newContext: async () => ({}), on() {} };
  const loader = { launch: async () => { assert.equal(live(), true); occupied = true; calls.push('launch'); return native; },
    diagnostics: () => ({ occupied }), dispose: async () => ({ ok: !occupied }) };
  const binding = createWebRuntimeBinding({ baseline: baseline(), mode: 'local-fixture', current: () => true,
    driverFactory: options => { factories++; live = options.authorized; return loader; }, ...extra });
  return { binding, native, loader, calls, factories: () => factories, closed: () => closed };
}

test('site-session runtime accepts only separate branded consent and retains close occupancy', async () => {
  const network = await grant(710), authorizer = createWebSiteAuthorizer({ current: () => true, confirm: async () => true });
  const scope = await authorizer.authorize({ networkScope: network, resources: [
    { url: 'https://example.com/', type: 'document' }, { url: 'https://example.com/app.js', type: 'script' }] });
  const h = fixture(); await assert.rejects(h.binding.launch(opts(), JSON.parse(JSON.stringify(scope))), /scope_rejected/);
  const browser = await h.binding.launch(opts(), scope); assert.equal(h.binding.isBusy(), true);
  for (const patch of [{ offline: false }, { serviceWorkers: 'allow' }, { storageState: 'personal-profile' },
    { permissions: ['clipboard-read'] }, { ignoreHTTPSErrors: true }]) {
    assert.throws(() => browser.newContext({ ...siteContextOptions(), ...patch }), /site_context_rejected/);
  }
  await browser.newContext(siteContextOptions()); assert.throws(() => browser.newContext(siteContextOptions()), /site_context_rejected/);
  browser.beginCleanup(); scope.revoke(); assert.throws(() => browser.newContext({}), /scope_rejected/);
  await browser.close(); assert.equal(h.closed(), 1); assert.equal(h.binding.isBusy(), false);
  await assert.rejects(h.binding.launch(opts(), scope), /scope_rejected/); assert.equal((await h.binding.dispose()).ok, true);
});
test('runtime binds visibility to the approved scope before SDK allocation', async () => {
  const h = fixture({ browserVisibility: 'background' });
  const visible = await grant(601);
  await assert.rejects(h.binding.launch({ ...opts(), headless: true }, visible), /visibility_rejected/);
  assert.equal(h.factories(), 0); visible.revoke();
  let proposal;
  const scope = await createWebRequestAuthorizer({ browserVisibility: 'background', current: () => true,
    confirm: async p => { proposal = p; return true; } }).authorize({ requestId: 'b'.repeat(48),
      task: '只读后台夹具', url: 'https://example.com/', search: null,
      maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: Date.now() + 60000 });
  assert.equal(proposal.visibleBrowser, false); assert.equal(proposal.existingBrowserProfile, false);
  await assert.rejects(h.binding.launch(opts(), scope), /visibility_rejected/);
  const browser = await h.binding.launch({ ...opts(), headless: true }, scope);
  await browser.close(); scope.revoke(); assert.equal(h.closed(), 1); assert.equal(h.binding.isBusy(), false);
});
test('host cleanup defers revoke-close until context owner finishes, denies new contexts immediately', async () => {
  const h = fixture(), scope = await grant(602), browser = await h.binding.launch(opts(), scope);
  browser.beginCleanup(); browser.beginCleanup(); scope.revoke();
  await new Promise(r => setImmediate(r));
  assert.equal(h.closed(), 0); assert.equal(h.binding.isBusy(), true);
  assert.throws(() => browser.newContext({}), /scope_rejected/);
  await browser.close(); assert.equal(h.closed(), 1); assert.equal(h.binding.isBusy(), false);
  assert.equal((await h.binding.dispose()).ok, true);
});
test('cleanup watchdog closes an abandoned owner and never allows reuse after uncertainty', async () => {
  const h = fixture(), scope = await grant(603), browser = await h.binding.launch(opts(), scope);
  browser.beginCleanup(); scope.revoke();
  await new Promise(r => setTimeout(r, 2100));
  assert.equal(h.closed(), 1); assert.equal(h.binding.status().reason, 'cleanup_failed');
  await assert.rejects(h.binding.launch(opts(), await grant(604)));
  assert.equal((await h.binding.dispose()).ok, false);
});
test('background source capability cannot enable a packaged production baseline', () => {
  const b = { ...baseline(), usage: 'production', distributionApproved: true };
  const h = fixture({ mode: 'production', baseline: b, browserVisibility: 'background' });
  assert.equal(h.binding.status().reason, 'runtime_unavailable'); assert.equal(h.factories(), 0);
});
test('R3e3b production defaults inert, rejects local baseline and never allocates SDK factory', async () => {
  for (const config of [null, baseline()]) {
    const h = fixture({ baseline: config, mode: 'production' });
    assert.equal(h.binding.status().reason, 'runtime_unavailable');
    await assert.rejects(h.binding.launch(opts(), await grant(1))); assert.equal(h.factories(), 0);
    assert.equal((await h.binding.dispose()).ok, true);
  }
});
test('R3e3b baseline is strict, purpose separated, and source object snapshot cannot enable later', () => {
  const b = baseline(); assert(baselineValid(b, 'local-fixture')); assert(!baselineValid(b, 'production'));
  for (const patch of [{ root: 'relative' }, { reviewedManifestSha256: 'x' }, { extra: 1 }, { usage: 'unknown' }]) {
    assert(!baselineValid({ ...b, ...patch }, 'local-fixture'));
  }
  assert(baselineValid({ ...b, usage: 'production', distributionApproved: true }, 'production'));
  const h = fixture({ baseline: null }); b.distributionApproved = true; assert.equal(h.binding.status().provisioned, false);
});
test('R3e3b provisioned status is not inventory evidence or task launch permission', async () => {
  const h = fixture(); assert.equal(h.binding.status().reason, 'ready');
  assert.equal(h.binding.status().inventoryVerified, false); assert.equal(h.binding.status().launchPermission, false);
  assert.equal(h.factories(), 0); await h.binding.dispose();
});
test('R3e3b forged scope, serialized branded scope, revoked scope and host hidden all fail before loader', async () => {
  const scope = await grant(2); const h = fixture();
  for (const value of [{ live: () => true }, JSON.parse(JSON.stringify(scope)), null]) await assert.rejects(h.binding.launch(opts(), value));
  scope.revoke(); await assert.rejects(h.binding.launch(opts(), scope)); assert.equal(h.factories(), 0);
  const hidden = fixture({ current: () => false }); await assert.rejects(hidden.binding.launch(opts(), await grant(3)));
  assert.equal(hidden.factories(), 0); await hidden.binding.dispose(); await h.binding.dispose();
});
test('R3e3b current scope binds loader, close retires once and scope cannot be replayed', async () => {
  const h = fixture(), scope = await grant(4), browser = await h.binding.launch(opts(), scope);
  assert.equal(h.binding.isBusy(), true); const closing = browser.close(); assert.equal(browser.close(), closing);
  await closing; assert.equal(h.closed(), 1); assert.equal(h.binding.isBusy(), false);
  await assert.rejects(h.binding.launch(opts(), scope), /scope_rejected/); scope.revoke(); await h.binding.dispose();
});
test('R3e3b grant revocation closes browser synchronously gate and only then frees slot', async () => {
  const h = fixture(), scope = await grant(5), pending = deferred();
  h.native.close = () => pending.promise;
  const browser = await h.binding.launch(opts(), scope); scope.revoke();
  assert.throws(() => browser.newContext({}), /scope_rejected/);
  assert.equal(h.binding.isBusy(), true); pending.resolve(); await browser.close();
  // This fake loader intentionally still reports occupied; shared busy cannot forget it.
  assert.equal(h.binding.isBusy(), true); assert.equal((await h.binding.dispose()).ok, false);
});
test('R3e3b pending launch cancellation holds slot and retires late native browser', async () => {
  const h = fixture(), scope = await grant(6), pending = deferred(); h.loader.launch = () => pending.promise;
  const launch = h.binding.launch(opts(), scope); scope.revoke();
  assert.equal(h.binding.isBusy(), true); pending.resolve(h.native);
  await assert.rejects(launch, /scope_rejected/); assert.equal(h.closed(), 1); assert.equal(h.binding.isBusy(), false);
  await h.binding.dispose();
});
test('R3e3b cleanup error poisons readiness, remains busy, no second task', async () => {
  const h = fixture(), scope = await grant(7); h.native.close = async () => { throw Error('native close'); };
  const browser = await h.binding.launch(opts(), scope); await assert.rejects(browser.close(), /cleanup_failed/);
  assert.equal(h.binding.status().reason, 'cleanup_failed'); assert.equal(h.binding.isBusy(), true);
  await assert.rejects(h.binding.launch(opts(), await grant(8))); await assert.rejects(h.binding.dispose());
});
test('R3e3b host grant reader exception does not permit a context or new task', async () => {
  let throws = false; const h = fixture({ current: () => { if (throws) throw Error('host gone'); return true; } });
  const scope = await grant(9), browser = await h.binding.launch(opts(), scope); throws = true;
  assert.throws(() => browser.newContext({}), /scope_rejected/); await browser.close(); scope.revoke(); await h.binding.dispose();
});
test('R3e3b scope deadline stops context creation and triggers bounded local closure', async () => {
  const now = Date.now(); let clock = now;
  const scope = await createWebRequestAuthorizer({ current: () => true, confirm: async () => true, now: () => clock }).authorize({
    requestId: 'b'.repeat(48), task: '夹具', url: 'https://example.com/', search: null, maxSteps: 1,
    maxDurationSeconds: 1, expiresAtMs: now + 1000 });
  const h = fixture(), browser = await h.binding.launch(opts(), scope); clock += 1001;
  assert.throws(() => browser.newContext({}), /scope_rejected/); scope.revoke(); await browser.close(); await h.binding.dispose();
});
test('R3e3b dispose cancels in-flight scope and closes eventual native resource, no reuse', async () => {
  const h = fixture(), scope = await grant(10), pending = deferred(); h.loader.launch = () => pending.promise;
  const launch = h.binding.launch(opts(), scope); assert.equal((await h.binding.dispose()).ok, false);
  pending.resolve(h.native); await assert.rejects(launch); assert.equal(h.closed(), 1); assert.equal(h.binding.isBusy(), false);
  assert.equal(h.binding.status().reason, 'exiting');
});
test('R3e3b default task host stays unavailable without network/model consent', async () => {
  const binding = createWebRuntimeBinding(); let confirms = 0;
  const host = createWebTaskHost({ driver: binding, current: () => true, confirm: async () => { confirms++; return true; }, localCoordinator: async () => {} });
  assert.equal(host.status().reason, 'runtime_unavailable'); assert.equal(confirms, 0); assert.equal(host.isBusy(), false);
  assert.equal((await host.dispose()).ok, true);
});
test('R3e3b actual host authorization flows through private binding, result remains partial', async () => {
  const h = fixture(); let consent = 0, closed = false;
  const host = createWebTaskHost({ driver: h.binding, current: () => true, confirm: async () => { consent++; return true; },
    localCoordinator: async () => {}, managerFactory: args => ({
      diagnostics: () => ({ reason: args.driver.status().reason, activeSlots: args.driver.isBusy() ? 1 : 0, nativePending: 0 }),
      prepare: async scope => { const browser = await args.driver.launch(opts(), scope); return {
        navigate: async () => ({ ok: true, outcome: 'document_loaded' }), close: async () => { await browser.close(); closed = true; } }; },
      dispose: () => args.driver.dispose() }) });
  const result = await host.run({ requestId: 'c'.repeat(48), url: 'https://example.com/', expiresAtMs: Date.now() + 60000,
    request: { protocolVersion: 2, mode: 'operate', task: '查看公开页面', maxSteps: 10, maxDurationSeconds: 120 } });
  assert.equal(consent, 1); assert.equal(result.outcome, 'partial'); assert.equal(result.goalVerified, false);
  assert.equal(closed, true); assert.equal(host.isBusy(), false); await host.dispose();
});
test('R3e3b uncertain runtime occupancy participates in semantic manager shared slots', async () => {
  const manager = createSemanticNavigationBrowser({ driver: { launch() {}, status: () => ({ reason: 'cleanup_failed' }), isBusy: () => true } });
  assert.equal(manager.diagnostics().reason, 'cleanup_failed'); assert.equal(manager.diagnostics().activeSlots, 1);
  await manager.dispose();
});
