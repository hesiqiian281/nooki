'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWebRequestAuthorizer, searchURL, isWebRequestScope, MAX_RESPONSE_BYTES, MAX_TOTAL_BYTES } = require('./computer-web-request-scope');
const { createSemanticBrowserAuthorizer } = require('./computer-web-semantic-scope');
const { createWebDocumentTransport, takeWebDocumentResponse, approvedHeaders } = require('./computer-web-request-transport');
const { createBrowserHttpClient, createSemanticBrowserHttpClient } = require('./computer-browser-http');
const { readResponseFailure } = require('./computer-web-response-diagnostic');
const token = n => n.toString(16).padStart(48, '0'), url = 'https://example.com/';
const envelope = (patch = {}) => ({ requestId: token(1), task: '查找公开资料', url, search: null,
  maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000, ...patch });
const fields = (n = 1, patch = {}) => ({ id: token(n), mode: 'navigate', url, ...patch });
const issuer = options => createWebRequestAuthorizer({ current: () => true, confirm: async () => true, ...options });
const grant = patch => issuer().authorize(envelope(patch));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const turn = () => new Promise(done => setImmediate(done));
function fixture(scope, options = {}) {
  const calls = [], chunks = [], bodies = []; let closedCount = 0;
  const transport = createWebDocumentTransport({ scope, resolveProxy: async () => 'DIRECT',
    proxyEnvironment: () => ({}), resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
    openResponse: async input => {
      calls.push(input); const body = Buffer.from(options.text || '<html>public</html>'); chunks.push(body);
      const response = { statusCode: 200, responseHeaders: { 'content-type': ['text/html'], 'content-length': [String(body.length)] },
        body: { async *[Symbol.asyncIterator]() { yield body; } }, complete: () => true, close: () => { closedCount++; } };
      bodies.push(response); return response;
    }, ...options.dependencies });
  return { transport, calls, chunks, bodies, closedCount: () => closedCount };
}

for (const [label, patch, reason] of [
  ['302', { statusCode: 302 }, 'http_redirect'],
  ['403', { statusCode: 403 }, 'http_client_error'],
  ['429', { statusCode: 429 }, 'http_client_error'],
  ['503', { statusCode: 503 }, 'http_server_error'],
  ['204', { statusCode: 204 }, 'http_status'],
  ['bad status', { statusCode: 'SECRET' }, 'http_status'],
  ['missing headers', { responseHeaders: null }, 'invalid_headers'],
  ['header count', { responseHeaders: Object.fromEntries(Array.from({ length: 81 }, (_, n) => ['x-' + n, ['a']])) }, 'header_count'],
  ['duplicate critical header', { headers: { 'content-type': ['text/html', 'text/html'] } }, 'duplicate_header'],
  ['bad header name', { headers: { 'x_unsafe': ['a'] } }, 'invalid_headers'],
  ['injection', { headers: { 'x-safe': ['SECRET\r\nInjected: a'] } }, 'header_value'],
  ['long value', { headers: { 'x-safe': ['a'.repeat(1025)] } }, 'header_value'],
  ['aggregate budget', { headers: { connection: Array(16).fill('a'.repeat(1024)), vary: Array(16).fill('b'.repeat(1024)) } }, 'header_budget'],
  ['location', { headers: { location: ['https://SECRET.invalid/'] } }, 'redirect_header'],
  ['refresh', { headers: { refresh: ['0;url=SECRET'] } }, 'redirect_header'],
  ['download', { headers: { 'content-disposition': ['attachment; filename=SECRET'] } }, 'download_header'],
  ['gzip', { headers: { 'content-encoding': ['gzip'] } }, 'encoding_gzip'],
  ['br', { headers: { 'content-encoding': [' BR '] } }, 'encoding_br'],
  ['deflate', { headers: { 'content-encoding': ['deflate'] } }, 'encoding_deflate'],
  ['identity', { headers: { 'content-encoding': ['identity'] } }, 'encoding_identity'],
  ['unknown encoding', { headers: { 'content-encoding': ['SECRET, gzip'] } }, 'encoding_other'],
  ['unsafe MIME', { headers: { 'content-type': ['application/javascript;SECRET'] } }, 'content_type'],
  ['invalid length', { headers: { 'content-length': ['-1'] } }, 'content_length'],
  ['large length', { headers: { 'content-length': [String(MAX_RESPONSE_BYTES + 1)] } }, 'content_length'],
  ['incomplete interface', { complete: null }, 'response_interface'],
]) test('R3t exact response refusal ' + label + ' is secret-free and never reads body or retries', async () => {
  let reads = 0, closes = 0, opens = 0;
  const base = { 'content-type': ['text/html'] };
  const response = { statusCode: 200, responseHeaders: { ...base, ...patch.headers },
    body: { async *[Symbol.asyncIterator]() { reads++; assert.fail('denied response body was read'); } },
    complete: () => true, close: () => { closes++; }, ...patch };
  const h = fixture(await grant(), { dependencies: { openResponse: async () => { opens++; return response; } } });
  assert.equal(approvedHeaders(response) === null, reason !== 'response_interface');
  assert.equal(await h.transport.fetch(fields()), null);
  const diagnostic = h.transport.diagnostics();
  const expected = { responseReason: reason,
    ...(Number.isInteger(response.statusCode) && response.statusCode >= 100 && response.statusCode <= 599 ? { httpStatus: response.statusCode } : {}) };
  assert.deepEqual(readResponseFailure(diagnostic), expected);
  assert.equal(diagnostic.lastFailure, 'response_denied'); assert.equal(diagnostic.responseReason, reason);
  assert.equal(readResponseFailure(JSON.parse(JSON.stringify(diagnostic))), null);
  assert.doesNotMatch(JSON.stringify(diagnostic), /SECRET|Injected|cookie|filename/);
  assert.equal(diagnostic.retainedBytes, 0); assert.equal(diagnostic.closed, true);
  assert.equal(await h.transport.fetch(fields(2)), null); assert.equal(reads, 0); assert.equal(opens, 1); assert.equal(closes, 1);
});

test('R3t cancelled late response cannot publish a response refusal diagnostic', async () => {
  const entered = deferred(), pending = deferred(), scope = await grant(); let closes = 0, reads = 0;
  const h = fixture(scope, { dependencies: { openResponse: async () => { entered.resolve(); return pending.promise; } } });
  const fetching = h.transport.fetch(fields()); await entered.promise; scope.revoke();
  assert.equal(await fetching, null);
  pending.resolve({ statusCode: 403, responseHeaders: { 'content-type': ['text/html'] },
    body: { async *[Symbol.asyncIterator]() { reads++; } }, complete: () => true, close: () => { closes++; } });
  await turn();
  assert.equal(h.transport.diagnostics().lastFailure, 'stopped'); assert.equal(readResponseFailure(h.transport.diagnostics()), null);
  assert.equal(reads, 0); assert.equal(closes, 1); assert.equal(h.transport.diagnostics().nativePending, 0);
});

for (const [expected, dependencies] of [
  ['dns_denied', { resolveHost: async () => [{ address: '198.18.0.1', family: 4 }] }],
  ['dns_denied', { resolveHost: async () => [{ address: '1.1.1.1', family: 4 }, { address: '198.19.0.1', family: 4 }] }],
  ['dns_failed', { resolveHost: async () => { throw Error('private-resolver-details'); } }],
  ['proxy_denied', { resolveProxy: async () => 'SOCKS 127.0.0.1:7890' }],
  ['proxy_failed', { resolveProxy: async () => { throw Error('private-proxy-details'); } }],
  ['tls_identity', { openResponse: async () => { throw Error('tls_identity'); } }],
  ['request_failed', { openResponse: async () => { throw Error('private-network-details'); } }]
]) test('bounded network failure is typed, secret-free and stops without retry: ' + expected + ' ' + Object.keys(dependencies)[0], async () => {
  const h = fixture(await grant(), { dependencies });
  assert.equal(await h.transport.fetch(fields()), null);
  assert.equal(h.transport.diagnostics().lastFailure, expected);
  assert.equal(h.transport.diagnostics().closed, true);
  assert.doesNotMatch(JSON.stringify(h.transport.diagnostics()), /private-|198\.|7890/);
  assert.equal(await h.transport.fetch(fields(2)), null); assert.equal(h.calls.length, 0);
});

test('successful response has no network failure label; cancellation cannot impersonate DNS refusal', async () => {
  const successful = fixture(await grant()); assert(await successful.transport.fetch(fields()));
  assert.equal(successful.transport.diagnostics().lastFailure, null); successful.transport.close();
  const entered = deferred(), pending = deferred(), scope = await grant();
  const h = fixture(scope, { dependencies: { resolveHost: async () => { entered.resolve(); return pending.promise; } } });
  const fetching = h.transport.fetch(fields()); await entered.promise; scope.revoke();
  assert.equal(await fetching, null); assert.equal(h.transport.diagnostics().lastFailure, 'stopped');
  pending.resolve([{ address: '198.18.0.1', family: 4 }]); await turn(); assert.equal(h.calls.length, 0);
});
test('R3b1 separate online consent freezes exact site/search and excludes model/input/cookie/redirect grants', async () => {
  let proposal; const search = { path: '/search', query: '鲸鱼科普' }, raw = envelope({ search });
  const pending = deferred(), entered = deferred();
  const authorizer = issuer({ confirm: async value => { proposal = value; entered.resolve(); return pending.promise; } });
  const authorization = authorizer.authorize(raw); await entered.promise; search.query = 'changed'; raw.url = 'https://other.com/'; pending.resolve(true);
  const scope = await authorization; assert.ok(isWebRequestScope(scope)); assert.equal(isWebRequestScope({ ...scope }), false);
  assert.equal(proposal.url, url); assert.equal(proposal.search.query, '鲸鱼科普'); assert.equal(Object.isFrozen(proposal.search), true);
  assert.equal(proposal.network, true); assert.equal(proposal.input, false); assert.equal(proposal.modelUpload, false);
  assert.equal(proposal.cookies, false); assert.equal(proposal.redirects, false); assert.equal(proposal.maxRequests, 10);
  scope.revoke();
});
test('R3b1 invalid exact fields/limits/origin/search and nonboolean confirmations cannot authorize', async () => {
  let asked = 0; const a = issuer({ confirm: async () => { asked++; return true; } });
  for (const patch of [{ approved: true }, { requestId: { toString: () => token(1) } }, { maxSteps: 41 },
    { maxDurationSeconds: 601 }, { expiresAtMs: Date.now() + 700000 }, { task: '' }, { url: 'http://example.com/' },
    { search: { path: '/search', query: '密码' } }, { search: { path: '/search', query: 'public', approved: true } }])
    assert.equal(await a.authorize(envelope(patch)), null);
  assert.equal(asked, 0);
  for (const answer of [1, 'true', { approved: true }, false]) assert.equal(await issuer({ confirm: async () => answer }).authorize(envelope()), null);
});
test('R3b1 search is one canonical q value only, sensitive/ambiguous inputs fail closed', () => {
  assert.equal(searchURL(url, { path: '/search', query: '公开 资料' }), 'https://example.com/search?q=%E5%85%AC%E5%BC%80+%E8%B5%84%E6%96%99');
  for (const query of [' hello', 'hello ', '', 'x'.repeat(121), 'mail@host.com', '123456789', '付款', '验证码', 'API key',
    'https://elsewhere.com', 'public&q=secret', 'a\nsecret', 'cookie', 'account']) assert.equal(searchURL(url, { path: '/search', query }), null);
  for (const path of ['//elsewhere.com/', '/login', '/search?q=x', '/x/../search', '/%25search', '/search#fragment'])
    assert.equal(searchURL(url, { path, query: 'hello' }), null);
});
test('R3b1 cancelled confirmation cannot produce late grant or replay request', async () => {
  const pending = deferred(), entered = deferred(), a = issuer({ confirm: async () => { entered.resolve(); return pending.promise; } });
  const run = a.authorize(envelope()); await entered.promise;
  assert.equal(await a.authorize(envelope({ requestId: token(2) })), null);
  a.cancel(); assert.equal(await run, null); pending.resolve(true); await turn(); assert.equal(await a.authorize(envelope()), null);
});
test('R3b1 host invalidation/exceptions and original expiry disable issued authority', async () => {
  let current = true, now = 1000; const a = issuer({ current: () => current, now: () => now });
  const scope = await a.authorize(envelope({ expiresAtMs: 2000 })); assert.equal(scope.live(), true);
  now = 2000; assert.equal(scope.live(), false); assert.equal(scope.claimTransport(), false);
  assert.equal(await issuer({ current: () => { throw Error('locked'); } }).authorize(envelope()), null);
});
test('R3b1 navigation origin, exact search, request identity and budget cannot be expanded by model fields', async () => {
  const search = { path: '/search', query: 'public' }, scope = await grant({ maxSteps: 2, search });
  assert.equal(scope.issue(fields()), null); assert.equal(scope.claimTransport(), true); assert.equal(scope.claimTransport(), false);
  for (const patch of [{ url: 'https://elsewhere.com/' }, { method: 'POST' }, { mode: 'submit' }, { url: 'https://example.com/?q=other' },
    { url: 'https://example.com/login' }, { mode: 'search', url: 'https://example.com/search?q=other' }]) assert.equal(scope.issue(fields(1, patch)), null);
  assert.ok(scope.issue(fields())); assert.equal(scope.issue(fields()), null);
  assert.ok(scope.issue(fields(2, { mode: 'search', url: searchURL(url, search) })));
  assert.equal(scope.issue(fields(3)), null); assert.equal(scope.diagnostics().issued, 2); scope.revoke();
});
test('R3b1 offline/forged scope and duplicate transport cannot obtain network route', async () => {
  const a = createSemanticBrowserAuthorizer({ current: () => true, confirm: async () => true });
  const raw = envelope(); delete raw.search;
  const offline = await a.authorize(raw); assert.equal(createWebDocumentTransport({ scope: offline, resolveProxy: async () => 'DIRECT' }), null);
  assert.equal(createWebDocumentTransport({ scope: { live: () => true }, resolveProxy: async () => 'DIRECT' }), null);
  const scope = await grant(), h = fixture(scope); assert.ok(h.transport); assert.equal(fixture(scope).transport, null); h.transport.close(); offline.revoke();
});
test('R3b1 document bytes require public DNS and fixed no-cookie headers; caller mutation cannot change URL', async () => {
  const scope = await grant(), pending = deferred(), entered = deferred();
  const h = fixture(scope, { dependencies: { resolveProxy: async () => { entered.resolve(); return pending.promise; } } });
  const raw = fields(), fetching = h.transport.fetch(raw); await entered.promise; raw.url = 'https://elsewhere.com/'; pending.resolve('DIRECT');
  const result = await fetching; assert.ok(result); assert.equal(h.calls[0].url, url); assert.equal(h.calls[0].pin.address, '1.1.1.1');
  assert.deepEqual(h.calls[0].headers, { Accept: 'text/html', 'Cache-Control': 'no-store' });
  assert.equal(result.goalVerified, false); assert.equal(h.chunks[0].every(value => value === 0), true);
  assert.equal(result.headers['Set-Cookie'], undefined); assert.match(result.headers['Content-Security-Policy'], /script-src 'none'/);
  h.transport.close(); assert.equal(result.body.every(value => value === 0), true);
});
test('R3b1 response provenance is one-use bound to request/scope with body integrity, never goal evidence', async () => {
  const scope = await grant(), h = fixture(scope), result = await h.transport.fetch(fields());
  assert.equal(takeWebDocumentResponse({ ...result }, { scope, id: token(1), url }), null);
  assert.equal(takeWebDocumentResponse(result, { scope: await grant(), id: token(1), url }), null);
  assert.equal(takeWebDocumentResponse(result, { scope, id: token(2), url }), null);
  const taken = takeWebDocumentResponse(result, { scope, id: token(1), url }); assert.ok(taken); assert.equal(taken.goalVerified, false);
  assert.equal(taken.body.toString(), '<html>public</html>'); taken.body.fill(0);
  assert.equal(takeWebDocumentResponse(result, { scope, id: token(1), url }), null); assert.equal(result.body.every(value => value === 0), true);
  h.transport.close();
});
test('R3b1 changed or released body and revoked scope cannot provide document proof', async () => {
  for (const mode of ['mutated', 'released', 'cancelled']) {
    const scope = await grant(), h = fixture(scope), result = await h.transport.fetch(fields());
    if (mode === 'mutated') result.body[0] = 0;
    if (mode === 'released') result.release();
    if (mode === 'cancelled') scope.revoke();
    assert.equal(takeWebDocumentResponse(result, { scope, id: token(1), url }), null); h.transport.close();
  }
});
test('R3b1 a new fetch erases old retained response and only one bounded body remains', async () => {
  const h = fixture(await grant()), first = await h.transport.fetch(fields()), next = await h.transport.fetch(fields(2));
  assert.equal(first.body.every(value => value === 0), true); assert.equal(h.transport.diagnostics().retainedBytes, next.bytes);
  h.transport.close(); assert.equal(h.transport.diagnostics().retainedBytes, 0);
});
test('R3b1 DNS public/private mix, rebinding, unsupported proxy or changed PAC never publish bytes', async () => {
  for (const mode of ['private', 'mixed', 'rebinding', 'socks', 'route-change', 'ambient-proxy']) {
    let dnsReads = 0, pacReads = 0;
    const h = fixture(await grant(), { dependencies: {
      resolveHost: async () => { dnsReads++; return mode === 'private' ? [{ address: '127.0.0.1', family: 4 }]
        : mode === 'mixed' ? [{ address: '1.1.1.1', family: 4 }, { address: '10.0.0.1', family: 4 }]
          : [{ address: mode === 'rebinding' && dnsReads > 1 ? '8.8.8.8' : '1.1.1.1', family: 4 }]; },
      resolveProxy: async () => { pacReads++; return mode === 'socks' ? 'SOCKS 127.0.0.1:7890'
        : mode === 'route-change' && pacReads > 1 ? 'PROXY 127.0.0.1:7890' : 'DIRECT'; },
      proxyEnvironment: () => mode === 'ambient-proxy' ? { HTTPS_PROXY: 'http://elsewhere.com:7890' } : {} } });
    assert.equal(await h.transport.fetch(fields()), null); assert.equal(h.transport.diagnostics().closed, true);
    if (['private', 'mixed', 'socks', 'ambient-proxy'].includes(mode)) assert.equal(h.calls.length, 0);
    assert.equal(h.chunks.every(chunk => chunk.every(value => value === 0)), true);
  }
});
test('R3b1 redirect, download/compression, unsafe MIME, duplicated headers and invalid lengths are denied', () => {
  const headers = { 'content-type': ['text/html; charset=utf-8'], 'content-length': ['10'] };
  assert.ok(approvedHeaders({ statusCode: 200, responseHeaders: headers }));
  for (const patch of [{ location: ['https://example.com/'] }, { refresh: ['0'] }, { 'content-disposition': ['attachment'] },
    { 'content-encoding': ['gzip'] }, { 'content-type': ['application/javascript'] }, { 'content-length': ['9', '10'] },
    { 'Content-Length': ['10'] }, { 'content-length': ['-1'] }, { 'content-length': [String(MAX_RESPONSE_BYTES + 1)] },
    { 'x-danger': ['a\r\nb'] }]) assert.equal(approvedHeaders({ statusCode: 200, responseHeaders: { ...headers, ...patch } }), null);
  assert.equal(approvedHeaders({ statusCode: 302, responseHeaders: headers }), null);
});
test('R3g repeated discarded Bing headers are bounded and never forwarded/cookie-stored', async () => {
  const scope = await grant(), h = fixture(scope, { dependencies: { openResponse: async () => ({ statusCode: 200,
    responseHeaders: { 'content-type': ['text/html; charset=utf-8'], 'set-cookie': ['secret=a', 'secret=b'],
      vary: ['Accept-Encoding', 'User-Agent'], connection: ['keep-alive', 'close'] },
    body: { async *[Symbol.asyncIterator]() { yield Buffer.from('<html>public</html>'); } }, complete: () => true, close() {} }) } });
  const result = await h.transport.fetch(fields()); assert(result);
  assert.doesNotMatch(JSON.stringify(result.headers), /secret|cookie|vary|connection|User-Agent/);
  assert.match(result.headers['Content-Security-Policy'], /script-src 'none'/); h.transport.close();
});
test('R3g discarded-header repetition never permits critical duplicates, injection or oversized headers', () => {
  const base = { 'content-type': ['text/html'] };
  for (const patch of [{ 'set-cookie': Array(17).fill('a') }, { vary: ['a\r\nInjected: yes'] },
    { 'content-type': ['text/html', 'text/html'] }, { 'content-length': ['1', '1'] },
    { connection: Array(16).fill('a'.repeat(1024)), vary: Array(16).fill('b'.repeat(1024)) }])
    assert.equal(approvedHeaders({ statusCode: 200, responseHeaders: { ...base, ...patch } }), null);
});
test('R3b1 streaming body caps declared/actual/cumulative bytes and requires complete message', async () => {
  for (const mode of ['oversize', 'mismatch', 'incomplete', 'total']) {
    let calls = 0;
    const h = fixture(await grant(), { dependencies: { openResponse: async () => {
      calls++; const size = mode === 'oversize' ? MAX_RESPONSE_BYTES + 1 : mode === 'total' ? MAX_RESPONSE_BYTES : 10;
      return { statusCode: 200, responseHeaders: { 'content-type': ['text/html'],
        ...(mode === 'mismatch' ? { 'content-length': ['11'] } : {}) },
      body: { async *[Symbol.asyncIterator]() { yield Buffer.alloc(size, 97); } }, complete: () => mode !== 'incomplete', close() {} };
    } } });
    if (mode === 'total') for (let i = 1; i <= MAX_TOTAL_BYTES / MAX_RESPONSE_BYTES; i++) assert.ok(await h.transport.fetch(fields(i)));
    assert.equal(await h.transport.fetch(fields(mode === 'total' ? 5 : 1)), null);
    assert.equal(h.transport.diagnostics().retainedBytes, 0); assert.equal(h.transport.diagnostics().closed, true); assert.ok(calls > 0);
  }
});
test('R3b1 cancellation while DNS hangs returns immediately, retains pending count, never opens network late', async () => {
  const scope = await grant(), pending = deferred(), entered = deferred();
  const h = fixture(scope, { dependencies: { resolveHost: async () => { entered.resolve(); return pending.promise; } } });
  const fetching = h.transport.fetch(fields()); await entered.promise; scope.revoke();
  assert.equal(await fetching, null); assert.equal(h.transport.diagnostics().nativePending, 1);
  assert.equal(await h.transport.fetch(fields(2)), null);
  pending.resolve([{ address: '1.1.1.1', family: 4 }]); await turn(); assert.equal(h.calls.length, 0); assert.equal(h.transport.diagnostics().nativePending, 0);
});
test('R3b1 late native HTTP result is closed after cancellation, no automatic successor or retry', async () => {
  const pending = deferred(), entered = deferred(); let closes = 0;
  const h = fixture(await grant(), { dependencies: { openResponse: async () => { entered.resolve(); return pending.promise; } } });
  const fetching = h.transport.fetch(fields()); await entered.promise; h.transport.close(); assert.equal(await fetching, null);
  assert.equal(h.transport.diagnostics().nativePending, 1); pending.resolve({ close: () => { closes++; } }); await turn();
  assert.equal(closes, 1); assert.equal(h.transport.diagnostics().nativePending, 0);
});
test('R3b1 cancellation of stalled body wipes late chunks and closes owned response', async () => {
  const part = deferred(), entered = deferred(); let closes = 0;
  const h = fixture(await grant(), { dependencies: { openResponse: async () => ({ statusCode: 200,
    responseHeaders: { 'content-type': ['text/html'] }, complete: () => true, close: () => { closes++; },
    body: { [Symbol.asyncIterator]: () => ({ next: async () => { entered.resolve(); return part.promise; } }) } }) } });
  const fetching = h.transport.fetch(fields()); await entered.promise; h.transport.close(); assert.equal(await fetching, null);
  const chunk = Buffer.from('private'); part.resolve({ done: false, value: chunk }); await turn();
  assert.equal(chunk.every(value => value === 0), true); assert.equal(closes, 1);
});
test('R3b1 concurrent fetch stops rather than queuing overlapping requests', async () => {
  const pending = deferred(), entered = deferred();
  const h = fixture(await grant(), { dependencies: { resolveProxy: async () => { entered.resolve(); return pending.promise; } } });
  const run = h.transport.fetch(fields()); await entered.promise;
  assert.equal(await h.transport.fetch(fields(2)), null); assert.equal(await run, null); pending.resolve('DIRECT'); await turn(); assert.equal(h.calls.length, 0);
});
function socketFixture(semantic = true, options = {}) {
  const calls = { requests: [], tls: [], proxy: [] };
  const dependencies = { httpsRequest(config, respond) {
    calls.requests.push(config); const request = new EventEmitter(); request.destroy = () => {};
    request.end = () => config.agent.createConnection({}, error => {
      if (error) { request.emit('error', error); return; }
      const res = new EventEmitter(); res.destroy = () => {}; res.complete = true; res.statusCode = 200;
      res.rawHeaders = ['Content-Type', 'text/html', 'Content-Length', '0']; queueMicrotask(() => respond(res));
    }); return request;
  }, tlsConnect(config) {
    calls.tls.push(config); const socket = new EventEmitter(); socket.destroy = () => {};
    socket.authorized = options.authorized ?? true; socket.remoteAddress = options.peer || config.socket?.remoteAddress || config.host;
    socket.remotePort = config.socket?.remotePort || config.port;
    socket.getPeerCertificate = () => ({ subjectaltname: 'DNS:' + (options.cert || 'example.com') });
    queueMicrotask(() => socket.emit('secureConnect')); return socket;
  }, httpRequest(config) {
    calls.proxy.push(config); const request = new EventEmitter(); request.destroy = () => {};
    request.end = () => { const socket = { remoteAddress: config.hostname, remotePort: config.port, destroy() {} };
      queueMicrotask(() => request.emit('connect', { statusCode: 200 }, socket, Buffer.alloc(0))); }; return request;
  } };
  return { calls, client: (semantic ? createSemanticBrowserHttpClient : createBrowserHttpClient)(dependencies) };
}
async function httpInput() {
  const search = { path: '/search', query: '鲸鱼科普' }, scope = await grant({ search }); scope.claimTransport();
  const target = searchURL(url, search), ticket = scope.issue(fields(1, { mode: 'search', url: target }));
  return { scope, input: { url: target, ticket, pin: { address: '1.1.1.1', family: 4 }, route: { kind: 'direct' },
    headers: { Accept: 'text/html', 'Cache-Control': 'no-store' }, deadlineMs: Date.now() + 3000 } };
}
test('R3b1 approved query reaches pinned HTTP path with TLS hostname, not cookie/credentials', async () => {
  const { scope, input } = await httpInput(), h = socketFixture(), response = await h.client.open(input); response.close();
  assert.equal(h.calls.requests[0].path, '/search?q=%E9%B2%B8%E9%B1%BC%E7%A7%91%E6%99%AE');
  assert.equal(h.calls.tls[0].host, '1.1.1.1'); assert.equal(h.calls.tls[0].servername, 'example.com');
  assert.equal(h.calls.tls[0].rejectUnauthorized, true); assert.equal(h.calls.requests[0].headers.Cookie, undefined);
  await assert.rejects(h.client.open(input)); assert.equal(h.calls.requests.length, 1); scope.revoke();
});
test('R3b1 forged/changed HTTP tickets and legacy query requests cannot open a socket', async () => {
  const { scope, input } = await httpInput();
  for (const variant of [{ ...input, ticket: { ...input.ticket } }, { ...input, url: input.url + '&x=1' }]) {
    const h = socketFixture(); await assert.rejects(h.client.open(variant)); assert.equal(h.calls.requests.length, 0);
  }
  const old = socketFixture(false); await assert.rejects(old.client.open(input)); assert.equal(old.calls.requests.length, 0); scope.revoke();
});
test('R3b1 semantic low-level TLS mismatches/private peers are refused with no bypass', async () => {
  for (const options of [{ authorized: false }, { cert: 'elsewhere.com' }, { peer: '10.0.0.1' }]) {
    const { scope, input } = await httpInput(), h = socketFixture(true, options);
    await assert.rejects(h.client.open(input)); assert.equal(h.calls.requests.length, 1); scope.revoke();
  }
});
test('R3b1 semantic HTTP CONNECT preserves checked literal IP and hostname TLS identity', async () => {
  const { scope, input } = await httpInput(), h = socketFixture();
  const response = await h.client.open({ ...input, route: { kind: 'http-connect', host: '127.0.0.1', port: 7890 } }); response.close();
  assert.equal(h.calls.proxy[0].path, '1.1.1.1:443'); assert.equal(h.calls.proxy[0].headers['Proxy-Authorization'], undefined);
  assert.equal(h.calls.tls[0].servername, 'example.com'); scope.revoke();
});
test('R3b1 remains host foundation, not production browser route, model tool or package dependency', () => {
  const fs = require('node:fs'), path = require('node:path');
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.doesNotMatch(main, /require\(['"]\.\/computer-web-request/);
  const capabilities = fs.readFileSync(path.join(__dirname, 'computer-capabilities.js'), 'utf8');
  assert.match(capabilities, /unsupported/);
  assert.equal(require('../package.json').dependencies?.['playwright-core'], undefined);
});

test('R3b1 low-level HTTP independently closes on scope revocation even without caller AbortSignal', async () => {
  const { scope, input } = await httpInput(); let destroys = 0;
  const client = createSemanticBrowserHttpClient({ httpsRequest() {
    const req = new EventEmitter(); req.end = () => {}; req.destroy = () => { destroys++; }; return req;
  } });
  const opening = client.open(input); scope.revoke();
  await assert.rejects(opening, /cancelled/); assert.equal(destroys, 1);
});

test('R3b1 low-level request cannot extend scope deadline or supply origin credentials', async () => {
  for (const variant of ['deadline', 'headers']) {
    const { scope, input } = await httpInput(), h = socketFixture();
    const raw = variant === 'deadline' ? { ...input, deadlineMs: Date.now() + 20000 }
      : { ...input, headers: { ...input.headers, Authorization: 'secret' } };
    await assert.rejects(h.client.open(raw)); assert.equal(h.calls.requests.length, 0); scope.revoke();
  }
});

test('R3b1 streamed chunk count cannot allocate unbounded arrays with zero byte bodies', async () => {
  const { MAX_CHUNKS } = require('./computer-web-request-transport');
  const h = fixture(await grant(), { dependencies: { openResponse: async () => ({ statusCode: 200,
    responseHeaders: { 'content-type': ['text/html'] }, complete: () => true, close() {},
    body: { async *[Symbol.asyncIterator]() { for (let i = 0; i <= MAX_CHUNKS; i++) yield Buffer.alloc(0); } } }) } });
  assert.equal(await h.transport.fetch(fields()), null); assert.equal(h.transport.diagnostics().closed, true);
});
