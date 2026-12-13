'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { create } = require('../ui/r29-gallery-ui'), source = require('../ui/desktop-sticker-view').source;
const A = 'p_12345678', B = 'p_87654321', GEN = '1'.repeat(32), ID = 'u_0a29cafe' + 'a'.repeat(24);
class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.isConnected = true; this.disabled = false; }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  replaceChildren(...children) { for (const child of this.children) child.isConnected = false; this.children = []; this.append(...children); }
  setAttribute(key, value) { this[key] = value; }
  addEventListener(name, callback) { this.events[name] = callback; }
}
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };
const meta = (pid = A, more = {}) => ({ ok: true, personaId: pid, authorized: true, generation: GEN, source: 'managed', ...more });
const payload = () => ({ asset_id: ID, mime: 'image/png', base64: 'YWJj' });
const page = (pid = A, more = {}) => ({ ...meta(pid), status: 'ready', items: [{ asset_id: ID, label: 'happy' }], total: 1, limit: 64, more: false, nextOffset: null, ...more });
function fixture(overrides = {}, options = {}) {
  const live = { pid: A, visible: true, busy: false }, calls = [], queued = [];
  const api = { galleryState: async pid => { calls.push(['state', pid]); return meta(pid); },
    galleryCatalog: async (pid, offset) => { calls.push(['catalog', pid, offset]); return page(pid); },
    authorizeGallery: async value => { calls.push(['authorize', value]); return meta(value.personaId, { source: value.source }); },
    revokeGallery: async pid => { calls.push(['revoke', pid]); return meta(pid, { authorized: false, source: null, generation: '2'.repeat(32) }); },
    loadSticker: async value => { calls.push(['asset', value]); return payload(); },
    r28View: async pid => { calls.push(['view', pid]); return { ok: true, personaId: pid, visible: true, chatting: false, viewEpoch: 1 }; },
    r28Build: async () => ({ ok: true, revision: 'ph1-r29-existing-gallery', schedulerOwner: 'r28-desktop', newReminderQqSenderEnabled: false }),
    send: () => { calls.push(['forbidden-send']); throw Error('automatic_send'); },
    ...overrides };
  const ui = create({ createElement: tag => new Element(tag), visibilityState: 'visible' }, api, { getPersona: () => live.pid,
    isVisible: () => live.visible, isBusy: () => live.busy, stickerSource: source,
    queueImage: async (value, context) => { queued.push({ value, context }); return context.current(); }, openManager: () => calls.push(['manager']), ...options });
  ui.setPersona(A); const button = new Element('button'), panel = new Element('section'); ui.mount(button, panel);
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const nodes = flatten(panel), findButton = text => nodes.find(node => node.tag === 'button' && node.textContent === text);
  const elements = { grid: nodes.find(node => node.className === 'r29-gallery-grid'), status: nodes.find(node => node.className === 'r29-gallery-status'),
    actions: nodes.find(node => node.className === 'r29-gallery-actions'), paging: nodes.find(node => node.className === 'r29-gallery-paging'),
    note: nodes.find(node => node.className === 'r29-gallery-note'), build: findButton('核对实际后端'), buildStatus: nodes.filter(node => node.tag === 'p').at(-1),
    managed: findButton('关联原管理器导入目录'), native: findButton('选择已有图库目录'), clear: findButton(options.configuredGallery ? '恢复原图库' : '解除当前角色关联'),
    manager: findButton('打开原图库管理'), close: findButton('收起'), search: nodes.find(node => node.tag === 'input'), filter: nodes.find(node => node.tag === 'select') };
  return { ...elements, ui, live, calls, queued, api, button, panel, open: async () => { button.events.click(); await flush(); } };
}
test('opening is explicit, initial unassociated metadata performs no catalog scan or image read', async () => {
  const f = fixture({ galleryState: async pid => { f.calls.push(['state', pid]); return meta(pid, { authorized: false, generation: null, source: null }); } });
  assert.deepEqual(f.calls, []); assert.equal(f.panel.hidden, true); await f.open();
  assert.deepEqual(f.calls, [['state', A]]); assert.match(f.status.textContent, /尚未关联/);
  assert.match(f.note.textContent, /不导入、复制/);
});

test('configured mode lists original gallery without an extra binding button and queues during a busy reply', async () => {
  const f = fixture({ r28View: async pid => ({ ok: true, personaId: pid, visible: true, chatting: true, viewEpoch: 1 }) }, { configuredGallery: true });
  await f.open();
  assert(!f.actions.children.some(button => button.textContent === '关联原管理器导入目录'));
  assert.equal(f.calls.some(call => call[0] === 'authorize'), false);
  assert.equal(f.grid.children.length, 1);
  await f.grid.children[0].events.click();
  assert.equal(f.queued.length, 1); assert.equal(f.calls.some(call => call[0] === 'forbidden-send'), false);
});
test('picker lists exact page and thumbnail transport is bounded without automatic chat calls', async () => {
  const f = fixture(); await f.open(); assert.equal(f.grid.children.length, 1);
  assert.match(f.grid.children[0].children[0].src, /^data:image\/png/);
  assert.equal(f.calls.some(call => call[0] === 'forbidden-send'), false);
  assert.deepEqual(f.calls.find(call => call[0] === 'catalog'), ['catalog', A, 0]);
});
test('next/previous walk frozen 64-item offsets and labels render as text', async () => {
  const label = '<img src=x onerror=alert(1)>';
  const f = fixture({ galleryCatalog: async (pid, offset) => { f.calls.push(['catalog', pid, offset]); return page(pid, { items: [{ asset_id: ID, label }], total: 65, more: offset === 0, nextOffset: offset === 0 ? 64 : null }); } });
  await f.open(); assert.equal(f.grid.children[0].children[1].textContent, label);
  f.paging.children[1].events.click(); await flush(); assert.deepEqual(f.calls.filter(call => call[0] === 'catalog').at(-1), ['catalog', A, 64]);
  f.paging.children[0].events.click(); await flush(); assert.deepEqual(f.calls.filter(call => call[0] === 'catalog').at(-1), ['catalog', A, 0]);
});
test('selection queues one validated image and no model/chat/send invocation', async () => {
  const f = fixture(); await f.open(); await f.grid.children[0].events.click();
  assert.equal(f.queued.length, 1); assert.equal(f.queued[0].context.personaId, A); assert.equal(f.queued[0].context.assetId, ID);
  assert.equal(f.calls.filter(call => call[0] === 'view').length, 2); // 文案在 r47 批次改为「仅关联已有图库，不导入或复制；点击打开后才读取」（ui/r29-gallery-ui.js:34）
  assert.match(f.status.textContent, /仅关联已有图库.*点击打开后才读取/);
  assert.equal(f.calls.some(call => call[0] === 'forbidden-send'), false);
});
test('revoked generation, host epoch change, bad payload and busy view never enter pending attachments', async () => {
  for (const failure of ['revoke', 'epoch', 'payload', 'busy']) {
    const f = fixture(); await f.open(); let n = 0;
    if (failure === 'revoke') f.api.galleryState = async pid => meta(pid, { generation: '2'.repeat(32) });
    if (failure === 'epoch') f.api.r28View = async pid => ({ ok: true, personaId: pid, visible: true, chatting: false, viewEpoch: ++n });
    if (failure === 'busy') f.api.r28View = async pid => ({ ok: true, personaId: pid, visible: true, chatting: true, viewEpoch: 1 });
    if (failure === 'payload') f.api.loadSticker = async () => ({ ...payload(), mime: 'image/svg+xml' });
    await f.grid.children[0].events.click(); assert.equal(f.queued.length, 0, failure);
  }
});
test('A-B-A or history reset during selected load discards stale response', async () => {
  for (const change of ['role', 'reset']) {
    const f = fixture(); await f.open(); let finish; f.api.loadSticker = () => new Promise(resolve => { finish = resolve; });
    const choosing = f.grid.children[0].events.click(); await flush();
    if (change === 'role') { f.live.pid = B; f.ui.setPersona(B); f.live.pid = A; f.ui.setPersona(A); } else f.ui.reset();
    finish(payload()); await choosing; assert.equal(f.queued.length, 0); assert.equal(f.panel.hidden, true);
  }
});
test('closing during metadata read allows a new open and ignores late old catalog', async () => {
  let finish, first = true;
  const f = fixture({ galleryState: pid => first ? (first = false, new Promise(resolve => { finish = resolve; })) : Promise.resolve(meta(pid, { authorized: false, source: null })) });
  f.button.events.click(); await flush(); f.close.events.click();
  await f.open(); finish(meta()); await flush(); assert.match(f.status.textContent, /尚未关联/);
  assert.equal(f.calls.some(call => call[0] === 'catalog'), false);
});
test('unavailable/capacity state stays explicit instead of showing an empty gallery', async () => {
  for (const status of ['unavailable', 'capacity_exceeded']) {
    const f = fixture({ galleryCatalog: async pid => page(pid, { status, items: [], total: null }) }); await f.open();
    assert.match(f.status.textContent, status === 'unavailable' ? /暂不可用/ : /超出安全容量/);
    assert.equal(f.status.textContent.includes('没有可用图片'), false);
  }
});
test('native cancellation, revoke and original manager remain distinct from import', async () => {
  const f = fixture(); await f.open(); f.api.authorizeGallery = async () => ({ ok: false, cancelled: true });
  await f.managed.events.click(); assert.match(f.status.textContent, /已取消/);
  await f.ui.refresh(); await f.clear.events.click(); assert.match(f.status.textContent, /未删除原图片/);
  f.manager.events.click(); assert.ok(f.calls.some(call => call[0] === 'manager'));
  assert.equal(f.calls.some(call => /import|label|forbidden/.test(call[0])), false);
});
test('backend check only confirms R29 metadata, old revision is not success', async () => {
  const f = fixture(); await f.open(); await f.build.events.click(); assert.match(f.buildStatus.textContent, /ph1-r29-existing-gallery/);
  f.api.r28Build = async () => ({ ok: true, revision: 'ph1-r28-unified-daily', schedulerOwner: 'r28-desktop', newReminderQqSenderEnabled: false });
  await f.build.events.click(); assert.match(f.buildStatus.textContent, /未确认/);
});

test('R32 search and category use the same catalog IPC and keep management outside the picker', async () => {
  const management = new Element('section'); let scheduled;
  const f = fixture({ galleryCatalog: async (pid, offset, query, tag) => {
    f.calls.push(['filtered', pid, offset, query, tag]); return page(pid, { tags: ['happy'] });
  } }, { configuredGallery: true, managementContainer: management, schedule: callback => { scheduled = callback; return 1; }, clear() {} });
  await f.open();
  assert.equal(f.panel.children.includes(management), false);
  assert.ok(management.children.some(node => node.className === 'r29-gallery-actions'));
  f.search.value = '合成关键词'; f.filter.value = 'happy'; f.search.events.input(); scheduled(); await flush();
  assert.deepEqual(f.calls.filter(call => call[0] === 'filtered').at(-1), ['filtered', A, 0, '合成关键词', 'happy']);
  assert.equal(f.calls.some(call => call[0] === 'forbidden-send'), false);
});
const stage = path.resolve(__dirname, '../.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery/stage/app');
test('actual R29 preload has narrow gallery invokes and hard-disables duplicate write APIs', async () => {
  let api; const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(stage, 'desktop/preload.js'), 'utf8'), { require: name => { assert.equal(name, 'electron'); return { contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } }, webUtils: {}, ipcRenderer: { invoke: (...args) => { calls.push(args); } } }; } });
  assert.equal((await api.importSticker(A)).ok, false); assert.equal((await api.labelSticker({})).ok, false); assert.equal(calls.length, 0);
  api.galleryState(A); api.galleryCatalog(A, 64); api.authorizeGallery({ personaId: A, source: 'managed' }); api.revokeGallery(A);
  assert.deepEqual(calls.map(call => call[0]), ['r29:gallery-state', 'r29:gallery-catalog', 'r29:gallery-authorize', 'r29:gallery-revoke']);
  assert.equal(calls[1][1].offset, 64);
});
test('actual queue adapter uses generic filename and existing addImages only; stale result is removed', async () => {
  const code = fs.readFileSync(path.join(stage, 'ui/app.js'), 'utf8'), start = code.indexOf('async function queueGalleryImage('), end = code.indexOf('function openOriginalGalleryManager()', start);
  assert.ok(start > 0 && end > start); const state = { personaId: A, historyGeneration: 1, attachments: [] }, files = [];
  const context = { state, Uint8Array, atob: value => Buffer.from(value, 'base64').toString('binary'), File: class { constructor(parts, name, options) { this.parts = parts; this.name = name; this.type = options.type; } },
    window: { WhaleDesktopStickerView: { source } }, renderAttachmentList: () => {}, addImages: async values => { files.push(...values); const item = { newImage: true }; state.attachments.push(item); return [item]; } };
  vm.createContext(context); vm.runInContext(code.slice(start, end), context);
  let live = true; const scope = { personaId: A, assetId: ID, current: () => live };
  assert.equal(await context.queueGalleryImage(payload(), scope), true); assert.equal(files[0].name, '图库图片.png');
  const old = state.attachments[0], other = { ordinary: true }; context.addImages = async () => { const item = { stale: true }; state.attachments.push(item, other); live = false; return [item]; };
  assert.equal(await context.queueGalleryImage(payload(), scope), false); assert.deepEqual(state.attachments, [old, other]);
});
test('gallery context invalidation never deletes another concurrently added ordinary attachment', async () => {
  const code = fs.readFileSync(path.join(stage, 'ui/app.js'), 'utf8'), start = code.indexOf('async function queueGalleryImage('), end = code.indexOf('function openOriginalGalleryManager()', start);
  const original = { original: true }, concurrent = { ordinary: true }, state = { personaId: A, historyGeneration: 1, attachments: [original] };
  let live = true;
  const context = { state, Uint8Array, atob: value => Buffer.from(value, 'base64').toString('binary'), File: class {},
    window: { WhaleDesktopStickerView: { source } }, renderAttachmentList: () => {},
    addImages: async () => { state.attachments.push(concurrent); live = false; return []; } };
  vm.createContext(context); vm.runInContext(code.slice(start, end), context);
  assert.equal(await context.queueGalleryImage(payload(), { personaId: A, assetId: ID, current: () => live }), false);
  assert.deepEqual(state.attachments, [original, concurrent]);
});
test('another concurrent attachment cannot be misreported as the gallery image being queued', async () => {
  const code = fs.readFileSync(path.join(stage, 'ui/app.js'), 'utf8'), start = code.indexOf('async function queueGalleryImage('), end = code.indexOf('function openOriginalGalleryManager()', start);
  const concurrent = { ordinary: true }, state = { personaId: A, historyGeneration: 1, attachments: [] };
  const context = { state, Uint8Array, atob: value => Buffer.from(value, 'base64').toString('binary'), File: class {},
    window: { WhaleDesktopStickerView: { source } }, renderAttachmentList: () => {},
    addImages: async () => { state.attachments.push(concurrent); return []; } };
  vm.createContext(context); vm.runInContext(code.slice(start, end), context);
  assert.equal(await context.queueGalleryImage(payload(), { personaId: A, assetId: ID, current: () => true }), false);
  assert.deepEqual(state.attachments, [concurrent]);
});
test('actual addImages checks current after async reading before push and returns only its own new items', async () => {
  const code = fs.readFileSync(path.join(stage, 'ui/app.js'), 'utf8'), start = code.indexOf('async function addImages('), end = code.indexOf('async function addDroppedFiles(', start);
  const original = { original: true }, concurrent = { ordinary: true }, state = { attachments: [original] }; let finish, live = true;
  const context = { state, showToast: () => {}, renderAttachmentList: () => {}, validateAttachmentCandidate: () => '',
    setAttachmentBusy: value => { state.uploading = value; }, readFileAsDataUrl: () => new Promise(resolve => { finish = resolve; }) };
  vm.createContext(context); vm.runInContext(code.slice(start, end), context);
  const pending = context.addImages([{ name: '图库图片.png', type: 'image/png', size: 3 }], { current: () => live });
  state.attachments.push(concurrent); live = false; finish('data:image/png;base64,YWJj');
  assert.equal((await pending).length, 0); assert.deepEqual(state.attachments, [original, concurrent]); assert.equal(state.uploading, false);
  context.readFileAsDataUrl = async () => 'data:image/png;base64,YWJj';
  const added = await context.addImages([{ name: '普通图片.png', type: 'image/png', size: 3 }]);
  assert.equal(added.length, 1); assert.equal(added[0], state.attachments.at(-1)); assert.equal(added[0].name, '普通图片.png');
});
test('actual stage hides duplicate resources, preserves proactive/history rendering, and links original gallery hash', () => {
  const app = fs.readFileSync(path.join(stage, 'ui/app.js'), 'utf8'), html = fs.readFileSync(path.join(stage, 'ui/index.html'), 'utf8');
  assert.ok(app.includes('hideResources: true')); assert.equal(app.includes("whaleR28Daily?.mountSettings(document.getElementById('page-settings'))"), false);
  for (const value of ['whaleR28Daily?.renderSticker', 'stickerId: row.recalled === true ? null : row.sticker_id', 'mountReminderOverview', "'/console#tab-gallery'", 'queueImage: queueGalleryImage']) assert.ok(app.includes(value), value);
  assert.match(html, /<title>鲸鱼娘 R29 · 原图库接入<\/title>/); assert.ok(html.indexOf('r29-gallery-ui.js') < html.indexOf('src="app.js"'));
  assert.ok(fs.readFileSync(path.join(stage, 'ui/r27-daily-ui.js'), 'utf8').includes('resources.hidden=true;listButton.disabled=importButton.disabled=true'));
});
test('actual R29 legacy settings keep proactive approval switch working while duplicate resource controls stay hidden', async () => {
  const { create: createLegacy } = require(path.join(stage, 'ui/r27-daily-ui.js'));
  let epoch = 1; const calls = [];
  const api = { getProactiveSettings: async personaId => ({ ok: true, settings: { personaId, enabled: false, epoch } }),
    configureProactive: async value => { calls.push(['config', value]); return { ok: true, settings: { ...value, epoch: ++epoch } }; },
    importSticker: () => { throw Error('duplicate_import'); }, getStickerCatalog: () => { throw Error('duplicate_catalog'); } };
  const ui = createLegacy({ createElement: tag => new Element(tag) }, api, { isVisible: () => true }); ui.setPersona(A);
  const box = ui.mountSettings(new Element('root'), { hideResources: true }); await ui.refreshSettings();
  const resources = box.children[6]; assert.equal(resources.hidden, true);
  assert.equal(resources.children[1].disabled, true); assert.equal(resources.children[2].disabled, true);
  const toggle = box.children[1].children[0]; toggle.checked = true; toggle.events.change(); await flush();
  assert.deepEqual(calls, [['config', { personaId: A, enabled: true }]]); assert.equal(ui.state().enabled, true);
});
