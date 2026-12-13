'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { runElectronDnsProbe } = require('../scripts/browser-alidns-electron-probe.cjs');
const { BING_DNS_URL, BING_DNS_PIN, takeBingDnsHttpTicket } = require('./computer-web-request-scope');
const { tlsFailure } = require('./computer-web-tls-diagnostic');
const { testBingDnsWire } = require('../scripts/test-bing-dns-wire.cjs');
function fixture(options = {}) {
  const routes = [], requests = [], bodies = []; let closes = 0;
  const run = () => runElectronDnsProbe({ proxyEnvironment: () => options.env || {},
    resolveProxy: async url => { routes.push(url); return options.routes?.[routes.length - 1] || 'DIRECT'; },
    openResponse: async request => {
      requests.push(request);
      assert.equal(takeBingDnsHttpTicket(request.ticket, request.url, request.pin), BING_DNS_URL);
      assert.equal(takeBingDnsHttpTicket(request.ticket, request.url, request.pin), null);
      if (options.error) throw options.error;
      const body = options.body || testBingDnsWire({ Status: 0, RD: true, RA: true,
        Question: [{ name: 'www.bing.com.', type: 1 }],
        Answer: [{ name: 'www.bing.com.', type: 1, TTL: 300, data: options.address || '8.8.8.8' }] });
      bodies.push(body);
      return { statusCode: 200, responseHeaders: { 'content-type': ['application/dns-message'],
        'content-length': [String(body.length)], ...(options.headers || {}) },
      body: { async *[Symbol.asyncIterator]() { yield body; } }, complete: () => true, close: () => { closes++; } };
    } });
  return { run, routes, requests, bodies, closes: () => closes };
}
test('R3r Electron DNS-only probe uses the product branded one-query chain, no page/model/browser request', async () => {
  const h = fixture(), result = await h.run();
  assert.deepEqual(result, { provider: 'alidns', query: 'www.bing.com A', route: 'direct', status: 'verified',
    dnsRequests: 1, publicAddressCount: 1, websiteRequested: false, browserOpened: false, modelCalled: false });
  assert.deepEqual(h.routes, [BING_DNS_URL, BING_DNS_URL]); assert.equal(h.requests.length, 1);
  assert.deepEqual(h.requests[0].pin, BING_DNS_PIN);
  assert.deepEqual(h.requests[0].headers, { Accept: 'application/dns-message', 'Cache-Control': 'no-store' });
  assert.equal(h.closes(), 1); assert.ok(h.bodies[0].every(b => b === 0));
  assert.ok(!JSON.stringify(result).includes('8.8.8.8'));
});
test('R3r Electron DNS probe honors a consistent exact loopback HTTP CONNECT route', async () => {
  const h = fixture({ routes: ['PROXY 127.0.0.1:7890', 'PROXY 127.0.0.1:7890'],
    env: { HTTPS_PROXY: 'http://127.0.0.1:7890' } });
  const result = await h.run(); assert.equal(result.status, 'verified'); assert.equal(result.route, 'http-connect');
  assert.deepEqual(h.requests[0].route, { kind: 'http-connect', host: '127.0.0.1', port: 7890 });
});
for (const [label, routes, env, requestCount] of [
  ['fallback route', ['PROXY 127.0.0.1:7890; DIRECT'], {}, 0],
  ['remote proxy', ['PROXY 8.8.8.8:7890'], {}, 0],
  ['environment mismatch', ['DIRECT'], { HTTPS_PROXY: 'http://127.0.0.1:7890' }, 0],
  ['route change', ['PROXY 127.0.0.1:7890', 'DIRECT'], {}, 1]
]) test('R3r DNS probe stops on ' + label + ', no fallback or automatic retry', async () => {
  const h = fixture({ routes, env }), result = await h.run();
  assert.equal(result.status, 'failed'); assert.equal(result.code, 'dns_alidns_denied');
  assert.equal(h.requests.length, requestCount); assert.equal(result.websiteRequested, false);
  assert.ok(h.bodies.every(body => body.every(b => b === 0)));
});
test('R3r DNS probe retains only an internal finite TLS reason, ignores plain fields and raw error text', async () => {
  for (const branded of [false, true]) {
    const error = branded ? tlsFailure('tls_error', 'connection_reset') : Object.assign(Error('SECRET certificate domain'),
      { tlsReason: 'connection_reset', code: 'ECONNRESET' });
    const h = fixture({ error }), result = await h.run();
    assert.equal(result.code, 'dns_alidns_failed'); assert.equal(result.tlsReason, branded ? 'connection_reset' : undefined);
    assert.ok(!JSON.stringify(result).includes('SECRET')); assert.equal(h.requests.length, 1);
  }
});
for (const [label, options] of [
  ['JSON masquerading as wire', { body: Buffer.from('{"Status":0,"SECRET":true}') }],
  ['private answer', { address: '127.0.0.1' }],
  ['expired Age', { headers: { age: ['300'] } }]
]) test('R3r DNS probe rejects ' + label + ' and erases the consumed response', async () => {
  const h = fixture(options), result = await h.run(); assert.equal(result.status, 'failed');
  assert.equal(result.code, 'dns_alidns_denied'); assert.equal(h.requests.length, 1);
  assert.equal(h.closes(), 1); assert.ok(h.bodies[0].every(b => b === 0));
});
test('R3r DNS-only CLI rejects absent/old/extra permission flags before Electron or filesystem writes', () => {
  const filename = path.resolve(__dirname, '../scripts/browser-alidns-electron-probe.cjs');
  for (const args of [[], ['--authorized-cloudflare-bing'], ['--authorized-alidns-bing-a', '--host=other.example']]) {
    const child = spawnSync(process.execPath, [filename, ...args], { encoding: 'utf8', timeout: 5000 });
    assert.equal(child.status, 2); assert.equal(child.stdout, ''); assert.match(child.stderr, /Explicit fixed-query authorization required/);
  }
});
test('R3r wire and product resolver imports are acyclic in either fresh-process order', () => {
  for (const names of [['computer-web-bing-doh-wire', 'computer-web-bing-dns'], ['computer-web-bing-dns', 'computer-web-bing-doh-wire']]) {
    const child = spawnSync(process.execPath, ['-e', names.map(name => `require(${JSON.stringify(path.join(__dirname, name))});`).join('')],
      { encoding: 'utf8', timeout: 5000 });
    assert.equal(child.status, 0); assert.equal(child.stderr, '');
  }
});
test('R3r Electron wrapper runs only the exact maintenance entry; browser imports and child processes stay inert', () => {
  const filename = path.resolve(__dirname, '../scripts/browser-alidns-electron-probe.cjs');
  const source = fs.readFileSync(filename, 'utf8');
  for (const [type, script, expected] of [['browser', filename, true], ['browser', 'product-main.js', false],
    ['renderer', filename, false], ['utility', filename, false]]) {
    let directories = 0, ready = 0, profiles = 0; const flags = [];
    const electron = { app: { exit: () => assert.fail('unexpected exit'), setPath: () => { profiles++; },
      commandLine: { appendSwitch: flag => flags.push(flag) }, disableHardwareAcceleration: () => {},
      whenReady: () => { ready++; return { then: () => ({ catch: () => {} }) }; } } };
    vm.runInNewContext(source, { __dirname: path.dirname(filename), __filename: filename, module: { exports: {} },
      process: { versions: { electron: '44' }, type, argv: ['electron', script, '--authorized-alidns-bing-a'],
        env: { WHALE_ALIDNS_ELECTRON_PROBE_DIR: path.resolve(__dirname, '../.runtime-cache/r3r-alidns-' + 'b'.repeat(32)) } },
      require: name => name === 'electron' ? electron : name === 'node:fs'
        ? { existsSync: () => false, mkdirSync: () => { directories++; } }
        : name.startsWith('../desktop/') || name.startsWith('./browser-')
          ? require(path.resolve(path.dirname(filename), name)) : require(name) });
    assert.equal(ready, Number(expected)); assert.equal(profiles, Number(expected));
    assert.equal(directories, expected ? 2 : 0);
    assert.deepEqual(flags, expected ? ['disable-background-networking', 'disable-component-update', 'disable-sync', 'dns-prefetch-disable'] : []);
  }
});
test('R3r full browser maintenance CLI cannot reuse old Cloudflare permission for Ali', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../scripts/browser-bing-personal-probe.cjs'), 'utf8');
  // Only preflight runs: the fake filesystem records writes, Electron has no operational APIs.
  const preflight = source.slice(0, source.indexOf('fs.mkdirSync(path.join(output'));
  for (const flag of ['--authorized-cloudflare-bing', '--authorized-cloudflare-bing-direct-lease']) {
    let writes = 0;
    assert.throws(() => vm.runInNewContext(preflight, { __dirname: path.resolve(__dirname, '../scripts'),
      process: { argv: ['electron', 'probe', flag], env: { WHALE_BING_PROBE_DIR:
        path.resolve(__dirname, '../.runtime-cache/r3f-bing-' + 'a'.repeat(32)) } },
      require: name => name === 'electron' ? {} : name === 'node:fs' ? { mkdirSync: () => { writes++; } }
        : name.startsWith('../desktop/') ? require(path.resolve(__dirname, '../scripts', name)) : require(name) }),
      /Explicit fixed public-query permission required/);
    assert.equal(writes, 0);
  }
});
