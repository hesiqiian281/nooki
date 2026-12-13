'use strict';
// Standalone Electron maintenance fixture; never imports main or starts backend.
const { app } = require('electron');
const path = require('node:path'), fs = require('node:fs'), assert = require('node:assert/strict');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { createWebRequestAuthorizer } = require('../desktop/computer-web-request-scope');
const { createSemanticNavigationBrowser } = require('../desktop/computer-web-navigation');
const { ARGS } = require('../desktop/computer-web-runtime-loader');
const repo = path.resolve(__dirname, '..');
const output = path.resolve(process.env.WHALE_RUNTIME_PROBE_DIR || '');
assert(/^\.runtime-cache[\\/]r3e3b-electron-[a-f0-9]{32}$/.test(path.relative(repo, output)), 'Explicit new project probe directory required');
assert(process.argv.includes('--authorized-local-fixture'), 'Explicit local fixture launch permission required');
fs.mkdirSync(path.join(output, 'profile')); app.setPath('userData', path.join(output, 'profile'));
// Probe-only compatibility setting; no system/app preference changes, no --no-sandbox.
app.disableHardwareAcceleration();
const stage = path.join(repo, '.runtime-cache', 'browser-runtime-r3e2-d0e2da1e0ef34fd0b644c81367121e2c');
const baseline = { root: path.join(stage, 'artifact'), manifestPath: path.join(stage, 'manifest.candidate.json'),
  reviewedManifestSha256: 'dd404fb3871788988b4ddf9bd780d2610e20cd4728af3e241be74d65ff262259', usage: 'local-fixture', distributionApproved: false };
const options = () => ({ headless: false, chromiumSandbox: true, timeout: 15000, args: [...ARGS] });
const noNetwork = () => { throw Error('unexpected_network_in_local_fixture'); };
const transportDependencies = { resolveProxy: noNetwork, resolveHost: noNetwork, openResponse: noNetwork };
const grant = n => createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({
  requestId: String(n).padStart(48, '0'), task: '本地夹具，不访问站点', url: 'https://example.com/', search: null,
  maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000 });
app.whenReady().then(async () => {
  const started = performance.now(); let binding, manager, scope, browser, context;
  try {
    // Case 1: actual Electron SDK import + branded grant + inert in-memory page read.
    binding = createWebRuntimeBinding({ baseline, mode: 'local-fixture', current: () => true });
    scope = await grant(1); browser = await binding.launch(options(), scope);
    context = await browser.newContext({ offline: true, javaScriptEnabled: false, serviceWorkers: 'block',
      acceptDownloads: false, permissions: [], ignoreHTTPSErrors: false });
    await context.route('**/*', route => route.abort('blockedbyclient'));
    await context.routeWebSocket('**/*', socket => socket.close());
    const page = await context.newPage();
    await page.setContent('<main><h1>Electron local fixture only</h1></main><script>document.body.dataset.ran="yes"</script>', { timeout: 5000 });
    assert.equal(await page.locator('h1').textContent(), 'Electron local fixture only');
    assert.equal(await page.locator('body').getAttribute('data-ran'), null);
    await context.close(); context = null; await browser.close(); browser = null; scope.revoke();
    assert.equal(binding.isBusy(), false); assert.equal((await binding.dispose()).ok, true);
    // Case 2: actual semantic manager prepares about:blank, then task is cancelled.
    binding = createWebRuntimeBinding({ baseline, mode: 'local-fixture', current: () => true });
    manager = createSemanticNavigationBrowser({ driver: binding, current: () => true, transportDependencies });
    scope = await grant(2); const session = await manager.prepare(scope); assert(session, 'Semantic manager preparation failed');
    assert.equal(session.live(), true); scope.revoke(); assert.equal(session.live(), false);
    const cancelled = await session.close(); assert.equal(cancelled.ok, true);
    assert.equal(binding.isBusy(), false); assert.equal(manager.diagnostics().activeSlots, 0);
    assert.equal((await manager.dispose()).ok, true); manager = null;
    // Case 3: actual manager exit disposes live browser and its grant.
    binding = createWebRuntimeBinding({ baseline, mode: 'local-fixture', current: () => true });
    manager = createSemanticNavigationBrowser({ driver: binding, current: () => true, transportDependencies });
    scope = await grant(3); assert(await manager.prepare(scope));
    assert.equal((await manager.dispose()).ok, true); assert.equal(scope.live(), false);
    assert.equal(binding.isBusy(), false); manager = null;
    const report = { status: 'electron_local_fixture_passed', electron: process.versions.electron, node: process.versions.node,
      realSdkLoaded: true, realBrowserLaunched: true, localRead: true, pageScriptExecuted: false,
      managerCancellation: true, managerExit: true, remainingActiveSlots: 0, totalMs: Math.round(performance.now() - started),
      productionEnabled: false, goalVerified: false,
      boundary: 'Standalone Electron host plus real semantic manager on about:blank; no product main/UI/native dialog, remote site/model, input, OS isolation or installed acceptance.' };
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } catch (error) {
    process.stderr.write(`Electron runtime probe failed: ${error.code || error.name}\n`); process.exitCode = 1;
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ status: 'failed', code: error.code || error.name, message: error.message }), { flag: 'wx' });
  } finally {
    scope?.revoke();
    try { if (context) await context.close(); if (browser) await browser.close();
      if (manager) await manager.dispose(); else if (binding) await binding.dispose(); }
    catch { process.exitCode = 1; }
    app.exit(process.exitCode || 0);
  }
});
