'use strict';
// Actual renderer/preload + fake task/registration IPC. Native helper only identifies our own hidden HWND.
// No bot, real model, screenshots, activation or Windows input is invoked.
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { DEFAULT_PREFERENCES } = require('../desktop/preferences');
const { ATTACHMENT_LIMITS } = require('../ui/attachment-limits');
const { readWindowAppIdentity } = require('../desktop/windows-app-identity');
const { spawnSync } = require('node:child_process');
const profile = path.resolve(__dirname, '..', '.runtime-cache', `computer-task-entry-${Date.now()}`);
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-gpu');
if (process.env.WHALE_SMOKE_GPU_DIAGNOSTIC === '1') app.commandLine.appendSwitch('disable-gpu-sandbox');
let computerCalls = 0, webCalls = 0, manualCalls = 0, captures = 0, registrations = 0, launchApprovals = 0;
let previewSeq = 0;
ipcMain.handle('computer:clear-preview', () => ({ seq: ++previewSeq, active: false }));
const replies = {
  'app:state': { backendReady: false, baseUrl: '', error: '隔离探针' },
  'app:model-status': { ok: false }, 'chat:history': { ok: true, messages: [] },
  'chat:personas': { ok: true, personas: [] }, 'app:preferences': { ok: true, ...DEFAULT_PREFERENCES },
  'background:status': { ok: true, tasks: [], available: false },
  'computer:status': { ok: true, status: 'idle', seq: 0, events: [] },
  'computer:v2-settings': { ok: true, enabled: true, ready: true, webReady: true, apps: [{ name: 'fixture' }], recipient: 'https://model.invalid', model: 'mock' },
  'screen:displays': { ok: true, displays: [] },
  'screen:clear-capture': true, 'computer:clear-capture': true,
  'chat:attachment-limits': { ok: true, ...ATTACHMENT_LIMITS },
  'napcat:status': { ok: true, logged_in: false, configured: false },
  'pet:set-expression-context': true,
};
for (const channel of Object.keys(replies)) ipcMain.handle(channel, () => replies[channel]);
ipcMain.handle('computer:list-windows', () => { manualCalls++; return { ok: true, windows: [] }; });
for (const channel of ['computer:capture', 'screen:capture']) ipcMain.handle(channel, () => { captures++; return { ok: false }; });
ipcMain.handle('computer:v2-start', (_event, payload) => {
  if (payload.resource === 'web-page-observe') {
    if (payload.mode !== 'operate' || payload.url !== 'https://www.microsoft.com/' || payload.choiceRef) throw Error('unexpected web intent');
    webCalls++; return { ok: true, text: '<img src=x onerror="window.__fixtureUnsafe=true">单帧模拟回答' };
  }
  if (payload.mode !== 'operate' || payload.task !== '隔离测试任务') throw new Error('unexpected task');
  computerCalls++; return { ok: true, text: '模拟完成，未调用执行器' };
});
ipcMain.handle('computer:cancel', () => ({ ok: true }));
ipcMain.handle('computer:v2-register-file', (_event, payload) => {
  if (JSON.stringify(payload) !== JSON.stringify({ alias: 'fixture' })) throw new Error('unexpected file registration');
  registrations++; return { ok: true };
});
ipcMain.handle('computer:v2-discover', () => ({ ok: true, candidates: [{ ref: 'a'.repeat(48), name: 'fixture', windowTitle: 'mock' }] }));
ipcMain.handle('computer:v2-configure', (_event, payload) => {
  if (payload.ref !== 'a'.repeat(48) || payload.allowLaunch !== true || payload.alias !== 'fixture') throw new Error('unexpected launch approval');
  launchApprovals++; return { ok: true };
});
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1100, height: 760, show: false,
    webPreferences: { preload: path.resolve(__dirname, '../desktop/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, done) => done({ cancel: true }));
  const errors = [];
  window.webContents.on('console-message', event => { if (event.level === 'error' || event.level === 3) errors.push(event.message); });
  try {
    await window.loadFile(path.resolve(__dirname, '../ui/index.html'));
    const handle = window.getNativeWindowHandle().readBigUInt64LE().toString();
    const identity = await readWindowAppIdentity(`window:${handle}:0`);
    const nativeIdentity = Boolean(identity && identity.processId === process.pid && /^[a-f0-9]{64}$/.test(identity.imageSha256));
    if (!nativeIdentity) {
      // Own fixture only; show sanitized failure detail, never a user's application identity.
      const script = path.resolve(__dirname, '../desktop/windows-app-identity.ps1');
      const probe = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `$s=[IO.File]::ReadAllText('${script}'); $s=$s.Replace("error='Application identity unavailable'",'error=$_.Exception.Message'); & ([scriptblock]::Create($s)) -WindowHandle '${handle}'`],
        { encoding: 'utf8', timeout: 10000, windowsHide: true });
      try { const failure = JSON.parse(probe.stdout.trim()); console.log(JSON.stringify({ nativeFailure: failure.error || '', nativeExit: probe.status })); }
      catch { console.log(JSON.stringify({ nativeExit: probe.status, helperParseError: Boolean(probe.stderr) })); }
    }
    const rows = [];
    for (const width of [1100, 800]) {
      window.setSize(width, 760);
      const row = await window.webContents.executeJavaScript(`(async () => {
        const $ = id => document.getElementById(id);
        $('computer-input-mode').value = 'chat'; $('computer-input-mode').dispatchEvent(new Event('change'));
        const chatDefault = getComputedStyle($('computer-quick-panel')).display === 'none';
        const approvalHidden = getComputedStyle($('computer-authorization-options')).display === 'none';
        $('computer-input-mode').value = 'operate'; $('computer-input-mode').dispatchEvent(new Event('change'));
        await new Promise(done => requestAnimationFrame(done));
        const explicitMode = $('chat-screen-panel').open && ! $('computer-advanced').open && ! $('computer-quick-panel').hidden;
        $('computer-app-alias').value = 'fixture'; $('register-computer-file').click();
        await new Promise(done => setTimeout(done, 80));
        $('configure-computer-app').click(); await new Promise(done => setTimeout(done, 80));
        $('computer-allow-launch').checked = true; $('approve-computer-app').click();
        await new Promise(done => setTimeout(done, 80));
        const registrationSettled = !$('register-computer-file').disabled && $('computer-authorization-options').hidden;
        $('chat-input').value = '隔离测试任务'; $('chat-form').dispatchEvent(new Event('submit', { cancelable: true }));
        await new Promise(done => setTimeout(done, 80));
        const a = $('chat-screen-panel').getBoundingClientRect(), b = $('chat-form').getBoundingClientRect();
        setComputerAssistStatus('launching', 'Mock launch wait');
        const launchCanStop = !$('stop-computer-assist').hidden && !$('stop-computer-assist').disabled;
        setComputerAssistStatus('activating', 'Mock activate wait');
        const activateCanStop = !$('stop-computer-assist').hidden && !$('stop-computer-assist').disabled;
        setComputerAssistStatus('idle', '');
        return { chatDefault, approvalHidden, explicitMode, registrationSettled, launchCanStop, activateCanStop, cleared: $('chat-input').value === '',
          noOverlap: a.bottom <= b.top + 1, scrollBounded: $('chat-screen-mount').clientHeight <= innerHeight * 0.59,
          sendLabel: $('send-button').querySelector('span').textContent,
          messages: document.querySelectorAll('.message-row').length };
      })()`);
      replies['computer:status'] = { ok: true, status: 'running', seq: 0, events: [] };
      await window.webContents.executeJavaScript(`setComputerAssistStatus('running', 'Synthetic B3 preview');`);
      const dataUrl = 'data:image/jpeg;base64,' + nativeImage.createFromBitmap(Buffer.alloc(320 * 160 * 4, 160), { width: 320, height: 160 }).toJPEG(70).toString('base64');
      const frame = { seq: ++previewSeq, active: true, dataUrl, expiresAtMs: Date.now() + 15000, step: 1 };
      window.webContents.send('computer:task-preview', frame); await new Promise(resolve => setTimeout(resolve, 80));
      const preview = await window.webContents.executeJavaScript(`(async () => {
        const $ = id => document.getElementById(id), img = $('computer-observation-image'), details = $('computer-observation-details');
        const collapsedNoDecode = !img.hasAttribute('src'); details.open = true;
        await new Promise(done => setTimeout(done, 80));
        const openedImage = img.hasAttribute('src') && img.complete && img.naturalWidth === 320 && !$('computer-observation-figure').hidden;
        const imageBounded = img.getBoundingClientRect().height <= 141;
        const bar = $('computer-assist-status'); bar.scrollTop = bar.scrollHeight;
        await new Promise(done => requestAnimationFrame(done));
        const r = $('stop-computer-assist').getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        const stopVisible = ! $('stop-computer-assist').hidden && r.top >= bar.getBoundingClientRect().top
          && ($('stop-computer-assist') === hit || $('stop-computer-assist').contains(hit));
        const taskNoOverlap = bar.getBoundingClientRect().bottom <= $('chat-form').getBoundingClientRect().top + 1;
        details.open = false; await new Promise(done => setTimeout(done, 50));
        const foldReleased = !img.hasAttribute('src'); details.open = true;
        setComputerAssistStatus('paused', 'Synthetic pause');
        const pauseReleased = !img.hasAttribute('src') && $('computer-observation-figure').hidden;
        return { collapsedNoDecode, openedImage, imageBounded, stopVisible, taskNoOverlap, foldReleased, pauseReleased,
          stopGeometry: { top: r.top, height: r.height, barTop: bar.getBoundingClientRect().top, barBottom: bar.getBoundingClientRect().bottom, hitId: hit?.id || '' } };
      })()`);
      // A late main-channel frame may not resurrect an image while paused or after completion.
      replies['computer:status'] = { ok: true, status: 'paused', seq: 0, events: [] };
      window.webContents.send('computer:task-preview', { ...frame, seq: ++previewSeq }); await new Promise(resolve => setTimeout(resolve, 50));
      const staleSuppressed = await window.webContents.executeJavaScript(`!document.getElementById('computer-observation-image').hasAttribute('src')`);
      await window.webContents.executeJavaScript(`setComputerAssistStatus('completed', 'Synthetic complete'); setComputerAssistStatus('idle', ''); document.getElementById('computer-observation-details').open = false;`);
      replies['computer:status'] = { ok: true, status: 'idle', seq: 0, events: [] };
      rows.push({ width, ...row, ...preview, staleSuppressed });
    }
    const webRow = await window.webContents.executeJavaScript(`(async () => {
      const $ = id => document.getElementById(id);
      $('computer-input-mode').value = 'observe-web'; $('computer-input-mode').dispatchEvent(new Event('change'));
      const urlVisible = !$('computer-web-url-row').hidden && $('chat-screen-panel').open;
      $('computer-web-url').value = 'https://www.microsoft.com/'; $('chat-input').value = '描述可见网页';
      $('chat-form').dispatchEvent(new Event('submit', { cancelable: true }));
      const deadline = Date.now() + 2000;
      while ($('computer-web-answer').hidden && Date.now() < deadline) await new Promise(done => requestAnimationFrame(done));
      const answerInert = !$('computer-web-answer').hidden && !$('computer-web-answer-text').querySelector('img')
        && $('computer-web-answer-text').textContent.includes('<img') && !window.__fixtureUnsafe;
      setComputerAssistStatus('running', 'Fixture readonly answer');
      const stopOnly = !$('stop-computer-assist').hidden && $('pause-computer-assist').hidden;
      setComputerAssistStatus('completed', '');
      const panel = $('chat-screen-panel').getBoundingClientRect(), form = $('chat-form').getBoundingClientRect();
      const noOverlap = panel.bottom <= form.top + 1;
      $('computer-input-mode').value = 'chat'; $('computer-input-mode').dispatchEvent(new Event('change'));
      return { urlVisible, answerInert, stopOnly, noOverlap, answerCleared: $('computer-web-answer-text').textContent === ''
        && $('computer-web-answer').hidden, historyEmpty: document.querySelectorAll('.message-row').length === 0 };
    })()`);
    const readinessRows = [];
    for (const reason of ['profile_limit', 'cleanup_failed']) {
      const message = reason === 'profile_limit' ? '网页只读页面配额已用完，请正常退出并重新启动工作台。' : '网页清理失败，请正常退出并重新启动工作台。';
      replies['computer:v2-settings'] = { ...replies['computer:v2-settings'], webReady: false,
        webReadiness: { available: false, reason, message } };
      const row = await window.webContents.executeJavaScript(`(async () => {
        const $ = id => document.getElementById(id);
        $('computer-input-mode').value = 'observe-web'; $('computer-input-mode').dispatchEvent(new Event('change'));
        await computerTaskUI.refresh();
        $('computer-web-url').value = 'https://www.microsoft.com/'; $('chat-input').value = '配额与清理拒绝测试';
        await computerTaskUI.submit();
        const reasonVisible = $('computer-policy-summary').textContent === ${JSON.stringify(message)};
        const unlocked = !$('send-button').disabled && !$('computer-input-mode').disabled && !computerTaskUI.active;
        const historyEmpty = document.querySelectorAll('.message-row').length === 0;
        $('computer-input-mode').value = 'chat'; $('computer-input-mode').dispatchEvent(new Event('change'));
        return { reasonVisible, unlocked, historyEmpty };
      })()`);
      readinessRows.push({ reason, ...row, noTaskInvocation: webCalls === 1 });
    }
    const passed = readinessRows.every(row => row.reasonVisible && row.unlocked && row.historyEmpty && row.noTaskInvocation)
      && Object.values(webRow).every(Boolean) && webCalls === 1 && nativeIdentity && computerCalls === 2 && registrations === 2 && launchApprovals === 2 && manualCalls === 0 && captures === 0 && errors.length === 0
      && rows.every(row => row.chatDefault && row.approvalHidden && row.explicitMode && row.cleared
        && row.registrationSettled && row.launchCanStop && row.activateCanStop
        && row.noOverlap && row.scrollBounded && row.sendLabel === '发送并执行' && row.messages === 0
        && row.collapsedNoDecode && row.openedImage && row.imageBounded && row.stopVisible && row.taskNoOverlap
        && row.foldReleased && row.pauseReleased && row.staleSuppressed);
    const evidence = { passed, fixtureOnly: true, productionEndToEnd: false, nativeIdentity, computerCalls, webCalls, webRow, readinessRows,
      registrations, launchApprovals, manualCalls, captures, rows, errors };
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify({ ...evidence, evidencePath: path.join(profile, 'result.json') }, null, 2));
    app.exit(passed ? 0 : 1);
  } catch (error) { console.error(error.stack); app.exit(1); }
});
