'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createComputerResourceAuthorizer } = require('./computer-resource-authorization');
const { createComputerBrowserScope, bindComputerBrowserEvidenceReader } = require('./computer-browser-scope');
const { createComputerBrowserIsolation } = require('./computer-browser-isolation');
const { createComputerBrowserTransport, takeComputerBrowserResponse } = require('./computer-browser-transport');
const { createComputerBrowserObservation, takeComputerBrowserPreview, getComputerBrowserObservationDiagnostics, MAX_PNG } = require('./computer-browser-observation');
const { LIMITS, MAX_PENDING } = require('./computer-browser-resources');
const URL = 'https://www.microsoft.com/';
async function scopeFixture(options = {}) {
  const controller = new AbortController(); let steps = 0;
  const state = { appRef: 'a'.repeat(48), generation: 1, snapshotToken: 'b'.repeat(48),
    policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64), active: true };
  const expiresAtMs = Date.now() + (options.lifetime || 60000);
  const auth = createComputerResourceAuthorizer({ appRefs: [state.appRef], expiresAtMs,
    policyRevision: state.policyRevision, recipientRevision: state.recipientRevision,
    getContext: () => state, signal: controller.signal, confirm: async () => true });
  const row = await auth.prepareUrl(URL), fields = { resourceRef: row.resourceRef, requestId: '1'.repeat(48),
    appRef: state.appRef, generation: 1, snapshotToken: state.snapshotToken };
  const scope = await createComputerBrowserScope({ authorizer: auth, grant: await auth.authorize(fields), fields,
    expiresAtMs, signal: controller.signal, current: () => state.active, verifyTask: options.verifyTask || (async () => true),
    consumeStep: () => { steps++; return true; }, readEvidence: async () => { throw Error('old reader must not be used'); } });
  return { scope, controller, state, steps: () => steps };
}
function networkFixture(options = {}) {
  let opens = 0, closes = 0;
  const html = '<!doctype html><h1>fixture</h1><script>bad()</script><img src="/denied.png">';
  const body = Buffer.from(html), digest = crypto.createHash('sha256').update(body).digest('hex');
  return { html, body, digest, counts: () => ({ opens, closes }), options: {
    resolveProxy: async () => 'DIRECT', resolveHost: async () => [{ address: '1.1.1.1', family: 4 }], proxyEnvironment: () => ({}),
    openResponse: async () => { opens++; return { statusCode: 200,
      responseHeaders: { 'Content-Type': ['text/html'], 'Content-Length': [String(body.length)], 'Set-Cookie': ['bad=bad'] },
      body: { async *[Symbol.asyncIterator]() { yield Buffer.from(body); } }, complete: () => true, close: () => { closes++; } }; },
    ...options,
  } };
}
function nativeFixture(options = {}) {
  let win, wc, ses; const handlers = {}, protocols = {}, cleared = [], seen = [];
  const manager = createComputerBrowserIsolation({
    fromPartition() {
      ses = new EventEmitter(); ses.isPersistent = () => false;
      ses.protocol = { handle: (scheme, handler) => { protocols[scheme] = handler; }, unhandle: scheme => { delete protocols[scheme]; } };
      ses.webRequest = Object.fromEntries(['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']
        .map(name => [name, handler => { handlers[name] = handler; }]));
      for (const name of ['setPermissionCheckHandler', 'setPermissionRequestHandler', 'setDevicePermissionHandler', 'setDisplayMediaRequestHandler']) ses[name] = handler => { handlers[name] = handler; };
      for (const name of ['closeAllConnections', 'clearStorageData', 'clearCache', 'clearHostResolverCache']) ses[name] = async () => { cleared.push(name); };
      return ses;
    },
    createWindow(preferences) {
      assert.equal(Object.keys(handlers).length, 7); win = new EventEmitter(); wc = new EventEmitter();
      if (options.failHooks) wc.on = function (name, listener) {
        if (name === 'did-finish-load') throw Error('adapter_hook_failure');
        return EventEmitter.prototype.on.call(this, name, listener);
      };
      win.webContents = wc; win.options = preferences; win.destroyed = false; win.destroys = 0;
      win.isDestroyed = wc.isDestroyed = () => win.destroyed; wc.session = preferences.webPreferences.session;
      win.setMenu = () => {}; wc.setWindowOpenHandler = () => {}; wc.stop = () => {};
      wc.setFrameRate = value => { wc.frameRate = value; };
      win.destroy = () => { win.destroyed = true; win.destroys++; win.emit('closed'); };
      wc.id = 11; wc.mainFrame = { parent: null, origin: 'null', url: '', processId: 2, routingId: 3, frameTreeNodeId: 4, frames: [] };
      wc.getURL = () => wc.mainFrame.url; wc.isLoadingMainFrame = () => false;
      wc.loadURL = async url => {
        if (options.hang) return new Promise(() => {});
        wc.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
        const detail = { id: 7, url, method: 'GET', resourceType: 'mainFrame', webContentsId: wc.id,
          frame: wc.mainFrame, ...options.request };
        const before = call('onBeforeRequest', detail); if (before.cancel) throw Error('denied');
        const send = options.protocolOnly ? null : call('onBeforeSendHeaders', detail); if (send?.cancel) throw Error('denied');
        const response = await protocols.https({ url, method: 'GET', body: null, ...options.incoming });
        if (response.status !== 200) throw Error('denied');
        const received = options.protocolOnly ? null : call('onHeadersReceived', { ...detail, statusCode: 200 }); if (received?.cancel) throw Error('denied');
        seen.push({ send, received, text: await response.text() });
        wc.mainFrame.url = url;
        if (options.beforeFinish) await options.beforeFinish(wc, { resource, call, protocols });
        wc.emit('did-finish-load');
        if (!options.noStopEvent) wc.emit('did-stop-loading');
      };
      return win;
    },
  });
  function call(name, detail) { let result; handlers[name](detail, value => { result = value; }); return result; }
  async function resource(change = {}, incoming = {}) {
    const detail = { id: 8, url: URL + 'style.css', method: 'GET', resourceType: 'stylesheet', webContentsId: wc.id,
      frame: wc.mainFrame, initiatorOrigin: wc.mainFrame.origin, ...change };
    if (call('onBeforeRequest', detail).cancel) return null;
    return protocols.https({ url: detail.url, method: 'GET', body: null, initiatorOrigin: detail.initiatorOrigin, ...incoming });
  }
  return { manager, call, seen, cleared, protocols, handlers, window: () => win, contents: () => wc };
}
async function ready(options = {}) {
  const f = await scopeFixture(options.scope), native = nativeFixture(options.native), net = networkFixture(options.network);
  const page = await native.manager.preparePage(f.scope, net.options); return { ...f, ...native, net, page };
}

test('B5b3c approved bytes render through own-session HTTPS protocol, restrictive prefs/headers and real scope identity', async () => {
  const h = await ready(); assert.ok(h.page); assert.equal(h.steps(), 1);
  assert.equal(h.page.live(), true); assert.equal(await h.page.check(), true);
  assert.equal(h.seen[0].text, h.net.html); assert.deepEqual(h.net.counts(), { opens: 1, closes: 1 });
  assert.equal(h.seen[0].received.responseHeaders['Set-Cookie'], undefined);
  assert.match(h.seen[0].received.responseHeaders['Content-Security-Policy'][0], /script-src 'none'/);
  assert.deepEqual(h.seen[0].send.requestHeaders, { Accept: 'text/html', 'Cache-Control': 'no-store' });
  assert.deepEqual(h.page.summary(), { kind: 'browser-readonly-page', bytes: h.net.body.length, digest: h.net.digest,
    state: 'identity-verified', inputAllowed: false, modelAllowed: false });
  assert.equal(h.window().options.webPreferences.javascript, false);
  assert.equal(h.window().options.webPreferences.offscreen, true); assert.equal(h.contents().frameRate, 10);
  for (const name of ['loadURL', 'body', 'webContents', 'session', 'capturePage', 'sendInputEvent']) assert.equal(h.page[name], undefined);
  assert.equal(h.scope.permitsTool('observe'), false); assert.equal(h.scope.permitsTool('click'), false);
  await h.page.close(); assert.equal(h.page.summary(), null); assert.equal(h.window().destroys, 1);
  assert.equal(h.cleared.length, 4);
});
test('B5b3c unbound/late passive and dynamic/local/foreign requests stay denied without another network request', async () => {
  const h = await ready();
  for (const resourceType of ['image', 'stylesheet', 'font', 'script', 'xhr', 'webSocket', 'media', 'subFrame', 'other']) {
    assert.deepEqual(h.call('onBeforeRequest', { id: 8, url: URL + 'resource', method: 'GET', resourceType, webContentsId: 11 }), { cancel: true });
  }
  for (const url of ['file:///C:/secret', 'http://127.0.0.1/', 'data:text/html,bad', 'https://other.example/']) {
    assert.deepEqual(h.call('onBeforeRequest', { id: 8, url, method: 'GET', resourceType: 'image', webContentsId: 11 }), { cancel: true });
  }
  assert.equal(h.page.live(), true); assert.equal(h.net.counts().opens, 1); await h.page.close();
});
test('B5b3c Electron custom-protocol path verifies the actual constructed response without fictitious native header hooks', async () => {
  const h = await ready({ native: { protocolOnly: true } }); assert.ok(h.page);
  assert.equal(h.seen[0].send, null); assert.equal(h.seen[0].received, null); assert.equal(h.seen[0].text, h.net.html);
  assert.equal(await h.page.check(), true); await h.page.close();
});
test('B5b3c finish-load alone is not identity proof; a missing stop-loading event expires on original budget', async () => {
  const h = await ready({ scope: { lifetime: 120 }, native: { noStopEvent: true } });
  assert.equal(h.page, null); assert.equal(h.window().destroys, 1); assert.equal(h.scope.live(), false);
});
test('B5b3c spoofed/replayed main requests and unsolicited protocol requests never create new transport calls', async () => {
  for (const change of [{ id: 8 }, { webContentsId: 99 }, { method: 'POST' }, { url: URL + 'other' }]) {
    const h = await ready();
    assert.deepEqual(h.call('onBeforeRequest', { id: 7, webContentsId: 11, resourceType: 'mainFrame', method: 'GET', url: URL,
      frame: h.contents().mainFrame, ...change }), { cancel: true });
    assert.equal(h.page.live(), false); await h.page.close(); assert.equal(h.net.counts().opens, 1);
  }
  const h = await ready(); const response = await h.protocols.https({ url: URL, method: 'GET', body: null });
  assert.equal(response.status, 403); assert.equal(h.page.live(), false); await h.page.close(); assert.equal(h.net.counts().opens, 1);
});
test('B5b3c initial missing frame, child frame, method, body, initiating origin and unrelated contents stop before network', async () => {
  for (const request of [{ frame: null }, { frame: { parent: {} } }, { method: 'POST' }, { uploadData: [{}] },
    { initiatorOrigin: 'https://evil.example' }, { webContentsId: 99 }, { url: URL + 'other' }]) {
    const h = await ready({ native: { request } }); assert.equal(h.page, null); assert.equal(h.net.counts().opens, 0); assert.equal(h.scope.live(), false);
  }
  for (const incoming of [{ method: 'POST' }, { body: {} }, { initiatorOrigin: 'null' }, { url: URL + 'other' }]) {
    const h = await ready({ native: { incoming } }); assert.equal(h.page, null); assert.equal(h.net.counts().opens, 0);
  }
});
test('B5b3c same-URL replacement, frame tree/process/routing/session changes or incomplete loading revoke identity', async () => {
  for (const mutate of [wc => wc.mainFrame.processId++, wc => wc.mainFrame.routingId++, wc => wc.mainFrame.frameTreeNodeId++,
    wc => wc.mainFrame.parent = {}, wc => wc.mainFrame.frames = [{}], wc => wc.mainFrame.url += '#new',
    wc => wc.isLoadingMainFrame = () => true, wc => wc.session = {}]) {
    const h = await ready(); mutate(h.contents()); assert.equal(h.page.live(), false); assert.equal(h.page.summary(), null); await h.page.close();
  }
});
test('B5b3c initial native identity cannot be replaced by factory reader or incomplete/fake frame', async () => {
  const h = await ready({ native: { beforeFinish: async wc => { wc.mainFrame.processId = 0; } } });
  assert.equal(h.page, null); assert.equal(h.scope.live(), false);
  const ok = await ready(); assert.equal(bindComputerBrowserEvidenceReader(ok.scope, async () => ({})), false);
  assert.equal(ok.page.live(), false); await ok.page.close();
});
test('B5b3c navigation, redirect, crash, popup attachment and user input terminate rather than widen approval', async () => {
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview', 'did-navigate-in-page',
    'render-process-gone', 'unresponsive', 'before-input-event', 'before-mouse-event', 'did-fail-load', 'did-fail-provisional-load']) {
    const h = await ready(); let prevented = false;
    h.contents().emit(event, { preventDefault: () => { prevented = true; } }); assert.equal(h.page.live(), false, event);
    if (event.startsWith('will-') || event.startsWith('before-')) assert.equal(prevented, true);
    await h.page.close();
  }
  const h = await ready(); h.contents().emit('did-start-navigation', { url: URL, isMainFrame: true, isSameDocument: false });
  assert.equal(h.page.live(), false); await h.page.close();
});
test('B5b3c a new child frame or second finish/header cannot reuse the proven document response', async () => {
  for (const event of ['child', 'finish', 'headers']) {
    const h = await ready();
    if (event === 'child') h.contents().emit('frame-created', {}, { frame: { parent: h.contents().mainFrame } });
    if (event === 'finish') h.contents().emit('did-finish-load');
    if (event === 'headers') assert.deepEqual(h.call('onHeadersReceived', { id: 7, url: URL, webContentsId: 11,
      method: 'GET', resourceType: 'mainFrame', statusCode: 200 }), { cancel: true });
    assert.equal(h.page.live(), false); await h.page.close();
  }
});
test('B5b3c cancellation and deadline bound a renderer load even when its promise never settles', async () => {
  const f = await scopeFixture(), native = nativeFixture({ hang: true }), net = networkFixture();
  const pending = native.manager.preparePage(f.scope, net.options);
  await new Promise(resolve => setImmediate(resolve)); f.controller.abort();
  assert.equal(await pending, null); assert.equal(native.window().destroys, 1); assert.equal(net.counts().opens, 0);
  const timed = await ready({ scope: { lifetime: 120 }, native: { hang: true } }); assert.equal(timed.page, null);
});
test('B5b3c concurrent managers/readers cannot share a view; task cancellation clears ready state', async () => {
  const h = await ready(); assert.equal(await h.manager.preparePage((await scopeFixture()).scope, h.net.options), null);
  h.controller.abort(); assert.equal(h.page.live(), false); await h.page.close(); assert.equal(h.window().destroys, 1);
});
test('B5b3c native teardown waits for the navigation stack to unwind rather than running inside a microtask', async () => {
  const h = await ready();
  h.contents().emit('did-start-navigation', { url: URL + 'other', isMainFrame: true, isSameDocument: false });
  await Promise.resolve(); assert.equal(h.window().destroys, 0);
  await h.page.close(); assert.equal(h.window().destroys, 1);
});
test('B5b3c cancellation releases a pending task verification without allowing a late check to revive the page', async () => {
  let hang = false, resolve;
  const h = await ready({ scope: { verifyTask: async () => hang ? new Promise(done => { resolve = done; }) : true } });
  hang = true; const pending = h.page.check(); await new Promise(done => setImmediate(done));
  h.controller.abort(); assert.equal(await pending, false); assert.equal(h.page.live(), false); await h.page.close();
  resolve(true); await new Promise(done => setImmediate(done)); assert.equal(h.page.summary(), null);
});
test('B5b3c concurrent identity checks fail closed instead of sharing or renewing evidence', async () => {
  const h = await ready(); const first = h.page.check(), second = h.page.check();
  assert.deepEqual(await Promise.all([first, second]), [false, false]); await h.page.close();
});
test('B5b3c transport provenance rejects copies, altered bytes, wrong scope/request binding, release and replay', async () => {
  for (const mode of ['copy', 'mutate', 'scope', 'id', 'url', 'type', 'contents', 'released', 'revoked', 'valid']) {
    const f = await scopeFixture(); f.scope.bind({ webContentsId: 11, partition: 'whale-browser-' + 'e'.repeat(48), persistent: false });
    await f.scope.begin(); f.scope.navigationStarted({ url: URL, isMainFrame: true, isSameDocument: false });
    const net = networkFixture(), transport = createComputerBrowserTransport({ ...net.options, scope: f.scope, webContentsId: 11 });
    const original = await transport.fetch({ id: 7, url: URL, resourceType: 'mainFrame' }); let result = original;
    const binding = { scope: f.scope, webContentsId: 11, id: 7, url: URL, resourceType: 'mainFrame' };
    if (mode === 'copy') result = { ...result };
    if (mode === 'mutate') result.body[0] ^= 1;
    if (mode === 'scope') binding.scope = (await scopeFixture()).scope;
    if (mode === 'id') binding.id++;
    if (mode === 'url') binding.url += 'other';
    if (mode === 'type') binding.resourceType = 'stylesheet';
    if (mode === 'contents') binding.webContentsId++;
    if (mode === 'released') result.release();
    if (mode === 'revoked') f.scope.invalidate();
    const taken = takeComputerBrowserResponse(result, binding);
    if (mode === 'valid') { assert.ok(taken); assert.equal(taken.body.toString(), net.html); assert.equal(taken.digest, net.digest);
      assert.equal(original.body.every(byte => byte === 0), true); assert.equal(takeComputerBrowserResponse(result, binding), null); taken.body.fill(0); }
    else assert.equal(taken, null, mode);
    transport.close();
  }
});
test('B5b3c unknown network options cannot inject another scope or content id; offline preparation remains unavailable for loading', async () => {
  const f = await scopeFixture(), native = nativeFixture();
  assert.equal(await native.manager.preparePage(f.scope, { scope: {}, webContentsId: 99 }), null);
  assert.equal(native.window().destroys, 1);
  const offline = await native.manager.prepare((await scopeFixture()).scope); assert.ok(offline);
  assert.equal(offline.loadURL, undefined); assert.equal(offline.check, undefined); await offline.close();
});

function staticNetwork(onOpen = () => {}) {
  let running = 0, maximum = 0;
  const options = { openResponse: async ({ url }) => {
    running++; maximum = Math.max(maximum, running); onOpen(url);
    await new Promise(resolve => setImmediate(resolve));
    const kind = url.endsWith('.css') ? 'text/css' : url.endsWith('.png') ? 'image/png' : url.endsWith('.woff') ? 'font/woff' : 'text/html';
    const body = Buffer.from(kind === 'text/html' ? '<h1>root</h1>' : kind === 'text/css' ? 'body{color:red}' : 'fixture bytes');
    return { statusCode: 200, responseHeaders: { 'Content-Type': [kind], 'Content-Length': [String(body.length)] },
      body: { async *[Symbol.asyncIterator]() { yield Buffer.from(body); } }, complete: () => true, close: () => { running--; } };
  } };
  return { options, maximum: () => maximum };
}
test('B5b3d same-origin native-frame assets use serial proven transfers, sealed manifest and no tool permission', async () => {
  const opened = [], net = staticNetwork(url => opened.push(url)); let results;
  const h = await ready({ network: net.options, native: { protocolOnly: true, beforeFinish: async (_wc, { resource }) => {
    results = await Promise.all([resource(), resource({ id: 9, url: URL + 'green.png', resourceType: 'image' }),
      resource({ id: 10, url: URL + 'font.woff', resourceType: 'font' })]);
  } } });
  assert.ok(h.page); assert.equal(results.every(r => r.status === 200), true); assert.equal(net.maximum(), 1);
  assert.equal(opened.length, 4); assert.equal(h.page.resourceSummary().count, 4);
  assert.match(h.page.resourceSummary().manifestDigest, /^[a-f0-9]{64}$/);
  assert.equal(await h.page.check(), true); assert.equal(h.scope.permitsTool('observe'), false); await h.page.close();
});
test('B5b3d wrong origin/frame/method/initiator/query and dynamic assets deny before transport', async () => {
  for (const change of [{ url: 'https://other.example/style.css' }, { url: URL + 'style.css?v=1' }, { method: 'POST' },
    { frame: { parent: null } }, { webContentsId: 99 }, { initiatorOrigin: 'https://evil.example' },
    { resourceType: 'script' }, { resourceType: 'xhr' }, { resourceType: 'media' }, { uploadData: [{}] }]) {
    const opened = [], net = staticNetwork(url => opened.push(url)); let response;
    const h = await ready({ network: net.options, native: { beforeFinish: async (_wc, { resource }) => { response = await resource(change); } } });
    assert.equal(response, null); assert.equal(opened.length, 1); assert.ok(h.page); await h.page.close();
  }
});
test('B5b3d ambiguous reused native id or URL closes page; no second transfer', async () => {
  for (const change of [{ id: 8, url: URL + 'another.css' }, { id: 9 }]) {
    const opened = [], net = staticNetwork(url => opened.push(url));
    const h = await ready({ network: net.options, native: { beforeFinish: async (_wc, { resource }) => {
      assert.equal((await resource()).status, 200); assert.equal(await resource(change), null);
    } } });
    assert.equal(h.page, null); assert.equal(opened.length, 2);
  }
});
test('B5b3d unsolicited or replayed protocol cannot substitute admitted resource', async () => {
  for (const incoming of [{ initiatorOrigin: 'https://evil.example' }, { method: 'POST' }, { body: {} }, { url: URL + 'other.css' }]) {
    const opened = [], net = staticNetwork(url => opened.push(url));
    const h = await ready({ network: net.options, native: { beforeFinish: async (_wc, { resource }) => {
      assert.equal((await resource({}, incoming)).status, 403);
    } } });
    assert.equal(h.page, null); assert.equal(opened.length, 1);
  }
});
test('B5b3d size and MIME of passive response independently bound publication', async () => {
  for (const [type, suffix, mime] of [['stylesheet', 'css', 'text/css'], ['image', 'png', 'image/png'], ['font', 'woff', 'font/woff']]) {
    const base = staticNetwork().options.openResponse;
    const h = await ready({ network: { openResponse: async input => {
      if (input.url === URL) return base(input);
      const body = Buffer.alloc(LIMITS[type] + 1);
      return { statusCode: 200, responseHeaders: { 'Content-Type': [mime], 'Content-Length': [String(body.length)] },
        body: { async *[Symbol.asyncIterator]() { yield body; } }, complete: () => true, close() {} };
    } }, native: { beforeFinish: async (_wc, { resource }) => {
      assert.equal((await resource({ resourceType: type, url: URL + 'oversize.' + suffix })).status, 403);
    } } });
    assert.equal(h.page, null);
  }
  const h = await ready({ network: staticNetwork().options, native: { beforeFinish: async (_wc, { resource }) => {
    assert.equal((await resource({ url: URL + 'wrong.png' })).status, 403);
  } } }); assert.equal(h.page, null);
});
test('B5b3d pending admission bound and unconsumed admitted response cannot seal a page', async () => {
  for (const count of [1, MAX_PENDING + 1]) {
    const opened = [], net = staticNetwork(url => opened.push(url));
    const h = await ready({ network: net.options, native: { beforeFinish: async (wc, { call }) => {
      for (let i = 0; i < count; i++) call('onBeforeRequest', { id: 8 + i, url: URL + i + '.css', method: 'GET',
        webContentsId: wc.id, frame: wc.mainFrame, initiatorOrigin: wc.mainFrame.origin, resourceType: 'stylesheet' });
    } } });
    assert.equal(h.page, null); assert.equal(opened.length, 1);
  }
});
test('B5b3d changed native document during queued transfers stops subsequent I/O', async () => {
  const opened = [], base = staticNetwork(url => opened.push(url)).options.openResponse; let wc;
  const h = await ready({ network: { openResponse: async input => {
    const result = await base(input); if (input.url.endsWith('.css')) wc.mainFrame.processId++; return result;
  } }, native: { beforeFinish: async (contents, { resource }) => {
    wc = contents; const rows = await Promise.all([resource(), resource({ id: 9, url: URL + 'green.png', resourceType: 'image' })]);
    assert.equal(rows.every(r => r.status === 403), true);
  } } }); assert.equal(h.page, null); assert.equal(opened.length, 2);
});
test('B5b3d cancellation while queued resources await I/O cannot send the queued request', async () => {
  const f = await scopeFixture(), native = nativeFixture({ beforeFinish: async (_wc, { resource }) => {
    const rows = await Promise.all([resource(), resource({ id: 9, url: URL + 'green.png', resourceType: 'image' })]);
    assert.equal(rows.every(r => r.status === 403), true);
  } });
  const opened = [], base = staticNetwork(url => opened.push(url)).options.openResponse;
  const net = networkFixture({ openResponse: async input => { if (input.url !== URL) { f.controller.abort(); return new Promise(() => {}); } return base(input); } });
  assert.equal(await native.manager.preparePage(f.scope, net.options), null);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(opened.length, 1);
});

const PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVmcAAAAASUVORK5CYII=', 'base64');

test('B6f page close removes only owned protocol and preserves inert deny hooks', async () => {
  const h = await ready(), oldProtocol = h.protocols.https;
  await h.page.close(); assert.equal(h.protocols.https, undefined);
  for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived'])
    assert.deepEqual(h.call(name, { url: URL, resourceType: 'mainFrame' }), { cancel: true });
  assert.equal((await oldProtocol({ url: URL, method: 'GET', body: null })).status, 403);
  assert.equal(h.net.counts().opens, 1); assert.equal(h.manager.diagnostics().pendingNativeCleanup, 0);
});
test('B6f failed protocol removal keeps invalid scope deny and cleanup-failed closed', async () => {
  const h = await ready(); h.contents().session.protocol.unhandle = () => { throw Error('protocol_failure'); };
  assert.deepEqual(await h.page.close(), { ok: false }); assert.equal(h.cleared.length, 4);
  assert.equal(h.manager.status().reason, 'cleanup_failed');
  assert.deepEqual(h.call('onBeforeRequest', { url: URL }), { cancel: true });
  assert.equal((await h.protocols.https({ url: URL, method: 'GET', body: null })).status, 403);
  assert.equal(h.net.counts().opens, 1);
});
test('B6f partial page adapter failure still removes its owned protocol registration', async () => {
  const f = await scopeFixture(), native = nativeFixture({ failHooks: true }), network = networkFixture();
  assert.equal(await native.manager.preparePage(f.scope, network.options), null);
  assert.equal(native.protocols.https, undefined); assert.equal(f.scope.live(), false);
  assert.equal(network.counts().opens, 0); assert.equal(native.cleared.length, 4);
  assert.equal(native.manager.diagnostics().windows, 0); await native.manager.dispose();
});
test('B6f shutdown during hung native load settles prepare without resurrecting page', async () => {
  const f = await scopeFixture(), native = nativeFixture({ hang: true });
  const pending = native.manager.preparePage(f.scope, networkFixture().options);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await native.manager.dispose(), { ok: true }); assert.equal(await pending, null);
  assert.equal(native.window().destroys, 1); assert.equal(native.manager.status().reason, 'exiting');
  assert.equal(native.protocols.https, undefined);
});
test('B6f retained handles do not retain released preview records across repeated observations', async () => {
  const before = getComputerBrowserObservationDiagnostics(), handles = [];
  for (let i = 0; i < 100; i++) {
    const h = await observationFixture(), handle = await h.observer.preview(); handles.push(handle);
    assert.equal(getComputerBrowserObservationDiagnostics().retainedBytes, before.retainedBytes + PIXEL_PNG.length);
    handle.release(); handle.release(); h.scope.invalidate();
    assert.deepEqual(getComputerBrowserObservationDiagnostics(), before);
    assert.equal(takeComputerBrowserPreview(handle, { scope: h.scope }), null); assert.ok(h.encoded().every(byte => byte === 0));
  }
  assert.equal(handles.length, 100); assert.ok(Object.isFrozen(getComputerBrowserObservationDiagnostics()));
});
async function observationFixture(options = {}) {
  const f = await scopeFixture(options.scope); let callback, removed = 0, requested = 0, encoded;
  const context = { frame: { routingId: 3 }, documentDigest: 'a'.repeat(64), assets: { count: 1, manifestDigest: 'b'.repeat(64) } };
  const image = { isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }),
    toPNG: () => { encoded = Buffer.from(PIXEL_PNG); return encoded; }, ...options.image };
  const observer = createComputerBrowserObservation({ scope: f.scope, check: options.check || (async () => true),
    readContext: () => context,
    subscribePaint: fn => { callback = fn; return () => { callback = null; removed++; }; },
    requestPaint: () => { requested++; if (!options.hang) setImmediate(() => callback?.(image)); },
  });
  return { ...f, observer, context, image, removed: () => removed, requested: () => requested, encoded: () => encoded,
    paint: () => callback?.(image) };
}
test('B5b3d local-only fresh paint preview is branded, bounded, one-use and clears owned encoded pixels', async () => {
  const h = await observationFixture(), handle = await h.observer.preview(); assert.ok(handle);
  assert.equal(handle.body, undefined); assert.equal(handle.context, undefined); assert.equal(handle.modelAllowed, false);
  assert.equal(handle.width, 1); assert.equal(h.requested(), 1); assert.equal(h.removed(), 1);
  assert.equal(takeComputerBrowserPreview({ ...handle }, { scope: h.scope }), null);
  assert.equal(takeComputerBrowserPreview(handle, { scope: (await scopeFixture()).scope }), null);
  const value = takeComputerBrowserPreview(handle, { scope: h.scope }); assert.ok(value); assert.deepEqual(value.body, PIXEL_PNG);
  assert.deepEqual(value.context, h.context); assert.equal(value.modelAllowed, false); assert.equal(h.encoded().every(x => x === 0), true);
  assert.equal(takeComputerBrowserPreview(handle, { scope: h.scope }), null); value.body.fill(0); h.scope.invalidate();
});
test('B5b3d next local preview releases predecessor without renewing task budget', async () => {
  const h = await observationFixture(), first = await h.observer.preview(), firstBuffer = h.encoded();
  const second = await h.observer.preview(); assert.ok(second); assert.equal(firstBuffer.every(x => x === 0), true);
  assert.equal(takeComputerBrowserPreview(first, { scope: h.scope }), null); assert.equal(h.steps(), 0);
  h.scope.invalidate(); assert.equal(h.encoded().every(x => x === 0), true); assert.equal(takeComputerBrowserPreview(second, { scope: h.scope }), null);
});
test('B5b3d forged scope/invalid dimensions/empty/malformed or oversized encoding never publish preview', async () => {
  assert.equal(createComputerBrowserObservation({ scope: {} }), null);
  for (const image of [{ isEmpty: () => true }, { getSize: () => ({ width: 1601, height: 1 }) },
    { getSize: () => ({ width: 1, height: 1201 }) }, { getSize: () => ({ width: 0, height: 1 }) },
    { getSize: () => ({ width: 1.5, height: 1 }) }, { toPNG: () => Buffer.alloc(MAX_PNG + 1) },
    { toPNG: () => Buffer.from('invalid') }, { toPNG: () => 'not a buffer' },
    { getSize: () => ({ width: 2, height: 1 }) }]) {
    const h = await observationFixture({ image }); assert.equal(await h.observer.preview(), null); assert.equal(h.scope.live(), false); assert.equal(h.removed(), 1);
  }
});
test('B5b3d changing context at post-paint check clears pixels and revokes preview', async () => {
  let checks = 0, h;
  h = await observationFixture({ check: async () => { if (++checks === 2) h.context.frame.routingId++; return true; } });
  assert.equal(await h.observer.preview(), null); assert.equal(h.scope.live(), false); assert.equal(h.encoded().every(x => x === 0), true);
});
test('B5b3d cancellation bounds missing paint and detaches listener; late image cannot revive result', async () => {
  const h = await observationFixture({ hang: true }), pending = h.observer.preview();
  await new Promise(resolve => setImmediate(resolve)); h.controller.abort();
  assert.equal(await pending, null); assert.equal(h.removed(), 1); h.paint(); assert.equal(h.encoded(), undefined);
});
test('B5b3d concurrent local previews fail closed; none can continue after cancellation', async () => {
  const h = await observationFixture({ hang: true }); const first = h.observer.preview(), second = h.observer.preview();
  assert.deepEqual(await Promise.all([first, second]), [null, null]); assert.equal(h.scope.live(), false);
});
test('B5b3d mutated or released retained bytes cannot be extracted', async () => {
  for (const mode of ['mutated', 'released']) {
    const h = await observationFixture(), handle = await h.observer.preview();
    if (mode === 'mutated') h.encoded()[0] ^= 1; else handle.release();
    assert.equal(takeComputerBrowserPreview(handle, { scope: h.scope }), null); h.scope.invalidate();
  }
});
test('B5b3d preview cap is independent of original task steps and never grants upload', async () => {
  const h = await observationFixture();
  for (let i = 0; i < 40; i++) assert.ok(await h.observer.preview());
  assert.equal(await h.observer.preview(), null); assert.equal(h.scope.live(), false); assert.equal(h.steps(), 0);
});
test('B5b3d page adapter captures only its own fresh paint and includes sealed source evidence', async () => {
  const h = await ready(); let calls = 0;
  const png = Buffer.from(PIXEL_PNG); png.writeUInt32BE(2, 16);
  h.contents().invalidate = () => { calls++; const ownCall = calls; setImmediate(() => h.contents().emit('paint', {}, {}, {
    isEmpty: () => ownCall === 1, getSize: () => ({ width: 2, height: 1 }), toPNG: () => Buffer.from(png),
    toBitmap: () => ownCall < 3 ? Buffer.alloc(8, 255) : Buffer.from([0, 0, 0, 255, 255, 255, 255, 255]),
  })); };
  const handle = await h.page.preview(); assert.ok(handle); assert.equal(calls, 3);
  const taken = takeComputerBrowserPreview(handle, { scope: h.scope }); assert.ok(taken);
  assert.equal(taken.context.documentDigest, h.net.digest); assert.equal(taken.context.frame.webContentsId, h.contents().id);
  assert.equal(taken.context.assets.count, 1); assert.equal(h.steps(), 1); taken.body.fill(0); await h.page.close();
});
test('B5b3d hung native cleanup returns failure and permanently disables this manager instead of hanging exit', async () => {
  const h = await ready(); h.contents().session.closeAllConnections = () => new Promise(() => {});
  assert.deepEqual(await h.page.close(), { ok: false }); assert.equal(h.window().isDestroyed(), true);
  assert.equal(await h.manager.prepare((await scopeFixture()).scope), null);
});
test('solid queued frames never become uploadable; cancellation stops repaints and detaches observer', async () => {
  const h = await ready(); let calls = 0;
  h.contents().invalidate = () => {
    if (++calls === 4) { h.scope.invalidate(); return; }
    setImmediate(() => h.contents().emit('paint', {}, {}, {
      getSize: () => ({ width: 2, height: 1 }), toBitmap: () => Buffer.alloc(8, 255),
    }));
  };
  assert.equal(await h.page.preview(), null); await h.page.close();
  assert.equal(calls, 4); assert.equal(h.contents().listenerCount('paint'), 0);
  assert.equal(h.steps(), 1);
});
test('B5b3d resource lifetime request cap stops the next asset without silently resetting the ledger', async () => {
  const opened = [], net = staticNetwork(url => opened.push(url));
  const h = await ready({ network: net.options, native: { beforeFinish: async (_wc, { resource }) => {
    for (let i = 0; i < 95; i++) assert.equal((await resource({ id: 8 + i, url: URL + 'asset' + i + '.css' })).status, 200);
    assert.equal(await resource({ id: 103, url: URL + 'asset95.css' }), null);
  } } }); assert.equal(h.page, null); assert.equal(opened.length, 96);
});
test('B5b3d original deadline bounds missing paint and releases retained preview pixels', async () => {
  const hanging = await observationFixture({ scope: { lifetime: 90 }, hang: true });
  assert.equal(await hanging.observer.preview(), null); assert.equal(hanging.scope.live(), false); assert.equal(hanging.removed(), 1);
  const h = await observationFixture({ scope: { lifetime: 90 } }), handle = await h.observer.preview(); assert.ok(handle);
  await new Promise(resolve => setTimeout(resolve, 110));
  assert.equal(h.encoded().every(x => x === 0), true); assert.equal(takeComputerBrowserPreview(handle, { scope: h.scope }), null);
});
test('B5b3d cancellation releases hung pre-paint verification and no late verifier may request pixels', async () => {
  let resolve;
  const h = await observationFixture({ check: () => new Promise(done => { resolve = done; }) }), pending = h.observer.preview();
  await new Promise(done => setImmediate(done)); h.controller.abort(); assert.equal(await pending, null);
  resolve(true); await new Promise(done => setImmediate(done)); assert.equal(h.requested(), 0);
});
test('B5b3d session cleanup waits another native turn after view destruction, not just its closed event', async () => {
  const h = await ready(); let nativeDestructionPending = false, calls = 0;
  h.window().on('closed', () => { nativeDestructionPending = true; setImmediate(() => { nativeDestructionPending = false; }); });
  h.contents().session.closeAllConnections = async () => { calls++; assert.equal(nativeDestructionPending, false); };
  assert.deepEqual(await h.page.close(), { ok: true }); assert.equal(calls, 1);
});
