'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createComputerResourceAuthorizer } = require('./computer-resource-authorization');
const { createComputerBrowserScope } = require('./computer-browser-scope');
const { createComputerBrowserIsolation, MAX_PROFILES } = require('./computer-browser-isolation');

async function scopeFixture(options = {}) {
  const controller = new AbortController();
  const state = { appRef: 'a'.repeat(48), generation: 1, snapshotToken: 'b'.repeat(48),
    policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64), active: true };
  const deadline = options.deadline || Date.now() + 60000;
  const auth = createComputerResourceAuthorizer({ appRefs: [state.appRef], expiresAtMs: deadline,
    policyRevision: state.policyRevision, recipientRevision: state.recipientRevision,
    getContext: () => state, signal: controller.signal, confirm: async () => true });
  const row = await auth.prepareUrl('https://www.microsoft.com/');
  const fields = { resourceRef: row.resourceRef, requestId: '1'.repeat(48), appRef: state.appRef,
    generation: 1, snapshotToken: state.snapshotToken };
  const grant = await auth.authorize(fields);
  const scope = await createComputerBrowserScope({ authorizer: auth, grant, fields, expiresAtMs: deadline,
    signal: controller.signal, current: () => state.active, verifyTask: async () => true,
    consumeStep: () => true, readEvidence: async () => null });
  return { scope, controller, state };
}

function sessionFixture({ persistent = false, failCleanup = false } = {}) {
  const ses = new EventEmitter(), handlers = {}, cleared = [];
  ses.isPersistent = () => persistent;
  ses.webRequest = Object.fromEntries(['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']
    .map(name => [name, handler => { handlers[name] = handler; }]));
  for (const name of ['setPermissionCheckHandler', 'setPermissionRequestHandler', 'setDevicePermissionHandler', 'setDisplayMediaRequestHandler']) {
    ses[name] = handler => { handlers[name] = handler; };
  }
  for (const name of ['closeAllConnections', 'clearStorageData', 'clearCache', 'clearHostResolverCache']) {
    ses[name] = async () => { cleared.push(name); if (failCleanup && name === 'clearStorageData') throw new Error('cleanup_failed'); };
  }
  return { ses, handlers, cleared };
}

function managerFixture(options = {}) {
  const sessions = [], windows = [], partitions = [];
  const manager = createComputerBrowserIsolation({
    ...options.timers,
    fromPartition(partition, preferences) {
      partitions.push(partition); assert.deepEqual(preferences, { cache: false });
      const fixture = options.session || sessionFixture(options); sessions.push(fixture); return fixture.ses;
    },
    createWindow(preferences) {
      const fixture = sessions.at(-1); assert.equal(Object.keys(fixture.handlers).length, 7, 'guards before renderer');
      const win = new EventEmitter(), wc = new EventEmitter();
      win.webContents = wc; wc.id = windows.length + 1; wc.session = preferences.webPreferences.session;
      wc.stop = () => { win.stops++; }; wc.setWindowOpenHandler = handler => { win.open = handler; };
      win.options = preferences; win.stops = 0; win.destroys = 0;
      win.isDestroyed = () => win.destroys > 0;
      win.destroy = () => { win.destroys++; win.emit('closed'); };
      win.setMenu = value => { win.menu = value; };
      if (options.wrongSession) wc.session = options.wrongSession;
      windows.push(win); return win;
    },
  });
  return { manager, sessions, windows, partitions };
}

function fixtureTimers() {
  const active = new Set(); return { active,
    setTimer(fn, ms) { const handle = { fn, ms, unref() {} }; active.add(handle); return handle; },
    clearTimer(handle) { active.delete(handle); } };
}

test('B6f stop exception still attempts owned window destruction and all session cleanup', async () => {
  const h = managerFixture(), view = await h.manager.prepare((await scopeFixture()).scope);
  h.windows[0].webContents.stop = () => { throw Error('stop_failure'); };
  assert.deepEqual(await view.close(), { ok: false }); assert.equal(h.windows[0].destroys, 1);
  assert.equal(h.sessions[0].cleared.length, 4); assert.equal(h.manager.diagnostics().windows, 0);
  assert.equal(h.manager.status().reason, 'cleanup_failed');
});
test('B6f failed destruction is visible until actual close and never enables a new profile', async () => {
  const h = managerFixture(), view = await h.manager.prepare((await scopeFixture()).scope);
  h.windows[0].destroy = () => { throw Error('destroy_failure'); };
  assert.deepEqual(await view.close(), { ok: false }); assert.equal(h.manager.diagnostics().windows, 1);
  assert.equal(h.sessions[0].cleared.length, 4); assert.equal(await h.manager.prepare((await scopeFixture()).scope), null);
  h.windows[0].destroys = 1; h.windows[0].emit('closed'); assert.equal(h.manager.diagnostics().windows, 0);
  assert.deepEqual(await h.manager.dispose(), { ok: false });
});
test('B6f cleanup timeout distinguishes pending native work from closed view and late failure is observed', async () => {
  const timers = fixtureTimers(), h = managerFixture({ timers }), view = await h.manager.prepare((await scopeFixture()).scope);
  let reject; h.sessions[0].ses.clearStorageData = () => new Promise((_resolve, fail) => { reject = fail; });
  const closing = view.close();
  while (!reject) await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.manager.diagnostics().cleaning, 1); assert.equal(h.manager.diagnostics().windows, 0);
  [...timers.active].find(handle => handle.ms === 2000).fn();
  assert.deepEqual(await closing, { ok: false }); assert.equal(timers.active.size, 0);
  assert.equal(h.manager.diagnostics().pendingNativeCleanup, 1); assert.equal(h.manager.status().reason, 'cleanup_failed');
  reject(Error('late_native_error')); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.manager.diagnostics().pendingNativeCleanup, 0);
  assert.equal(await h.manager.prepare((await scopeFixture()).scope), null);
});
test('B6f disposed manager never creates a new partition including idle disposal', async () => {
  const idle = managerFixture(); assert.deepEqual(await idle.manager.dispose(), { ok: true });
  assert.equal(idle.manager.status().reason, 'exiting'); assert.equal(await idle.manager.prepare((await scopeFixture()).scope), null);
  assert.equal(idle.partitions.length, 0);
  const h = managerFixture(), view = await h.manager.prepare((await scopeFixture()).scope);
  const results = await Promise.all([h.manager.dispose(), view.close(), h.manager.dispose()]);
  assert.ok(results.every(result => result.ok)); assert.equal(h.windows[0].destroys, 1);
  assert.equal(h.manager.diagnostics().activeViews, 0); assert.equal(h.manager.status().reason, 'exiting');
});
test('B6f full lifetime quota cycles release timers and views but never reclaim Chromium session quota', async () => {
  const timers = fixtureTimers(), h = managerFixture({ timers });
  for (let i = 0; i < MAX_PROFILES; i++) {
    const view = await h.manager.prepare((await scopeFixture()).scope); assert.ok(view); await view.close();
    assert.equal(timers.active.size, 0);
    assert.deepEqual(h.manager.diagnostics(), { activeViews: 0, windows: 0, cleaning: 0, pendingNativeCleanup: 0, profiles: i + 1 });
  }
  assert.equal(h.manager.status().reason, 'profile_limit'); assert.equal(h.partitions.length, MAX_PROFILES);
  assert.equal(new Set(h.partitions).size, MAX_PROFILES);
});
test('B5b3f availability reports busy/cleanup/quota without creating profiles or exposing resources', async () => {
  const h = managerFixture();
  assert.equal(h.manager.status().available, true); assert.equal(h.manager.status().profiles, 0);
  assert.equal(h.partitions.length, 0); assert.equal(h.windows.length, 0);
  for (let i = 0; i < MAX_PROFILES; i++) {
    const view = await h.manager.prepare((await scopeFixture()).scope); assert.ok(view);
    assert.equal(h.manager.status().reason, 'busy'); assert.equal(h.manager.status().profiles, i + 1);
    await view.close();
  }
  assert.equal(h.manager.status().reason, 'profile_limit'); assert.equal(h.manager.status().available, false);
  assert.equal(await h.manager.prepare((await scopeFixture()).scope), null); assert.equal(h.partitions.length, MAX_PROFILES);
  assert.deepEqual(Object.keys(h.manager.status()).sort(), ['available', 'maxProfiles', 'message', 'profiles', 'reason']);
  const broken = managerFixture({ failCleanup: true });
  await (await broken.manager.prepare((await scopeFixture()).scope)).close();
  assert.equal(broken.manager.status().reason, 'cleanup_failed'); assert.equal(broken.manager.status().available, false);
  assert.equal(createComputerBrowserIsolation().status().reason, 'unavailable');
});

test('B5b3a isolated preparation uses fresh memory partition, default-deny before renderer and no executable page', async () => {
  const h = managerFixture(), f = await scopeFixture(), view = await h.manager.prepare(f.scope);
  assert.ok(view); const { options } = h.windows[0];
  assert.match(h.partitions[0], /^whale-browser-[a-f0-9]{48}$/);
  assert.equal(options.show, false); assert.equal(options.focusable, false);
  const prefs = options.webPreferences;
  for (const key of ['sandbox', 'contextIsolation', 'webSecurity', 'disableDialogs']) assert.equal(prefs[key], true, key);
  for (const key of ['javascript', 'nodeIntegration', 'nodeIntegrationInSubFrames', 'nodeIntegrationInWorker',
    'allowRunningInsecureContent', 'webviewTag', 'plugins', 'devTools', 'navigateOnDragDrop']) assert.equal(prefs[key], false, key);
  assert.equal(prefs.preload, undefined); assert.equal(JSON.stringify(view), '{"kind":"browser-prepared-offline"}');
  assert.deepEqual(h.windows[0].open({ url: 'https://www.microsoft.com/' }), { action: 'deny' });
  assert.equal(view.loadURL, undefined); assert.equal(view.webContents, undefined); assert.equal(view.session, undefined);
  assert.equal(view.live(), true); assert.deepEqual(await view.close(), { ok: true });
});

test('B5b3a offline request, permissions, capture, device and download are all denied', async () => {
  const h = managerFixture(), { scope } = await scopeFixture(), view = await h.manager.prepare(scope);
  const { handlers, ses } = h.sessions[0];
  for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']) {
    let result; handlers[name]({ url: 'https://www.microsoft.com/' }, value => { result = value; }); assert.deepEqual(result, { cancel: true });
  }
  assert.equal(handlers.setPermissionCheckHandler(), false); assert.equal(handlers.setDevicePermissionHandler(), false);
  let permission, media;
  handlers.setPermissionRequestHandler(null, 'clipboard-read', value => { permission = value; }); assert.equal(permission, false);
  handlers.setDisplayMediaRequestHandler({}, value => { media = value; }); assert.deepEqual(media, {});
  let prevented = false, cancelled = false;
  ses.emit('will-download', { preventDefault() { prevented = true; } }, { cancel() { cancelled = true; } });
  assert.equal(prevented && cancelled, true); await view.close();
});

test('B5b3a cancellation disposes owned session exactly once, including synchronous closed reentry', async () => {
  const h = managerFixture(), f = await scopeFixture(), view = await h.manager.prepare(f.scope);
  f.controller.abort(); assert.equal(view.live(), false);
  const results = await Promise.all([view.close(), view.close()]); assert.deepEqual(results, [{ ok: true }, { ok: true }]);
  assert.equal(h.windows[0].destroys, 1); assert.equal(h.windows[0].stops, 1);
  assert.deepEqual(h.sessions[0].cleared, ['closeAllConnections', 'clearStorageData', 'clearCache', 'clearHostResolverCache']);
  assert.equal(f.scope.live(), false);
});

test('B5b3a task expiry closes without user clicking stop and revoked current state cannot remain live', async () => {
  const h = managerFixture(), f = await scopeFixture({ deadline: Date.now() + 120 });
  const view = await h.manager.prepare(f.scope); assert.ok(view);
  await new Promise(resolve => setTimeout(resolve, 170));
  assert.equal(view.live(), false); await view.close(); assert.equal(h.windows[0].destroys, 1);
  const g = await scopeFixture(), next = await h.manager.prepare(g.scope); g.state.active = false;
  assert.equal(next.live(), false); await next.close(); assert.equal(h.windows[1].destroys, 1);
});

test('B5b3a input/navigation/webview/redirect/in-page/crash events stop the prepared view', async () => {
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview',
    'before-input-event', 'before-mouse-event', 'did-start-navigation', 'did-navigate-in-page', 'render-process-gone', 'unresponsive']) {
    const h = managerFixture(), { scope } = await scopeFixture(), view = await h.manager.prepare(scope);
    let prevented = false;
    h.windows[0].webContents.emit(name, { preventDefault() { prevented = true; } });
    assert.equal(view.live(), false, name); await view.close(); assert.equal(h.windows[0].destroys, 1, name);
    if (name.startsWith('will-') || name.startsWith('before-')) assert.equal(prevented, true, name);
  }
});

test('B5b3a authentication challenges are cancelled, not delegated to real browser credentials', async () => {
  const h = managerFixture(), { scope } = await scopeFixture(), view = await h.manager.prepare(scope);
  let prevented = false, args;
  h.windows[0].webContents.emit('login', { preventDefault() { prevented = true; } }, {}, {}, (...values) => { args = values; });
  assert.equal(prevented, true); assert.deepEqual(args, []); await view.close(); assert.equal(view.live(), false);
});

test('B5b3a fake scope, persistent/default-like partition result and reused session never touch unknown storage', async () => {
  const h = managerFixture(); assert.equal(await h.manager.prepare({ live: () => true }), null); assert.equal(h.sessions.length, 0);
  const real = sessionFixture({ persistent: true }), p = managerFixture({ session: real }), f = await scopeFixture();
  assert.equal(await p.manager.prepare(f.scope), null); assert.deepEqual(real.cleared, []);
  assert.deepEqual(real.handlers, {}); assert.equal(p.windows.length, 0);
  const shared = sessionFixture(), s = managerFixture({ session: shared });
  const first = await s.manager.prepare((await scopeFixture()).scope); await first.close();
  const saved = shared.cleared.length;
  assert.equal(await s.manager.prepare((await scopeFixture()).scope), null);
  assert.equal(shared.cleared.length, saved); assert.equal(s.windows.length, 1);
});

test('B5b3a one active view and bounded lifetime partitions; no implicit cleanup of existing user session', async () => {
  const h = managerFixture(), first = await h.manager.prepare((await scopeFixture()).scope);
  assert.equal(await h.manager.prepare((await scopeFixture()).scope), null); assert.equal(h.partitions.length, 1);
  await first.close();
  for (let i = 1; i < MAX_PROFILES; i++) { const view = await h.manager.prepare((await scopeFixture()).scope); assert.ok(view); await view.close(); }
  assert.equal(await h.manager.prepare((await scopeFixture()).scope), null);
  assert.equal(h.partitions.length, MAX_PROFILES); assert.equal(new Set(h.partitions).size, MAX_PROFILES);
});

test('B5b3a cleanup failure halts manager; wrong renderer session never clears that unrelated session', async () => {
  const bad = managerFixture({ failCleanup: true }), view = await bad.manager.prepare((await scopeFixture()).scope);
  assert.deepEqual(await view.close(), { ok: false }); assert.equal(await bad.manager.prepare((await scopeFixture()).scope), null);
  const other = sessionFixture(), wrong = managerFixture({ wrongSession: other.ses });
  assert.equal(await wrong.manager.prepare((await scopeFixture()).scope), null);
  assert.deepEqual(other.cleared, []); assert.deepEqual(other.handlers, {});
  assert.equal(wrong.windows[0].destroys, 1); assert.equal(wrong.sessions[0].cleared.length, 4);
});
