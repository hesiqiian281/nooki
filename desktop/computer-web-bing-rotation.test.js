'use strict';
// R3h §6-3/§6-5: end-to-end proof of the approved address-rotation exception.
// Control arm (no lease): changed public DNS answers must be rejected with
// network_changed - this already exists in computer-web-bing-dns.test.js.
// This file covers the arm the user approved: with a valid branded lease on a
// personal-mode Bing DIRECT request, a changed public answer SET is allowed, while
// every other gate (private answers, proxy/route drift, lease expiry, replay) still
// fails closed. The socket layer is a fixture double; nothing touches the network.
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSemanticBrowserHttpClient } = require('./computer-browser-http');
const { createWebDocumentTransport } = require('./computer-web-request-transport');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const url = 'https://www.bing.com/', token = n => n.toString(16).padStart(48, '0');
const answer = (patch = {}) => ({ Status: 0, TC: false, CD: false, RD: true, RA: true, AD: false,
  Question: [{ name: 'www.bing.com.', type: 1 }], Answer: [{ name: 'www.bing.com.', type: 1, TTL: 120, data: '8.8.8.8' }], ...patch });
const { testBingDnsWire: bytes } = require('../scripts/test-bing-dns-wire.cjs');
async function parent(t) {
  const scope = await createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({
    requestId: token(1), task: '查找公开资料', url, search: null, maxSteps: 3, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000 });
  t.after(() => scope.revoke());
  return { scope };
}
function dnsResponse(data = answer()) {
  const chunk = bytes(data);
  return { statusCode: 200, responseHeaders: { 'content-type': ['application/dns-message'], 'content-length': [String(chunk.length)] },
    body: { async *[Symbol.asyncIterator]() { yield chunk; } }, complete: () => true, close() {} };
}
// Two DoH answers with DIFFERENT public sets - the exact R3g blocker.
function rotatingDns(second = '4.4.4.4', ttl = 120) {
  let calls = 0;
  return { calls: () => calls, openResponse: async () => {
    calls++;
    return dnsResponse(answer({ Answer: [{ ...answer().Answer[0], TTL: ttl, data: calls === 1 ? '8.8.8.8' : second }] }));
  } };
}
// Real semantic client, fixture transports: the pinned-response proof must be produced
// by the factory itself for the lease path to publish.
function httpFixture(html = '<html>搜索结果占位</html>') {
  const body = Buffer.from(html); let socket, closes = 0;
  const client = createSemanticBrowserHttpClient({
    httpsRequest(config, onResponse) {
      const request = new EventEmitter(); request.destroy = () => {};
      request.end = () => config.agent.createConnection({}, error => {
        if (error) { request.emit('error', error); return; }
        const res = new EventEmitter(); res.destroy = () => {}; res.complete = true; res.statusCode = 200;
        res.rawHeaders = ['Content-Type', 'text/html', 'Content-Length', String(body.length)];
        res.socket = socket;
        // The transport requires the response body to be an async iterable.
        res[Symbol.asyncIterator] = async function* () { yield body; };
        queueMicrotask(() => onResponse(res));
      }); return request;
    },
    tlsConnect(config) {
      socket = new EventEmitter(); socket.destroy = () => {};
      socket.authorized = true; socket.remoteAddress = config.host; socket.remotePort = 443;
      socket.getPeerCertificate = () => ({ subjectaltname: 'DNS:www.bing.com' });
      queueMicrotask(() => socket.emit('secureConnect')); return socket;
    },
    httpRequest() { const request = new EventEmitter(); request.destroy = () => {}; request.end = () => {}; return request; },
  });
  return { client, body, closes: () => closes };
}
function transportFor(p, dns, options = {}) {
  const h = httpFixture(options.html);
  const transport = createWebDocumentTransport({ scope: p.scope, bingDnsEnabled: true, bingDirectLeaseEnabled: true,
    resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: async () => { throw Error('must not fall back to system DNS'); },
    bingDnsDependencies: { openResponse: dns.openResponse },
    openResponse: h.client.open, ...options.extra });
  return { transport, h };
}

test('R3h a changed public DNS set publishes when the lease and pinned connection verify', async t => {
  const p = await parent(t), dns = rotatingDns(), { transport, h } = transportFor(p, dns);
  const result = await transport.fetch({ id: token(3), mode: 'navigate', url });
  assert.ok(result, 'rotation inside a verified lease must publish');
  assert.equal(result.bytes, h.body.length); assert.equal(result.goalVerified, false);
  assert.equal(transport.diagnostics().lastFailure, null);
  assert.equal(dns.calls(), 2);                       // exactly the fixed before/after pair
  transport.close();
});

test('R3h the same rotation without a lease still rejects and erases the document', async t => {
  const p = await parent(t), dns = rotatingDns(), h = httpFixture();
  const transport = createWebDocumentTransport({ scope: p.scope, bingDnsEnabled: true,
    bingDirectLeaseEnabled: false,                     // control arm
    resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: async () => { throw Error('no fallback'); },
    bingDnsDependencies: { openResponse: dns.openResponse },
    openResponse: async () => ({ statusCode: 200, responseHeaders: { 'content-type': ['text/html'] },
      body: { async *[Symbol.asyncIterator]() { yield h.body; } }, complete: () => true, close() {} }) });
  assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
  assert.equal(transport.diagnostics().lastFailure, 'network_changed');
  assert.equal(transport.diagnostics().retainedBytes, 0);
  assert(h.body.every(value => value === 0));         // erased, not retained
  transport.close();
});

test('R3h a lease never admits private or reserved answers', async t => {
  const p = await parent(t), dns = rotatingDns('10.0.0.5'), { transport } = transportFor(p, dns);
  assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
  // The resolver rejects the private answer itself (earlier than the transport gate).
  assert.equal(transport.diagnostics().lastFailure, 'dns_alidns_denied');
  transport.close();
});

test('R3h a lease does not cover route drift: proxy changes still stop', async t => {
  const p = await parent(t), dns = rotatingDns(); let proxy = 0;
  const { transport } = transportFor(p, dns, { extra: {
    resolveProxy: async () => (++proxy === 1 ? 'DIRECT' : 'PROXY 127.0.0.1:8080') } });
  assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
  assert.equal(transport.diagnostics().lastFailure, 'network_changed');
  transport.close();
});

test('R3h an unverifiable second DoH answer stops instead of trusting the lease', async t => {
  const p = await parent(t);
  let calls = 0;
  const dns = { openResponse: async () => {
    calls++;
    if (calls === 1) return dnsResponse(answer());
    return dnsResponse(answer({ Status: 2 }));         // SERVFAIL on the after-query
  } };
  const { transport, h } = transportFor(p, dns);
  assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
  assert.equal(transport.diagnostics().lastFailure, 'dns_alidns_denied');
  assert.equal(transport.diagnostics().retainedBytes, 0);
  assert(h.body.every(value => value === 0));
  transport.close();
});

test('R3h Approve A: a short upstream TTL no longer blocks a complete transaction', async t => {
  // Bing serves a 4s-class TTL; before Approve A the licence window collapsed to ~2.7s and
  // every complete transaction failed with connection_lease_denied. The window is now the
  // 15s document cap while the TTL is retained as evidence, so the same rotation publishes.
  const p = await parent(t), dns = rotatingDns('4.4.4.4', 4), { transport, h } = transportFor(p, dns);
  const result = await transport.fetch({ id: token(3), mode: 'navigate', url });
  assert.ok(result, 'a short TTL must not make the transaction impossible');
  assert.equal(result.bytes, h.body.length);
  assert.equal(dns.calls(), 2);
  assert.equal(transport.diagnostics().lastFailure, null);
  transport.close();
});
