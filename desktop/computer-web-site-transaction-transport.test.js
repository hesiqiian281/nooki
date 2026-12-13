'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { createWebSiteAuthorizer } = require('./computer-web-site-scope');
const { createSiteInputScope } = require('./computer-web-site-input');
const { createSiteTransactionSession, CONTENT_TYPE } = require('./computer-web-site-transaction');
const { createSiteTransactionTransport, MAX_RESPONSE_BYTES } = require('./computer-web-site-transaction-transport');
const { readSiteTransactionHttpTicket, takeSiteTransactionHttpTicket } = require('./computer-web-site-transaction-scope');
const { createSiteTransactionHttpClient, createBrowserHttpClient, createSemanticBrowserHttpClient, createWebSiteHttpClient } = require('./computer-browser-http');
const { createSyntheticContract, receiptEcho } = require('./computer-web-site-contract');
const root = 'https://example.com/';
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function reply(options = {}) {
  const bytes = options.body || Buffer.from('{"untrusted":"receipt"}');
  return { statusCode: options.statusCode || 200,
    responseHeaders: options.headers || { 'content-type': ['application/json'], 'content-length': [String(bytes.length)] },
    body: options.stream || (async function* () { yield bytes; })(), complete: () => options.complete !== false,
    close: options.close || (() => {}), bytes };
}
async function fixture(options = {}) {
  let clock = 1000, mono = 0, confirms = 0, dnsCalls = 0, routeCalls = 0;
  const network = await createWebRequestAuthorizer({ confirm: async () => true, current: () => true, now: () => clock })
    .authorize({ requestId: 'a'.repeat(48), task: 'Synthetic ordinary record', url: root, search: null,
      maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: 61000 });
  const scope = await createWebSiteAuthorizer({ confirm: async () => true, current: () => true, now: () => clock })
    .authorize({ networkScope: network, resources: [{ url: root, type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1', ordinaryInput: true });
  scope.claimRelay(); scope.freezeBootstrap(); const inputScope = createSiteInputScope(scope, network);
  const calls = [], responses = []; let request, requestContext;
  const candidate = { binding: { pageId: 'b'.repeat(48), documentId: 'c'.repeat(48), generation: 1, url: root },
    formIdentity: 'd'.repeat(48), formVersion: 1, action: root + 'records', method: 'POST', enctype: CONTENT_TYPE,
    effect: 'create-record', fields: [{ name: 'title', label: 'Title', text: 'Own 中文 🐳' }] };
  if (options.synthetic) {
    candidate.action = root + 'synthetic/order';
    candidate.fields = [{ name: 'item', label: 'Item', text: 'Whale' }, { name: 'note', label: 'Notes', text: 'Hello' }];
  }
  options.candidate?.(candidate);
  const transportArgs = { scope, networkScope: network, inputScope, now: () => clock, monotonicNow: () => mono,
    proxyEnvironment: () => options.env || {},
    resolveProxy: async () => { routeCalls++; return options.route ? options.route(routeCalls) : 'DIRECT'; },
    resolveHost: async () => { dnsCalls++; return options.dns ? options.dns(dnsCalls) : [{ address: '1.1.1.1', family: 4 }]; },
    businessContract: options.businessContract ?? (options.synthetic
      ? createSyntheticContract({ pageUrl: root, actionUrl: root + 'synthetic/order' }) : null),
    openResponse: async args => {
      calls.push(args);
      if (options.open) return options.open(args);
      assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url);
      const response = reply(options.response); responses.push(response); return response;
    } };
  const transport = createSiteTransactionTransport(transportArgs);
  const transaction = createSiteTransactionSession({ scope, networkScope: network, inputScope, now: () => clock, current: () => true,
    readTransaction: async () => candidate,
    confirm: async preview => { confirms++; return options.confirm ? options.confirm(preview) : true; },
    send: async (value, context) => { request = value; requestContext = context;
      if (options.onRequest) await options.onRequest({ request, context, transport, transportArgs });
      if (options.returned) return options.returned;
      const result = await transport.send(value, context);
      await options.afterResponse?.({ result, request, context, scope, networkScope: network, inputScope,
        setClock: value => { clock = value; } });
      return result; } });
  const run = async () => { const preview = await transaction.prepare(), approval = await transaction.approve({ transactionId: preview.transactionId, revision: preview.revision });
    return approval ? transaction.execute(approval) : null; };
  return { network, scope, inputScope, transport, transaction, transportArgs, run, calls, responses, candidate,
    request: () => request, context: () => requestContext, confirms: () => confirms,
    dnsCalls: () => dnsCalls, routeCalls: () => routeCalls, setClock: value => { clock = value; }, setMono: value => { mono = value; },
    close: () => { transport.close(); transaction.cancel(); scope.revoke(); network.revoke(); } };
}

test('one actually approved kernel request yields one bounded POST while bootstrap stays frozen', async () => {
  const h = await fixture();
  try { const result = await h.run(); await tick(); assert.equal(result.status, 'response-received'); assert.equal(result.goalVerified, false);
    assert.equal(h.confirms(), 1); assert.equal(h.calls.length, 1); assert.equal(h.dnsCalls(), 2); assert.equal(h.routeCalls(), 3);
    const args = h.calls[0], row = readSiteTransactionHttpTicket(args.ticket);
    assert.equal(row, null, 'transport signal is revoked after settlement');
    assert.equal(args.method, 'POST'); assert.equal(args.url, root + 'records');
    assert.equal(args.body, 'title=Own+%E4%B8%AD%E6%96%87+%F0%9F%90%B3');
    assert.equal(args.headers['Content-Type'], CONTENT_TYPE); assert.equal(args.headers.Cookie, undefined);
    assert(h.responses[0].bytes.every(byte => byte === 0)); assert.equal(h.scope.canRequest(), false);
    assert.equal(h.transport.diagnostics().busy, false); assert.equal(h.transport.diagnostics().httpAttempts, 1);
    await assert.rejects(h.transport.send(h.request(), h.context()), /denied/); assert.equal(h.calls.length, 1);
    assert(!JSON.stringify(result).includes('untrusted')); assert(!JSON.stringify(h.transport.diagnostics()).includes('title'));
  } finally { h.close(); }
});

test('declining exact confirmation produces no proxy, DNS or HTTP request', async () => {
  const h = await fixture({ confirm: () => false });
  try { assert.equal(await h.run(), null); assert.equal(h.calls.length, 0); assert.equal(h.dnsCalls(), 0); assert.equal(h.routeCalls(), 0); }
  finally { h.close(); }
});

test('preview/JSON cannot become network authority even through a separate transport instance', async () => {
  const h = await fixture({ onRequest: async ({ request, context, transportArgs }) => {
    const forged = createSiteTransactionTransport(transportArgs);
    await assert.rejects(forged.send(structuredClone(request), context), /transport_failed/);
    assert.equal(forged.diagnostics().httpAttempts, 0); forged.close();
  } });
  try { assert.equal((await h.run()).status, 'response-received'); assert.equal(h.calls.length, 1); }
  finally { h.close(); }
});

for (const mode of ['private DNS', 'mixed DNS', 'changed DNS', 'changed route before send', 'changed route after send', 'proxy env', 'non-loopback proxy']) {
  test('network policy denies ' + mode + ' with no automatic retry', async () => {
    const h = await fixture({
      env: mode === 'proxy env' ? { HTTPS_PROXY: 'http://127.0.0.1:7890' } : {},
      dns: n => mode === 'private DNS' ? [{ address: '127.0.0.1', family: 4 }]
        : mode === 'mixed DNS' ? [{ address: '1.1.1.1', family: 4 }, { address: '10.0.0.1', family: 4 }]
          : [{ address: mode === 'changed DNS' && n === 2 ? '8.8.8.8' : '1.1.1.1', family: 4 }],
      route: n => mode === 'non-loopback proxy' ? 'PROXY 10.0.0.1:7890'
        : mode === 'changed route before send' && n >= 2 || mode === 'changed route after send' && n >= 3
          ? 'PROXY 127.0.0.1:7890' : 'DIRECT',
    });
    try { assert.equal((await h.run()).status, 'uncertain'); assert(h.calls.length <= 1);
      assert.equal(h.calls.length, ['changed DNS', 'changed route after send'].includes(mode) ? 1 : 0);
    } finally { h.close(); }
  });
}

for (const mode of ['redirect', 'cookie', 'compressed', 'HTML', 'too big', 'truncated', 'invalid UTF8', 'incomplete', 'partial range', 'header injection']) {
  test('response ' + mode + ' is discarded without following or retrying the POST', async () => {
    let response;
    const h = await fixture({ open: async args => {
      assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url);
      const options = {};
      if (mode === 'redirect') { options.statusCode = 302; options.headers = { location: ['https://other.org/'], 'content-length': ['0'] }; }
      if (mode === 'cookie') options.headers = { 'content-type': ['application/json'], 'set-cookie': ['private=x'] };
      if (mode === 'compressed') options.headers = { 'content-type': ['application/json'], 'content-encoding': ['gzip'] };
      if (mode === 'HTML') options.headers = { 'content-type': ['text/html'] };
      if (mode === 'too big') options.body = Buffer.alloc(MAX_RESPONSE_BYTES + 1, 120);
      if (mode === 'truncated') options.headers = { 'content-type': ['application/json'], 'content-length': ['100'] };
      if (mode === 'invalid UTF8') options.body = Buffer.from([255]);
      if (mode === 'incomplete') options.complete = false;
      if (mode === 'partial range') options.statusCode = 206;
      if (mode === 'header injection') options.headers = { 'content-type': ['application/json\r\nCookie: secret'] };
      response = reply(options); return response;
    } });
    try { const result = await h.run(); assert.equal(result.status, 'uncertain'); assert.equal(result.goalVerified, false); assert.equal(h.calls.length, 1);
      assert(!JSON.stringify(h.transport.diagnostics()).includes('private'));
    } finally { h.close(); }
  });
}

test('204 empty response is only transport acknowledgement, never verified business completion', async () => {
  const h = await fixture({ response: { statusCode: 204, headers: { 'content-length': ['0'] }, stream: (async function* () {})() } });
  try { const result = await h.run(); assert.equal(result.status, 'response-received'); assert.equal(result.responseStatus, 204); assert.equal(result.goalVerified, false); }
  finally { h.close(); }
});

for (const stage of ['DNS', 'open', 'body']) test('cancelled unresolved ' + stage + ' remains pending until the SAME native work settles', async () => {
  const entered = deferred(), finish = deferred(); let closed = 0, response;
  const h = await fixture({ dns: stage === 'DNS' ? async () => { entered.resolve(); return finish.promise; } : undefined,
    open: stage === 'DNS' ? undefined : async args => {
      assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url);
      response = reply({ close: () => { closed++; }, stream: stage === 'body' ? { [Symbol.asyncIterator]() { return { next() { entered.resolve(); return finish.promise; } }; } } : undefined });
      if (stage === 'open') { entered.resolve(); await finish.promise; } return response;
    } });
  try { const pending = h.run(); await entered.promise; h.transaction.cancel();
    assert.equal((await pending).status, 'uncertain'); assert(h.transport.diagnostics().nativePending > 0); assert(h.transport.diagnostics().busy);
    if (stage === 'DNS') finish.resolve([{ address: '1.1.1.1', family: 4 }]);
    else if (stage === 'body') finish.resolve({ value: Buffer.from('late private bytes'), done: false });
    else finish.resolve();
    await tick(); await tick(); assert.equal(h.transport.diagnostics().nativePending, 0);
    assert.equal(h.calls.length, stage === 'DNS' ? 0 : 1); if (stage !== 'DNS') assert.equal(closed, 1);
  } finally { finish.resolve(); h.close(); }
});

test('monotonic deadline prevents wall-clock rollback from authorizing an outbound request', async () => {
  let h; h = await fixture({ dns: () => { h.setMono(16000); return [{ address: '1.1.1.1', family: 4 }]; } });
  try { assert.equal((await h.run()).status, 'uncertain'); assert.equal(h.calls.length, 0); }
  finally { h.close(); }
});

test('content changed while resolving DNS is rechecked before any HTTP attempt', async () => {
  let h; h = await fixture({ dns: () => { h.candidate.fields[0].text = 'changed during DNS'; return [{ address: '1.1.1.1', family: 4 }]; } });
  try { assert.equal((await h.run()).status, 'uncertain'); assert.equal(h.calls.length, 0);
    assert.equal(h.transport.diagnostics().lastFailure, 'site_transaction_content_changed'); }
  finally { h.close(); }
});

test('the final second of a task cannot acquire a fresh fifteen-second POST deadline', async () => {
  let h; h = await fixture({ onRequest: () => { h.setClock(60000); } });
  try { assert.equal((await h.run()).status, 'response-received'); assert.equal(h.calls[0].deadlineMs, 61000); }
  finally { h.close(); }
});

test('asynchronous close failure is tracked rather than reporting a healthy idle transport', async () => {
  const finish = deferred();
  const h = await fixture({ response: { close: () => finish.promise.then(() => { throw Error('PRIVATE_CLOSE_DETAILS'); }) } });
  try { assert.equal((await h.run()).status, 'response-received'); assert(h.transport.diagnostics().busy);
    finish.resolve(); await tick(); assert.equal(h.transport.diagnostics().cleanupFailed, true);
    assert(h.transport.diagnostics().busy); assert(!JSON.stringify(h.transport.diagnostics()).includes('PRIVATE'));
  } finally { finish.resolve(); h.close(); }
});

for (const mutation of ['url', 'method', 'body', 'headers', 'pin', 'route', 'deadline', 'signal']) {
  test('an HTTP ticket burns on a changed ' + mutation + ' and cannot be replayed correctly', async () => {
    const h = await fixture({ open: async args => {
      assert(readSiteTransactionHttpTicket(args.ticket)); const changed = { ...args };
      if (mutation === 'url') changed.url = root + 'other';
      if (mutation === 'method') changed.method = 'GET';
      if (mutation === 'body') changed.body += '&hidden=secret';
      if (mutation === 'headers') changed.headers = { ...args.headers, Cookie: 'private' };
      if (mutation === 'pin') changed.pin = { address: '8.8.8.8', family: 4 };
      if (mutation === 'route') changed.route = { kind: 'http-connect', host: '127.0.0.1', port: 7890 };
      if (mutation === 'deadline') changed.deadlineMs++;
      if (mutation === 'signal') changed.signal = new AbortController().signal;
      assert.equal(takeSiteTransactionHttpTicket(args.ticket, changed), null);
      assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), null);
      throw Error('deliberately not sent');
    } });
    try { assert.equal((await h.run()).status, 'uncertain'); assert.equal(h.calls.length, 1); }
    finally { h.close(); }
  });
}

test('GET factories refuse a new POST ticket and do not consume it as GET authority', async () => {
  const h = await fixture({ open: async args => {
    for (const create of [createBrowserHttpClient, createSemanticBrowserHttpClient, createWebSiteHttpClient]) {
      const client = create({ httpsRequest: () => { assert.fail('GET must never start'); } });
      await assert.rejects(client.open({ ...args, method: 'GET', body: undefined, headers: { Accept: 'text/html', 'Cache-Control': 'no-store' } }), /invalid_request/);
    }
    assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url); return reply();
  } });
  try { assert.equal((await h.run()).status, 'response-received'); }
  finally { h.close(); }
});

test('a kernel request captured after execution cannot create a fresh network grant', async () => {
  const h = await fixture();
  try { await h.run(); const other = createSiteTransactionTransport(h.transportArgs);
    await assert.rejects(other.send(h.request(), h.context()), /denied|failed/); assert.equal(other.diagnostics().httpAttempts, 0); other.close();
  } finally { h.close(); }
});

test('new HTTP factory pins TLS, sends the exact UTF8 length, and retains sockets until actual close events', async () => {
  const resources = [], configs = [], bodies = []; let socket;
  const make = () => { const item = new EventEmitter(); item.destroy = () => {}; resources.push(item); return item; };
  const h = await fixture({ open: undefined });
  const client = createSiteTransactionHttpClient({ now: () => 1000,
    httpsRequest: (config, callback) => { configs.push(config); const request = make(); request.end = body => {
      bodies.push(body); config.agent.createConnection({}, error => {
        if (error) { request.emit('error', error); return; }
        const response = make(); response.socket = socket; response.statusCode = 200;
        response.rawHeaders = ['Content-Type', 'application/json', 'Content-Length', '2']; response.complete = true;
        response[Symbol.asyncIterator] = async function* () { yield Buffer.from('{}'); }; callback(response);
      });
    }; return request; },
    tlsConnect: config => { assert.equal(config.rejectUnauthorized, true); assert.equal(config.servername, 'example.com');
      socket = make(); socket.authorized = true; socket.remoteAddress = '1.1.1.1'; socket.remotePort = 443;
      socket.getPeerCertificate = () => ({ subjectaltname: 'DNS:example.com' }); queueMicrotask(() => socket.emit('secureConnect')); return socket; },
  });
  // Use a second transaction's transport so the shared fixture's normal fake
  // transport is never mistaken for the low-level TLS test.
  const target = await fixture({ open: client.open });
  try { assert.equal((await target.run()).status, 'response-received');
    assert.equal(configs[0].method, 'POST'); assert.equal(configs[0].headers['Content-Length'], String(Buffer.byteLength(bodies[0])));
    assert.equal(configs[0].headers.Cookie, undefined); assert.equal(client.diagnostics().nativePending, 3);
    for (const resource of resources) resource.emit('close'); assert.equal(client.diagnostics().nativePending, 0);
    const raw = await fixture({ open: async args => client.open({ ...args, ticket: {} }) });
    try { assert.equal((await raw.run()).status, 'uncertain'); assert.equal(configs.length, 1); } finally { raw.close(); }
  } finally { target.close(); h.close(); }
});

test('content changed after TLS handshake is refused before Node receives a usable HTTP socket', async () => {
  let h, connections = 0, deliveredSockets = 0;
  const client = createSiteTransactionHttpClient({ now: () => 1000,
    httpsRequest: config => { const request = new EventEmitter(); request.destroy = () => request.emit('close');
      request.end = () => config.agent.createConnection({}, error => {
        if (!error) deliveredSockets++; else request.emit('error', error);
      }); return request;
    },
    tlsConnect: () => { connections++; const socket = new EventEmitter(); socket.destroy = () => socket.emit('close');
      socket.authorized = true; socket.remoteAddress = '1.1.1.1'; socket.remotePort = 443;
      socket.getPeerCertificate = () => ({ subjectaltname: 'DNS:example.com' });
      queueMicrotask(() => { h.candidate.fields[0].text = 'changed during TLS'; socket.emit('secureConnect'); }); return socket;
    },
  });
  h = await fixture({ open: client.open });
  try { assert.equal((await h.run()).status, 'uncertain'); await tick(); assert.equal(connections, 1);
    assert.equal(deliveredSockets, 0); assert.equal(client.diagnostics().nativePending, 0); assert.equal(h.calls.length, 1);
  } finally { h.close(); }
});

test('the new HTTP factory rejects old bootstrap GET tickets before allocating HTTPS/TLS resources', async () => {
  const h = await fixture();
  try { // A separate unfrozen parent is required to issue a genuine bootstrap GET ticket.
    const net = await createWebRequestAuthorizer({ confirm: async () => true, current: () => true })
      .authorize({ requestId: 'e'.repeat(48), task: 'Owned GET only', url: root, search: null, maxSteps: 5, maxDurationSeconds: 60, expiresAtMs: Date.now() + 60000 });
    const site = await createWebSiteAuthorizer({ confirm: async () => true, current: () => true })
      .authorize({ networkScope: net, resources: [{ url: root, type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1' });
    try { assert(site.claimRelay()); const ticket = site.issue(root, 'document'); assert(ticket);
      const client = createSiteTransactionHttpClient({ httpsRequest: () => assert.fail('old ticket cannot start POST') });
      await assert.rejects(client.open({ url: root, method: 'POST', body: 'x=y', ticket, pin: { address: '1.1.1.1', family: 4 },
        route: { kind: 'direct' }, signal: new AbortController().signal, deadlineMs: Date.now() + 3000,
        headers: { Accept: 'application/json', 'Cache-Control': 'no-store', 'Content-Type': CONTENT_TYPE } }), /invalid_request/);
      assert.equal(client.diagnostics().nativePending, 0);
    } finally { site.revoke(); net.revoke(); }
  } finally { h.close(); }
});

test('G2-H4-B a verified business response issues exactly one private evidence for that response', async () => {
  const { receiptEcho } = require('./computer-web-site-contract');
  const { takeSiteBusinessEvidence, hasSiteBusinessEvidence } = require('./computer-web-site-receipt');
  let received = null;
  const h = await fixture({ synthetic: true,
    open: async args => {
      assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url);
      const payload = JSON.stringify({ version: 2, status: 'created', recordId: 'rec_42', acceptedAt: 1000,
        echoDigest: receiptEcho(args.body) });
      received = reply({ body: Buffer.from(payload) });
      return received;
    } });
  try {
    const result = await h.run(); await tick();
    assert.equal(result.status, 'response-received');
    assert.equal(!!result.business, true, '本次真实响应应签发业务证据（kernel 从同一返回对象消费）');
    assert.equal(result.business.kind, 'site-business-receipt');
    assert.equal(result.business.recordId, 'rec_42');
    assert.equal(result.business.contractId, 'synthetic-order-v1');
    assert.equal(Object.hasOwn(result.business, 'text'), false, '证据不携带响应正文');
    assert.equal(result.goalVerified, false, '业务证据不升级目标完成标记');
    assert.equal(takeSiteBusinessEvidence({ ...result }), null, '复制结果拿不到证据');
  } finally { h.close(); }
});

for (const mode of ['forged-contract', 'wrong-page', 'wrong-action', 'wrong-fields', 'wrong-digest',
  'escaped-duplicate', 'expired-receipt', 'late-consumption', 'cancelled-consumption', 'copied-permit']) {
  test('H4 real approved transport rejects business evidence: ' + mode, async () => {
    const h = await fixture({ synthetic: true,
      ...(mode === 'forged-contract' ? { businessContract: { action: root + 'synthetic/order', effect: 'create-record' } } : {}),
      ...(mode === 'wrong-page' ? { businessContract: createSyntheticContract({ pageUrl: root + 'other', actionUrl: root + 'synthetic/order' }) } : {}),
      ...(mode === 'wrong-action' ? { businessContract: createSyntheticContract({ pageUrl: root, actionUrl: root + 'order' }) } : {}),
      candidate: raw => { if (mode === 'wrong-fields') raw.fields[0].name = 'title'; },
      open: async args => {
        const ticket = readSiteTransactionHttpTicket(args.ticket);
        assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url);
        if (mode === 'copied-permit') {
          const { issueSiteBusinessEvidence } = require('./computer-web-site-receipt');
          assert.equal(issueSiteBusinessEvidence({}, { permit: { ...ticket.scope }, request: ticket.request,
            bodyDigest: ticket.request.bodyDigest, bodyText: '{}', contract: h.transportArgs.businessContract,
            issuedAtMs: 1000, deadlineMs: 5000, now: 1000 }), null);
        }
        const payload = { version: 2, status: 'created', recordId: 'r', acceptedAt: mode === 'expired-receipt' ? 999 : 1000,
          echoDigest: mode === 'wrong-digest' ? 'a'.repeat(64) : receiptEcho(args.body) };
        return reply({ body: Buffer.from(mode === 'escaped-duplicate'
          ? JSON.stringify(payload).replace('"recordId":"r"', '"recordId":"a","\\u0072ecordId":"r"') : JSON.stringify(payload)) });
      },
      afterResponse: ({ scope, setClock }) => {
        if (mode === 'late-consumption') setClock(20000); // transport evidence's 15s lease, not task's 60s lease
        if (mode === 'cancelled-consumption') scope.revoke();
      },
    });
    try {
      const result = await h.run(); await tick();
      assert.equal(Object.hasOwn(result, 'business'), mode === 'copied-permit');
      assert.equal(result.goalVerified, false); assert.equal(h.calls.length, 1);
    } finally { h.close(); }
  });
}

for (const sameContent of [true, false]) test('H4 another kernel cannot consume a genuine response: same content=' + sameContent, async () => {
  let foreign;
  const h = await fixture({ synthetic: true, open: async args => {
    assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url);
    return reply({ body: Buffer.from(JSON.stringify({ version: 2, status: 'created', recordId: 'r', acceptedAt: 1000, echoDigest: receiptEcho(args.body) })) });
  }, afterResponse: async ({ result }) => {
    foreign = await fixture({ synthetic: true, returned: result, candidate: raw => {
      if (!sameContent) { raw.fields[0].text = 'Other'; raw.formVersion = 2; }
    } });
    const other = await foreign.run();
    assert.equal(other.status, 'response-received'); assert.equal(Object.hasOwn(other, 'business'), false);
    assert.equal(foreign.calls.length, 0);
  } });
  try {
    const own = await h.run();
    assert.equal(Object.hasOwn(own, 'business'), false, 'foreign attempted consumption burns the one-time proof');
  } finally { h.close(); foreign?.close(); }
});

test('H4 response copies and repeated consumption cannot acquire business proof', async () => {
  const { takeSiteBusinessEvidence } = require('./computer-web-site-receipt');
  let response, context;
  const h = await fixture({ synthetic: true, open: async args => {
    assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url);
    return reply({ body: Buffer.from(JSON.stringify({ version: 2, status: 'created', recordId: 'r', acceptedAt: 1000, echoDigest: receiptEcho(args.body) })) });
  }, afterResponse: args => {
    response = args.result; context = { ...args, now: 1000 };
    assert.equal(takeSiteBusinessEvidence({ ...response }, context), null);
    assert.equal(takeSiteBusinessEvidence(JSON.parse(JSON.stringify(response)), context), null);
  } });
  try {
    assert.equal((await h.run()).business.recordId, 'r');
    assert.equal(takeSiteBusinessEvidence(response, context), null);
  } finally { h.close(); }
});

test('G2-H4-B no evidence is issued when the production default selects no business contract', async () => {
  const { hasSiteBusinessEvidence } = require('./computer-web-site-receipt');
  let received = null;
  const h = await fixture({ open: async () => { received = reply({ body: Buffer.from('{"untrusted":"receipt"}') }); return received; } });
  try {
    const result = await h.run(); await tick();
    assert.equal(result.status, 'response-received');
    assert.equal(Object.hasOwn(result, 'business'), false, '无合同（生产默认）不带业务证据');
  } finally { h.close(); }
});

test('owned loopback independently counts zero cancelled POST, one accepted lost-response POST and drains every socket', { timeout: 12000 }, async t => {
  const http = require('node:http');
  const { createRecordStore, receiptForRecord } = require('../scripts/synthetic-business-record-store.cjs');
  const store = createRecordStore({ now: () => 1000 }), sockets = new Set(), emptyWaiters = new Set();
  let posts = 0, mode = 'complete', clientRequests = 0, liveResponses = 0;
  const server = http.createServer((request, response) => {
    assert.equal(request.method, 'POST'); assert.equal(request.url, '/synthetic/order');
    assert.equal(request.headers.host, 'example.com'); posts++;
    const chunks = [];
    request.on('data', bytes => chunks.push(bytes));
    request.on('end', () => {
      const body = Buffer.concat(chunks), record = store.create(body.toString('utf8')); body.fill(0);
      for (const bytes of chunks) bytes.fill(0);
      // The server has already accepted the record. Losing this response must not resend.
      if (mode === 'drop') { response.destroy(); return; }
      const payload = JSON.stringify(receiptForRecord(record));
      response.writeHead(201, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), connection: 'close' });
      response.end(payload);
    });
  });
  server.on('connection', socket => {
    sockets.add(socket); socket.on('error', () => {});
    socket.once('close', () => { sockets.delete(socket); if (!sockets.size) { for (const done of emptyWaiters) done(); emptyWaiters.clear(); } });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  const drained = () => sockets.size ? new Promise(resolve => emptyWaiters.add(resolve)) : Promise.resolve();
  const open = async args => {
    assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url);
    clientRequests++;
    // Explicit owned test adapter: map the already scoped fixed synthetic URL to
    // THIS ephemeral listener. Never alter production DNS/TLS/transport policy.
    return new Promise((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: server.address().port, path: '/synthetic/order',
        method: 'POST', agent: false, headers: { host: 'example.com', 'content-type': CONTENT_TYPE,
          'content-length': Buffer.byteLength(args.body), connection: 'close' } }, response => {
        liveResponses++;
        const closed = new Promise(done => response.once('close', () => { liveResponses--; done(); }));
        resolve({ statusCode: response.statusCode,
          responseHeaders: Object.fromEntries(Object.entries(response.headers).map(([key, value]) => [key, Array.isArray(value) ? value : [String(value)]])),
          body: response, complete: () => response.complete && !response.aborted,
          close: async () => { response.destroy(); request.destroy(); await closed; } });
      });
      request.on('error', reject); request.end(args.body);
    });
  };
  for (const [index, scenario] of ['cancel', 'drop', 'complete'].entries()) {
    mode = scenario;
    const h = await fixture({ synthetic: true, confirm: async () => scenario !== 'cancel', open });
    try {
      const result = await h.run(); await h.transport.whenIdle(); await h.transaction.whenIdle(); await drained();
      if (scenario === 'cancel') assert.equal(result, null);
      else if (scenario === 'drop') {
        assert.equal(result.status, 'uncertain'); assert.equal(result.business, undefined);
        assert.equal((await h.transaction.execute({})).status, 'denied');
      } else assert.equal(result.business.recordId, 'record-2');
      assert.equal(posts, index); assert.equal(clientRequests, index); assert.equal(store.count(), index);
      assert.equal(h.transport.diagnostics().nativePending, 0); assert.equal(h.transport.diagnostics().active, 0);
      assert.equal(h.transaction.diagnostics().nativePending, 0); assert.equal(h.transaction.diagnostics().busy, false);
      assert.equal(liveResponses, 0); assert.equal(sockets.size, 0);
      assert.equal(h.confirms(), 1); assert.equal(h.calls.length, scenario === 'cancel' ? 0 : 1);
    } finally { h.close(); }
  }
  assert.deepEqual(store.get('record-1').fields, { item: 'Whale', note: 'Hello' });
  assert.deepEqual(store.get('record-2').fields, { item: 'Whale', note: 'Hello' });
});
