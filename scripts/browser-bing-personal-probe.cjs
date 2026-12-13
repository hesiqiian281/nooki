'use strict';
// Explicit maintenance probe. Never import product main, backend or model code.
const { app, session: electronSession } = require('electron');
const path = require('node:path'), fs = require('node:fs'), crypto = require('node:crypto');
const dns = require('node:dns').promises, assert = require('node:assert/strict');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { createWebRequestAuthorizer } = require('../desktop/computer-web-request-scope');
const { createSemanticNavigationBrowser } = require('../desktop/computer-web-navigation');
const { createSemanticBrowserHttpClient, createBingDnsHttpClient } = require('../desktop/computer-browser-http');
const { publicAnswers, proxyRoute, proxyEnvironmentMatches } = require('../desktop/computer-browser-network');
const { bingSearchIntent, takeBingResultsEvidence } = require('../desktop/computer-web-bing-search');
const { MAX_DNS_BYTES } = require('../desktop/computer-web-bing-answer-policy');
const { parseBingDohWire: parseBingDnsAnswer } = require('../desktop/computer-web-bing-doh-wire');
const { readBingLease } = require('../desktop/computer-web-bing-lease');
const QUERY = 'Playwright official documentation';
const INTENT = bingSearchIntent('搜索 ' + QUERY);
const repo = path.resolve(__dirname, '..'), output = path.resolve(process.env.WHALE_BING_PROBE_DIR || '');
const leaseMode = process.argv.slice(2).join(',') === '--authorized-alidns-bing-direct-lease';
const alidns = leaseMode || process.argv.slice(2).join(',') === '--authorized-alidns-bing';
assert(new RegExp('^\\.runtime-cache/r3' + (alidns ? 'r' : 'f') + '-bing-[a-f0-9]{32}$').test(path.relative(repo, output).replace(/\\/g, '/')), 'New project probe directory required');
assert.deepEqual(process.argv.slice(2), [leaseMode ? '--authorized-alidns-bing-direct-lease' : alidns ? '--authorized-alidns-bing' : '--authorized-public-bing'], 'Explicit fixed public-query permission required');
fs.mkdirSync(path.join(output, 'profile')); app.setPath('userData', path.join(output, 'profile'));
app.disableHardwareAcceleration(); // Probe only; sandbox remains enabled.
app.whenReady().then(async () => {
  const started = performance.now(), stages = [], http = createSemanticBrowserHttpClient(), dnsHttp = createBingDnsHttpClient();
  let scope, binding, manager, task, exitCode = 1, cleanup;
  let selectedPin = null, firstDnsRows = null;
  const report = { status: 'failed', query: QUERY, electron: process.versions.electron, node: process.versions.node,
    stages, modelCalled: false, userInput: false, externalNavigation: false, goalVerified: false,
    productionEnabled: false, browserBundled: false, nativeConfirmationTested: false };
  report.dnsProvider = alidns ? 'alidns-bing-a' : 'system';
  report.directLeasePolicy = leaseMode;
  const transportDependencies = {
    bingDnsEnabled: alidns,
    bingDirectLeaseEnabled: leaseMode,
    bingDnsDependencies: { openResponse: async options => {
      try {
        const response = await dnsHttp.open(options);
        stages.push({ stage: 'alidns-response', statusCode: response.statusCode,
          contentType: response.responseHeaders['content-type']?.[0] === 'application/dns-message' ? 'application/dns-message' : 'other' });
        // Probe-only aggregate diagnostics; never persist DNS addresses or raw bytes.
        return Object.freeze({ ...response, body: { async *[Symbol.asyncIterator]() {
          const copies = []; let total = 0;
          try {
            for await (const chunk of response.body) {
              if (Buffer.isBuffer(chunk) && total + chunk.length <= MAX_DNS_BYTES) { copies.push(Buffer.from(chunk)); total += chunk.length; }
              yield chunk;
            }
            const payload = Buffer.concat(copies, total); let parsed;
            try { parsed = parseBingDnsAnswer(payload); } finally { payload.fill(0); }
            if (parsed) {
              const rows = parsed.rows;
              stages.push({ stage: 'alidns-answer', count: rows.length, ttl: parsed.ttl,
                selectedPinPresent: selectedPin ? rows.some(row => row.address === selectedPin.address && row.family === selectedPin.family) : null,
                sameAnswerSet: firstDnsRows ? JSON.stringify(rows) === JSON.stringify(firstDnsRows) : null });
              firstDnsRows ||= rows;
            } else stages.push({ stage: 'alidns-answer', accepted: false });
          } finally { for (const copy of copies) copy.fill(0); }
        } } });
      } catch (error) {
        const allowed = ['invalid_request', 'network_timeout', 'cancelled', 'tls_error', 'tls_identity',
          'proxy_error', 'proxy_rejected', 'request_error', 'response_error', 'response_aborted', 'invalid_headers'];
        stages.push({ stage: 'alidns-response', error: allowed.includes(error.message) ? error.message : 'network_error' }); throw error;
      }
    } },
    resolveProxy: async url => {
      const value = await electronSession.defaultSession.resolveProxy(url), route = proxyRoute(value);
      // Never log proxy credentials, environment contents or local ports.
      stages.push({ stage: 'proxy', accepted: !!route, kind: route?.kind || 'unsupported',
        environmentMatches: !!route && proxyEnvironmentMatches(route, process.env) });
      return value;
    },
    resolveHost: async host => {
      const rows = await dns.lookup(host, { all: true, verbatim: true });
      stages.push({ stage: 'dns', count: rows.length, publicOnly: !!publicAnswers(rows),
        fakeIpRange: rows.some(row => { const parts = row.address.split('.').map(Number);
          return row.family === 4 && parts[0] === 198 && (parts[1] === 18 || parts[1] === 19); }) }); return rows;
    },
    openResponse: async options => {
      selectedPin = options.pin;
      const leaseEvidence = phase => {
        if (!options.lease) return;
        const value = readBingLease(options.lease, options);
        stages.push({ stage: phase, valid: !!value, remainingMs: value ? Math.floor(value.remainingMs) : 0,
          elapsedMs: value ? Math.ceil(value.elapsedMs) : null });
      };
      leaseEvidence('lease-before-https');
      try {
        const response = await http.open(options);
        leaseEvidence('lease-after-https');
        stages.push({ stage: 'response', statusCode: response.statusCode,
          // Record names/counts only; never Set-Cookie values or raw page bytes.
          headerCounts: Object.fromEntries(Object.entries(response.responseHeaders).map(([key, rows]) => [key, rows.length])) });
        return response;
      } catch (error) {
        const allowed = ['invalid_request', 'network_timeout', 'cancelled', 'tls_error', 'tls_identity',
          'proxy_error', 'proxy_rejected', 'request_error', 'response_error', 'response_aborted', 'invalid_headers'];
        stages.push({ stage: 'response', error: allowed.includes(error.message) ? error.message : 'network_error' }); throw error;
      }
    }
  };
  try {
    scope = await createWebRequestAuthorizer({ current: () => true, confirm: async proposal =>
      proposal.searchURL === 'https://www.bing.com/search?q=Playwright+official+documentation'
      && proposal.maxRequests === 1 && proposal.modelUpload === false }).authorize({
      requestId: crypto.randomBytes(24).toString('hex'), task: '搜索 Playwright official documentation',
      url: INTENT.url, search: INTENT.search, maxSteps: 1, maxDurationSeconds: 90, expiresAtMs: Date.now() + 85000 });
    assert(scope, 'fixed_query_authorization_failed');
    binding = createWebRuntimeBinding({ baseline: fixedPersonalBaseline(), mode: 'personal-test', current: () => true });
    manager = createSemanticNavigationBrowser({ driver: binding, current: () => true, transportDependencies,
      searchConfirm: async proposal => proposal.query === QUERY && proposal.modelUpload === false && proposal.externalNavigation === false });
    task = await manager.prepare(scope); report.prepared = !!task;
    assert(task, 'browser_preparation_failed');
    report.navigation = await task.navigate({ mode: 'search' });
    if (!report.navigation.ok && report.navigation.networkCode) report.status = 'public_bing_network_blocked';
    if (report.navigation.ok) {
      const read = await task.readSearchResults();
      // Structural detail only (counts / booleans / fixed enums / numeric geometry): enough to diagnose
      // which candidate gate fired on a real page, never any page text or URL.
      report.read = { ok: read.ok, code: read.code || null, detail: read.detail || null };
      if (read.ok) {
        const evidence = takeBingResultsEvidence(read.evidence, { scope, binding: read.binding });
        assert(evidence, 'source_evidence_failed');
        report.source = { source: evidence.source, sha256: evidence.sha256, count: evidence.results.length,
          titles: evidence.results.map(row => row.title), origins: evidence.results.map(row => new URL(row.url).origin),
          modelUpload: evidence.modelUpload, externalNavigation: evidence.externalNavigation,
          replayRejected: takeBingResultsEvidence(read.evidence, { scope, binding: read.binding }) === null };
        report.status = 'public_bing_source_read_passed'; exitCode = 0;
      }
    }
  } catch (error) {
    report.error = ['fixed_query_authorization_failed', 'browser_preparation_failed', 'source_evidence_failed'].includes(error.message)
      ? error.message : 'probe_failed';
  } finally {
    scope?.revoke();
    try {
      if (task) await task.close();
      cleanup = manager ? await manager.dispose() : binding ? await binding.dispose() : { ok: true };
    } catch { cleanup = { ok: false }; }
    report.cleanup = { ok: cleanup.ok === true, activeSlots: manager?.diagnostics().activeSlots || 0, bindingBusy: binding?.isBusy() || false };
    if (!report.cleanup.ok || report.cleanup.activeSlots || report.cleanup.bindingBusy) { report.status = 'cleanup_failed'; exitCode = 1; }
    report.totalMs = Math.round(performance.now() - started);
    report.boundary = 'Standalone fixed-query personal runtime; no product UI/native dialog/model/QQ/result-site navigation or user-window input. Not installed acceptance or OS network isolation proof.';
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n'); app.exit(exitCode);
  }
});
