'use strict';
// G3 A/B integration: actual main source configuration, V3 entry, original
// Python bridge/Agent, installed isolated Edge and actual renderer functions.
// Model/dialog/window/IPC DOM are substitutes; A's network is synthetic HTML.
// B uses the exact launcher server/page/store and main's real loopback TLS.
const assert = require('node:assert/strict');
const { main: agent } = require('./browser-site-agent-offline-smoke.cjs');
const { mainHostFixture } = require('./browser-main-owned-fixture.cjs');
const { startOwnedFixture } = require('./synthetic-business-fixture-server.cjs');
const { createComputerTaskEntry } = require('../desktop/computer-task-entry');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { takeWebHttpTicket } = require('../desktop/computer-web-request-scope');
const query = 'Playwright official documentation', searchURL = 'https://www.bing.com/search?' + new URLSearchParams({ q: query });
const SEARCH_HTML = '<!doctype html><title>Owned search fixture</title><form id="sb_form" method="get" action="https://www.bing.com/search">'
  + '<input id="sb_form_q" name="q" value="' + query + '"></form><ol id="b_results"><li class="b_algo">'
  + '<h2><a href="https://playwright.dev/">Playwright</a></h2><div class="b_caption"><p>Owned synthetic documentation summary.</p></div></li></ol>';
const tick = () => new Promise(resolve => setImmediate(resolve));
async function settle(host, driver) {
  const deadline = Date.now() + 15000;
  while (host.isBusy() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(host.isBusy(), false, 'same owned browser/task must actually settle');
  assert.equal(driver.isBusy(), false);
}
async function run(mode, backend, fixture, sampleHoldMs = 0) {
  const search = mode.startsWith('search'), requests = [], progress = [], serviceRequests = [];
  fixture.server.on('request', req => {
    assert.equal(req.headers.host, 'example.com'); assert.equal(req.headers.cookie, undefined); assert.equal(req.headers.authorization, undefined);
    serviceRequests.push({ method: req.method, path: req.url });
  });
  const originalRuntime = createWebRuntimeBinding({ baseline: { ...fixedPersonalBaseline('edge') }, mode: 'personal-test',
    browserVisibility: 'background', current: () => true });
  // Opt-in measurement only: keep this owned blank browser alive long enough to sample.
  // The original task deadline still applies; this is not product/task latency evidence.
  const runtime = sampleHoldMs ? { ...originalRuntime, launch: async (...args) => {
    const browser = await originalRuntime.launch(...args);
    await new Promise(resolve => setTimeout(resolve, sampleHoldMs)); return browser;
  } } : originalRuntime;
  let slowExitWaited = false, closeCalls = 0;
  const driver = mode === 'search-slow-exit' ? { ...runtime, launch: async (...args) => {
    const browser = await runtime.launch(...args);
    return { ...browser, close: async () => {
      closeCalls++; const closed = await browser.close();
      // Explicit fixture delay of this SAME close promise after native Edge
      // exits, not a real-world performance measurement or a second browser.
      await new Promise(resolve => setTimeout(resolve, 2300));
      assert.equal(h.host.isBusy(), true); assert.equal(h.host.publicState().phase, 'stopping');
      assert.equal(h.host.publicState().answer, undefined); slowExitWaited = true;
      await new Promise(resolve => setTimeout(resolve, 800)); return closed;
    } };
  } } : runtime;
  let entry;
  const h = mainHostFixture({ driver, backend, manifest: search ? null : fixture.manifest,
    ...(search ? { readTransport: { resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
      resolveHost: async () => [{ address: '1.1.1.1', family: 4 }], openResponse: async args => {
        assert.equal(takeWebHttpTicket(args.ticket, args.url), args.url); assert.equal(args.url, searchURL);
        requests.push(args.url); const body = Buffer.from(SEARCH_HTML);
        return { statusCode: 200, responseHeaders: { 'content-type': ['text/html'], 'content-length': [String(body.length)] },
          body: (async function* () { yield body; })(), complete: () => true, close() {} };
      } } } : {}),
    show: async (options, getHost) => {
      assert(!options.signal.aborted);
      const p = getHost().progress(); assert(p); progress.push({ ...p });
      if (mode === 'search-expire') {
        // Real one-second task deadline, not a rewritten clock or renewed grant.
        await new Promise(resolve => setTimeout(resolve, 1150));
        assert.equal(options.signal.aborted, true); assert.equal(getHost().isBusy(), true);
        return { response: 0 }; // late Allow is not new authority
      }
      if (options.title === '核对本次精确提交') {
        assert(options.detail.includes('Item (item)') && options.detail.includes('Whale') && options.detail.includes('Hello'));
        if (mode === 'submit-stop') {
          // Stop the SAME task while its native dialog is still pending. A late
          // Allow must not resurrect it, and the pending dialog keeps occupancy.
          entry.cancel(); await tick(); assert.equal(getHost().isBusy(), true);
          assert.equal(fixture.store.count(), 0);
        }
        return { response: mode === 'submit-decline' ? 1 : 0 };
      }
      if (options.title === '本次浏览器任务回传范围') {
        if (!search) assert(options.detail.includes('另外回传有限事务准备状态'), 'site input must disclose the actual preparation packet');
        if (mode === 'search-stop') { entry.cancel(); await tick(); assert.equal(getHost().isBusy(), true); }
        return { response: mode === 'search-decline' ? 1 : 0 };
      }
      return { response: 0 };
    } });
  const forbidden = () => { throw Error('owned browser task must not inspect/control user applications'); };
  entry = createComputerTaskEntry({ current: () => true, unavailable: () => false, busy: () => false,
    routingEnabled: () => true, enabled: () => true, semanticBrowser: h.host, publish() {},
    readPolicy: forbidden, listWindows: forbidden, listInstalledApps: forbidden, modelStatus: forbidden });
  await tick();
  try {
    const request = { requestId: 'a'.repeat(48), request: { protocolVersion: 3, mode: 'operate',
      task: search ? '帮我用Bing搜索 ' + query : '在独立受控浏览器提交动态页面 https://example.com/ 将Item填写为Whale，将Notes填写为Hello',
      maxSteps: mode === 'submit-budget' ? 7 : 10, maxDurationSeconds: mode === 'search-expire' ? 1 : 60 } };
    const result = await entry.prepareTask(request);
    await settle(h.host, driver);
    assert.equal(entry.isBusy(), false); assert.equal(h.nativeDepth(), 0); assert.equal(result.goalVerified, false);
    assert.notEqual(result.code, 'browser_cleanup_pending'); assert.notEqual(result.code, 'browser_cleanup_uncertain');
    assert.equal(new Set(progress.map(p => p.expiresAtMs)).size, 1, 'no stage may renew the original deadline');
    assert(progress.every(p => p.maxSteps === request.request.maxSteps));
    assert.equal(h.dialogs.length, mode === 'search-expire' ? 1 : search ? 2 : ['submit-budget'].includes(mode) ? 2 : 3,
      JSON.stringify({ mode, result, logs: h.logs.slice(-6), titles: h.dialogs.map(row => row.title) }));
    if (search) {
      assert.equal(h.deps.combineReadConsent, true); assert.equal(h.deps.syntheticContract, undefined);
      assert.equal(h.focused(), 0); assert.equal(fixture.store.count(), 0);
      if (['search', 'search-slow-exit'].includes(mode)) {
        assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(requests.length, 1);
        const view = h.views.at(-1); assert.equal(view.answer.results[0].url, 'https://playwright.dev/');
        assert.equal(view.answer.externalNavigation, false); assert.equal(view.phase, 'partial');
        assert.match(h.renderer.element('computer-source-answer-source').textContent, /源站未打开/);
        assert.match(h.renderer.element('computer-source-answer-excerpts').children[0].textContent, /Owned synthetic/);
        if (mode === 'search-slow-exit') { assert.equal(slowExitWaited, true); assert.equal(closeCalls, 1);
          assert(h.views.some(value => value?.phase === 'stopping')); }
      } else { assert.equal(result.ok, false); assert.equal(requests.length, 0); assert.equal(h.renderer.element('computer-source-answer').hidden, true); }
    } else {
      assert(h.deps.syntheticContract); assert.equal(h.deps.transportDependencies.openResponse, undefined);
      assert.equal(h.deps.transactionTransportDependencies.openResponse, undefined);
      assert.deepEqual(serviceRequests, [{ method: 'GET', path: '/' }, ...(mode === 'submit' ? [{ method: 'POST', path: '/synthetic/order' }] : [])]);
      assert.equal(h.tlsConnections(), mode === 'submit' ? 2 : 1);
      if (mode === 'submit') {
        assert.equal(result.code, 'site_transaction_business_verified', JSON.stringify(result)); assert.equal(fixture.store.count(), 1);
        const view = h.views.at(-1), record = fixture.store.get(view.transaction.recordId);
        assert.deepEqual(record.fields, { item: 'Whale', note: 'Hello' }); assert.equal(record.serverRevision, view.transaction.serverRevision);
        const text = h.renderer.element('computer-site-transaction').textContent;
        assert(text.includes('本次业务已核验') && text.includes(record.recordId) && text.includes(record.serverRevision));
      } else {
        assert.equal(fixture.store.count(), 0); assert.equal(result.ok, false);
        if (mode === 'submit-budget') assert.equal(result.code, 'site_transaction_budget_exceeded');
        if (mode === 'submit-decline') assert.equal(result.code, 'site_transaction_not_sent');
        assert(!h.views.some(view => view?.transaction?.status === 'business-verified'));
      }
      assert.equal(h.focused(), mode === 'submit-budget' ? 0 : 1);
    }
    // A renderer cannot replay the same task after normal completion/cancellation.
    assert.equal((await entry.prepareTask(request)).code, 'expired_preparation');
    h.renderer.ui.clear(); assert.equal(h.renderer.element('computer-site-transaction').textContent, '');
    assert.equal(h.renderer.element('computer-source-answer').hidden, true);
    return { status: 'passed', scenario: mode, code: result.code, confirmations: h.dialogs.length,
      records: fixture.store.count(), originalBudgetPreserved: true, browserExitSettled: true,
      actualMainConfiguration: true, actualRendererFunctions: true, nativeWindowDialogAndRendererDOM: 'substitutes',
      ...(mode === 'search-slow-exit' ? { artificialClosePromiseDelayMs: 3100, slowExitWaited, closeCalls } : {}) };
  } finally {
    await h.host.dispose(); assert.equal((await driver.dispose()).ok, true); h.renderer.ui.dispose();
  }
}
async function main(args, { sampleHoldMs = 0 } = {}) {
  assert([0, 2200].includes(sampleHoldMs), 'fixed fixture-only sample hold');
  const modes = ['search', 'search-slow-exit', 'search-decline', 'search-stop', 'search-expire', 'submit', 'submit-decline', 'submit-budget', 'submit-stop'];
  assert(args.length === 1 && args[0] === '--authorized-offline-fixture'
    || args.length === 3 && args[0] === '--authorized-offline-fixture' && args[1] === '--scenario' && modes.includes(args[2]));
  const runs = [];
  for (const mode of args.length === 3 ? [args[2]] : modes) {
    const fixture = await startOwnedFixture({ authorizedOffline: true });
    try {
      const search = mode.startsWith('search');
      const result = await agent(['--authorized-offline-fixture', '--scenario', 'submit-approved'], {
        fixturePage: 'launcher', searchFixture: search, expectedModelCalls: search ? ['search', 'search-slow-exit'].includes(mode) ? 2 : 0 : 8,
        scenarioRunner: async (_unusedCoordinator, backend) => run(mode, backend, fixture, sampleHoldMs),
      });
      runs.push(result); process.stdout.write(JSON.stringify(result) + '\n');
    } finally { fixture.stop(); }
  }
  return { status: 'passed', scenarios: runs.length, sampleHoldMs, businessRecords: runs.reduce((n, row) => n + row.records, 0),
    realModelCalls: 0, realSiteRequests: 0, desktopInputs: 0, installedAcceptance: false,
    boundary: 'A synthetic Bing HTML; B exact launcher service and actual main TLS; native Electron window/dialog and renderer DOM substituted.' };
}
if (require.main === module) {
  const keepAlive = setInterval(() => {}, 1000);
  main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
    error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; }).finally(() => clearInterval(keepAlive));
}
module.exports = { main };
