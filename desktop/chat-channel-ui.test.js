'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const source = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
// 启动后端本体已搬进 backend-bridge.js（批次 4 第十七刀），QQ 通道那几行覆盖从模块里切。
const bridge = fs.readFileSync(path.join(__dirname, 'backend-bridge.js'), 'utf8');
function fixture() {
  const elements = new Map(); const calls = [];
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '', hidden: false, disabled: false,
      value: '', checked: false, classList: { toggle(...args) { calls.push([id, ...args]); } },
      querySelector() { return this; }, removeAttribute() {}, replaceChildren() {} });
    return elements.get(id);
  };
  const state = {};
  const context = vm.createContext({ $, state, clearInterval() { calls.push(['clear']); },
    document: { documentElement: { dataset: {} }, createElement() { return {}; } },
    sendConsoleTheme() {}, activeSpeech: null, stopActiveSpeech() {} });
  for (const [start, end] of [['function updateNapcatStatus(', 'async function refreshNapcatStatus('],
    ['function stopNapcatQrPolling(', 'function startNapcatQrPolling('],
    ['function applyPreferences(', 'async function refreshPreferences(']]) {
    vm.runInContext(sliceBetween(source, start, end), context);
  }
  return { $, context, calls };
}
test('the fixture only injects browser globals or functions production really defines', () => {
  const h = fixture();
  const browserGlobals = new Set(['$', 'state', 'document', 'clearInterval', 'setInterval', 'clearTimeout', 'setTimeout', 'console', 'fetch']);
  const invented = Object.keys(h.context).filter(name => typeof h.context[name] === 'function'
    && !browserGlobals.has(name) && !source.includes(`function ${name}(`));
  assert.deepEqual(invented, [], `fixture invents functions production never defines: ${invented.join(', ')}`);
});
test('desktop-only status is neutral, hides QR and never asks user to log into QQ', () => {
  const h = fixture();
  h.context.updateNapcatStatus({ enabled: false });
  assert.equal(h.$('qq-status').textContent, 'QQ 通道未启用');
  assert.equal(h.$('show-napcat-qr').disabled, true);
  assert.equal(h.$('open-napcat-webui').disabled, true);
  assert.equal(h.$('console-qq-note').hidden, true);
  assert.equal(h.$('napcat-qr-panel').hidden, true);
  assert.match(h.$('napcat-detail').textContent, /无需启动 NapCat/);
});
test('saving desired mode does not pretend the running backend has already switched', () => {
  const h = fixture();
  h.context.applyPreferences({ ok: true, preferences: { qqChannelEnabled: true,
    napcatDir: 'D:/NapCat' }, qqChannelActive: false, channelRequiresRestart: true });
  assert.equal(h.$('chat-channel-mode').value, 'desktop-qq');
  assert.match(h.$('chat-channel-note').textContent, /尚未生效/);
  assert.equal(h.$('open-napcat-webui').disabled, true);
  h.context.applyPreferences({ ok: true, preferences: { qqChannelEnabled: false },
    qqChannelActive: false, channelRequiresRestart: false });
  assert.equal(h.$('chat-channel-mode').value, 'desktop');
  assert.match(h.$('chat-channel-note').textContent, /不探测 NapCat/);
});
test('backend launch overrides inherited mode and chat IPC remains independent of QQ', () => {
  const launch = sliceBetween(bridge, 'function launchBackend(', 'async function migrateAppDataDirectory(');
  assert.match(launch, /\.\.\.process\.env/);
  assert.match(launch, /DESKTOP_QQ_ENABLED: deps\.preferences\.qqChannelEnabled === true \? '1' : '0'/);
  assert.ok(launch.indexOf('DESKTOP_QQ_ENABLED:') > launch.indexOf('...process.env'));
  // background:* → ipc-napcat-background.js，chat:* → ipc-chat.js，所以这段直接从模块里切。
  const chatIpc = fs.readFileSync(path.join(__dirname, 'ipc-chat.js'), 'utf8');
  const send = sliceBetween(chatIpc, "ipcMain.handle('chat:send'", 'module.exports');
  assert.match(send, /\/app\/api\/chat/);
  assert.doesNotMatch(send, /get_bots|napcat:|qqChannelEnabled/);
});
