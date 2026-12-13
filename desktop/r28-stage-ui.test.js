'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const stage = path.join(__dirname, '../.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/stage/app');
const A = 'p_12345678', B = 'p_87654321';
function setup(overrides = {}) {
  const handlers = new Map(), calls = [], prompts = [];
  const live = { personaId: A, epoch: 1, busy: false, visible: true, trusted: true };
  const window = { isDestroyed: () => false, isVisible: () => live.visible };
  const deps = { view: { current: () => ({ personaId: live.personaId, epoch: live.epoch, busy: live.busy }) },
    hostToken: 'synthetic-host-token', mainWindow: window, isTrustedMainFrame: () => live.trusted,
    dialog: { showMessageBox: async (_win, options) => { prompts.push(options); return { response: 1 }; } },
    requestApi: async (route, options) => { calls.push({ route, options }); const p = JSON.parse(options.body);
      return route.endsWith('/view') ? { ok: true } : { ok: true, personaId: p.personaId, policy: { enabled: p.enabled, epoch: 3 }, generation: { authorized: true } }; },
    ...overrides };
  require(path.join(stage, 'desktop/r27-daily-ipc')).registerIpc({ handle: (name, fn) => handlers.set(name, fn) }, deps);
  return { live, calls, prompts, deps, config: value => handlers.get('r27:config')({}, value) };
}
test('actual stage config asks native bounded consent then private view and config with trusted state', async () => {
  const f = setup(); const result = await f.config({ personaId: A, enabled: true });
  assert.equal(result.ok, true); assert.equal(result.settings.enabled, true);
  assert.deepEqual(f.calls.map(call => call.route), ['/app/api/r28/view', '/app/api/r28/proactive/config']);
  assert.deepEqual(JSON.parse(f.calls[0].options.body), { personaId: A, viewEpoch: 1, visible: true, chatting: false });
  assert.deepEqual(JSON.parse(f.calls[1].options.body), { personaId: A, enabled: true });
  for (const call of f.calls) assert.deepEqual(call.options.headers, { 'x-dsh-host-token': 'synthetic-host-token' });
  const detail = f.prompts[0].detail;
  for (const part of ['deepseek-flash', 'MAX', '1200', '24 小时最多 2 次', '4.22', '8 条', '2000', '静默', '冷却', '不向 QQ', '重新批准', '非供应商硬']) assert.ok(detail.includes(part), part);
  assert.equal('generation' in result, false);
});
test('foreign/hidden/untrusted/busy role, forged epoch and duplicate config never reach approval or network', async () => {
  for (const patch of [{ personaId: B }, { visible: false }, { trusted: false }, { busy: true }]) {
    const f = setup(); Object.assign(f.live, patch);
    assert.equal((await f.config({ personaId: A, enabled: true })).ok, false);
    assert.equal(f.calls.length, 0); assert.equal(f.prompts.length, 0);
  }
  const f = setup(); assert.equal((await f.config({ personaId: A, enabled: true, epoch: 1 })).ok, false);
  assert.equal(f.calls.length, 0);
});
test('cancel, role/epoch change after dialog and changed view receipt prevent config writes', async () => {
  for (const change of ['cancel', 'role', 'epoch', 'hidden', 'view']) {
    const f = setup();
    f.deps.dialog.showMessageBox = async () => {
      if (change === 'role') f.live.personaId = B;
      if (change === 'epoch') f.live.epoch++;
      if (change === 'hidden') f.live.visible = false;
      return { response: change === 'cancel' ? 0 : 1 };
    };
    if (change === 'view') f.deps.requestApi = async (route, options) => { f.calls.push({ route, options }); f.live.epoch++; return { ok: true }; };
    const result = await f.config({ personaId: A, enabled: true }); assert.equal(result.ok, false);
    assert.equal(result.cancelled === true, change === 'cancel');
    assert.equal(f.calls.some(call => call.route.endsWith('/config')), false);
  }
});
test('double activation is bounded and disabled state needs no new native model approval', async () => {
  let finish;
  const f = setup(); f.deps.dialog.showMessageBox = () => new Promise(resolve => { finish = resolve; });
  const first = f.config({ personaId: A, enabled: true });
  assert.equal((await f.config({ personaId: A, enabled: true })).ok, false);
  finish({ response: 1 }); assert.equal((await first).ok, true); assert.equal(f.calls.length, 2);
  f.deps.dialog.showMessageBox = async () => { throw Error('unexpected dialog'); };
  assert.equal((await f.config({ personaId: A, enabled: false })).ok, true);
  assert.equal(f.calls.length, 4);
});
test('unknown config receipt and epoch changed after config are never false success', async () => {
  for (const failure of ['wrong', 'changed', 'throw']) {
    const f = setup(); f.deps.requestApi = async route => {
      if (route.endsWith('/view')) return { ok: true };
      if (failure === 'throw') throw Error('private-key-path');
      if (failure === 'changed') f.live.epoch++;
      return { ok: true, personaId: A, policy: { enabled: failure !== 'wrong', epoch: 4 } };
    };
    const result = await f.config({ personaId: A, enabled: true });
    assert.equal(result.ok, false); assert.equal(JSON.stringify(result).includes('private-key-path'), false);
  }
});
function preload() {
  let api; const listeners = new Map(), invokes = [];
  const electron = { contextBridge: { exposeInMainWorld: (name, value) => { assert.equal(name, 'whaleApp'); api = value; } },
    webUtils: {}, ipcRenderer: { invoke: (...args) => { invokes.push(args); return Promise.resolve({ ok: true }); },
      on: (name, listener) => listeners.set(name, listener), removeListener: (name, listener) => { if (listeners.get(name) === listener) listeners.delete(name); } } };
  vm.runInNewContext(fs.readFileSync(path.join(stage, 'desktop/preload.js'), 'utf8'), { require: name => { assert.equal(name, 'electron'); return electron; } });
  return { api, listeners, invokes };
}
const work = () => ({ id: '12345678-1234-1234-1234-123456789abc', personaId: A, requestId: 'r_synthetic',
  operation: 'directory_count', status: 'reading', calls: 1, collapsed: false,
  events: [{ phase: 'approved', at: 1, private: 'secret' }], reasoning: 'secret', path: 'private', token: 'secret' });
test('actual preload exposes only fixed R28 invokes and public event allowlist, with unsubscribe', async () => {
  const f = preload();
  await f.api.r28View(A); await f.api.r28Tick(A); await f.api.labelSticker({ personaId: A }); await f.api.deliveryTarget(A);
  assert.deepEqual(f.invokes.map(call => call[0]), ['r28:view', 'r28:tick', 'r28:label', 'r28:target']);
  const seen = [], off = f.api.onWorkProgress(value => seen.push(value));
  f.listeners.get('r28:work-progress')({}, work());
  assert.equal(seen.length, 1); assert.equal(seen[0].collapsed, true); assert.equal(Object.isFrozen(seen[0]), true);
  assert.equal(JSON.stringify(seen[0]).includes('secret'), false); assert.equal('path' in seen[0], false);
  assert.deepEqual(Object.keys(seen[0].events[0]), ['phase', 'at']); off(); assert.equal(f.listeners.size, 0);
});
test('actual preload refuses malformed work events and derives result text from verified safe facts', () => {
  const f = preload(), seen = []; f.api.onWorkProgress(value => seen.push(value)); const emit = value => f.listeners.get('r28:work-progress')({}, value);
  for (const change of [{ status: 'fake_success' }, { calls: 3 }, { id: '../private' }, { requestId: 'https://x' }, { events: [{ phase: 'reasoning', at: 1 }] }, { status: 'completed', result: { verified: false } }]) emit({ ...work(), ...change });
  assert.equal(seen.length, 0);
  emit({ ...work(), status: 'completed', result: { verified: true, facts: { count: 3, path: 'secret' }, narrative: 'private key secret' } });
  assert.equal(seen.length, 1); assert.deepEqual(Object.keys(seen[0].result.facts), ['count']);
  assert.match(seen[0].result.narrative, /3 个普通文件/); assert.equal(JSON.stringify(seen[0]).includes('secret'), false);
});
test('actual stage app wires live, recovered and history stickers with recall/reset and optional progress', { skip: "r28-daily-ui / r28-work-progress-ui 未被任何页面加载，属退役死代码；保留用例仅作历史记录" }, () => {
  const source = fs.readFileSync(path.join(stage, 'ui/app.js'), 'utf8'), html = fs.readFileSync(path.join(stage, 'ui/index.html'), 'utf8');
  for (const text of ['stickerId: result.sticker_id', 'stickerId: status.result.sticker_id', 'stickerId: row.recalled === true ? null : row.sticker_id',
    'whaleR28Daily?.recall(messageId, personaId)', 'whaleR28Daily?.resetMessages()', 'row.isConnected', 'stickerGeneration === state.historyGeneration', 'onWorkProgress?.', 'whaleR28Daily?.pulse()']) assert.ok(source.includes(text), text);
  assert.ok(html.indexOf('r28-daily-ui.js') < html.indexOf('src="app.js"'));
  assert.ok(html.indexOf('r28-work-progress-ui.js') < html.indexOf('src="app.js"'));
  assert.match(html, /<title>鲸鱼娘 R28 · 统一日常能力<\/title>/);
  assert.equal(fs.readFileSync(path.join(stage, 'ui/r28-daily-ui.js'), 'utf8'), fs.readFileSync(path.join(__dirname, '../ui/r28-daily-ui.js'), 'utf8'));
});
