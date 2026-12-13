'use strict';
// Owned synthetic fixture only. Uses the actual new authority/relay/runtime,
// but replaces public DNS/HTTP with fixed local data. NO real website/model.
const assert = require('node:assert/strict');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { ARGS } = require('../desktop/computer-web-runtime-loader');
const { createWebRequestAuthorizer } = require('../desktop/computer-web-request-scope');
const { createWebSiteAuthorizer, takeWebSiteHttpTicket } = require('../desktop/computer-web-site-scope');
const { createWebSiteTransport, attachWebSiteRelay, siteContextOptions } = require('../desktop/computer-web-site-relay');
async function scenario(mode) {
  const root = 'https://example.com/', requests = [], consent = [];
  const driver = createWebRuntimeBinding({ baseline: { ...fixedPersonalBaseline('edge') }, mode: 'personal-test',
    browserVisibility: 'background', current: () => true });
  const network = await createWebRequestAuthorizer({ confirm: async () => true, current: () => true, browserVisibility: 'background' })
    .authorize({ requestId: 'f'.repeat(48), task: 'Owned synthetic site relay: ' + mode, url: root, search: null,
      maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: Date.now() + 60000 });
  const resources = [{ url: root, type: 'document' }, { url: root + 'app.js', type: 'script' },
    { url: root + 'app.css', type: 'stylesheet' }, { url: root + 'data', type: 'fetch' }];
  const scope = await createWebSiteAuthorizer({ current: () => true, confirm: async p => { consent.push(p); return true; } })
    .authorize({ networkScope: network, resources }); assert(scope);
  const upstream = new Map([
    [root, ['text/html', '<!doctype html><title>Loading</title><link rel="stylesheet" href="/app.css"><label>Title<input id="title"></label><script src="/app.js"></script>']],
    [root + 'app.css', ['text/css', 'body { color: rgb(12, 34, 56); }']],
    [root + 'data', ['application/json', '{"title":"Synthetic relay ready"}']],
    [root + 'app.js', ['application/javascript', `
      fetch('/data').then(r=>r.json()).then(data=>{document.title=data.title;document.body.dataset.ready='yes'});
      document.querySelector('#title').addEventListener('input',event=>{
        const mode=${JSON.stringify(mode)};
        if(mode==='get')fetch('/data?title='+encodeURIComponent(event.target.value)).catch(()=>{});
        if(mode==='post')fetch('/save',{method:'POST',body:JSON.stringify({title:event.target.value})}).catch(()=>{});
      });`]],
  ]);
  const transport = createWebSiteTransport({ scope, resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: async () => [{ address: '1.1.1.1', family: 4 }], openResponse: async args => {
      assert.equal(takeWebSiteHttpTicket(args.ticket, args.url), args.url);
      requests.push(args.url); const [mime, body] = upstream.get(args.url) || [];
      assert(mime, 'unknown request must never reach upstream');
      return { statusCode: 200, responseHeaders: { 'content-type': [mime], 'content-length': [String(Buffer.byteLength(body))] },
        body: (async function* () { yield Buffer.from(body); })(), complete: () => true, close() {} };
    } });
  let browser, context, relay, originalError;
  try {
    browser = await driver.launch({ headless: true, chromiumSandbox: true, timeout: 15000, args: [...ARGS] }, scope);
    context = await browser.newContext(siteContextOptions());
    relay = await attachWebSiteRelay({ context, scope, transport });
    const page = await context.newPage(); assert(relay.bindPage(page));
    await page.goto(root, { waitUntil: 'domcontentloaded', timeout: 8000 });
    await page.waitForFunction(() => document.body.dataset.ready === 'yes', null, { timeout: 8000 });
    assert.equal(await page.title(), 'Synthetic relay ready');
    assert.equal(await page.locator('body').evaluate(node => getComputedStyle(node).color), 'rgb(12, 34, 56)');
    assert.equal(consent.length, 1); assert.equal(requests.length, 4);
    if (mode !== 'render') {
      // Test harness action on OUR synthetic input. No production fill tool,
      // personal window, OS mouse/keyboard or site write is involved.
      try { await page.locator('#title').fill('Owned synthetic input', { timeout: 3000 }); }
      catch (error) { if (scope.live()) throw error; } // route cancellation can close during fill
      const deadline = Date.now() + 5000;
      while (scope.live() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(scope.live(), false); assert.equal(relay.diagnostics().failure, 'site_outbound_denied');
      assert.equal(requests.length, 4, 'input-driven GET/POST must not leave the relay');
    } else assert.equal(relay.diagnostics().failure, null);
    return { scenario: mode, status: 'passed', syntheticUpstreamRequests: requests.length,
      blockedBeforeSend: mode !== 'render', realSiteRequests: 0, realModelCalls: 0, desktopInputs: 0 };
  } catch (error) { originalError = error; throw error; }
  finally {
    try {
      browser?.beginCleanup?.();
      try { if (context) await context.close(); } catch (error) { if (scope.live()) throw error; }
      transport.close(); if (browser) await browser.close();
      assert.equal(transport.diagnostics().nativePending, 0);
    } finally {
      const result = await driver.dispose();
      if (!result.ok && !originalError) throw Error('site_probe_cleanup_failed');
    }
  }
}
async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  const scenarios = [];
  for (const mode of ['render', 'get', 'post']) {
    const result = await scenario(mode); scenarios.push(result); process.stdout.write(JSON.stringify(result) + '\n');
  }
  return { status: 'passed', scenarios: scenarios.length, engine: 'installed Edge headless',
    browserOffline: true, scriptRelayExecutor: true, realSiteRequests: 0, productionEntryEnabled: false,
    boundary: 'Actual new authority/relay on owned synthetic pages; not real-site, real-model, installed-app or OS network-isolation acceptance.' };
}
if (require.main === module) main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
  error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
module.exports = { main };
