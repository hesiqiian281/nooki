'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ARGS, EDGE_PATHS, inspectLocalEdge, launchOptions, safeSdkEnvironment, browserEnvironment, createReviewedRuntimeDriver } = require('./computer-web-runtime-loader');
const options = () => ({ headless: false, chromiumSandbox: true, timeout: 15000, args: [...ARGS] });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture(extra = {}) {
  const calls = [];
  const native = { close: async () => { calls.push('close'); }, newContext: async () => ({}), on: () => {} };
  const state = { root: 'C:/fixed/artifact', manifestPath: 'C:/fixed/review.json', reviewedManifestSha256: 'a'.repeat(64),
    authorized: () => true, environment: { SystemRoot: 'C:\\Windows', TEMP: 'C:\\isolated', HTTP_PROXY: 'private' },
    inspect: async () => { calls.push('inspect'); return { status: 'inventory_verified', manifestSha256: 'a'.repeat(64) }; },
    load: name => { calls.push(name); return { chromium: { launch: async value => { calls.push(value); return native; } } }; }, ...extra };
  return { driver: createReviewedRuntimeDriver(state), calls, native, state };
}

test('R3n Edge inspection reads only fixed installed executable locations, no SDK or profile', async () => {
  const paths = [], filesystem = { lstat: async p => { paths.push(p); return {
    isFile: () => true, isSymbolicLink: () => false, size: 10 }; }, realpath: async p => p };
  const result = await inspectLocalEdge({ filesystem });
  assert.equal(result.status, 'installed_edge_present'); assert.equal(result.executablePath, EDGE_PATHS[0]);
  assert.equal(result.available, false); assert.deepEqual(paths, [EDGE_PATHS[0]]);
});

test('R3n missing/symlink/redirected/empty Edge never becomes a runtime permission', async () => {
  for (const kind of ['missing', 'symlink', 'redirected', 'empty', 'directory']) {
    const paths = [], result = await inspectLocalEdge({ filesystem: {
      lstat: async p => { paths.push(p); if (kind === 'missing') throw Error('missing'); return {
        isFile: () => kind !== 'directory', isSymbolicLink: () => kind === 'symlink', size: kind === 'empty' ? 0 : 10 }; },
      realpath: async p => kind === 'redirected' ? 'C:\\private\\browser.exe' : p } });
    assert.equal(result.status, 'rejected'); assert.deepEqual(paths, EDGE_PATHS);
  }
});

test('R3n selected Edge uses reviewed SDK and independent headed launch, never user profile or fallback', async () => {
  const h = fixture({ browser: 'edge', inspectEdge: async () => ({ status: 'installed_edge_present', executablePath: EDGE_PATHS[0] }) });
  const browser = await h.driver.launch(options());
  assert.equal(h.calls[0], 'inspect'); const launch = h.calls.find(row => row?.executablePath);
  assert.equal(launch.executablePath, EDGE_PATHS[0]); assert.equal(launch.chromiumSandbox, true);
  assert(!('userDataDir' in launch)); assert(!('storageState' in launch)); assert(!('channel' in launch));
  assert(!launch.args.some(arg => /user-data-dir|profile-directory|remote-debugging/.test(arg)));
  assert(!('HTTP_PROXY' in launch.env)); await browser.close(); assert.equal((await h.driver.dispose()).ok, true);
});

test('R3n Edge selection still requires live task authorization before inspection', async () => {
  const h = fixture({ browser: 'edge', authorized: () => false,
    inspectEdge: async () => { throw Error('must_not_inspect'); } });
  await assert.rejects(h.driver.launch(options()), /unauthorized/); assert.deepEqual(h.calls, []);
});

test('R3n Edge unavailable or counterfeit path stops before SDK load, no Chromium fallback', async () => {
  for (const report of [{ status: 'rejected' }, { status: 'installed_edge_present', executablePath: 'C:\\private\\browser.exe' }]) {
    const h = fixture({ browser: 'edge', inspectEdge: async () => report });
    await assert.rejects(h.driver.launch(options()), /edge_unavailable/); assert.deepEqual(h.calls, ['inspect']);
    assert.equal(h.driver.diagnostics().launches, 0);
  }
});

test('R3n revoke during Edge inspection cannot import SDK or launch browser', async () => {
  let live = true;
  const h = fixture({ browser: 'edge', authorized: () => live, inspectEdge: async () => {
    live = false; return { status: 'installed_edge_present', executablePath: EDGE_PATHS[0] }; } });
  await assert.rejects(h.driver.launch(options()), /unauthorized/); assert.deepEqual(h.calls, ['inspect']);
});
test('R3e3 loader is inert until a live host grant, no inspection or SDK import', async () => {
  const { driver, calls } = fixture({ authorized: () => false });
  await assert.rejects(driver.launch(options()), /unauthorized/); assert.deepEqual(calls, []);
});
test('R3e3 only exact sandboxed headed launch accepts bounded timeout and fixed arguments', () => {
  assert(launchOptions(options()));
  for (const patch of [{ headless: true }, { chromiumSandbox: false }, { timeout: 0 }, { timeout: 15001 },
    { args: ['--no-sandbox'] }, { channel: 'chrome' }, { executablePath: 'other.exe' }, { env: {} }]) {
    assert(!launchOptions({ ...options(), ...patch }));
  }
});
test('background launch is an explicit host choice, not a caller headless override', async () => {
  const background = { ...options(), headless: true };
  assert(launchOptions(background, 'background'));
  assert(!launchOptions(options(), 'background'));
  assert(!launchOptions(background, 'invalid'));
  for (const patch of [{ chromiumSandbox: false }, { timeout: 15001 }, { args: ['--remote-debugging-port=9222'] },
    { executablePath: 'user.exe' }, { headless: 'true' }]) assert(!launchOptions({ ...background, ...patch }, 'background'));
  const h = fixture({ browserVisibility: 'background' });
  await assert.rejects(h.driver.launch(options()), /launch_options_rejected/);
  const browser = await h.driver.launch(background);
  const launched = h.calls.find(row => row?.executablePath);
  assert.equal(launched.headless, true); assert.equal(launched.chromiumSandbox, true);
  assert.equal(launched.env.HTTP_PROXY, undefined); await browser.close();
});
test('R3e3 SDK instrumentation, cache and Node injection environment are refused', () => {
  for (const name of ['PW_INSTRUMENT_MODULES', 'PWDEBUG', 'PWTEST_CLI_IS_UNDER_TEST', 'DEBUG', 'PLAYWRIGHT_BROWSERS_PATH', 'node_options', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE']) {
    assert(!safeSdkEnvironment({ [name]: 'x' }));
  }
  assert(safeSdkEnvironment({ HTTP_PROXY: 'keep-system-setting' }));
  assert.deepEqual(browserEnvironment({ TEMP: 'isolated', HTTP_PROXY: 'secret', TOKEN: 'secret' }), { TEMP: 'isolated' });
});
test('R3e3 inventory rejection never imports SDK', async () => {
  const { driver, calls } = fixture({ inspect: async () => ({ status: 'rejected', reason: 'runtime_hash_mismatch' }) });
  await assert.rejects(driver.launch(options()), /hash_mismatch/); assert.equal(calls.length, 0);
});
test('R3e3 grant revoked during inventory prevents importing SDK', async () => {
  let granted = true;
  const { driver, calls } = fixture({ authorized: () => granted,
    inspect: async () => { granted = false; return { status: 'inventory_verified', manifestSha256: 'a'.repeat(64) }; } });
  await assert.rejects(driver.launch(options()), /unauthorized/); assert.deepEqual(calls, []);
});
test('R3e3 launch uses fixed executable, no inherited proxy/secrets and fresh inventory each time', async () => {
  const { driver, calls } = fixture();
  for (let i = 0; i < 2; i++) { const browser = await driver.launch(options()); await browser.close(); }
  assert.equal(calls.filter(row => row === 'inspect').length, 2);
  assert.equal(calls.filter(row => typeof row === 'string' && row.endsWith('index.js')).length, 1);
  const config = calls.find(row => typeof row === 'object');
  assert(config.executablePath.endsWith('chrome.exe')); assert.equal(config.chromiumSandbox, true);
  assert.equal(config.env.HTTP_PROXY, undefined); assert.equal(config.handleSIGINT, false);
  assert.equal(driver.diagnostics().available, false);
});
test('R3e3 concurrent launch blocked during full inventory', async () => {
  const pending = deferred(); const { driver } = fixture({ inspect: () => pending.promise });
  const first = driver.launch(options()); await assert.rejects(driver.launch(options()), /busy/);
  pending.resolve({ status: 'inventory_verified', manifestSha256: 'a'.repeat(64) }); await (await first).close();
});
test('R3e3 cancellation during native launch closes late browser without returning it', async () => {
  const pending = deferred(); let grant = true, closed = 0;
  const { driver } = fixture({ authorized: () => { if (!grant) throw Error('grant reader failed'); return true; },
    load: () => ({ chromium: { launch: () => pending.promise } }) });
  const first = driver.launch(options()); await new Promise(r => setImmediate(r)); grant = false;
  pending.resolve({ close: async () => { closed++; } }); await assert.rejects(first, /unauthorized/);
  assert.equal(closed, 1); assert.equal(driver.diagnostics().occupied, false);
});
test('R3e3 close is idempotent and holds busy until actual close settles', async () => {
  const pending = deferred(); const { driver, native } = fixture(); native.close = () => pending.promise;
  const browser = await driver.launch(options()); const first = browser.close(); assert.equal(browser.close(), first);
  await assert.rejects(driver.launch(options()), /busy/); pending.resolve(); await first;
  assert.equal(driver.diagnostics().occupied, false);
});
test('R3e3 close error permanently disables driver, never silently releases slot', async () => {
  const { driver, native } = fixture(); native.close = async () => { throw Error('native failed'); };
  await assert.rejects((await driver.launch(options())).close(), /cleanup_failed/);
  assert.equal(driver.diagnostics().reason, 'cleanup_failed'); assert.equal(driver.diagnostics().occupied, true);
  await assert.rejects(driver.launch(options()), /unauthorized/);
});
test('R3e3 disposed in-flight launch is retired when native result arrives', async () => {
  const pending = deferred(); let closed = 0;
  const { driver } = fixture({ load: () => ({ chromium: { launch: () => pending.promise } }) });
  const first = driver.launch(options()); await new Promise(r => setImmediate(r));
  assert.equal((await driver.dispose()).ok, false);
  pending.resolve({ close: async () => { closed++; } }); await assert.rejects(first, /unauthorized/); assert.equal(closed, 1);
});
test('R3e3 private wrapper refuses remote connection surface and unauthorized contexts', async () => {
  let grant = true; const { driver } = fixture({ authorized: () => grant }); const browser = await driver.launch(options());
  assert.equal(browser.connectOverCDP, undefined); assert.equal(browser.launch, undefined);
  assert.throws(() => browser.on('page', () => {}), /event_rejected/);
  grant = false; assert.throws(() => browser.newContext({}), /unauthorized/); await browser.close();
});
test('R3e3 caller mutation during async inventory cannot extend the launch timeout', async () => {
  const pending = deferred(); const { driver, calls } = fixture({ inspect: () => pending.promise });
  const value = options(); const first = driver.launch(value); value.timeout = 0;
  pending.resolve({ status: 'inventory_verified', manifestSha256: 'a'.repeat(64) });
  const browser = await first; assert.equal(calls.find(row => typeof row === 'object').timeout, 15000); await browser.close();
});
test('R3e3 failed SDK import is terminal instead of retrying partially cached modules', async () => {
  const { driver } = fixture({ load: () => { throw Error('module failure'); } });
  await assert.rejects(driver.launch(options()), /sdk_load_failed/);
  await assert.rejects(driver.launch(options()), /unauthorized/);
});
test('R3e3 uncertain native launch failure retains busy and refuses automatic retry', async () => {
  const { driver } = fixture({ load: () => ({ chromium: { launch: async () => { throw Error('native timeout'); } } }) });
  await assert.rejects(driver.launch(options()), /native timeout/);
  assert.equal(driver.diagnostics().occupied, true); assert.equal((await driver.dispose()).ok, false);
  await assert.rejects(driver.launch(options()), /unauthorized/);
});
