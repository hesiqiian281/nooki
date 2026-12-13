'use strict';
// Architecture probe ONLY: a trusted synthetic page runs its own fixed JS in
// an offline temporary context. Every document/script/fetch is locally fulfilled
// or aborted; no production mode, web tool, real model or network is enabled.
const assert = require('node:assert/strict');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { ARGS } = require('../desktop/computer-web-runtime-loader');
const { createWebRequestAuthorizer } = require('../desktop/computer-web-request-scope');
async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  const driver = createWebRuntimeBinding({ baseline: { ...fixedPersonalBaseline('edge') }, mode: 'personal-test',
    browserVisibility: 'background', current: () => true });
  const scope = await createWebRequestAuthorizer({ browserVisibility: 'background', current: () => true, confirm: async () => true }).authorize({
    requestId: 'e'.repeat(48), task: 'Trusted synthetic offline script/relay architecture probe', url: 'https://example.com/', search: null,
    maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: Date.now() + 60000 });
  let browser, context, originalError;
  const counts = { document: 0, script: 0, read: 0, blockedWrites: 0, blockedExternal: 0, blockedOther: 0 };
  try {
    // This bypasses NO production scope: it is a separate, explicit local test
    // harness; the production semantic manager keeps JavaScript disabled.
    browser = await driver.launch({ headless: true, chromiumSandbox: true, timeout: 15000, args: [...ARGS] }, scope);
    context = await browser.newContext({ offline: true, javaScriptEnabled: true, serviceWorkers: 'block',
      acceptDownloads: false, permissions: [], ignoreHTTPSErrors: false, bypassCSP: false, viewport: { width: 1024, height: 720 } });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== 'https://example.com') { counts.blockedExternal++; await route.abort('blockedbyclient'); return; }
      if (request.method() !== 'GET') {
        counts.blockedWrites++; assert.equal(url.pathname, '/save'); assert.equal(request.method(), 'POST');
        assert.deepEqual(JSON.parse(request.postData()), { title: 'Synthetic draft' });
        await route.abort('blockedbyclient'); return;
      }
      if (url.pathname === '/') {
        counts.document++; await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><title>Loading</title><label>Title<input id="title"></label><script src="/app.js"></script>' }); return;
      }
      if (url.pathname === '/app.js') {
        counts.script++; await route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: `
          fetch('/read').then(r=>r.json()).then(data=>{document.title=data.title;document.body.dataset.ready='yes'});
          fetch('https://not-approved.example.org/ping').catch(()=>{document.body.dataset.externalBlocked='yes'});
          document.querySelector('#title').addEventListener('input',event=>{
            fetch('/save',{method:'POST',body:JSON.stringify({title:event.target.value})})
              .then(()=>{document.body.dataset.unexpectedWrite='yes'})
              .catch(()=>{document.body.dataset.writeBlocked='yes'});
          });` }); return;
      }
      if (url.pathname === '/read') {
        counts.read++; await route.fulfill({ status: 200, contentType: 'application/json', body: '{"title":"Synthetic app ready"}' }); return;
      }
      counts.blockedOther++; await route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    await page.goto('https://example.com/', { waitUntil: 'domcontentloaded', timeout: 8000 });
    await page.waitForFunction(() => document.body.dataset.ready === 'yes' && document.body.dataset.externalBlocked === 'yes', null, { timeout: 8000 });
    assert.equal(await page.title(), 'Synthetic app ready');
    await page.locator('#title').fill('Synthetic draft', { timeout: 3000 });
    await page.waitForFunction(() => document.body.dataset.writeBlocked === 'yes', null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.body.dataset.unexpectedWrite === 'yes'), false);
    assert.deepEqual(counts, { document: 1, script: 1, read: 1, blockedWrites: 1, blockedExternal: 1, blockedOther: 0 });
    return { status: 'passed', engine: 'installed Edge headless', offlineJavaScriptRendered: true,
      ...counts, realSiteRequests: 0, realModelCalls: 0, desktopInputs: 0,
      productionEnabled: false, boundary: 'Synthetic architectural proof only; not a live networking grant, OS network-isolation proof, or website acceptance.' };
  } catch (error) { originalError = error; throw error; }
  finally {
    try { if (context) await context.close(); browser?.beginCleanup?.(); scope?.revoke(); if (browser) await browser.close(); }
    finally { const closed = await driver.dispose(); if (!closed.ok && !originalError) throw Error('relay_probe_cleanup_failed'); }
  }
}
if (require.main === module) main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
  error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
module.exports = { main };
