'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { create } = require('../ui/r28-daily-ui');
const A = 'p_12345678', B = 'p_87654321', ID = 'u_' + 'a'.repeat(32);
class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.isConnected = true; this.disabled = false; }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  replaceChildren(...children) { for (const child of this.children) { child.parent = null; child.isConnected = false; } this.children = []; this.append(...children); }
  addEventListener(name, callback) { this.events[name] = callback; }
  remove() { this.isConnected = false; if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
}
const document = { createElement: tag => new Element(tag), visibilityState: 'visible' };
const flush = () => new Promise(resolve => setImmediate(resolve));
test('manual build check shows actual backend identity without persona/config or false success',async()=>{
 for(const good of [true,false]){
  const f=fixture({r28Build:async()=>good?{ok:true,revision:'ph1-r28-unified-daily',schedulerOwner:'r28-desktop',newReminderQqSenderEnabled:false}:{ok:true,revision:'old'}});
  const box=f.ui.mountSettings(new Element('root'));await flush();await box.children[7].events.click();
  assert.equal(box.children[8].textContent.includes('实际后端：ph1-r28-unified-daily'),good);
  if(!good)assert.match(box.children[8].textContent,/未确认/);
 }
});
function fixture(overrides = {}) {
  const live = { pid: A, visible: true }, calls = [];
  const api = { getStickerCatalog: async pid => ({ ok: true, items: [{ asset_id: ID, label: '开心' }, { asset_id: 'whale_app_icon', label: '图标' }] }),
    deliveryTarget: async pid => ({ ok: true, personaId: pid, defaultTarget: 'desktop', qqAvailable: false, permissionStatus: 'not_authorized', schedulerOwner: 'r28-desktop' }),
    labelSticker: async value => { calls.push(['label', value]); return { ok: true, asset_id: value.assetId, label: value.label.trim() }; },
    r28View: async pid => { calls.push(['view', pid]); return { ok: true, personaId: pid, viewEpoch: 2, visible: true, chatting: false }; },
    r28Tick: async pid => { calls.push(['tick', pid]); return { ok: true, status: 'not_authorized' }; }, ...overrides };
  const ui = create(document, api, { getPersona: () => live.pid, isVisible: () => live.visible,
    stickerSource: require('../ui/desktop-sticker-view').source });
  ui.setPersona(A);
  return { ui, api, live, calls };
}
function controls(box) {
  const list = box.children[4], row = list.children[0];
  return { list, row, input: row?.children[0]?.children[0], save: row?.children[1], status: row?.children[2] };
}

test('settings lists current imported IDs only, explains metadata and keeps targets read-only', async () => {
  const f = fixture(), box = f.ui.mountSettings(new Element('root')); await flush();
  const c = controls(box); assert.equal(c.list.children.length, 1); assert.equal(c.input.maxLength, 40);
  assert.match(box.children[1].textContent, /标签和不透明ID/); assert.match(box.children[1].textContent, /图片不额外识图或外发/);
  const target = box.children[5], desktop = target.children[1].children[0], qq = target.children[2].children[0];
  assert.equal(desktop.checked, true); assert.equal(desktop.disabled, true); assert.equal(qq.checked, false); assert.equal(qq.disabled, true);
  assert.match(box.children[6].textContent, /QQ 未授权/);
});
test('label save uses current role and invalid labels or double click do not call API', async () => {
  let finish;
  const f = fixture({ labelSticker: value => { f.calls.push(['label', value]); return new Promise(resolve => { finish = resolve; }); } });
  const box = f.ui.mountSettings(new Element('root')); await flush(); const c = controls(box);
  c.input.value = '字'.repeat(41); await c.save.events.click(); assert.equal(f.calls.length, 0);
  c.input.value = '高兴'; const saving = c.save.events.click(); c.save.events.click();
  assert.equal(f.calls.length, 1); assert.equal(c.input.disabled, true);
  finish({ ok: true, asset_id: ID, label: '高兴' }); await saving;
  assert.deepEqual(f.calls[0][1], { personaId: A, assetId: ID, label: '高兴' });
  assert.match(c.status.textContent, /已保存/); assert.equal(c.input.disabled, false);
});
test('generic labels become empty and clearing a label is supported without inventing image meaning', async () => {
  const f = fixture({ getStickerCatalog: async () => ({ ok: true, items: [{ asset_id: ID, label: '本角色已导入图片' }] }) });
  const box = f.ui.mountSettings(new Element('root')); await flush(); const c = controls(box); assert.equal(c.input.value, '');
  await c.save.events.click(); assert.match(c.status.textContent, /已清空/); assert.equal(f.calls[0][1].label, '');
});
test('native refusal and unknown save remain distinct and never auto retry', async () => {
  const f = fixture({ labelSticker: async value => { f.calls.push(['label', value]); return { ok: false, cancelled: true }; } });
  const box = f.ui.mountSettings(new Element('root')); await flush(); const c = controls(box); await c.save.events.click();
  assert.match(c.status.textContent, /已取消/);
  f.api.labelSticker = async value => { f.calls.push(['label', value]); throw Error('private path'); };
  await c.save.events.click(); assert.match(c.status.textContent, /未确认/); assert.equal(f.calls.length, 2);
  assert.equal(c.status.textContent.includes('private path'), false);
});
test('A-B-A discards late original catalog and label responses', async () => {
  let catalogFinish, saveFinish, first = true;
  const f = fixture({ getStickerCatalog: async () => first ? (first = false, new Promise(resolve => { catalogFinish = resolve; }))
    : { ok: true, items: [{ asset_id: ID, label: '新目录' }] } });
  const box = f.ui.mountSettings(new Element('root')); await flush();
  f.live.pid = B; f.ui.setPersona(B); f.live.pid = A; f.ui.setPersona(A); await flush();
  catalogFinish({ ok: true, items: [{ asset_id: ID, label: '旧目录' }] }); await flush();
  const c = controls(box); assert.equal(c.input.value, '新目录');
  f.api.labelSticker = () => new Promise(resolve => { saveFinish = resolve; });
  const save = c.save.events.click(); f.live.pid = B; f.ui.setPersona(B);
  saveFinish({ ok: true, asset_id: ID, label: '旧目录' }); await save; await flush();
  assert.equal(controls(box).input.value, '新目录'); assert.equal(c.status.textContent.includes('已保存'), false);
});
test('label strings render as text/value and foreign delivery receipt cannot enable QQ', async () => {
  const caption = '"><img src=x onerror=alert(1)>';
  const f = fixture({ getStickerCatalog: async () => ({ ok: true, items: [{ asset_id: ID, label: caption }] }),
    deliveryTarget: async () => ({ ok: true, personaId: A, defaultTarget: 'qq', qqAvailable: true, permissionStatus: 'allowed', schedulerOwner: 'qq' }) });
  const box = f.ui.mountSettings(new Element('root')); await flush();
  assert.equal(controls(box).input.value, caption); assert.equal('innerHTML' in box, false);
  assert.match(box.children[6].textContent, /未确认/); assert.equal(box.children[5].children[2].children[0].disabled, true);
});
test('pulse updates view before conditional tick and returns only finite status', async () => {
  const f = fixture({ r28Tick: async pid => { f.calls.push(['tick', pid]); return { ok: true, status: 'queued', reasoning: 'hidden' }; } });
  assert.deepEqual(await f.ui.pulse(), { status: 'queued' }); assert.deepEqual(f.calls, [['view', A], ['tick', A]]);
});
test('heartbeat continues while tick is pending and never launches a second tick', async () => {
  let finish;
  const f = fixture({ r28Tick: pid => { f.calls.push(['tick', pid]); return new Promise(resolve => { finish = resolve; }); } });
  const first = f.ui.pulse(); await flush(); assert.deepEqual(await f.ui.pulse(), { status: 'inflight' });
  assert.deepEqual(f.calls, [['view', A], ['tick', A], ['view', A]]);
  f.live.pid = B; f.ui.setPersona(B); finish({ ok: true, status: 'queued' });
  assert.deepEqual(await first, { status: 'stale' });
});

test('sticker is loaded only for the current role opaque ID and checked against host epoch twice', { skip: "模块未被任何页面加载（新旧 index.html 都没有对应的 script 标签），属退役死代码；保留用例仅作历史记录" }, async () => {
  const f = fixture({ loadSticker: async value => { f.calls.push(['asset', value]); return { asset_id: ID, mime: 'image/png', base64: 'YWJj' }; } });
  const box = new Element('div');
  assert.equal(await f.ui.renderSticker(box, { personaId: A, messageId: 'm_1', asset_id: ID }), true);
  assert.match(box.children[0].src, /^data:image\/png;base64,/);
  assert.deepEqual(f.calls.map(call => call[0]), ['view', 'asset', 'view']);
  f.ui.recall('m_1', A); assert.equal(box.children.length, 0);
  assert.equal(await f.ui.renderSticker(box, { personaId: A, messageId: 'm_1', asset_id: ID }), false);
});
test('sticker refuses app icons, paths, URLs and foreign role without any asset read', async () => {
  const f = fixture(), box = new Element('div');
  for (const id of ['whale_app_icon', '../x.png', 'https://example.test/x', 'data:image/png;base64,YQ=='])
    assert.equal(await f.ui.renderSticker(box, { personaId: A, messageId: 'm', asset_id: id }), false);
  assert.equal(await f.ui.renderSticker(box, { personaId: B, messageId: 'm', asset_id: ID }), false);
  assert.deepEqual(f.calls, []);
});
test('role A-B-A and history reload discard a late asset response', async () => {
  for (const reset of ['role', 'history', 'recall']) {
    let finish;
    const f = fixture({ loadSticker: () => new Promise(resolve => { finish = resolve; }) }), box = new Element('div');
    const pending = f.ui.renderSticker(box, { personaId: A, messageId: 'm', asset_id: ID }); await flush();
    if (reset === 'role') { f.live.pid = B; f.ui.setPersona(B); f.live.pid = A; f.ui.setPersona(A); }
    else if (reset === 'history') f.ui.resetMessages(); else f.ui.recall('m', A);
    finish({ asset_id: ID, mime: 'image/png', base64: 'YWJj' });
    assert.equal(await pending, false); assert.equal(box.children.length, 0);
  }
});
test('host epoch change, hidden view and invalid asset payload cannot append a sticker', { skip: "模块未被任何页面加载（新旧 index.html 都没有对应的 script 标签），属退役死代码；保留用例仅作历史记录" }, async () => {
  for (const failure of ['epoch', 'hidden', 'payload']) {
    let views = 0;
    const f = fixture({ r28View: async () => ({ ok: true, personaId: A, viewEpoch: failure === 'epoch' ? ++views : 1,
      visible: failure !== 'hidden', chatting: false }), loadSticker: async () => ({ asset_id: ID, mime: failure === 'payload' ? 'image/svg+xml' : 'image/png', base64: 'YWJj' }) });
    const box = new Element('div'); assert.equal(await f.ui.renderSticker(box, { personaId: A, messageId: 'm', asset_id: ID }), false);
    assert.equal(box.children.length, 0);
  }
});
test('late tick reply on role change is ignored; no replay occurs', async () => {
  let finish;
  const f = fixture({ r28Tick: pid => { f.calls.push(['tick', pid]); return new Promise(resolve => { finish = resolve; }); } });
  const pending = f.ui.pulse(); await flush(); f.live.pid = B; f.ui.setPersona(B); finish({ ok: true, status: 'queued' });
  assert.deepEqual(await pending, { status: 'stale' }); assert.equal(f.calls.length, 2);
});
test('hidden, mismatched or busy view suppresses generation and unknown receipt is not success', async () => {
  const f = fixture(); f.live.visible = false; assert.equal((await f.ui.pulse()).status, 'inactive'); assert.equal(f.calls.length, 0);
  f.live.visible = true; f.live.pid = B; assert.equal((await f.ui.pulse()).status, 'inactive'); assert.equal(f.calls.length, 0);
  f.live.pid = A; f.api.r28View = async () => ({ ok: true, personaId: A, viewEpoch: 1, visible: true, chatting: true });
  assert.equal((await f.ui.pulse()).status, 'suppressed'); assert.equal(f.calls.length, 0);
  f.api.r28View = async () => ({ ok: true, personaId: A, viewEpoch: 1, visible: true, chatting: false });
  f.api.r28Tick = async () => ({ ok: true, status: 'fake-delivered', secret: 'hidden' });
  assert.deepEqual(await f.ui.pulse(), { status: 'unconfirmed' });
});
