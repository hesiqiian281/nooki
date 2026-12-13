'use strict';
// Explicit DNS-only Electron-route verification. No BrowserWindow, browser SDK,
// product main, backend, page request or model. The CLI uses a fresh profile.
const crypto = require('node:crypto');
const { createWebRequestAuthorizer, BING_DNS_URL } = require('../desktop/computer-web-request-scope');
const { createBingDnsResolver } = require('../desktop/computer-web-bing-dns');
const { createBingDnsHttpClient } = require('../desktop/computer-browser-http');
const { proxyRoute } = require('../desktop/computer-browser-network');
const { readTlsFailure } = require('../desktop/computer-web-tls-diagnostic');
const { authorizedArgs } = require('./browser-alidns-only-probe.cjs');
async function runElectronDnsProbe({ resolveProxy, proxyEnvironment = () => process.env,
  openResponse = createBingDnsHttpClient().open } = {}) {
  const token = () => crypto.randomBytes(24).toString('hex'), controller = new AbortController();
  const scope = await createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({
    requestId: token(), task: '维护验证：仅阿里公共DNS的www.bing.com A，不打开网页或回传模型',
    url: 'https://www.bing.com/', search: null, maxSteps: 1, maxDurationSeconds: 10, expiresAtMs: Date.now() + 9000 });
  let resolver, requests = 0, routeKind = 'unsupported';
  try {
    if (!scope || typeof resolveProxy !== 'function' || !scope.claimTransport()) throw Error('dns_alidns_denied');
    const ticket = scope.issue({ id: token(), url: 'https://www.bing.com/', mode: 'navigate' });
    resolver = createBingDnsResolver({ scope, proxyEnvironment,
      resolveProxy: async url => {
        if (url !== BING_DNS_URL) throw Error('dns_alidns_denied');
        const raw = await resolveProxy(url); routeKind = proxyRoute(raw)?.kind || 'unsupported'; return raw;
      }, openResponse: async options => { requests++; return openResponse(options); } });
    const rows = await resolver.resolve('www.bing.com', { ticket, deadlineMs: Date.now() + 8000, signal: controller.signal });
    return Object.freeze({ provider: 'alidns', query: 'www.bing.com A', route: routeKind, status: 'verified',
      dnsRequests: requests, publicAddressCount: rows.length, websiteRequested: false, browserOpened: false, modelCalled: false });
  } catch (error) {
    const code = ['dns_alidns_denied', 'dns_alidns_failed', 'dns_alidns_timeout', 'stopped'].includes(error?.message)
      ? error.message : 'probe_failed';
    return Object.freeze({ provider: 'alidns', query: 'www.bing.com A', route: routeKind, status: 'failed', code,
      ...(readTlsFailure(error) ? { tlsReason: readTlsFailure(error) } : {}), dnsRequests: requests,
      websiteRequested: false, browserOpened: false, modelCalled: false });
  } finally { controller.abort(); scope?.revoke(); }
}
// Electron loads its main script through an internal wrapper; require.main can
// differ. Exact argv path plus browser-process identity excludes module imports.
if (require.main === module || process.versions.electron && process.type === 'browser'
    && require('node:path').resolve(process.argv[1] || '') === __filename) {
  if (!authorizedArgs(process.argv.slice(2))) {
    process.stderr.write('Explicit fixed-query authorization required: --authorized-alidns-bing-a\n'); process.exitCode = 2;
  } else {
    const path = require('node:path'), fs = require('node:fs'), { app, session } = require('electron');
    const root = path.resolve(__dirname, '..'), output = path.resolve(process.env.WHALE_ALIDNS_ELECTRON_PROBE_DIR || '');
    if (!/^\.runtime-cache\/r3r-alidns-[a-f0-9]{32}$/.test(path.relative(root, output).replace(/\\/g, '/')) || fs.existsSync(output)) {
      process.stderr.write('Fresh project-local DNS probe directory required.\n'); app.exit(2);
    } else {
      fs.mkdirSync(output); fs.mkdirSync(path.join(output, 'profile')); app.setPath('userData', path.join(output, 'profile'));
      for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-sync', 'dns-prefetch-disable']) app.commandLine.appendSwitch(flag);
      app.disableHardwareAcceleration(); // Probe only. No certificate or sandbox override.
      app.whenReady().then(async () => {
        const result = await runElectronDnsProbe({ resolveProxy: url => session.defaultSession.resolveProxy(url) });
        fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
        process.stdout.write(JSON.stringify(result) + '\n'); app.exit(result.status === 'verified' ? 0 : 1);
      }).catch(() => { process.stdout.write('{"status":"failed","code":"electron_probe_failed"}\n'); app.exit(1); });
    }
  }
}
module.exports = { runElectronDnsProbe };
