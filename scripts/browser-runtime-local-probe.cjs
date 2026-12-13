'use strict';
// Explicitly authorized maintenance probe ONLY. Never invoked by check:all/main.
const path = require('node:path');
const assert = require('node:assert/strict');
const http = require('node:http');
const { ARGS, createReviewedRuntimeDriver } = require('../desktop/computer-web-runtime-loader');
const ROOT = path.resolve(__dirname, '..');
const STAGE = path.join(ROOT, '.runtime-cache', 'browser-runtime-r3e2-d0e2da1e0ef34fd0b644c81367121e2c');
// Reviewed R3e2 local fixture baseline, NOT a distribution approval or task grant.
const DIGEST = 'dd404fb3871788988b4ddf9bd780d2610e20cd4728af3e241be74d65ff262259';
async function main(args) {
  assert.deepEqual(args, ['--authorized-local-fixture'], 'Explicit bounded launch permission required');
  let granted = true, browser = null, context = null, hits = 0, blocked = 0;
  const driver = createReviewedRuntimeDriver({ root: path.join(STAGE, 'artifact'),
    manifestPath: path.join(STAGE, 'manifest.candidate.json'), reviewedManifestSha256: DIGEST,
    authorized: () => granted });
  const server = http.createServer((_req, res) => { hits++; res.end('MUST NOT REACH SERVER'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/must-be-blocked`;
  const started = performance.now();
  try {
    browser = await driver.launch({ headless: false, chromiumSandbox: true, timeout: 15000, args: [...ARGS] });
    const launchedMs = performance.now() - started;
    context = await browser.newContext({ offline: true, javaScriptEnabled: false, serviceWorkers: 'block',
      acceptDownloads: false, permissions: [], ignoreHTTPSErrors: false, bypassCSP: false,
      viewport: { width: 1024, height: 720 } });
    await context.route('**/*', route => { blocked++; return route.abort('blockedbyclient'); });
    await context.routeWebSocket('**/*', socket => socket.close());
    const page = await context.newPage();
    await page.setContent('<!doctype html><title>WhaleBuddy local fixture</title><main><h1>Local fixture only</h1>' +
      '<p>Bounded semantic reading.</p></main><script>document.body.dataset.executed="yes"</script>',
    { timeout: 5000 });
    assert.equal(await page.locator('h1').textContent(), 'Local fixture only');
    assert.equal(await page.locator('body').getAttribute('data-executed'), null);
    // The same abort route must deny even a loopback URL; never query real sites.
    for (const offline of [true, false]) {
      await context.setOffline(offline);
      await assert.rejects(page.goto(url, { timeout: 3000, waitUntil: 'domcontentloaded' }));
    }
    assert.equal(hits, 0); assert.equal(blocked, 2);
    await context.close(); context = null;
    const closing = performance.now(); await browser.close(); browser = null;
    assert.equal(driver.diagnostics().occupied, false);
    const disposed = await driver.dispose(); assert.equal(disposed.ok, true);
    return { status: 'local_fixture_passed', realSdkLoaded: true, realBrowserLaunched: true,
      launchMs: Math.round(launchedMs), closeMs: Math.round(performance.now() - closing),
      totalMs: Math.round(performance.now() - started), loopbackServerHits: hits, abortedPageRequests: blocked,
      pageJavaScriptExecuted: false, sdkVersion: '1.63.0', browserVersion: '153.0.8010.12',
      sandboxRequested: true, cleanup: disposed, productionEnabled: false,
      boundary: 'Local Node/SDK fixture only; not OS-wide network isolation, Electron launch, Bing/model, memory benchmark or distribution approval.' };
  } finally {
    granted = false;
    if (context) await context.close();
    if (browser) await browser.close();
    await driver.dispose();
    await new Promise(resolve => server.close(resolve));
  }
}
if (require.main === module) main(process.argv.slice(2)).then(result => {
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}, error => { process.stderr.write(`Local runtime probe failed: ${error.code || error.name}\n`); process.exitCode = 1; });
module.exports = { main };
