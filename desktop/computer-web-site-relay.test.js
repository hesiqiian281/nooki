'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWebRequestAuthorizer, isWebRequestScope } = require('./computer-web-request-scope');
const { createWebSiteAuthorizer, isWebSiteScope, readWebSiteBinding, takeWebSiteHttpTicket,
  readWebSiteTicket, LIMITS } = require('./computer-web-site-scope');
const { createWebSiteTransport, takeWebSiteResponse, responseHeaders, attachWebSiteRelay, siteContextOptions } = require('./computer-web-site-relay');
const { createWebSiteHttpClient, createSemanticBrowserHttpClient, createBrowserHttpClient } = require('./computer-browser-http');
const root = 'https://example.com/';
const manifest = () => [{ url: root, type: 'document' }, { url: root + 'app.js', type: 'script' },
  { url: root + 'app.css', type: 'stylesheet' }, { url: root + 'data', type: 'fetch' }];
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function network(options = {}) {
  return createWebRequestAuthorizer({ confirm: async () => true, current: () => true, now: options.now || Date.now })
    .authorize({ requestId: 'a'.repeat(48), task: 'Owned site fixture', url: root, search: null,
      maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: (options.now || Date.now)() + 60000 });
}
async function fixture(options = {}) {
  const net = await network(options), proposals = [], responses = [], calls = [];
  const authorizer = createWebSiteAuthorizer({ current: () => true, now: options.now || Date.now,
    confirm: async value => { proposals.push(value); return true; } });
  const scope = await authorizer.authorize({ networkScope: net, resources: options.resources || manifest() });
  const transport = createWebSiteTransport({ scope, resolveProxy: async () => 'DIRECT',
    resolveHost: async () => [{ address: '1.1.1.1', family: 4 }], proxyEnvironment: () => ({}),
    openResponse: async args => {
      assert.equal(takeWebSiteHttpTicket(args.ticket, args.url), args.url); calls.push(args);
      const type = readWebSiteTicket(args.ticket).type;
      const mime = { document: 'text/html', script: 'application/javascript', stylesheet: 'text/css', fetch: 'application/json' }[type];
      const response = { statusCode: 200, responseHeaders: { 'content-type': [mime], 'content-length': ['2'] },
        body: (async function* () { yield Buffer.from('{}'); })(), complete: () => true, close() { this.closed = true; } };
      responses.push(response); return response;
    }, ...options });
  return { scope, net, authorizer, proposals, transport, responses, calls };
}
test('site scope is independent, native proposal has exact resources and no implicit model/input permission', async () => {
  const h = await fixture();
  try {
    assert(isWebSiteScope(h.scope)); assert(!isWebRequestScope(h.scope)); assert(!isWebSiteScope(h.net));
    assert.equal(readWebSiteBinding(h.net), null);
    assert.equal(readWebSiteBinding({ live() { throw Error('must not run'); } }), null);
    const p = h.proposals[0]; assert.equal(p.operation, 'web-script-site-session'); assert.equal(p.javaScript, true);
    for (const key of ['input', 'submission', 'cookies', 'modelUpload', 'existingBrowserProfile', 'redirects']) assert.equal(p[key], false);
    assert.equal(p.automaticUnknownRequests, 'stop-before-send'); assert.equal(p.limits.maxConcurrent, 4);
    assert.deepEqual(p.resources, manifest()); assert(Object.isFrozen(p.resources));
    assert.equal(isWebSiteScope(JSON.parse(JSON.stringify(h.scope))), false);
    assert.equal(await h.authorizer.authorize({ networkScope: h.net, resources: manifest() }), null);
    assert.equal(createWebSiteTransport({ scope: h.net, resolveProxy: async () => 'DIRECT' }), null);
    assert.equal(createWebSiteTransport({ scope: h.scope, resolveProxy: async () => 'DIRECT' }), null);
    assert.equal(h.net.claimTransport(), false);
  } finally { h.transport.close(); }
});

test('default site relay forwards main-owned HTTP dependencies instead of silently using native public TLS', async () => {
  let requests = 0, connections = 0;
  const h = await fixture({ openResponse: undefined, httpDependencies: {
    httpsRequest(options, callback) {
      requests++; const request = new EventEmitter(); request.destroy = () => {};
      request.end = () => options.agent.createConnection({}, error => {
        if (error) { request.emit('error', error); return; }
        const response = new EventEmitter(); response.destroy = () => {}; response.complete = true;
        response.statusCode = 200; response.rawHeaders = ['Content-Type', 'text/html', 'Content-Length', '2'];
        response[Symbol.asyncIterator] = async function* () { yield Buffer.from('{}'); }; callback(response);
      }); return request;
    },
    tlsConnect(options) {
      connections++; assert.equal(options.host, '1.1.1.1'); assert.equal(options.rejectUnauthorized, true);
      const socket = new EventEmitter(); socket.destroy = () => {};
      Object.assign(socket, { authorized: true, remoteAddress: '1.1.1.1', remotePort: 443,
        getPeerCertificate: () => ({ subjectaltname: 'DNS:example.com' }) });
      queueMicrotask(() => socket.emit('secureConnect')); return socket;
    },
  } });
  try {
    const response = await h.transport.fetch(root, 'document'); assert(response, JSON.stringify(h.transport.diagnostics()));
    const receipt = takeWebSiteResponse(response, { scope: h.scope, url: root, type: 'document' });
    assert.equal(receipt.body.toString(), '{}'); receipt.body.fill(0);
    assert.equal(requests, 1); assert.equal(connections, 1); assert.equal(h.transport.diagnostics().nativePending, 0);
  } finally { h.transport.close(); }
});
test('automatic bootstrap grant is explicit and admits only canonical same-origin GET asset types within budget', async () => {
  const net = await network(); let proposal;
  const authorize = createWebSiteAuthorizer({ current: () => true, confirm: async p => { proposal = p; return true; } });
  for (const automaticAssets of [true, false, 'all', 'same-origin']) assert.equal(await authorize.authorize({ networkScope: net,
    resources: [{ url: root, type: 'document' }], automaticAssets }), null);
  const scope = await authorize.authorize({ networkScope: net, resources: [{ url: root, type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1' });
  try {
    assert(scope); assert.equal(proposal.exactManifestOnly, false); assert.equal(proposal.modelUpload, false);
    assert.deepEqual(proposal.automaticTypes, ['script', 'stylesheet', 'fetch']);
    for (const [url, type] of [[root + 'app.js?q=SECRET', 'script'], ['https://elsewhere.com/x.js', 'script'],
      [root + 'login', 'fetch'], [root + 'other', 'document'], [root + 'code', 'worker'], [root + 'x.png', 'image']]) assert.equal(scope.admit(url, type), false);
    assert(scope.admit(root + 'data', 'fetch')); assert.equal(scope.admit(root + 'data', 'script'), false);
    for (let i = 0; i < 62; i++) assert(scope.admit(root + `script${i}.js`, 'script'));
    assert.equal(scope.admit(root + 'overflow.js', 'script'), false); assert.equal(scope.diagnostics().admitted, 64);
    assert(scope.ignoresOptional('image')); assert.equal(scope.ignoresOptional('document'), false);
  } finally { scope.revoke(); }
});
test('manifest snapshot cannot be changed after confirmation starts', async () => {
  const net = await network(), hold = deferred(), resources = manifest();
  const authorizer = createWebSiteAuthorizer({ current: () => true, confirm: () => hold.promise });
  const pending = authorizer.authorize({ networkScope: net, resources }); await tick();
  resources[1].url = root + 'other.js'; resources.push({ url: root + 'x', type: 'fetch' }); hold.resolve(true);
  const scope = await pending;
  try { assert(scope.resource(root + 'app.js', 'script')); assert.equal(scope.resource(root + 'other.js', 'script'), null); }
  finally { scope.revoke(); }
});
test('invalid/cross-origin/credential/query/sensitive/duplicate/type manifests do not ask native consent', async () => {
  const net = await network(); let prompts = 0;
  const authorizer = createWebSiteAuthorizer({ current: () => true, confirm: async () => { prompts++; return true; } });
  const badRows = [{ url: 'http://example.com/a.js', type: 'script' }, { url: 'https://elsewhere.com/a.js', type: 'script' },
    { url: root + 'a.js?v=1', type: 'script' }, { url: root + 'login', type: 'fetch' },
    { url: 'https://127.0.0.1/a.js', type: 'script' }, { url: 'https://u:p@example.com/a.js', type: 'script' },
    { url: root + 'a.js', type: 'worker' }, { url: root, type: 'script' }, { url: root + 'a.js', type: 'script', extra: true }];
  for (const row of badRows) assert.equal(await authorizer.authorize({ networkScope: net, resources: [manifest()[0], row] }), null);
  for (const resources of [[], manifest().slice(1), [manifest()[0]], Array(65).fill(manifest()[1])]) {
    assert.equal(await authorizer.authorize({ networkScope: net, resources }), null);
  }
  assert.equal(prompts, 0); net.revoke();
});
test('decline never upgrades old grant; cancelled native dialog occupies until original settles', async () => {
  const net = await network(), next = await network(), hold = deferred(); let prompts = 0;
  const authorizer = createWebSiteAuthorizer({ current: () => true, confirm: () => { prompts++; return hold.promise; } });
  const pending = authorizer.authorize({ networkScope: net, resources: manifest() }); await tick(); authorizer.cancel();
  assert.equal(await pending, null);
  assert.equal(await authorizer.authorize({ networkScope: next, resources: manifest() }), null); assert.equal(prompts, 1);
  hold.resolve(true); await tick();
  const later = authorizer.authorize({ networkScope: next, resources: manifest() });
  const scope = await later; assert(scope); scope.revoke(); net.revoke();
  const deniedNet = await network();
  assert.equal(await createWebSiteAuthorizer({ current: () => true, confirm: async () => false })
    .authorize({ networkScope: deniedNet, resources: manifest() }), null);
  assert.equal(isWebSiteScope(deniedNet), false); deniedNet.revoke();
});
test('parent revocation/current-task change/original expiry invalidates site tickets and no late authority', async () => {
  let clock = Date.now(), current = true;
  const net = await network({ now: () => clock });
  const scope = await createWebSiteAuthorizer({ current: () => current, now: () => clock, confirm: async () => true })
    .authorize({ networkScope: net, resources: manifest() });
  assert(scope.claimRelay()); const ticket = scope.issue(root, 'document'); assert(ticket);
  current = false; assert.equal(readWebSiteTicket(ticket), null); current = true;
  assert.equal(scope.live(), false); // switching back cannot resurrect a cancelled task
  clock += 60001; assert.equal(scope.live(), false); assert.equal(takeWebSiteHttpTicket(ticket, root), null); scope.revoke();
  const h = await fixture(); h.net.revoke(); assert.equal(h.scope.live(), false); assert.equal(h.transport.diagnostics().closed, true);
});
test('readonly transport already claimed cannot be converted into a site session', async () => {
  const net = await network(); assert(net.claimTransport());
  const scope = await createWebSiteAuthorizer({ current: () => true, confirm: async () => true })
    .authorize({ networkScope: net, resources: manifest() });
  assert.equal(scope, null); net.revoke();
});
test('total bytes are charged across resources and all retained responses are wiped on budget failure', async () => {
  const resources = [...manifest(), { url: root + 'extra.js', type: 'script' }];
  const h = await fixture({ resources, openResponse: async args => ({ statusCode: 200,
    responseHeaders: { 'content-type': [{ document: 'text/html', script: 'application/javascript', stylesheet: 'text/css', fetch: 'application/json' }[readWebSiteTicket(args.ticket).type]] },
    body: (async function* () { yield Buffer.alloc(LIMITS.maxResponseBytes, 32); })(), complete: () => true, close() {} }) });
  const retained = [];
  for (const row of resources.slice(0, 4)) retained.push(await h.transport.fetch(row.url, row.type));
  assert(retained.every(Boolean)); assert.equal(h.transport.diagnostics().totalBytes, LIMITS.maxTotalBytes);
  assert.equal(await h.transport.fetch(resources[4].url, 'script'), null);
  assert.equal(h.transport.diagnostics().lastFailure, 'site_body_budget');
  assert(retained.every(row => row.body.every(byte => byte === 0))); assert.equal(h.transport.diagnostics().retainedResponses, 0);
});
test('all four resource types traverse actual relay executor and private one-use response proofs', async () => {
  const h = await fixture();
  try {
    for (const row of manifest()) {
      const response = await h.transport.fetch(row.url, row.type); assert(response);
      assert.equal(takeWebSiteResponse({ ...response }, { scope: h.scope, ...row }), null);
      const receipt = takeWebSiteResponse(response, { scope: h.scope, ...row }); assert(receipt);
      assert.equal(receipt.body.toString(), '{}'); assert(response.body.every(byte => byte === 0));
      assert.equal(takeWebSiteResponse(response, { scope: h.scope, ...row }), null);
      assert.equal(receipt.headers['set-cookie'], undefined);
      if (row.type === 'document') assert(receipt.headers['content-security-policy'].includes("worker-src 'none'"));
      receipt.body.fill(0);
    }
    assert.equal(h.calls.length, 4); assert.equal(h.transport.diagnostics().totalBytes, 8);
    for (const args of h.calls) assert.deepEqual(Object.keys(args).sort(), ['deadlineMs', 'headers', 'pin', 'route', 'signal', 'ticket', 'url']);
    assert(h.responses.every(row => row.closed));
    assert.equal(await h.transport.fetch(root, 'document'), null); assert.equal(h.transport.diagnostics().lastFailure, 'site_request_denied');
  } finally { h.transport.close(); }
});
test('mutated response buffer cannot become fulfilled document; close wipes retained assets', async () => {
  const h = await fixture(), response = await h.transport.fetch(root, 'document');
  response.body[0] = 7; assert.equal(takeWebSiteResponse(response, { scope: h.scope, url: root, type: 'document' }), null);
  h.transport.close(); assert(response.body.every(byte => byte === 0)); assert.equal(h.transport.diagnostics().retainedResponses, 0);
});
for (const [name, patch, failure] of [
  ['private DNS', { resolveHost: async () => [{ address: '127.0.0.1', family: 4 }] }, 'site_dns_denied'],
  ['proxy environment mismatch', { proxyEnvironment: () => ({ HTTPS_PROXY: 'http://elsewhere.com:7890' }) }, 'site_proxy_denied'],
  ['upstream failure', { openResponse: async () => { throw Error('SECRET_PROXY_ERROR'); } }, 'site_request_failed'],
]) test('relay fails closed without fallback: ' + name, async () => {
  const h = await fixture(patch); assert.equal(await h.transport.fetch(root, 'document'), null);
  assert.equal(h.transport.diagnostics().lastFailure, failure); assert.equal(JSON.stringify(h.transport.diagnostics()).includes('SECRET'), false);
});
test('DNS/proxy changes after body stop before releasing a response', async () => {
  for (const kind of ['dns', 'proxy']) {
    let calls = 0;
    const h = await fixture(kind === 'dns' ? { resolveHost: async () => [{ address: ++calls === 1 ? '1.1.1.1' : '8.8.8.8', family: 4 }] }
      : { resolveProxy: async () => ++calls === 1 ? 'DIRECT' : 'PROXY 127.0.0.1:7890' });
    assert.equal(await h.transport.fetch(root, 'document'), null); assert.equal(h.transport.diagnostics().lastFailure, 'site_network_changed');
  }
});
test('header/MIME/redirect/compression constraints are not widened by script permission', () => {
  const good = { statusCode: 200, responseHeaders: { 'content-type': ['application/javascript; charset=utf-8'] } };
  assert(responseHeaders(good, 'script'));
  for (const patch of [ { statusCode: 302 }, { responseHeaders: { 'content-type': ['text/html'] } },
    { responseHeaders: { ...good.responseHeaders, 'content-encoding': ['gzip'] } },
    { responseHeaders: { ...good.responseHeaders, location: [root] } },
    { responseHeaders: { ...good.responseHeaders, refresh: ['0;url=' + root] } },
    { responseHeaders: { ...good.responseHeaders, 'content-length': ['3'], 'transfer-encoding': ['chunked'] } },
    { responseHeaders: { ...good.responseHeaders, 'Content-Type': ['application/javascript'] } },
    { responseHeaders: { ...good.responseHeaders, 'content-type': ['application/javascript', 'text/html'] } },
    { responseHeaders: { ...good.responseHeaders, 'content-type': ['application/javascript; charset=gbk'] } },
  ]) assert.equal(responseHeaders({ ...good, ...patch }, 'script'), null);
});
test('HTTP 302 does not follow even an already manifest-listed destination', async () => {
  let opens = 0;
  const h = await fixture({ openResponse: async () => { opens++; return { statusCode: 302,
    responseHeaders: { location: [root + 'app.js'] }, close() {} }; } });
  assert.equal(await h.transport.fetch(root, 'document'), null); assert.equal(opens, 1);
  assert.equal(h.transport.diagnostics().lastFailure, 'site_response_denied');
});
test('cancel while native DNS pending returns promptly but retains actual native occupancy', async () => {
  const hold = deferred(); const h = await fixture({ resolveHost: () => hold.promise });
  const pending = h.transport.fetch(root, 'document'); await tick(); h.transport.close();
  assert.equal(await pending, null); assert.equal(h.transport.diagnostics().nativePending, 1);
  hold.resolve([{ address: '1.1.1.1', family: 4 }]); await tick();
  assert.equal(h.transport.diagnostics().nativePending, 0); assert.equal(h.calls.length, 0);
});
test('late open response after cancellation is closed, never read or retried', async () => {
  const hold = deferred(); let closes = 0, reads = 0;
  const h = await fixture({ openResponse: () => hold.promise }), pending = h.transport.fetch(root, 'document');
  await tick(); h.transport.close(); assert.equal(await pending, null); assert.equal(h.transport.diagnostics().nativePending, 1);
  hold.resolve({ close() { closes++; }, get body() { reads++; throw Error('no read'); } }); await tick();
  assert.equal(closes, 1); assert.equal(reads, 0); assert.equal(h.transport.diagnostics().nativePending, 0);
});
test('parallel request occupancy is bounded and unknown query GETs never reach DNS', async () => {
  const hold = deferred(), h = await fixture({ resolveHost: () => hold.promise });
  const pending = manifest().map(row => h.transport.fetch(row.url, row.type)); await tick();
  assert.equal(h.transport.diagnostics().nativePending, 4);
  assert.equal(await h.transport.fetch(root + 'unlisted', 'fetch'), null);
  assert.equal(h.transport.diagnostics().lastFailure, 'site_concurrency_denied');
  await Promise.all(pending); hold.resolve([{ address: '1.1.1.1', family: 4 }]); await tick();
  assert.equal(h.transport.diagnostics().nativePending, 0); assert.equal(h.calls.length, 0);
  const other = await fixture(); assert.equal(await other.transport.fetch(root + 'data?text=SECRET', 'fetch'), null);
  assert.equal(other.calls.length, 0);
});
test('per-response byte, declared length, UTF8 and completeness guards prevent fulfill', async () => {
  for (const mode of ['large', 'length', 'utf8', 'complete']) {
    let closed = 0;
    const h = await fixture({ openResponse: async () => ({ statusCode: 200,
      responseHeaders: { 'content-type': ['text/html'], ...(mode === 'length' ? { 'content-length': ['5'] } : {}) },
      body: (async function* () { yield mode === 'large' ? Buffer.alloc(LIMITS.maxResponseBytes + 1) : mode === 'utf8' ? Buffer.from([0xff]) : Buffer.from('a'); })(),
      complete: () => mode !== 'complete', close() { closed++; } }) });
    assert.equal(await h.transport.fetch(root, 'document'), null); assert.equal(closed, 1);
  }
});
test('actual low-level site client consumes a branded ticket once with pinned TLS and exact asset Accept', async () => {
  const net = await network(), scope = await createWebSiteAuthorizer({ current: () => true, confirm: async () => true })
    .authorize({ networkScope: net, resources: manifest() }); assert(scope.claimRelay());
  const ticket = scope.issue(root + 'app.js', 'script'); let requests = 0, tlsConfig, config;
  const client = createWebSiteHttpClient({
    httpsRequest(options, callback) {
      requests++; config = options; const request = new EventEmitter(); request.destroy = () => {};
      request.end = () => options.agent.createConnection({}, error => {
        if (error) { request.emit('error', error); return; }
        const response = new EventEmitter(); response.destroy = () => {}; response.complete = true;
        response.statusCode = 200; response.rawHeaders = ['Content-Type', 'application/javascript']; callback(response);
      }); return request;
    },
    tlsConnect(options) {
      tlsConfig = options; const socket = new EventEmitter(); socket.destroy = () => {};
      Object.assign(socket, { authorized: true, remoteAddress: '1.1.1.1', remotePort: 443,
        getPeerCertificate: () => ({ subjectaltname: 'DNS:example.com' }) }); queueMicrotask(() => socket.emit('secureConnect')); return socket;
    } });
  const args = { url: root + 'app.js', ticket, pin: { address: '1.1.1.1', family: 4 }, route: { kind: 'direct' },
    headers: { Accept: 'application/javascript', 'Cache-Control': 'no-store' }, deadlineMs: Date.now() + 2000 };
  try {
    const response = await client.open(args); response.close(); assert.equal(requests, 1);
    assert.equal(tlsConfig.host, '1.1.1.1'); assert.equal(tlsConfig.servername, 'example.com');
    assert.equal(config.method, 'GET'); assert.equal(config.headers.Cookie, undefined);
    assert.equal(config.headers['Accept-Encoding'], 'identity');
    await assert.rejects(client.open(args), /invalid_request/); assert.equal(requests, 1);
    for (const factory of [createSemanticBrowserHttpClient, createBrowserHttpClient]) {
      await assert.rejects(factory().open(args), /invalid_request/);
    }
    await assert.rejects(client.open({ ...args, ticket: {} }), /invalid_request/);
  } finally { scope.revoke(); }
});
function routeFixture(overrides = {}) {
  const frame = {}, request = { url: () => root, method: () => 'GET', postData: () => null,
    resourceType: () => 'document', isNavigationRequest: () => true, frame: () => frame, ...overrides };
  const calls = { aborted: 0, fulfilled: 0 };
  return { frame, calls, route: { request: () => request, abort: async () => { calls.aborted++; },
    fulfill: async () => { calls.fulfilled++; } } };
}

test('freeze burns bootstrap tickets and rejects even known same-origin GET before upstream', async () => {
  const h = await fixture(), context = new EventEmitter(), r = routeFixture(); let handler;
  context.routeWebSocket = async () => {}; context.route = async (_, fn) => { handler = fn; };
  const relay = await attachWebSiteRelay({ context, scope: h.scope, transport: h.transport });
  const page = new EventEmitter(); page.context = () => context; page.mainFrame = () => r.frame;
  assert.equal(relay.freezeBootstrap(), false); assert(relay.bindPage(page));
  const ticket = h.scope.issue(root + 'app.js', 'script'); assert(ticket);
  assert(relay.freezeBootstrap()); assert(relay.freezeBootstrap());
  assert.equal(h.scope.live(), true); assert.equal(h.scope.canRequest(), false);
  assert.equal(readWebSiteTicket(ticket), null); assert.equal(takeWebSiteHttpTicket(ticket, root + 'app.js'), null);
  assert.equal(h.scope.admit(root + 'data', 'fetch'), false); assert.equal(h.scope.issue(root, 'document'), null);
  assert.equal(h.scope.diagnostics().networkPhase, 'frozen');
  await handler(r.route);
  assert.equal(r.calls.aborted, 1); assert.equal(h.calls.length, 0);
  assert.equal(relay.diagnostics().failure, 'site_network_frozen'); assert.equal(h.scope.live(), false);
});

test('freeze cannot overtake pending upstream or queued routes', async () => {
  const hold = deferred(), h = await fixture({ resolveHost: () => hold.promise });
  const context = new EventEmitter(), r = routeFixture(); let handler;
  context.routeWebSocket = async () => {}; context.route = async (_, fn) => { handler = fn; };
  const relay = await attachWebSiteRelay({ context, scope: h.scope, transport: h.transport });
  const page = new EventEmitter(); page.context = () => context; page.mainFrame = () => r.frame;
  relay.bindPage(page); const pending = handler(r.route); await tick();
  assert.equal(relay.freezeBootstrap(), false); assert.equal(h.scope.diagnostics().networkPhase, 'bootstrap');
  hold.resolve([{ address: '1.1.1.1', family: 4 }]); await pending;
  assert(relay.freezeBootstrap()); h.scope.revoke(); assert.equal(relay.freezeBootstrap(), false);
});
test('route adapter preinstalls guards, binds exactly one page, and fulfills only private relay responses', async () => {
  const h = await fixture(), context = new EventEmitter(), fixtureRoute = routeFixture(); let handler, ws;
  context.route = async (_, fn) => { handler = fn; }; context.routeWebSocket = async (_, fn) => { ws = fn; };
  const relay = await attachWebSiteRelay({ context, scope: h.scope, transport: h.transport });
  const page = new EventEmitter(); page.context = () => context; page.mainFrame = () => fixtureRoute.frame;
  assert(relay.bindPage(page)); assert.equal(relay.bindPage(page), false);
  await handler(fixtureRoute.route); assert.equal(fixtureRoute.calls.fulfilled, 1); assert.equal(fixtureRoute.calls.aborted, 0);
  let closed = false; ws({ close() { closed = true; } }); assert(closed); assert.equal(h.scope.live(), false);
  assert.equal(relay.diagnostics().failure, 'site_websocket_denied');
  assert.equal(siteContextOptions().offline, true); assert.equal(siteContextOptions().javaScriptEnabled, true);
  assert.equal(siteContextOptions().serviceWorkers, 'block'); assert.equal(siteContextOptions().acceptDownloads, false);
});
for (const [name, patch] of [['POST', { method: () => 'POST' }], ['body GET', { postData: () => 'SECRET' }],
  ['query GET', { url: () => root + 'data?text=SECRET', resourceType: () => 'fetch', isNavigationRequest: () => false }],
  ['cross origin', { url: () => 'https://elsewhere.com/' }], ['subframe', { frame: () => ({}) }],
  ['worker', { resourceType: () => 'worker' }]]) {
  test('route quarantines ' + name + ' before upstream; nothing is replayed', async () => {
    const h = await fixture(), context = new EventEmitter(), r = routeFixture(patch); let handler;
    context.routeWebSocket = async () => {}; context.route = async (_, fn) => { handler = fn; };
    const relay = await attachWebSiteRelay({ context, scope: h.scope, transport: h.transport });
    const page = new EventEmitter(); page.context = () => context; page.mainFrame = () => r.frame; relay.bindPage(page);
    await handler(r.route); assert.equal(r.calls.aborted, 1); assert.equal(h.calls.length, 0);
    assert.equal(relay.diagnostics().failure, 'site_outbound_denied'); assert.equal(h.scope.live(), false);
  });
}
