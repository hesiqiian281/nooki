'use strict';

// B0 fixture: hidden, sandboxed, no preload/network/backend and no computer input.
const { app, BrowserWindow, session } = require('electron');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { runComputerTaskDryRun } = require('../desktop/computer-task-router.contract');
const { computerTaskDiagnostics } = require('../desktop/computer-task-protocol');
const { DEFAULT_PREFERENCES } = require('../desktop/preferences');

app.setPath('userData', path.resolve(__dirname, '..', '.runtime-cache', `computer-task-b0-${randomUUID()}`));
app.commandLine.appendSwitch('disable-gpu');
let window;
const watchdog = setTimeout(() => { console.error('B0 fixture timed out'); app.exit(1); }, 20000);
app.whenReady().then(async () => {
  try {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
    window = new BrowserWindow({ show: false, width: 640, height: 420,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      '<!doctype html><title>Whale B0 harmless fixture</title><label for="sample">测试内容</label><textarea id="sample"></textarea>'));
    const fixture = await window.webContents.executeJavaScript(
      '({title:document.title,empty:document.getElementById("sample").value === "",bridge:typeof whaleApp})');
    const rehearsal = runComputerTaskDryRun({ protocolVersion: 2, mode: 'operate', task: '仅演练状态，不输入' });
    const diagnostics = computerTaskDiagnostics({ preferences: DEFAULT_PREFERENCES, backendReady: false });
    const passed = fixture.empty && fixture.bridge === 'undefined' && rehearsal.ok
      && rehearsal.simulated && Object.values(rehearsal.effects).every(count => count === 0)
      && diagnostics.canStart === false && diagnostics.readiness === 'feature_disabled';
    console.log(JSON.stringify({ passed, fixture, rehearsal, diagnostics }, null, 2));
    if (window && !window.isDestroyed()) window.destroy();
    clearTimeout(watchdog); app.exit(passed ? 0 : 1);
  } catch (error) {
    console.error(error.stack || String(error));
    if (window && !window.isDestroyed()) window.destroy();
    clearTimeout(watchdog); app.exit(1);
  }
});
