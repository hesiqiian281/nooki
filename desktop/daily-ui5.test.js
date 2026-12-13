'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { createAppWindows } = require('./app-windows');
const { install } = require('../ui/chat-interactions');
const order = require('../ui/sidebar-order');

test('actual window factory receives Menu and installed selected text / input menu handles after load', () => {
  let template, popup;
  class Window extends EventEmitter {
    constructor() { super(); this.webContents = new EventEmitter(); this.webContents.setWindowOpenHandler = () => {}; }
    loadFile() {} isDestroyed() { return false; }
  }
  const deps = { BrowserWindow: Window, path, pathToFileURL: require('node:url').pathToFileURL,
    Menu: { buildFromTemplate(value) { template = value; return { popup(value) { popup = value; } }; } } };
  createAppWindows(deps).createMainWindow();
  const wc = deps.mainWindow.webContents;
  wc.emit('context-menu', {}, { selectionText: 'owned', frame: 'frame' });
  assert.deepEqual(template.map(item => item.role), ['copy', 'selectAll']); assert.equal(popup.frame, 'frame');
  wc.emit('context-menu', {}, { isEditable: true, editFlags: { canPaste: true, canCopy: true } });
  assert(template.find(item => item.role === 'paste').enabled);
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.match(main, /createAppWindows\(\{\s*get Menu\(\) \{ return Menu; \}/);
  assert(!main.includes("require('./napcat-panel')"));
});

test('updating an optimistic row replaces context handler; selected text uses native menu', async () => {
  let calls = 0, selected = '', latest;
  const row = { isConnected: true, dataset: {}, classList: { contains: () => false }, contains: () => true,
    listeners: new Set(), addEventListener(_, fn) { this.listeners.add(fn); }, removeEventListener(_, fn) { this.listeners.delete(fn); } };
  const ui = install({ document: { getSelection: () => ({ toString: () => selected }) }, currentScope: () => 'owned', busy: () => false,
    api: { chatContextMenu: async value => { calls++; latest = value; return ''; } } });
  ui.bind(row, { role: 'user', text: 'old' }); ui.bind(row, { role: 'user', text: 'new' });
  assert.equal(row.listeners.size, 1);
  const e = { preventDefault() {}, target: { closest: () => ({ querySelector: () => null }) } };
  await [...row.listeners][0](e); assert.equal(calls, 1); assert.equal(latest.text, 'new');
  selected = 'owned selected'; await [...row.listeners][0](e); assert.equal(calls, 1);
});

test('sidebar saved order rejects cross category and stale keys, deduplicates, adds new items', () => {
  assert.deepEqual(order.normalize(['console', 'pet', 'pet', 'chat', 'bad'], 'daily', ['chat','memory','pet']), ['pet','chat','memory']);
  assert.deepEqual(order.normalize(['chat', 'screen'], 'tools', ['qq','console','computer','screen']), ['screen','qq','console','computer']);
  assert.deepEqual(order.normalize(['old','b','b'], 'personas', ['a','b','c']), ['b','a','c']);
  assert.deepEqual(order.move(['chat','memory','pet'], 'chat', 'pet'), ['memory','pet','chat']);
  assert.deepEqual(order.move(['chat'], 'chat', 'qq'), ['chat']);
});

test('page exposes log viewer and browser panel, no internal panel or duplicate default button', () => {
  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  assert(!html.includes('open-napcat-panel')); assert(html.includes('napcat-log-output')); assert(html.includes('open-legacy-default'));
  const app = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  assert(app.includes("state.personas.length ? state.personas"));
  assert(app.includes('state.legacyDefaultRequested'));
});
