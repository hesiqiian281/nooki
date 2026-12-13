'use strict';
// R3h §6-5: end-to-end integration of the branded DNS lease with the pinned HTTP
// factory. The pinned response proof is the host-only evidence that the document came
// from the one verified TLS socket of the approved DIRECT connection - it must be
// unforgeable, identity-bound, single-use, and invalid as soon as the lease or socket
// stops matching. Nothing here touches the network: every socket is a fixture double.
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSemanticBrowserHttpClient, takeBingPinnedResponse } = require('./computer-browser-http');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { issueBingLease, revokeBingLease } = require('./computer-web-bing-lease');
const url = 'https://www.bing.com/', token = n => n.toString(16).padStart(48, '0');
const rows = [{ address: '8.8.8.8', family: 4 }], pin = { address: '8.8.8.8', family: 4 };
const headers = { Accept: 'text/html', 'Cache-Control': 'no-store' };

async function grant(t, patch = {}) {
  const scope = await createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({
    requestId: token(1), task: '查找公开资料', url, search: null,
    maxSteps: 3, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000 });
  t.after(() => scope.revoke());
  assert.equal(scope.claimTransport(), true);
  const ticket = scope.issue({ id: token(2), mode: 'navigate', url });
  const signal = new AbortController().signal;
  let mono = 1000;
  const monotonicNow = () => mono, now = () => Date.now();
  const lease = issueBingLease({ scope, ticket, rows, ttl: 120, ageSeconds: 0, startedMonoMs: mono,
    deadlineMs: Date.now() + 60000, signal, now, monotonicNow, ...patch });
  return { scope, ticket, signal, lease, advance: ms => { mono += ms; } };
}
// Fixture doubles: the semantic client accepts injected transports for socket tests only.
function mock(options = {}) {
  const calls = { https: [], tls: [], destroyed: 0 }; let socket;
  const client = createSemanticBrowserHttpClient({
    httpsRequest(config, onResponse) {
      calls.https.push(config); const request = new EventEmitter(); request.destroy = () => { calls.destroyed++; };
      request.end = () => config.agent.createConnection({}, error => {
        if (error) { request.emit('error', error); return; }
        const res = new EventEmitter(); res.destroy = () => {}; res.complete = options.complete !== false;
        res.statusCode = options.statusCode || 200;
        res.rawHeaders = ['Content-Type', 'text/html', 'Content-Length', '0', ...options.extraRaw || []];
        res.socket = options.responseSocket ? options.responseSocket() : socket;   // must be the verified one
        queueMicrotask(() => onResponse(res));
      }); return request;
    },
    tlsConnect(config) {
      calls.tls.push(config); socket = new EventEmitter(); socket.destroy = () => { calls.destroyed++; };
      socket.authorized = true; socket.remoteAddress = '8.8.8.8'; socket.remotePort = 443;
      socket.getPeerCertificate = () => ({ subjectaltname: 'DNS:www.bing.com' });
      queueMicrotask(() => socket.emit('secureConnect')); return socket;
    },
    httpRequest(config) { calls.https.push(config); const request = new EventEmitter(); request.destroy = () => {}; request.end = () => {}; return request; },
  });
  return { client, calls, socket: () => socket };
}
const request = (g, patch = {}) => ({ url, pin, route: { kind: 'direct' }, headers,
  deadlineMs: Date.now() + 5000, signal: g.signal, ticket: g.ticket, lease: g.lease, ...patch });

test('R3h a valid lease opens once and yields a single-use pinned response proof', async t => {
  const g = await grant(t), m = mock();
  const response = await m.client.open(request(g));
  assert.ok(response); assert.equal(response.statusCode, 200);
  const context = { lease: g.lease, ticket: g.ticket, url, signal: g.signal, pin };
  assert.equal(takeBingPinnedResponse(response, context), true);
  assert.equal(takeBingPinnedResponse(response, context), false);          // replay denied
});

test('R3h a forged lease object never reaches a request', async t => {
  const g = await grant(t), m = mock();
  for (const forged of [{}, Object.freeze({}), { ...g.lease }]) {
    await assert.rejects(m.client.open(request(g, { lease: forged })), /^Error: invalid_request$/);
  }
  assert.equal(m.calls.https.length, 0); assert.equal(m.calls.tls.length, 0);
});

test('R3h an expired or revoked lease is refused before any connection', async t => {
  const expired = await grant(t), m1 = mock();
  expired.advance(20000);                                                  // beyond the 15s window
  await assert.rejects(m1.client.open(request(expired)), /^Error: invalid_request$/);
  assert.equal(m1.calls.tls.length, 0);
  const revoked = await grant(t), m2 = mock();
  revokeBingLease(revoked.lease);
  await assert.rejects(m2.client.open(request(revoked)), /^Error: invalid_request$/);
  assert.equal(m2.calls.tls.length, 0);
});

test('R3h a lease is required to be DIRECT semantic; other routes cannot consume it', async t => {
  const g = await grant(t), m = mock();
  await assert.rejects(m.client.open(request(g, { route: { kind: 'http-connect', host: '127.0.0.1', port: 8080 } })),
    /^Error: invalid_request$/);
  assert.equal(m.calls.https.length, 0);
});

test('R3h a response whose socket is not the verified one stops before publishing', async t => {
  const g = await grant(t);
  const other = new EventEmitter(); other.destroy = () => {};
  const m = mock({ responseSocket: () => other });
  // The factory refuses inside the response callback (res.socket !== verifiedSocket),
  // so no response object is ever handed out - stricter than a post-hoc proof check.
  await assert.rejects(m.client.open(request(g)), /^Error: cancelled$/);
});

test('R3h the proof refuses identity mismatches and never authorizes another connection', async t => {
  const g = await grant(t), m = mock();
  const response = await m.client.open(request(g));
  assert.ok(response);
  for (const bad of [{ pin: { address: '1.1.1.1', family: 4 } }, { pin: { address: '8.8.8.8', family: 6 } },
    { url: 'https://www.bing.com/search?q=x' }, { ticket: token(9) }]) {
    assert.equal(takeBingPinnedResponse(response, { lease: g.lease, ticket: g.ticket, url, signal: g.signal, pin, ...bad }), false);
  }
  // A forged proof carrier is never accepted either.
  assert.equal(takeBingPinnedResponse({}, { lease: g.lease, ticket: g.ticket, url, signal: g.signal, pin }), false);
  assert.equal(takeBingPinnedResponse(response, { lease: g.lease, ticket: g.ticket, url, signal: g.signal, pin }), true);
});

test('R3h the proof is invalidated once the underlying lease stops matching', async t => {
  const g = await grant(t), m = mock();
  const response = await m.client.open(request(g));
  assert.ok(response);
  g.advance(20000);                                                        // lease window elapsed after open
  assert.equal(takeBingPinnedResponse(response, { lease: g.lease, ticket: g.ticket, url, signal: g.signal, pin }), false);
});
