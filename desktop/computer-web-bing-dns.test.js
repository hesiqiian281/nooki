'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), tls = require('node:tls');
const fs = require('node:fs'), vm = require('node:vm'), { EventEmitter } = require('node:events');
const { createWebRequestAuthorizer, issueBingDnsTicket, takeBingDnsHttpTicket, BING_DNS_URL, BING_DNS_PIN } = require('./computer-web-request-scope');
const { createBingDnsHttpClient } = require('./computer-browser-http');
const { createBingDnsResolver, parseBingDnsAnswer, dnsHeaders, MAX_DNS_BYTES } = require('./computer-web-bing-dns');
const { createWebDocumentTransport } = require('./computer-web-request-transport');
const { testBingDnsWire } = require('../scripts/test-bing-dns-wire.cjs');
const { carryTlsFailure, tlsFailure, readTlsFailure } = require('./computer-web-tls-diagnostic');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const url = 'https://www.bing.com/', token = n => n.toString(16).padStart(48, '0');
const answer = (patch = {}) => ({ Status: 0, TC: false, CD: false, RD: true, RA: true, AD: false,
  Question: [{ name: 'www.bing.com.', type: 1 }], Answer: [{ name: 'www.bing.com.', type: 1, TTL: 120, data: '8.8.8.8' }], ...patch });
const bytes = data => Buffer.from(JSON.stringify(data));
async function parent(t, target = url, withTicket = true) {
  const scope = await createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({ requestId: token(1),
    task: '查找公开资料', url: target, search: null, maxSteps: 3, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000 });
  t.after(() => scope.revoke());
  let ticket = null;
  if (withTicket) { assert.equal(scope.claimTransport(), true); ticket = scope.issue({ id: token(2), mode: 'navigate', url: target }); assert(ticket); }
  return { scope, ticket, deadlineMs: Date.now() + 4000, signal: new AbortController().signal };
}
function response(data = answer(), options = {}) {
  const chunk = options.chunk || testBingDnsWire(data); let closes = 0;
  return { chunk, closes: () => closes, statusCode: options.statusCode || 200,
    responseHeaders: options.headers || { 'content-type': ['application/dns-message'], 'content-length': [String(chunk.length)] },
    body: { async *[Symbol.asyncIterator]() { yield chunk; } }, complete: () => options.complete !== false, close: () => { closes++; } };
}
function fixture(scope, options = {}) {
  const requests = [], routes = [], bodies = [];
  const resolver = createBingDnsResolver({ scope, resolveProxy: async target => { routes.push(target); return 'DIRECT'; },
    proxyEnvironment: () => ({}), openResponse: async request => {
      requests.push(request); const res = response(options.data || answer(), options); bodies.push(res); return res;
    }, ...options.dependencies });
  return { resolver, requests, routes, bodies };
}

test('R3h DNS headers account for absent/zero/mixed-case Age without changing the fixed request', () => {
  for (const [headers, ageSeconds] of [
    [{ 'content-type': ['application/dns-message'] }, 0],
    [{ 'content-type': ['application/dns-message'], age: ['0'] }, 0],
    [{ 'content-type': ['application/dns-message'], Age: ['250'] }, 250]
  ]) assert.equal(dnsHeaders(response(answer(), { headers })).ageSeconds, ageSeconds);
});
for (const [label, patch] of [
  ['duplicate values', { age: ['0', '1'] }], ['duplicate names', { age: ['0'], Age: ['0'] }],
  ['negative', { age: ['-1'] }], ['fraction', { age: ['1.5'] }], ['whitespace', { age: [' 1'] }],
  ['ambiguous leading zero', { age: ['01'] }], ['overflow', { age: ['2147483648'] }], ['non-number', { age: ['NaN'] }]
]) test('R3h ambiguous DNS Age refuses ' + label, () => {
  assert.equal(dnsHeaders(response(answer(), { headers: { 'content-type': ['application/dns-message'], ...patch } })), null);
});
for (const age of [120, 121]) test('R3h exhausted DNS cache age ' + age + ' refuses and clears without retry', async t => {
  const p = await parent(t), h = fixture(p.scope, { headers: { 'content-type': ['application/dns-message'], age: [String(age)] } });
  await assert.rejects(h.resolver.resolve('www.bing.com', p), /^Error: dns_alidns_denied$/);
  assert.equal(h.requests.length, 1); assert.equal(h.bodies[0].closes(), 1);
  assert(h.bodies[0].chunk.every(value => value === 0));
});
test('R3h a positive remaining DNS TTL preserves the original one-query result', async t => {
  const p = await parent(t), h = fixture(p.scope, { headers: { 'content-type': ['application/dns-message'], age: ['119'] } });
  assert.deepEqual(await h.resolver.resolve('www.bing.com', p), [{ address: '8.8.8.8', family: 4 }]);
  assert.equal(h.requests.length, 1); assert.equal(h.bodies[0].closes(), 1);
});
test('R3h DNS elapsed time is deducted in addition to Age, including the exact expiry boundary', async t => {
  const p = await parent(t); let clock = Date.now(), routeCalls = 0;
  const h = fixture(p.scope, { headers: { 'content-type': ['application/dns-message'], age: ['119'] },
    dependencies: { now: () => clock, resolveProxy: async () => { if (++routeCalls === 2) clock += 1000; return 'DIRECT'; } } });
  await assert.rejects(h.resolver.resolve('www.bing.com', p), /^Error: dns_alidns_denied$/);
  assert.equal(h.requests.length, 1); assert(h.bodies[0].chunk.every(value => value === 0));
});
test('R3h Age applies to the shortest CNAME-chain TTL, not only the terminal address', async t => {
  const p = await parent(t), h = fixture(p.scope, { headers: { 'content-type': ['application/dns-message'], age: ['2'] },
    data: answer({ Answer: [{ name: 'www.bing.com.', type: 5, TTL: 2, data: 'edge.example.com.' },
      { name: 'edge.example.com.', type: 1, TTL: 120, data: '8.8.8.8' }] }) });
  await assert.rejects(h.resolver.resolve('www.bing.com', p), /^Error: dns_alidns_denied$/);
  assert.equal(h.requests.length, 1);
});
test('R3h stale cached DNS stops the document transport before website I/O or fallback', async t => {
  const p = await parent(t, url, false); let webCalls = 0, systemCalls = 0, dnsCalls = 0;
  const transport = createWebDocumentTransport({ scope: p.scope, bingDnsEnabled: true,
    resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: async () => { systemCalls++; return [{ address: '1.1.1.1', family: 4 }]; },
    openResponse: async () => { webCalls++; return response(); },
    bingDnsDependencies: { openResponse: async () => { dnsCalls++; return response(answer(),
      { headers: { 'content-type': ['application/dns-message'], age: ['120'] } }); } } });
  assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
  assert.equal(transport.diagnostics().lastFailure, 'dns_alidns_denied');
  assert.equal(transport.diagnostics().retainedBytes, 0); assert.equal(webCalls, 0); assert.equal(systemCalls, 0); assert.equal(dnsCalls, 1);
});
test('R3g fixed DNS child ticket is branded, bounded to Bing and one-use', async t => {
  const p = await parent(t), child = issueBingDnsTicket(p.ticket, p);
  assert(child); assert.equal(takeBingDnsHttpTicket({}, BING_DNS_URL, BING_DNS_PIN), null);
  assert.equal(takeBingDnsHttpTicket(child, BING_DNS_URL + '&name=other.com', BING_DNS_PIN), null);
  assert.equal(takeBingDnsHttpTicket(child, BING_DNS_URL, { address: '8.8.8.8', family: 4 }), null);
  assert.equal(takeBingDnsHttpTicket(child, BING_DNS_URL, BING_DNS_PIN), BING_DNS_URL);
  assert.equal(takeBingDnsHttpTicket(child, BING_DNS_URL, BING_DNS_PIN), null);
  assert(issueBingDnsTicket(p.ticket, p)); assert.equal(issueBingDnsTicket(p.ticket, p), null);
});
test('R3g unrelated/revoked/copied parent or overlong DNS deadline cannot authorize I/O', async t => {
  const other = await parent(t, 'https://example.com/'); assert.equal(issueBingDnsTicket(other.ticket, other), null);
  const p = await parent(t);
  assert.equal(issueBingDnsTicket({ ...p.ticket }, p), null);
  assert.equal(issueBingDnsTicket(p.ticket, { ...p, deadlineMs: Date.now() + 9000 }), null);
  p.scope.revoke(); assert.equal(issueBingDnsTicket(p.ticket, p), null);
});
test('R3g DNS child expires/aborts with original scope, no serialized authority', async t => {
  const p = await parent(t), c = new AbortController(), child = issueBingDnsTicket(p.ticket, { ...p, signal: c.signal });
  assert.equal(takeBingDnsHttpTicket(JSON.parse(JSON.stringify(child)), BING_DNS_URL, BING_DNS_PIN), null);
  c.abort(); assert.equal(takeBingDnsHttpTicket(child, BING_DNS_URL, BING_DNS_PIN), null);
  const second = issueBingDnsTicket(p.ticket, p); p.scope.revoke(); assert.equal(takeBingDnsHttpTicket(second, BING_DNS_URL, BING_DNS_PIN), null);
});
test('R3g parses a connected CNAME chain, canonicalizes/sorts public A records', () => {
  const res = parseBingDnsAnswer(bytes(answer({ Answer: [{ name: 'www.bing.com.', type: 5, TTL: 120, data: 'edge.example.com.' },
    { name: 'edge.example.com.', type: 1, TTL: 120, data: '8.8.8.8' }, { name: 'edge.example.com.', type: 1, TTL: 120, data: '1.1.1.1' }] })));
  assert.deepEqual(res.rows.map(row => row.address), ['1.1.1.1', '8.8.8.8']); assert.equal(res.ttl, 120);
});
for (const [label, data] of [
  ['Fake-IP', answer({ Answer: [{ name: 'www.bing.com.', type: 1, TTL: 120, data: '198.18.0.1' }] })],
  ['mixed private/public', answer({ Answer: [...answer().Answer, { name: 'www.bing.com.', type: 1, TTL: 120, data: '127.0.0.1' }] })],
  ['wrong question', answer({ Question: [{ name: 'evil.com.', type: 1 }] })],
  ['wrong question type', answer({ Question: [{ name: 'www.bing.com.', type: 28 }] })],
  ['truncated', answer({ TC: true })], ['validation disabled', answer({ CD: true })], ['non-success', answer({ Status: 3 })],
  ['expired TTL', answer({ Answer: [{ ...answer().Answer[0], TTL: 0 }] })],
  ['unrelated A owner', answer({ Answer: [{ ...answer().Answer[0], name: 'evil.com.' }] })],
  ['orphan alias', answer({ Answer: [...answer().Answer, { name: 'evil.com.', type: 5, TTL: 120, data: 'other.com.' }] })],
  ['alias loop', answer({ Answer: [{ name: 'www.bing.com.', type: 5, TTL: 120, data: 'www.bing.com.' }] })],
  ['over quota', answer({ Answer: Array(25).fill(answer().Answer[0]) })]
]) test('R3g DNS answer rejects ' + label, () => assert.equal(parseBingDnsAnswer(bytes(data)), null));
test('R3g malformed UTF-8/JSON and oversized DNS data are refused', () => {
  for (const value of [Buffer.from([0xff]), Buffer.from('{'), Buffer.alloc(MAX_DNS_BYTES + 1), Buffer.alloc(0)]) assert.equal(parseBingDnsAnswer(value), null);
});
test('R3g resolver sends only fixed DNS question, ignores ambient user data, erases buffers and closes', async t => {
  const p = await parent(t), h = fixture(p.scope);
  assert.equal((await h.resolver.resolve('www.bing.com', p))[0].address, '8.8.8.8');
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, BING_DNS_URL); assert.deepEqual(h.requests[0].pin, BING_DNS_PIN);
  assert.deepEqual(h.requests[0].headers, { Accept: 'application/dns-message', 'Cache-Control': 'no-store' });
  assert.deepEqual(h.routes, [BING_DNS_URL, BING_DNS_URL]); assert.equal(h.bodies[0].closes(), 1);
  assert(h.bodies[0].chunk.every(value => value === 0));
  await h.resolver.resolve('www.bing.com', p);
  await assert.rejects(h.resolver.resolve('www.bing.com', p), /dns_alidns_denied/); assert.equal(h.requests.length, 2);
});
test('R3g off-domain/foreign ticket does not even discover proxy', async t => {
  const p = await parent(t), h = fixture(p.scope), other = await parent(t);
  await assert.rejects(h.resolver.resolve('other.com', p), /dns_alidns_denied/);
  await assert.rejects(h.resolver.resolve('www.bing.com', other), /dns_alidns_denied/); assert.equal(h.routes.length, 0);
});
for (const [label, options] of [
  ['redirect', { statusCode: 302 }], ['compressed', { headers: { 'content-type': ['application/dns-message'], 'content-encoding': ['gzip'] } }],
  ['duplicate content type', { headers: { 'content-type': ['application/dns-message', 'application/dns-message'] } }],
  ['wrong length', { headers: { 'content-type': ['application/dns-message'], 'content-length': ['1'] } }],
  ['incomplete', { complete: false }], ['body overflow', { chunk: Buffer.alloc(MAX_DNS_BYTES + 1) }]
]) test('R3g DNS HTTP rejects ' + label + ' without retry/fallback', async t => {
  const p = await parent(t), h = fixture(p.scope, options);
  await assert.rejects(h.resolver.resolve('www.bing.com', p), /dns_alidns_denied/); assert.equal(h.requests.length, 1);
  assert.equal(h.bodies[0].closes(), 1);
});
test('R3g unsafe proxy/environment and changed route refuse, no route fallback', async t => {
  const p = await parent(t);
  let opens = 0;
  for (const dependencies of [ { resolveProxy: async () => 'SOCKS 127.0.0.1:7890' }, { proxyEnvironment: () => ({ HTTPS_PROXY: 'http://127.0.0.1:7890' }) } ]) {
    const h = fixture(p.scope, { dependencies: { ...dependencies, openResponse: async () => { opens++; return response(); } } });
    await assert.rejects(h.resolver.resolve('www.bing.com', p), /dns_alidns_denied/);
  }
  assert.equal(opens, 0);
  const fresh = await parent(t); let routes = 0;
  const h = fixture(fresh.scope, { dependencies: { resolveProxy: async () => ++routes === 1 ? 'DIRECT' : 'PROXY 127.0.0.1:7890' } });
  await assert.rejects(h.resolver.resolve('www.bing.com', fresh), /dns_alidns_denied/); assert.equal(h.requests.length, 1);
});
test('R3g DNS timeout and unknown exception have finite secret-free errors', async t => {
  const p = await parent(t), h = fixture(p.scope, { dependencies: { resolveProxy: () => new Promise(() => {}) } });
  await assert.rejects(h.resolver.resolve('www.bing.com', { ...p, deadlineMs: Date.now() + 25 }), /^Error: dns_alidns_timeout$/);
  const fresh = await parent(t), failing = fixture(fresh.scope, { dependencies: { openResponse: async () => { throw Error('SECRET token proxy address'); } } });
  await assert.rejects(failing.resolver.resolve('www.bing.com', fresh), /^Error: dns_alidns_failed$/);
});
test('R3g concurrent DNS call rejects; cancellation closes late owned response and no postflight', async t => {
  const p = await parent(t), c = new AbortController(); let entered, finish;
  const entry = new Promise(done => { entered = done; }), late = new Promise(done => { finish = done; });
  const h = fixture(p.scope, { dependencies: { openResponse: () => { entered(); return late; } } });
  const pending = h.resolver.resolve('www.bing.com', { ...p, signal: c.signal }); await entry;
  await assert.rejects(h.resolver.resolve('www.bing.com', p), /dns_alidns_denied/);
  c.abort(); await assert.rejects(pending, /stopped/); const res = response(); finish(res);
  assert.equal(h.resolver.diagnostics().nativePending, 1);
  await new Promise(done => setImmediate(done)); assert.equal(res.closes(), 1); assert.equal(h.routes.length, 1);
  assert.equal(h.resolver.diagnostics().nativePending, 0);
});
test('R3g transport retains unresolved native DNS/PAC work after cancellation; no late request', async t => {
  const p = await parent(t, url, false); let done, entered, calls = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const delayed = new Promise(resolve => { done = resolve; });
  const transport = createWebDocumentTransport({ scope: p.scope, bingDnsEnabled: true, proxyEnvironment: () => ({}),
    resolveProxy: async target => { if (target === BING_DNS_URL) { entered(); return delayed; } return 'DIRECT'; },
    bingDnsDependencies: { openResponse: async () => { calls++; return response(); } } });
  const fetching = transport.fetch({ id: token(3), mode: 'navigate', url }); await started; p.scope.revoke();
  assert.equal(await fetching, null); assert.equal(transport.diagnostics().lastFailure, 'stopped');
  await new Promise(resolve => setImmediate(resolve)); assert.equal(transport.diagnostics().nativePending, 1);
  done('DIRECT'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(transport.diagnostics().nativePending, 0); assert.equal(calls, 0);
});
function socketMock(options = {}) {
  const calls = { requests: [], tls: [], proxy: [], destroys: 0 };
  const client = createBingDnsHttpClient({
    tlsConnect(config) {
      calls.tls.push(config); const socket = new EventEmitter(); socket.destroy = () => { calls.destroys++; };
      socket.authorized = true; socket.remoteAddress = options.peer || config.socket?.remoteAddress || config.host;
      socket.remotePort = config.socket?.remotePort || config.port;
      socket.getPeerCertificate = () => ({ subjectaltname: 'DNS:' + (options.cert || 'dns.alidns.com') });
      queueMicrotask(() => socket.emit('secureConnect')); return socket;
    },
    httpsRequest(config, callback) {
      calls.requests.push(config); const req = new EventEmitter(); req.destroy = () => { calls.destroys++; };
      req.end = () => config.agent.createConnection({}, error => {
        if (error) { req.emit('error', error); return; }
        const res = new EventEmitter(); res.destroy = () => {}; res.rawHeaders = ['Content-Type', 'application/dns-message'];
        res.statusCode = 200; res.complete = true; callback(res);
      }); return req;
    },
    httpRequest(config) {
      calls.proxy.push(config); const req = new EventEmitter(); req.destroy = () => {};
      req.end = () => { const socket = new EventEmitter(); socket.remoteAddress = config.hostname; socket.remotePort = config.port;
        socket.destroy = () => { calls.destroys++; }; queueMicrotask(() => req.emit('connect', { statusCode: 200 }, socket, Buffer.alloc(0))); };
      return req;
    }
  }); return { client, calls };
}
async function dnsInput(t) {
  const p = await parent(t);
  return { url: BING_DNS_URL, pin: BING_DNS_PIN, route: { kind: 'direct' }, signal: p.signal, deadlineMs: p.deadlineMs,
    ticket: issueBingDnsTicket(p.ticket, p), headers: { Accept: 'application/dns-message', 'Cache-Control': 'no-store' } };
}
test('R3g HTTPS reuses pinned transport: official bootstrap, SNI/cert, no system DNS/cookies/query data', async t => {
  const h = socketMock(), input = await dnsInput(t), res = await h.client.open(input); res.close();
  assert.equal(h.calls.tls[0].host, '223.5.5.5'); assert.equal(h.calls.tls[0].servername, 'dns.alidns.com');
  assert.equal(h.calls.tls[0].checkServerIdentity, tls.checkServerIdentity); assert.equal(h.calls.tls[0].rejectUnauthorized, true);
  assert.equal(h.calls.requests[0].path, new URL(BING_DNS_URL).pathname + new URL(BING_DNS_URL).search);
  assert.equal(h.calls.requests[0].headers.Cookie, undefined); assert.equal(h.calls.requests[0].headers['Accept-Encoding'], 'identity');
  await assert.rejects(h.client.open(input), /invalid_request/); assert.equal(h.calls.requests.length, 1);
});
test('R3g DNS CONNECT pins resolver IP, never hostname CONNECT or proxy credentials', async t => {
  const h = socketMock(), res = await h.client.open({ ...await dnsInput(t), route: { kind: 'http-connect', host: '127.0.0.1', port: 7890 } }); res.close();
  assert.equal(h.calls.proxy[0].path, '223.5.5.5:443'); assert.equal(h.calls.proxy[0].headers['Proxy-Authorization'], undefined);
});
test('R3g DNS wrong TLS cert/peer, swapped signal and arbitrary URL/pin reject', async t => {
  for (const options of [{ cert: 'www.bing.com' }, { peer: '198.18.0.1' }]) {
    const h = socketMock(options); await assert.rejects(h.client.open(await dnsInput(t)), /tls_identity/); assert(h.calls.destroys);
  }
  for (const patch of [{ signal: new AbortController().signal }, { url: BING_DNS_URL + '&x=secret' }, { pin: { address: '8.8.8.8', family: 4 } }]) {
    const h = socketMock(); await assert.rejects(h.client.open({ ...await dnsInput(t), ...patch }), /invalid_request/); assert.equal(h.calls.requests.length, 0);
  }
});
test('R3g real transport selects scoped DoH before/after Bing only; old/default path unaffected', async t => {
  const p = await parent(t, url, false); let dnsCalls = 0, systemCalls = 0, webCalls = 0;
  const transport = createWebDocumentTransport({ scope: p.scope, bingDnsEnabled: true,
    resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}), resolveHost: async () => { systemCalls++; throw Error('must not fallback'); },
    bingDnsDependencies: { openResponse: async () => { dnsCalls++; return response(); } },
    openResponse: async options => { webCalls++; assert.equal(options.pin.address, '8.8.8.8');
      const res = response(); res.responseHeaders = { 'content-type': ['text/html'], 'content-length': [String(res.chunk.length)] }; return res; } });
  assert(await transport.fetch({ id: token(3), mode: 'navigate', url })); transport.close();
  assert.equal(dnsCalls, 2); assert.equal(systemCalls, 0); assert.equal(webCalls, 1);
  const original = await parent(t, 'https://example.com/', false);
  const legacy = createWebDocumentTransport({ scope: original.scope, bingDnsEnabled: true, resolveProxy: async () => 'DIRECT',
    proxyEnvironment: () => ({}), resolveHost: async () => { systemCalls++; return [{ address: '198.18.0.1', family: 4 }]; },
    bingDnsDependencies: { openResponse: async () => { dnsCalls++; return response(); } } });
  assert.equal(await legacy.fetch({ id: token(3), mode: 'navigate', url: 'https://example.com/' }), null);
  assert.equal(systemCalls, 1); assert.equal(dnsCalls, 2);
});
test('R3g rejected DoH stops actual transport, has typed diagnostics and no system/HTTP fallback', async t => {
  const p = await parent(t, url, false); let system = 0, web = 0;
  const transport = createWebDocumentTransport({ scope: p.scope, bingDnsEnabled: true, resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: async () => { system++; }, openResponse: async () => { web++; },
    bingDnsDependencies: { openResponse: async () => response(answer({ Status: 3 })) } });
  assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
  assert.equal(transport.diagnostics().lastFailure, 'dns_alidns_denied'); assert.equal(system, 0); assert.equal(web, 0);
});
test('R3g default Bing path does not silently opt into 阿里公共DNS on system Fake-IP', async t => {
  const p = await parent(t, url, false); let alidns = 0, system = 0;
  const transport = createWebDocumentTransport({ scope: p.scope, resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: async () => { system++; return [{ address: '198.18.0.1', family: 4 }]; },
    bingDnsDependencies: { openResponse: async () => { alidns++; return response(); } } });
  assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
  assert.equal(transport.diagnostics().lastFailure, 'dns_denied'); assert.equal(system, 1); assert.equal(alidns, 0);
});
test('R3g changed public DoH answers still reject and erase acquired document; no retry', async t => {
  const p = await parent(t, url, false); let dnsCalls = 0, webCalls = 0; const body = Buffer.from('<html>discarded</html>');
  const transport = createWebDocumentTransport({ scope: p.scope, bingDnsEnabled: true,
    resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}), resolveHost: async () => { throw Error('no fallback'); },
    bingDnsDependencies: { openResponse: async () => response(answer({ Answer: [{ ...answer().Answer[0], data: ++dnsCalls === 1 ? '1.1.1.1' : '8.8.8.8' }] })) },
    openResponse: async () => { webCalls++; return { statusCode: 200, responseHeaders: { 'content-type': ['text/html'] },
      body: { async *[Symbol.asyncIterator]() { yield body; } }, complete: () => true, close() {} }; } });
  assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
  assert.equal(transport.diagnostics().lastFailure, 'network_changed'); assert.equal(transport.diagnostics().retainedBytes, 0);
  assert(body.every(value => value === 0)); assert.equal(dnsCalls, 2); assert.equal(webCalls, 1);
});
test('R3g actual main owner only enables DoH for personal source and discloses DNS in native scope dialog', async () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  const fragment = sliceBetween(source, 'const computerSemanticHost =', 'const computerV2Entry =');
  for (const mode of ['production', 'personal-test']) {
    let deps, box;
    const context = { SYNTHETIC_BUSINESS_ENABLED: false, PERSONAL_WEB_RUNTIME_CONFIG: { mode }, computerSemanticRuntime: {}, computerSemanticCurrent: () => true,
      createSiteTransactionConfirmer: require('./computer-web-site-confirmation').createSiteTransactionConfirmer,
      createWebTaskHost: value => { deps = value; }, createWebCoordinator: () => ({}), publishComputerAssistStatus() {},
      computerNativeDialogDepth: 0, mainWindow: {}, tray: null, Date,
      dialog: { showMessageBox: async (_window, options) => { box = options; return { response: 0 }; } } };
    vm.runInNewContext(fragment, context);
    assert.equal(deps.transportDependencies.bingDnsEnabled, mode === 'personal-test');
    assert.equal(deps.transportDependencies.bingDirectLeaseEnabled, mode === 'personal-test');
    assert.equal(await deps.confirm({ origin: 'https://www.bing.com', url, operation: 'web-document-requests', task: '公开查询',
      expiresAtMs: Date.now() + 10000, maxRequests: 1 }, { signal: new AbortController().signal }), true);
    assert.equal(box.detail.includes('阿里公共DNS'), mode === 'personal-test'); assert.equal(box.defaultId, 1);
    assert.equal(box.detail.includes('实际TLS连接和完整响应'), mode === 'personal-test');
  }
});

test('R3r Ali fixed ticket/query matches independently expected wire and forbids old Cloudflare/JSON requests', async t => {
  const expected = 'https://dns.alidns.com/dns-query?dns=' + Buffer.from('000001000001000000000001037777770462696e6703636f6d00000100010000291000000000000000', 'hex').toString('base64url');
  assert.equal(BING_DNS_URL, expected); assert.deepEqual(BING_DNS_PIN, { address: '223.5.5.5', family: 4 });
  for (const patch of [{ url: 'https://cloudflare-dns.com/dns-query?name=www.bing.com&type=A' },
    { url: expected.replace('dns=', 'name=') }, { pin: { address: '1.1.1.1', family: 4 } },
    { headers: { Accept: 'application/dns-json', 'Cache-Control': 'no-store' } }]) {
    const h = socketMock(); await assert.rejects(h.client.open({ ...await dnsInput(t), ...patch }), /invalid_request/);
    assert.equal(h.calls.requests.length, 0);
  }
});
test('R3r Ali resolver rejects legacy JSON even if HTTP response labels it as DNS wire', async t => {
  const p = await parent(t), h = fixture(p.scope, { chunk: bytes(answer()) });
  await assert.rejects(h.resolver.resolve('www.bing.com', p), /dns_alidns_denied/);
  assert.equal(h.requests.length, 1); assert.ok(h.bodies[0].chunk.every(v => v === 0));
});
for (const reason of ['untrusted_certificate', 'expired_certificate', 'not_yet_valid_certificate', 'hostname_mismatch',
  'connection_reset', 'timeout', 'protocol_error', 'peer_mismatch', 'identity_unverified', 'unknown'])
  test('R3r DNS transport retains only private TLS diagnosis: ' + reason, async t => {
    const p = await parent(t, url, false); let dns = 0, site = 0;
    const transport = createWebDocumentTransport({ scope: p.scope, bingDnsEnabled: true, resolveProxy: async () => 'DIRECT',
      proxyEnvironment: () => ({}), resolveHost: async () => { throw Error('no system fallback'); }, openResponse: async () => { site++; },
      bingDnsDependencies: { openResponse: async () => { dns++; throw tlsFailure('tls_error', reason); } } });
    assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
    const diagnostic = transport.diagnostics(); assert.equal(diagnostic.lastFailure, 'dns_alidns_failed');
    assert.equal(diagnostic.tlsReason, reason); assert.equal(readTlsFailure(diagnostic), reason);
    assert.equal(readTlsFailure(JSON.parse(JSON.stringify(diagnostic))), null); assert.equal(dns, 1); assert.equal(site, 0);
  });
test('R3r forged TLS properties cannot become DNS/transport diagnostics', async t => {
  const p = await parent(t, url, false);
  const transport = createWebDocumentTransport({ scope: p.scope, bingDnsEnabled: true, resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    bingDnsDependencies: { openResponse: async () => { throw { message: 'SECRET certificate', tlsReason: 'hostname_mismatch', code: 'ERR_TLS_CERT_ALTNAME_INVALID' }; } } });
  assert.equal(await transport.fetch({ id: token(3), mode: 'navigate', url }), null);
  const d = transport.diagnostics(); assert.equal(d.lastFailure, 'dns_alidns_failed'); assert.equal(readTlsFailure(d), null);
  assert.equal(d.tlsReason, undefined); assert.doesNotMatch(JSON.stringify(d), /SECRET|hostname_mismatch/);
});
