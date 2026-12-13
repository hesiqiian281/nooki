'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { registerIpc, canonicalDirectory, metadata, catalog } = require('./r29-gallery-ipc');
const A = 'p_12345678', B = 'p_87654321', GEN = '1'.repeat(32), ID = 'u_0a29cafe' + 'a'.repeat(24);
function state(pid = A, more = {}) { return { ok: true, personaId: pid, authorized: true, generation: GEN, source: 'managed', ...more }; }
function page(pid = A, more = {}) { return { ...state(pid), status: 'ready', items: [{ asset_id: ID, label: 'happy' }], offset: 0, total: 1, limit: 64, more: false, nextOffset: null, ...more }; }
function fixture(options = {}) {
  const handlers = new Map(), calls = [], prompts = [], live = { personaId: A, epoch: 1, busy: false, visible: true, trusted: true, ino: 1, alias: false };
  const deps = { view: { current: () => ({ personaId: live.personaId, epoch: live.epoch, busy: live.busy }) }, hostToken: 'synthetic-host',
    mainWindow: { isDestroyed: () => false, isVisible: () => live.visible }, isTrustedMainFrame: () => live.trusted,
    fs: { lstatSync: () => ({ isDirectory: () => true, isSymbolicLink: () => live.alias, dev: 1, ino: live.ino }), realpathSync: value => value },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['C:\\fixture\\gallery'] }),
      showMessageBox: async (_window, value) => { prompts.push(value); return { response: 1 }; } },
    requestApi: async (route, options) => {
      calls.push({ route, options }); const pid = options?.body ? JSON.parse(options.body).personaId : A;
      if (route === '/app/api/r28/view') return { ok: true };
      if (route.endsWith('/managed-root')) return { ok: true, root: 'C:\\fixture\\gallery', token: 'do-not-project' };
      if (route.endsWith('/revoke')) return state(pid, { authorized: false, generation: '2'.repeat(32), source: null });
      if (route.includes('/catalog?')) return page();
      return state(pid, { token: 'do-not-project', root: 'C:\\private' });
    } };
  registerIpc({ handle: (name, fn) => handlers.set(name, fn) }, deps, options);
  return { deps, calls, prompts, live, invoke: (name, value) => handlers.get('r29:gallery-' + name)({}, value) };
}
test('metadata is path-free and an initial unassociated state retains explicit null generation', async () => {
  const f = fixture(), result = await f.invoke('state', A);
  assert.deepEqual(result, state()); assert.deepEqual(f.calls.map(call => call.route), ['/app/api/r28/view', '/app/api/gallery/state?persona_id=' + A]);
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.deepEqual(metadata(state(A, { authorized: false, generation: null, source: null }), A), state(A, { authorized: false, generation: null, source: null }));
});

test('R30 configured gallery can be read during reply without clearing busy or granting new directory access', async () => {
  const f = fixture({ configuredGallery: true }); f.live.busy = true;
  assert.equal((await f.invoke('state', A)).ok, true);
  assert.equal((await f.invoke('catalog', { personaId: A, offset: 0 })).ok, true);
  const views = f.calls.filter(call => call.route.endsWith('/view'));
  assert(views.every(call => JSON.parse(call.options.body).chatting === true));
  const count = f.calls.length;
  assert.equal((await f.invoke('authorize', { personaId: A, source: 'native' })).ok, false);
  assert.equal((await f.invoke('revoke', A)).ok, false);
  assert.equal(f.calls.length, count); assert.equal(f.prompts.length, 0);
});

test('R30 restoring configured gallery accepts a managed fallback receipt without restoring the old external grant', async () => {
  const f = fixture({ configuredGallery: true }), original = f.deps.requestApi;
  f.deps.requestApi = async (route, options) => route.endsWith('/revoke') ? state(A, { generation: '2'.repeat(32), source: 'managed' }) : original(route, options);
  const result = await f.invoke('revoke', A); assert.equal(result.ok, true); assert.equal(result.source, 'managed');
  assert.equal(result.generation, '2'.repeat(32));
});
test('foreign, hidden, busy and untrusted scope refuses all routes before reading directories or network', async () => {
  for (const change of [{ personaId: B }, { visible: false }, { busy: true }, { trusted: false }]) {
    const f = fixture(); Object.assign(f.live, change);
    for (const [name, value] of [['state', A], ['catalog', { personaId: A, offset: 0 }], ['authorize', { personaId: A, source: 'managed' }], ['revoke', A]]) assert.equal((await f.invoke(name, value)).ok, false);
    assert.equal(f.calls.length, 0); assert.equal(f.prompts.length, 0);
  }
});
test('renderer supplies neither paths nor host epochs; catalog offset and fields are exact', async () => {
  const f = fixture();
  for (const value of [{ personaId: A, source: 'managed', root: 'C:\\private' }, { personaId: A, source: 'url' }]) assert.equal((await f.invoke('authorize', value)).ok, false);
  for (const offset of [-1, 0.5, 4097, 1000001, '0']) assert.equal((await f.invoke('catalog', { personaId: A, offset })).ok, false);
  assert.equal(f.calls.length, 0);
});
test('managed authorization reads private root only in main, then confirms role/range and refreshes native view', async () => {
  const f = fixture(), value = await f.invoke('authorize', { personaId: A, source: 'managed' });
  assert.deepEqual(value, state());
  assert.deepEqual(f.calls.map(call => call.route), ['/app/api/r28/view', '/app/api/gallery/managed-root', '/app/api/r28/view', '/app/api/gallery/authorize']);
  assert.deepEqual(JSON.parse(f.calls.at(-1).options.body), { personaId: A, root: 'C:\\fixture\\gallery', source: 'managed' });
  for (const call of f.calls) assert.deepEqual(call.options.headers, { 'x-dsh-host-token': 'synthetic-host' });
  for (const text of [A, '不复制', '分类', 'happy', '以后追加', 'AI', '不透明 ID', '待发区', 'QQ 私聊或群聊', '原QQ通道设置不变']) assert.ok(f.prompts[0].detail.includes(text) || f.prompts[0].message.includes(text), text);
  assert.equal('root' in value, false);
});
test('native selection is association, not import, and cancellation makes no authorization POST', async () => {
  const f = fixture(); f.deps.requestApi = async (route, options) => {
    f.calls.push({ route, options }); return route.endsWith('/view') ? { ok: true } : state(A, { source: 'native' });
  };
  assert.equal((await f.invoke('authorize', { personaId: A, source: 'native' })).ok, true);
  assert.equal(f.calls.some(call => /import|upload|managed-root/.test(call.route)), false);
  const g = fixture(); g.deps.dialog.showOpenDialog = async () => ({ canceled: true });
  assert.equal((await g.invoke('authorize', { personaId: A, source: 'native' })).cancelled, true);
  assert.equal(g.prompts.length, 0); assert.equal(g.calls.some(call => call.route.endsWith('/authorize')), false);
});
test('A-B-A, hidden window, busy transition and changed root invalidate native approval', async () => {
  for (const change of ['role', 'hidden', 'busy', 'directory']) {
    const f = fixture(); f.deps.dialog.showMessageBox = async () => {
      if (change === 'role') { f.live.personaId = B; f.live.epoch++; f.live.personaId = A; f.live.epoch++; }
      if (change === 'hidden') f.live.visible = false;
      if (change === 'busy') f.live.busy = true;
      if (change === 'directory') f.live.ino++;
      return { response: 1 };
    };
    assert.equal((await f.invoke('authorize', { personaId: A, source: 'managed' })).ok, false, change);
    assert.equal(f.calls.some(call => call.route.endsWith('/authorize')), false, change);
  }
});
test('directory canonicalization rejects URLs, UNC, drive roots and reparse aliases without listing files', () => {
  const io = { lstatSync: () => ({ isDirectory: () => true, isSymbolicLink: () => false, dev: 1, ino: 1 }), realpathSync: value => value };
  for (const value of ['C:\\', '\\\\server\\share', 'https://x', '../x', 'C:\\x\n']) assert.throws(() => canonicalDirectory(value, io));
  assert.throws(() => canonicalDirectory('C:\\fixture\\gallery', { ...io, realpathSync: () => 'C:\\elsewhere' }));
  assert.throws(() => canonicalDirectory('C:\\fixture\\gallery', { ...io, lstatSync: () => ({ isDirectory: () => true, isSymbolicLink: () => true }) }));
});
test('catalog paging is bounded and only projects labels/opaque IDs, including unavailable versus empty', async () => {
  const f = fixture(); f.deps.requestApi = async (route, options) => { f.calls.push({ route, options }); return route.endsWith('/view') ? { ok: true } : page(A, { items: [{ asset_id: ID, label: 'happy', path: 'secret' }], offset: 64, total: 66, more: true, nextOffset: 65 }); };
  const value = await f.invoke('catalog', { personaId: A, offset: 64 }); assert.equal(value.ok, true); assert.equal(value.nextOffset, 65);
  assert.deepEqual(Object.keys(value.items[0]), ['asset_id', 'label']); assert.equal(JSON.stringify(value).includes('secret'), false);
  for (const status of ['unavailable', 'capacity_exceeded']) {
    const value = catalog(page(A, { status, total: null, items: [] }), A, 0); assert.equal(value.status, status); assert.equal(value.total, null);
  }
  assert.equal(catalog(page(A, { items: [{ asset_id: 'C:\\private', label: 'x' }] }), A, 0), null);
  assert.equal(catalog(page(A, { items: Array(65).fill({ asset_id: ID, label: 'x' }) }), A, 0), null);
  assert.equal(catalog(page(A, { offset: 64 }), A, 0), null);
  assert.equal(catalog(page(A, { items: [{ asset_id: ID, label: '字'.repeat(41) }] }), A, 0), null);
});
test('revoke is scoped, does not delete/import and old-role receipts are discarded', async () => {
  const f = fixture(), value = await f.invoke('revoke', A); assert.equal(value.authorized, false);
  assert.deepEqual(JSON.parse(f.calls.at(-1).options.body), { personaId: A });
  const g = fixture(); g.deps.requestApi = async (route, options) => { g.calls.push({ route, options }); if (route.endsWith('/revoke')) g.live.epoch++; return route.endsWith('/view') ? { ok: true } : state(A, { authorized: false, source: null }); };
  assert.equal((await g.invoke('revoke', A)).ok, false);
});
test('unknown errors and approval reentry never retry or reveal errors/root paths', async () => {
  let finish;
  const f = fixture(); f.deps.dialog.showMessageBox = () => new Promise(resolve => { finish = resolve; });
  const first = f.invoke('authorize', { personaId: A, source: 'managed' }); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.invoke('authorize', { personaId: A, source: 'managed' })).ok, false);
  finish({ response: 0 }); assert.equal((await first).cancelled, true); assert.equal(f.calls.length, 2);
  const g = fixture(); g.deps.requestApi = async () => { throw Error('private-key-file'); };
  assert.equal(JSON.stringify(await g.invoke('state', A)).includes('private-key-file'), false);
});
