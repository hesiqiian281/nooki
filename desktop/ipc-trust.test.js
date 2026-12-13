'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { isTrustedWebContentsFrame } = require('./ipc-trust');

const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');

// 有些处理器已经搬出 main.js：按同样规则在各来源里找，找不到才算缺失。
const extractedSources = [
  fs.readFileSync(path.join(__dirname, 'ipc-napcat-background.js'), 'utf8'),
  fs.readFileSync(path.join(__dirname, 'ipc-memory-relation.js'), 'utf8'),
  fs.readFileSync(path.join(__dirname, 'ipc-persona-stage.js'), 'utf8'),
  fs.readFileSync(path.join(__dirname, 'ipc-pet.js'), 'utf8'),
  fs.readFileSync(path.join(__dirname, 'ipc-uia.js'), 'utf8'),
  fs.readFileSync(path.join(__dirname, 'ipc-screen.js'), 'utf8'),
  fs.readFileSync(path.join(__dirname, 'ipc-computer.js'), 'utf8'),
  fs.readFileSync(path.join(__dirname, 'ipc-app.js'), 'utf8'),
  fs.readFileSync(path.join(__dirname, 'ipc-chat.js'), 'utf8'),
];

function handlerSource(channel) {
  const marker = `ipcMain.handle('${channel}'`;
  for (const source of [mainSource, ...extractedSources]) {
    const start = source.indexOf(marker);
    if (start === -1) continue;
    const next = source.indexOf('\n  ipcMain.handle(', start + marker.length);
    return source.slice(start, next === -1 ? source.length : next);
  }
  assert.fail(`missing IPC handler: ${channel}`);
}

test('trusted-frame check accepts only the live top-level application renderer', () => {
  const window = {
    webContents: {
      id: 10,
      getURL: () => 'file:///app/ui/index.html',
    },
    isDestroyed: () => false,
  };
  const event = {
    sender: { id: 10, isDestroyed: () => false },
    senderFrame: { url: 'file:///app/ui/index.html', parent: null },
  };

  assert.equal(isTrustedWebContentsFrame(event, window), true);
  assert.equal(isTrustedWebContentsFrame({ ...event, sender: { id: 11 } }, window), false);
  assert.equal(isTrustedWebContentsFrame({ ...event, senderFrame: { ...event.senderFrame, url: 'https://evil.invalid' } }, window), false);
  assert.equal(isTrustedWebContentsFrame({ ...event, senderFrame: { ...event.senderFrame, parent: {} } }, window), false);
  assert.equal(isTrustedWebContentsFrame(event, { ...window, isDestroyed: () => true }), false);
  assert.equal(isTrustedWebContentsFrame({ ...event, sender: { ...event.sender, isDestroyed: () => true } }, window), false);
});

test('sensitive IPC handlers all enforce their intended renderer boundary', () => {
  const mainOnly = [
    'app:state', 'app:model-status', 'app:retry', 'app:restart', 'app:open-logs',
    'app:choose-data-dir', 'app:preferences', 'app:save-preferences', 'app:choose-napcat-dir',
    'app:clear-napcat-dir', 'napcat:status', 'napcat:qrcode', 'napcat:open-webui', 'napcat:managed-status', 'napcat:managed-start',
    'chat:history', 'chat:speak', 'chat:media', 'chat:attachment-meta', 'chat:preview-video',
    'chat:delete-attachment', 'chat:download-attachment', 'chat:upload-attachment',
    'chat:cancel-upload', 'chat:send', 'screen:displays', 'uia:windows', 'uia:inspect',
    'uia:discard', 'screen:capture', 'screen:analyze', 'screen:clear-capture',
    'background:status', 'background:submit', 'background:cancel', 'app:open-console',
    'app:quit', 'pet:open', 'pet:set-activity', 'pet:set-mouth-level', 'app:open-external',
    'computer:status', 'computer:list-windows', 'computer:capture', 'computer:clear-capture',
    'computer:start', 'computer:cancel', 'computer:pause', 'computer:resume',
  ];
  for (const channel of mainOnly) {
    assert.match(handlerSource(channel), /isTrustedMainFrame\(event\)/, `${channel} must require the trusted main renderer`);
  }
  const dataDirectoryHandler = handlerSource('app:choose-data-dir');
  assert.match(dataDirectoryHandler, /dataMigrationInProgress/);
  assert.match(dataDirectoryHandler, /finally\s*\{\s*deps\.dataMigrationInProgress = false;/);
  assert.match(handlerSource('uia:invoke'), /handleUiaActionRequest\(event/);
  assert.match(handlerSource('uia:set-text'), /handleUiaActionRequest\(event/);
  const actionGuard = mainSource.slice(
    mainSource.indexOf('async function handleUiaActionRequest('),
    mainSource.indexOf('function registerIpc'),
  );
  // 钉在函数第一句上：切片一直延伸到 registerIpc，只查「出现过 isTrustedMainFrame」会被后面别的函数遮住。
  assert.match(actionGuard, /^async function handleUiaActionRequest\(event, payload, actionType\) \{\r?\n {2}if \(!isTrustedMainFrame\(event\)\)/);
  assert.match(handlerSource('app:open-chat'), /isTrustedMainFrame\(event\).*isTrustedPetFrame\(event\)/s);
  assert.match(handlerSource('computer:open-panel'), /isTrustedMainFrame\(event\).*isTrustedPetFrame\(event\)/s);
  for (const channel of ['pet:set-menu-open', 'pet:set-click-through']) {
    assert.match(handlerSource(channel), /isTrustedPetFrame\(event\)/, `${channel} must require the trusted pet renderer`);
  }
  for (const channel of ['pet:drag-begin', 'pet:drag-move', 'pet:drag-end']) {
    const owner = [mainSource, ...extractedSources].find((source) => source.includes(`ipcMain.on('${channel}'`));
    assert.ok(owner, `missing IPC event: ${channel}`);
    const start = owner.indexOf(`ipcMain.on('${channel}'`);
    const next = owner.indexOf('\n  ipcMain.on(', start + 1);
    assert.match(owner.slice(start, next === -1 ? owner.length : next), /isTrustedPetFrame\(event\)/);
  }
});
