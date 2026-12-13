'use strict';
// Hidden, local synthetic UI only: never start a bot, model, browser task or input helper.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-budget-layout-'));
app.setPath('userData', temporary);
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1100, height: 700,
    webPreferences: { preload: path.join(__dirname, 'relation-layout-preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: false } });
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({
    cancel: !details.url.startsWith('file:') && !details.url.startsWith('data:') }));
  window.webContents.on('console-message', event => {
    if (event.level === 'error' || event.level === 3) process.stderr.write(String(event.message) + '\n');
  });
  let exitCode = 0;
  try {
    await window.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
    const saved = await window.webContents.executeJavaScript(`(() => {
      document.getElementById('computer-max-steps').value='24';
      document.getElementById('computer-max-seconds').value='480';
      document.getElementById('computer-budget-save').click();
      return JSON.parse(localStorage.getItem('whale.computerBudget'));
    })()`);
    assert.deepEqual(saved, { steps: 24, seconds: 480 });
    await window.reload();
    await new Promise(resolve => window.webContents.once('did-finish-load', resolve));
    const rows = [];
    for (const [width, height, zoom] of [[1100, 700, 1], [960, 600, 1], [1280, 800, 1.25]]) {
      window.setContentSize(width, height); window.webContents.setZoomFactor(zoom);
      const result = await window.webContents.executeJavaScript(`(() => {
        document.querySelector('[data-page="computer"]').click();
        const ids=['computer-max-steps','computer-max-seconds','computer-budget-save','computer-work-send'];
        const rects=ids.map(id=>{const r=document.getElementById(id).getBoundingClientRect();
          return {id,x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height};});
        return {steps:document.getElementById('computer-max-steps').value,
          seconds:document.getElementById('computer-max-seconds').value,
          viewport:[innerWidth,innerHeight],rects};
      })()`);
      assert.equal(result.steps, '24'); assert.equal(result.seconds, '480');
      for (const rect of result.rects) {
        assert.ok(rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.y >= 0
          && rect.right <= result.viewport[0] + 1 && rect.bottom <= result.viewport[1] + 1,
        `${rect.id} clipped at ${width}x${height} / zoom ${zoom}`);
      }
      rows.push({ width, height, zoom, restored: true, controlsVisible: true });
    }
    process.stdout.write(JSON.stringify(rows) + '\n');
  } catch (error) { process.stderr.write(error.stack + '\n'); exitCode = 1; }
  finally { window.destroy(); app.exit(exitCode); }
});
app.on('will-quit', () => { try { fs.rmSync(temporary, { recursive: true, force: true }); } catch { /* Windows profile handles may release after exit */ } });
