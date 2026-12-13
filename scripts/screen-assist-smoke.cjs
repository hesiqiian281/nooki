'use strict';

// Loads the actual renderer and preload against fake IPC; never starts a bot or injects input.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const { DEFAULT_PREFERENCES } = require('../desktop/preferences');
const { ATTACHMENT_LIMITS } = require('../ui/attachment-limits');
const profile = path.resolve(__dirname, '..', '.runtime-cache', `screen-assist-smoke-${Date.now()}`);
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-gpu');
if (process.env.WHALE_SMOKE_GPU_DIAGNOSTIC === '1') app.commandLine.appendSwitch('disable-gpu-sandbox');
const replies = {
  'app:state': { backendReady: false, baseUrl: 'http://127.0.0.1:18181', error: '本机测试' },
  'app:model-status': { ok: false }, 'chat:history': { ok: true, messages: [] },
  'chat:personas': { ok: true, personas: [] }, 'app:preferences': { ok: true, ...DEFAULT_PREFERENCES },
  'background:status': { ok: true, tasks: [], available: false },
  'computer:status': { ok: true, status: 'idle', seq: 0, events: [] },
  'computer:v2-settings': { ok: true, enabled: false, ready: false, apps: [] },
  'pet:set-expression-context': true,
  'screen:displays': { ok: true, displays: [] }, 'computer:list-windows': { ok: true, windows: [] },
  'screen:clear-capture': true, 'computer:clear-capture': true, 'chat:attachment-limits': { ok: true, ...ATTACHMENT_LIMITS },
  'napcat:status': { ok: true, logged_in: false, configured: false },
};
for (const [channel, reply] of Object.entries(replies)) ipcMain.handle(channel, () => reply);
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1100, height: 760, show: false,
    webPreferences: { preload: path.resolve(__dirname, '../desktop/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const errors = [];
  window.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  });
  try {
    await window.loadFile(path.resolve(__dirname, '../ui/index.html'));
    const rows = [];
    for (const width of [1100, 800]) {
      window.setSize(width, 760);
      window.webContents.send('computer:assist-status', { status: 'idle', message: '', seq: width === 1100 ? 1 : 3, events: [] });
      const row = await window.webContents.executeJavaScript(`(() => {
        const $ = (id) => document.getElementById(id);
        document.querySelector('[data-screen-mode="observe"]').click();
        $('open-chat-screen').click();
        const defaultReadonly = $('computer-assist-card').hidden;
        document.querySelector('[data-screen-mode="operate"]').click();
        const operating = !$('computer-assist-card').hidden;
        const steps = $('computer-max-steps').value, seconds = $('computer-max-seconds').value;
        const panel = $('chat-screen-panel'); panel.open = false;
        return { defaultReadonly, operating, steps, seconds,
          taskBarOutsidePanel: !$('chat-screen-panel').contains($('computer-assist-status')),
          readonlyOptInHidden: getComputedStyle($('screen-allow-desktop-tools').parentElement).display === 'none' };
      })()`);
      window.webContents.send('computer:assist-status', { status: 'paused', message: '已暂停，请核对', seq: width === 1100 ? 2 : 4,
        step: 2, maxSteps: 10, remainingSeconds: 80, events: [{ message: '观察了新画面' }] });
      const taskBar = await window.webContents.executeJavaScript(`(() => {
        const bar = document.getElementById('computer-assist-status'), composer = document.getElementById('chat-form');
        const a = bar.getBoundingClientRect(), b = composer.getBoundingClientRect();
        return { visible: !bar.hidden, stopVisible: !document.getElementById('stop-computer-assist').hidden,
          resumeVisible: !document.getElementById('resume-computer-assist').hidden, noOverlap: a.bottom <= b.top + 1 };
      })()`);
      rows.push({ width, ...row, ...taskBar });
    }
    console.log(JSON.stringify({ rows, errors }, null, 2));
    process.exitCode = rows.every((r) => r.defaultReadonly && r.operating && r.steps === '10' && r.seconds === '120'
      && r.taskBarOutsidePanel && r.readonlyOptInHidden && r.visible && r.stopVisible && r.resumeVisible && r.noOverlap)
      && errors.length === 0 ? 0 : 1;
  } catch (error) { console.error(error.stack); process.exitCode = 1; }
  finally { window.destroy(); app.exit(process.exitCode || 0); }
});
