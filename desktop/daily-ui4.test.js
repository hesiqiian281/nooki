'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { installEditingMenu, registerChatMenu } = require('./chat-context-menu');
const { uploadVideoFile } = require('./chat-file-upload');
const { createNapcatPanel } = require('./napcat-panel');
const { registerNapcatBackgroundIpc } = require('./ipc-napcat-background');
const { createBurst } = require('../ui/chat-burst');
const { installDrop } = require('../ui/chat-interactions');
const policy = require('../ui/attachment-limits');

test('QQ navigation mounts every NapCat action and diagnosis element exactly once', () => {
  const fs = require('node:fs'), path = require('node:path');
  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  const page = html.match(/<section[^>]+id="page-qq"[\s\S]*?(?=<section class="page settings-page" id="page-settings")/);
  assert(page, 'QQ page exists before settings');
  assert(html.includes('data-page="qq"'));
  const app = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  const qq = fs.readFileSync(path.join(__dirname, '../ui/qq-page.js'), 'utf8');
  const ids = new Set([...app.matchAll(/\$\('([^']*napcat[^']*|qq-live-facts)'\)/g), ...qq.matchAll(/byId\('([^']+)'\)/g)].map(match => match[1]));
  for (const id of ids) {
    if (id === 'settings-open-qq') continue;
    assert.equal(html.split(`id="${id}"`).length, 2, `${id} unique`);
    assert(page[0].includes(`id="${id}"`), `${id} mounted on QQ page`);
  }
});

test('native editing menu enables only actual edit flags and binds the clicked frame', () => {
  const win = { webContents: new EventEmitter() }; let items, options;
  installEditingMenu(win, { buildFromTemplate(value) { items = value; return { popup(v) { options = v; } }; } });
  win.webContents.emit('context-menu', {}, { isEditable: true, editFlags: { canPaste: true }, frame: 'own-frame' });
  assert.equal(items.find(x => x.role === 'paste').enabled, true);
  assert.equal(items.find(x => x.role === 'cut').enabled, false); assert.equal(options.frame, 'own-frame');
  items = null; win.webContents.emit('context-menu', {}, { isEditable: false, selectionText: '' }); assert.equal(items, null);
  win.webContents.emit('context-menu', {}, { selectionText: 'owned text' }); assert.deepEqual(items.map(x => x.role), ['copy', 'selectAll']);
});

test('bubble menu is host-trusted, copy is literal, dismissal does not trigger recall', async () => {
  const handlers = {}; let items, options, copied = '';
  registerChatMenu({ handle(k, v) { handlers[k] = v; } }, { isTrustedMainFrame: e => e.trusted,
    window: () => ({ isDestroyed: () => false }), clipboard: { writeText: value => { copied = value; } },
    Menu: { buildFromTemplate(value) { items = value; return { popup(v) { options = v; } }; } } });
  const call = handlers['chat:context-menu'];
  assert.equal(await call({}, { text: 'secret' }), '');
  let pending = call({ trusted: true }, { text: '<img onerror=owned>', quote: true, recall: true, batch: true });
  assert.equal(items.at(-1).label, '撤回这批消息'); items[0].click(); options.callback();
  assert.equal(await pending, 'copy'); assert.equal(copied, '<img onerror=owned>');
  pending = call({ trusted: true }, { text: 'x', recall: true }); options.callback(); assert.equal(await pending, '');
});

function videoFixture(size = 1) {
  const uploads = new Map(); let calls = 0;
  const deps = { path: require('node:path').win32, fs: { promises: { lstat: async () => ({ size, isFile: () => true, isSymbolicLink: () => false }) } },
    activeAttachmentUploads: uploads, validateAttachmentCandidate: policy.validateAttachmentCandidate,
    requestVideoUpload: async (_path, _size, options) => { calls++; assert(options.signal); return { ok: true, attachment: { kind: 'video' } }; } };
  return { deps, uploads, calls: () => calls };
}
const event = { sender: { id: 5, isDestroyed: () => false, send() {} } }, id = '11111111-1111-4111-8111-111111111111';
test('dropped video uses bounded stream, not renderer arrayBuffer, and releases upload ownership', async () => {
  const f = videoFixture(500 * 1024 * 1024);
  assert.equal((await uploadVideoFile(event, { uploadId: id }, 'D:\\owned\\clip.mp4', f.deps)).ok, true);
  assert.equal(f.calls(), 1); assert.equal(f.uploads.size, 0);
  f.deps.requestVideoUpload = async () => { throw Error('owned failure'); };
  assert.equal((await uploadVideoFile(event, { uploadId: id }, 'D:\\owned\\clip.mp4', f.deps)).ok, false);
  assert.equal(f.uploads.size, 0);
});
test('video path, extension, size, duplicate count and symlink rejection occur before sending', async () => {
  for (const [filePath, size, existing] of [['relative.mp4', 1, []], ['D:\\a.exe', 1, []], ['D:\\a.mp4', 2 ** 31, []],
    ['D:\\a.mp4', 1, [{ kind: 'video', size: 1 }]]]) {
    const f = videoFixture(size);
    assert.equal((await uploadVideoFile(event, { uploadId: id, existing }, filePath, f.deps)).ok, false); assert.equal(f.calls(), 0);
  }
  const f = videoFixture(); f.deps.fs.promises.lstat = async () => ({ isFile: () => true, isSymbolicLink: () => true });
  assert.equal((await uploadVideoFile(event, { uploadId: id }, 'D:\\a.mp4', f.deps)).ok, false); assert.equal(f.calls(), 0);
});

test('removing a queued row never replays the in-flight batch and preserves other text', async () => {
  let complete; const calls = [], rowA = {}, rowB = {}, rowC = {};
  const burst = createBurst({ dispatch: items => { calls.push(items.map(x => x.text)); return new Promise(r => { complete = r; }); },
    schedule: () => 1, clear() {} });
  burst.enqueue('A', { row: rowA }); const first = burst.flush(); burst.enqueue('B', { row: rowB }); burst.enqueue('C', { row: rowC });
  assert.equal(burst.remove(rowA), null); assert.equal(burst.remove(rowB).text, 'B'); assert.equal(burst.state().count, 1);
  complete(true); await first; const next = burst.flush(); assert.deepEqual(calls, [['A'], ['C']]); complete(true); await next; burst.dispose();
});

test('drop blocks page navigation, rejects while busy, serializes acceptance and never sends', async () => {
  const doc = {}, target = {}, handlers = new Map(), seen = []; let unavailable = true, finish;
  const add = (o, k, fn) => { if (!handlers.has(o)) handlers.set(o, {}); handlers.get(o)[k] = fn; };
  doc.addEventListener = (k, fn) => add(doc, k, fn);
  target.addEventListener = (k, fn) => add(target, k, fn); target.classList = { add() {}, remove() {} };
  installDrop({ document: doc, target, unavailable: () => unavailable, toast: x => seen.push(x),
    accept: files => { seen.push(files); return new Promise(r => { finish = r; }); } });
  let prevented = 0;
  const e = { preventDefault() { prevented++; }, dataTransfer: { types: ['Files'], files: [{ name: 'owned.txt' }] } };
  handlers.get(doc).drop(e); assert.equal(prevented, 1);
  await handlers.get(target).drop(e); assert.equal(typeof seen[0], 'string');
  unavailable = false; const pending = handlers.get(target).drop(e);
  await handlers.get(target).drop(e); assert.equal(seen.filter(Array.isArray).length, 1); finish(); await pending;
});

test('NapCat panel has no preload, only loopback networking, no taskbar item or privileged navigation', async () => {
  const owner = {}, made = []; let enabled = true, base = 'http://127.0.0.1:6099';
  class Window extends EventEmitter {
    constructor(options) { super(); this.options = options; this.webContents = new EventEmitter(); const session = new EventEmitter();
      session.setPermissionRequestHandler = fn => { this.permission = fn; }; session.setPermissionCheckHandler = fn => { this.check = fn; };
      session.webRequest = { onBeforeRequest: fn => { this.network = fn; } }; this.webContents.session = session;
      this.webContents.setWindowOpenHandler = fn => { this.popups = fn; }; made.push(this); }
    isDestroyed() { return Boolean(this.dead); } setMenu() {} show() {} focus() {}
    async loadURL(url) { this.url = url; } destroy() { this.dead = true; this.emit('closed'); }
  }
  owner.isDestroyed = () => false;
  const host = createNapcatPanel({ BrowserWindow: Window, Menu: {}, parent: () => owner, origin: () => base, enabled: () => enabled });
  assert.equal((await host.open()).ok, true); const win = made[0];
  assert.equal(win.options.webPreferences.preload, undefined); assert.equal(win.options.webPreferences.sandbox, true);
  assert.equal(win.options.webPreferences.nodeIntegration, false); assert.equal(win.options.skipTaskbar, true);
  let cancelled;
  win.network({ url: 'https://example.invalid/' }, result => { cancelled = result.cancel; }); assert.equal(cancelled, true);
  win.network({ url: base + '/api/status' }, result => { cancelled = result.cancel; }); assert.equal(cancelled, false);
  win.network({ url: 'file:///C:/private' }, result => { cancelled = result.cancel; }); assert.equal(cancelled, true);
  let blocked = false; win.webContents.emit('will-navigate', { preventDefault() { blocked = true; } }, base + '/console'); assert(blocked);
  assert.equal(win.popups().action, 'deny'); assert.equal(win.check(), false);
  assert.equal((await host.open()).ok, true); assert.equal(made.length, 1);
  base = 'http://127.0.0.1:6100'; await host.open(); assert(win.dead);
  host.dispose(); assert(made[1].dead); assert.equal((await host.open()).ok, false);
});

test('connection repair requires a live main window and native approval, cancellation sends no mutation', async () => {
  const handlers = {}; let approved = 0, mutations = 0, visible = true;
  const win = { isDestroyed: () => false, isVisible: () => visible };
  registerNapcatBackgroundIpc({ handle(k, fn) { handlers[k] = fn; } }, { isTrustedMainFrame: e => e.trusted,
    requestApi: async route => { if (route.endsWith('/repair')) mutations++; return { ok: true }; }, mainWindow: win,
    backendQqEnabled: true, dialog: { showMessageBox: async () => ({ response: approved }) } });
  assert.equal((await handlers['napcat:repair']({}, 'a'.repeat(32))).ok, false);
  assert.equal((await handlers['napcat:repair']({ trusted: true }, 'a'.repeat(32))).cancelled, true); assert.equal(mutations, 0);
  approved = 1; await handlers['napcat:repair']({ trusted: true }, 'a'.repeat(32)); assert.equal(mutations, 1);
  visible = false; await handlers['napcat:repair']({ trusted: true }, 'a'.repeat(32)); assert.equal(mutations, 1);
});
