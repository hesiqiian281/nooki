'use strict';
// Real reviewed SDK + installed Edge, synthetic HTML/transport ONLY. No real
// DNS, site, model, user profile, window capture or native desktop input.
const assert = require('node:assert/strict');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { createWebRequestAuthorizer } = require('../desktop/computer-web-request-scope');
const { createSemanticNavigationBrowser } = require('../desktop/computer-web-navigation');
const { waitForOwnedBrowserExit } = require('./browser-cleanup-fixture.cjs');
async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  const baseline = { ...fixedPersonalBaseline('edge') };
  // Edge is permitted by the binding only in personal-test; this is still a
  // source-only probe with synthetic requests and explicit local fixture flag.
  const driver = createWebRuntimeBinding({ baseline, mode: 'personal-test', browserVisibility: 'background', current: () => true });
  let requests = 0;
  const manager = createSemanticNavigationBrowser({ driver, current: () => true,
    transportDependencies: { resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
      resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
      openResponse: async () => {
        requests++;
        const body = Buffer.from('<!doctype html><title>Offline browser fixture</title><main><h1>Local fixture</h1><p>Only synthetic public text.</p><a href="https://example.com/help">Help</a></main><script>document.body.dataset.executed="yes"</script>');
        return { statusCode: 200, responseHeaders: { 'content-type': ['text/html'], 'content-length': [String(body.length)] },
          body: { async *[Symbol.asyncIterator]() { yield body; } }, complete: () => true, close() {} };
      } } });
  const runs = []; let originalError;
  try {
    for (let i = 1; i <= 2; i++) {
      const start = performance.now();
      const scope = await createWebRequestAuthorizer({ browserVisibility: 'background', current: () => true,
        confirm: async p => { assert.equal(p.visibleBrowser, false); assert.equal(p.input, false); return true; } }).authorize({
        requestId: String(i).padStart(48, '0'), task: 'Offline fixture', url: 'https://example.com/', search: null,
        maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: Date.now() + 60000 });
      const session = await manager.prepare(scope); assert(session, 'reviewed runtime must prepare');
      try {
        const loaded = await session.navigate({ mode: 'navigate', url: 'https://example.com/' });
        assert.equal(loaded.ok, true); assert.equal(loaded.goalVerified, false);
        const observed = await session.observe(); assert.equal(observed.ok, true);
        assert(observed.elements.some(row => row.name === 'Help'));
        assert.equal(session.page, undefined); assert.equal(session.evaluate, undefined);
      } catch (error) { originalError = error; throw error; }
      finally { const closed = await session.close();
        if (closed.pending && !originalError) await waitForOwnedBrowserExit(manager);
        else if (!closed.ok && !originalError) throw Error('session_cleanup_failed: ' + JSON.stringify(manager.diagnostics())); }
      assert.equal(driver.isBusy(), false); assert.equal(manager.diagnostics().reason, 'ready');
      runs.push({ cycle: i, durationMs: Math.round(performance.now() - start), cleanupSettled: true });
    }
    assert.equal(requests, 2);
    return { status: 'passed', engine: 'installed Edge headless', syntheticDocumentRequests: requests, runs,
      realModelCalls: 0, realSiteRequests: 0, desktopInputs: 0, distributionApproved: false,
      boundary: 'Offline DOM/lifecycle fixture, not an OS-wide network-isolation or Bing/model acceptance test.' };
  } catch (error) { originalError = error; throw error; }
  finally { const closed = await manager.dispose(); if (!closed.ok && !originalError) throw Error('manager_cleanup_failed'); }
}
if (require.main === module) main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
  error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
module.exports = { main };
