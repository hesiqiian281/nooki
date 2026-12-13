'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createComputerResourceAuthorizer } = require('./computer-resource-authorization');
const { createComputerBrowserScope, isComputerBrowserScope, MAX_REQUESTS,
  MAX_RESPONSE_BYTES, MAX_DECLARED_BYTES } = require('./computer-browser-scope');
const URL = 'https://www.microsoft.com/';
const PARTITION = 'whale-browser-' + 'e'.repeat(48);

async function harness(options = {}) {
  let clock = 1000, steps = 0, reads = 0;
  const controller = new AbortController();
  const state = { appRef: 'a'.repeat(48), generation: 1, snapshotToken: 'b'.repeat(48),
    policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64), active: true };
  const auth = createComputerResourceAuthorizer({ appRefs: [state.appRef], expiresAtMs: 100000,
    policyRevision: state.policyRevision, recipientRevision: state.recipientRevision,
    getContext: () => state, now: () => clock, signal: controller.signal,
    confirm: options.confirm || (async detail => { assert.equal(detail.resource.url, URL); return true; }) });
  const row = await auth.prepareUrl(URL);
  const fields = { resourceRef: row.resourceRef, requestId: '1'.repeat(48), appRef: state.appRef,
    generation: 1, snapshotToken: state.snapshotToken };
  const grant = await auth.authorize(fields);
  let frame = { webContentsId: 11, partition: PARTITION, persistent: false, url: URL,
    isMainFrame: true, processId: 21, routingId: 31, frameTreeNodeId: 41 };
  const config = { authorizer: auth, grant, fields, expiresAtMs: 90000, signal: controller.signal,
    current: () => state.active, verifyTask: async () => true,
    consumeStep: () => { steps++; return true; }, readEvidence: async () => { reads++; return { ...frame }; },
    now: () => clock, ...options.scope };
  const scope = await createComputerBrowserScope(config);
  const request = (change = {}) => ({ id: 1, webContentsId: 11, url: URL, method: 'GET', resourceType: 'mainFrame', ...change });
  const response = (change = {}) => request({ statusCode: 200,
    responseHeaders: { 'Content-Type': ['text/html; charset=utf-8'], 'Content-Length': ['16'] }, ...change });
  async function start() {
    assert.equal(scope.bind({ webContentsId: 11, partition: PARTITION, persistent: false }), true);
    assert.equal(await scope.begin(), true);
    assert.equal(scope.navigationStarted({ url: URL, isMainFrame: true, isSameDocument: false }), true);
  }
  async function ready() { await start(); assert.equal(scope.allowRequest(request()), true);
    assert.equal(scope.responseHeaders(response()).cancel, undefined); }
  return { scope, auth, grant, fields, config, state, controller, request, response, start, ready,
    tick: n => { clock = n; }, frame: change => { frame = { ...frame, ...change }; },
    counts: () => ({ steps, reads }) };
}

test('B5b3a URL scope consumes real exact-resource consent once; copied grant and application-only claims fail', async () => {
  const h = await harness(); assert.ok(isComputerBrowserScope(h.scope));
  assert.equal(isComputerBrowserScope({ ...h.scope }), false);
  assert.equal(await createComputerBrowserScope(h.config), null);
  const f = await harness({ scope: { grant: { approved: true } } }); assert.equal(f.scope, null);
  const denied = await harness({ confirm: async () => ({ approved: true }) }); assert.equal(denied.scope, null);
  const serialized = JSON.stringify(h.scope);
  assert.equal(serialized, '{"kind":"browser-observe-foundation"}');
  assert.equal(h.scope.permitsTool('computer_screenshot'), false);
  assert.equal(h.scope.permitsTool('computer_click'), false);
});

test('B5b3a wrong pending-frame/config or expired URL approval cannot construct scope', async () => {
  for (const mode of ['frame', 'policy', 'expired', 'cancel']) {
    const h = await harness({ scope: { grant: null } });
    if (mode === 'frame') h.state.snapshotToken = '9'.repeat(48);
    if (mode === 'policy') h.state.policyRevision = '9'.repeat(48);
    if (mode === 'expired') h.tick(61001);
    if (mode === 'cancel') h.controller.abort();
    assert.equal(await createComputerBrowserScope({ ...h.config, grant: h.grant }), null, mode);
  }
});

test('B5b3a bind strictly requires own nonpersistent identity and cannot be replayed', async () => {
  for (const change of [{ persistent: true }, { partition: '' }, { partition: 'persist:profile' },
    { webContentsId: 0 }, { webContentsId: '11' }]) {
    const h = await harness(); assert.equal(h.scope.bind({ webContentsId: 11, partition: PARTITION, persistent: false, ...change }), false);
    assert.equal(h.scope.live(), false);
  }
  const h = await harness(); await h.start(); assert.equal(h.scope.bind({ webContentsId: 11, partition: PARTITION, persistent: false }), false);
});

test('B5b3a begin burns original step once and stops replay and concurrent consumers', async () => {
  const h = await harness(); await h.start(); assert.equal(h.counts().steps, 1);
  assert.equal(await h.scope.begin(), false); assert.equal(h.counts().steps, 1);
  let release, pending = false;
  const c = await harness({ scope: { verifyTask: async () => !pending || await new Promise(resolve => { release = resolve; }) } });
  c.scope.bind({ webContentsId: 11, partition: PARTITION, persistent: false }); pending = true;
  const first = c.scope.begin(); assert.equal(await c.scope.begin(), false); release(true);
  assert.equal(await first, false); assert.equal(c.counts().steps, 0);
});

test('B5b3a exact first top navigation only; redirect, subframe, fragment and reload revoke', async () => {
  for (const change of [{ url: URL + '#x' }, { url: URL + 'other' }, { isMainFrame: false }, { isSameDocument: true }]) {
    const h = await harness(); await h.start(); assert.equal(h.scope.navigationStarted({ url: URL, isMainFrame: true, isSameDocument: false, ...change }), false);
    assert.equal(h.scope.live(), false);
  }
  const h = await harness(); h.scope.bind({ webContentsId: 11, partition: PARTITION, persistent: false });
  assert.equal(h.scope.allowRequest(h.request()), false);
});

test('B5b3a request policy denies methods, bodies, foreign contents, dynamic resources and private-looking URLs', async () => {
  const h = await harness(); await h.start(); assert.equal(h.scope.allowRequest(h.request()), true);
  const denied = [{ method: 'POST' }, { uploadData: [{ bytes: Buffer.from('x') }] }, { uploadData: {} },
    { webContentsId: 12 }, { id: -1 }, { id: '3' }, { resourceType: 'script' }, { resourceType: 'xhr' },
    { resourceType: 'subFrame' }, { resourceType: 'webSocket' }, { resourceType: 'media' },
    { url: 'https://127.0.0.1/p.png' }, { url: 'https://other.microsoft.com/p.png' },
    { url: URL + 'p.png?token=secret' }];
  for (const change of denied) assert.equal(h.scope.allowRequest(h.request({ id: 3, url: URL + 'p.png', resourceType: 'image', ...change })), false, JSON.stringify(change));
  assert.equal(h.scope.allowRequest(h.request({ id: 3, url: URL + 'p.png', resourceType: 'image', uploadData: [] })), true);
  assert.equal(h.scope.allowRequest(h.request({ id: 4, url: URL + 's.css', resourceType: 'stylesheet' })), true);
  assert.equal(h.scope.allowRequest(h.request({ id: 5, url: URL + 'f.woff2', resourceType: 'font' })), true);
});

test('B5b3a foreign main navigation or a second top request permanently revokes scope', async () => {
  for (const mode of ['foreign', 'reload']) {
    const h = await harness(); await h.start();
    if (mode === 'reload') assert.equal(h.scope.allowRequest(h.request()), true);
    assert.equal(h.scope.allowRequest(h.request({ id: 2, url: mode === 'foreign' ? 'https://other.microsoft.com/' : URL })), false);
    assert.equal(h.scope.live(), false);
  }
});

test('B5b3a total request budget is finite; no outstanding request id replay', async () => {
  const h = await harness(); await h.start(); assert.equal(h.scope.allowRequest(h.request()), true);
  for (let id = 2; id <= MAX_REQUESTS; id++) assert.equal(h.scope.allowRequest(h.request({ id, url: URL + 'p.png', resourceType: 'image' })), true);
  assert.equal(h.scope.allowRequest(h.request({ id: MAX_REQUESTS + 1, url: URL + 'p.png', resourceType: 'image' })), false);
  assert.equal(h.scope.allowRequest(h.request()), false);
});

test('B5b3a headers discard cookie, auth, proxy credentials and referrer; response adds restrictive CSP', async () => {
  const h = await harness(); await h.start(); h.scope.allowRequest(h.request());
  assert.deepEqual(h.scope.requestHeaders(h.request({ requestHeaders: { Cookie: 'secret', Authorization: 'secret',
    'Proxy-Authorization': 'secret', Referer: 'secret' } })), { requestHeaders: { Accept: 'text/html', 'Cache-Control': 'no-store' } });
  assert.deepEqual(h.scope.requestHeaders(h.request({ resourceType: 'script' })), { cancel: true });
  const headers = h.scope.responseHeaders(h.response({ responseHeaders: { 'Content-Type': ['text/html'],
    'Content-Length': ['16'], 'Set-Cookie': ['secret'], 'WWW-Authenticate': ['secret'] } })).responseHeaders;
  assert.ok(headers); assert.equal(JSON.stringify(headers).includes('secret'), false);
  assert.match(headers['Content-Security-Policy'][0], /script-src 'none'/);
  assert.match(headers['Content-Security-Policy'][0], /form-action 'none'/);
  assert.match(headers['Content-Security-Policy'][0], /; sandbox$/);
  assert.deepEqual(h.scope.responseHeaders(h.response()), { cancel: true });
});

test('B5b3a responses reject redirect, unknown length, compression, download, duplicate MIME and metadata changes', async () => {
  const badHeaders = [{ 'Content-Length': ['16'] }, { 'Content-Type': ['text/html'] },
    { 'Content-Type': ['image/svg+xml'], 'Content-Length': ['16'] },
    { 'Content-Type': ['text/html\r\nX:x'], 'Content-Length': ['16'] },
    { 'Content-Type': ['text/html'], 'content-type': ['text/html'], 'Content-Length': ['16'] }];
  for (const name of ['Location', 'Refresh', 'Content-Disposition', 'Content-Encoding']) badHeaders.push({
    'Content-Type': ['text/html'], 'Content-Length': ['16'], [name]: ['value'] });
  for (const change of [...badHeaders.map(responseHeaders => ({ responseHeaders })),
    { statusCode: 302 }, { webContentsId: 12 }, { resourceType: 'image' }, { url: URL + 'other' }, { method: 'POST' }]) {
    const h = await harness(); await h.start(); h.scope.allowRequest(h.request());
    assert.deepEqual(h.scope.responseHeaders(h.response(change)), { cancel: true }); assert.equal(h.scope.live(), false);
  }
});

test('B5b3a declared-body limits reject one oversized and aggregate overflow; not a streaming-body proof', async () => {
  for (const length of [String(MAX_RESPONSE_BYTES + 1), '-1', '01', '1e3', '999999999']) {
    const h = await harness(); await h.start(); h.scope.allowRequest(h.request());
    assert.equal(h.scope.responseHeaders(h.response({ responseHeaders: { 'Content-Type': ['text/html'], 'Content-Length': [length] } })).cancel, true);
  }
  const h = await harness(); await h.start();
  for (let id = 1; id <= 3; id++) {
    const req = h.request({ id, url: id === 1 ? URL : URL + 'p.png', resourceType: id === 1 ? 'mainFrame' : 'image' });
    assert.equal(h.scope.allowRequest(req), true);
    const result = h.scope.responseHeaders({ ...req, statusCode: 200, responseHeaders: {
      'Content-Type': [id === 1 ? 'text/html' : 'image/png'], 'Content-Length': [String(MAX_RESPONSE_BYTES)] } });
    assert.equal(result.cancel, id * MAX_RESPONSE_BYTES > MAX_DECLARED_BYTES ? true : undefined);
  }
});

test('B5b3a two fresh frame readings required before and after; same URL alone cannot prove same document', async () => {
  const h = await harness(); await h.ready(); assert.equal(await h.scope.check({ initial: true }), true);
  assert.equal(h.counts().reads, 2); assert.equal(await h.scope.check(), true);
  h.frame({ routingId: 32 }); assert.equal(await h.scope.check(), false); assert.equal(h.scope.live(), false);
  for (const change of [{ processId: 22 }, { frameTreeNodeId: 42 }, { partition: 'persist:real' },
    { persistent: true }, { url: URL + 'other' }, { isMainFrame: false }, { routingId: 0 }]) {
    const f = await harness(); await f.ready(); assert.equal(await f.scope.check({ initial: true }), true);
    f.frame(change); assert.equal(await f.scope.check(), false);
  }
});

test('B5b3a document check denies premature, concurrent, changed-during-read and cancelled evidence', async () => {
  const early = await harness(); await early.start(); assert.equal(await early.scope.check({ initial: true }), false);
  let count = 0, h;
  h = await harness({ scope: { readEvidence: async () => ({ webContentsId: 11, partition: PARTITION,
    persistent: false, url: URL, isMainFrame: true, processId: 21, routingId: ++count, frameTreeNodeId: 41 }) } });
  await h.ready(); assert.equal(await h.scope.check({ initial: true }), false);
  let release;
  const c = await harness({ scope: { readEvidence: () => new Promise(resolve => { release = resolve; }) } });
  await c.ready(); const first = c.scope.check({ initial: true }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(await c.scope.check({ initial: true }), false);
  // Both asynchronous reads may settle; revocation still forbids success.
  release(null); await new Promise(resolve => setImmediate(resolve)); release(null);
  assert.equal(await first, false);
  const aborted = await harness(); await aborted.ready(); aborted.controller.abort();
  assert.equal(await aborted.scope.check({ initial: true }), false);
});

test('B5b3a expiry never renews budget and invalidation listeners run once, including late subscribers', async () => {
  const h = await harness(); let calls = 0;
  h.scope.onInvalidated(() => { calls++; }); h.scope.onInvalidated(() => { throw new Error('observer'); });
  assert.equal(h.scope.remainingMs(), 89000); h.tick(90000); assert.equal(h.scope.live(), false);
  h.scope.invalidate(); h.scope.invalidate(); assert.equal(calls, 1);
  h.scope.onInvalidated(() => { calls++; }); assert.equal(calls, 2);
  const deadline = await harness({ scope: { expiresAtMs: 601001 } }); assert.equal(deadline.scope, null);
});

test('B5b3a task state recovery cannot revive a previously revoked browser scope', async () => {
  const h = await harness(); let calls = 0; h.scope.onInvalidated(() => { calls++; });
  h.state.active = false; assert.equal(h.scope.live(), false); h.state.active = true;
  assert.equal(h.scope.live(), false); assert.equal(calls, 1);
  const f = await harness(); f.tick(90000); assert.equal(f.scope.live(), false); f.tick(1000);
  assert.equal(f.scope.live(), false);
});

test('B5b3a begin task/config rejection, cancellation while awaited and denied step never start navigation', async () => {
  for (const mode of ['config', 'cancel', 'budget', 'truthy']) {
    let waiting = false, h;
    h = await harness({ scope: { verifyTask: async () => {
      if (waiting && mode === 'cancel') h.controller.abort();
      return waiting && mode === 'config' ? false : true;
    }, consumeStep: () => mode === 'truthy' ? { allowed: true } : false } });
    h.scope.bind({ webContentsId: 11, partition: PARTITION, persistent: false }); waiting = true;
    assert.equal(await h.scope.begin(), false, mode);
    assert.equal(h.scope.navigationStarted({ url: URL, isMainFrame: true, isSameDocument: false }), false, mode);
    assert.equal(h.scope.live(), false, mode);
  }
});
