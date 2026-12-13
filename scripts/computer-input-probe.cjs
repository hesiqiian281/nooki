'use strict';

// Opt-in real-input diagnostics. All input is bound to this disposable window,
// its HWND/PID/title/geometry and foreground checks; no model/network is used.
const { app, BrowserWindow, screen, desktopCapturer, nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const { encodeComputerObservation } = require('../desktop/computer-observation');
const { resolveCaptureMapping, mapNormalizedPoint } = require('../desktop/computer-geometry');
app.setPath('userData', path.resolve(__dirname, '..', '.runtime-cache', `input-probe-${Date.now()}`));
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('force-renderer-accessibility');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let window;
function helper(mode, action) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.resolve(__dirname, '../desktop/windows-input.ps1'), '-Mode', mode,
    '-WindowHandle', window.getNativeWindowHandle().readBigUInt64LE().toString(),
    '-ExpectedProcessId', String(process.pid), '-ExpectedTitleBase64', Buffer.from(window.getTitle()).toString('base64')];
  if (action) args.push('-ActionBase64', Buffer.from(JSON.stringify(action)).toString('base64'));
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', error = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('helper timeout: result uncertain, do not retry')); }, 12000);
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { error += chunk; });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', () => { clearTimeout(timer); try { resolve(JSON.parse(output.replace(/^\uFEFF/, '').trim())); }
      catch { reject(new Error(error || 'invalid helper response')); } });
  });
}
app.whenReady().then(async () => {
  const results = [];
  try {
    const display = screen.getPrimaryDisplay();
    window = new BrowserWindow({ title: 'Whale Safe Input Probe', x: display.workArea.x + 70, y: display.workArea.y + 70,
      width: 680, height: 540, show: false, webPreferences: { sandbox: true, nodeIntegration: false } });
    window.removeMenu();
    const html = `<title>Whale Safe Input Probe</title><body style="margin:0;background:white">
      <button id="click" style="position:absolute;left:30px;top:30px;width:160px;height:55px">Test button</button>
      <button id="double" style="position:absolute;left:250px;top:30px;width:160px;height:55px">Double test</button>
      <div id="scroll" style="position:absolute;left:30px;top:120px;width:230px;height:130px;overflow:auto"><div style="height:1000px">Scroll test</div></div>
      <div id="drag" style="position:absolute;left:320px;top:120px;width:240px;height:130px;background:#ddd">Drag test</div>
      <label for="notes" style="position:absolute;left:30px;top:300px">Notes</label>
      <textarea id="notes" aria-label="Notes" style="position:absolute;left:30px;top:330px;width:430px;height:70px"></textarea>
      <script>window.result={clicks:0,doubles:0,dragMoves:0,dragReleased:false,keys:[]};
      document.getElementById('click').onclick=()=>result.clicks++;
      document.getElementById('double').ondblclick=()=>result.doubles++;
      const drag=document.getElementById('drag');drag.onpointerdown=e=>{drag.setPointerCapture(e.pointerId);result.dragReleased=false};
      drag.onpointermove=e=>{if(e.buttons===1)result.dragMoves++};drag.onpointerup=()=>result.dragReleased=true;
      document.onkeydown=e=>result.keys.push(e.key);</script></body>`;
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    window.show(); window.hide(); window.show(); window.restore(); window.focus(); await sleep(450);
    const inspection = await helper('inspect');
    assert.equal(inspection.ok, true, inspection.error);
    const geometry = { expectedWindowRect: inspection.windowRect, expectedClientRect: inspection.clientRect, expectedDpi: inspection.dpi };
    if (!inspection.foreground) {
      const focused = await helper('focus', geometry);
      assert.equal(focused.ok, true, `test window focus refused: ${focused.error || focused.status}; zero input`);
    }
    const handle = window.getNativeWindowHandle().readBigUInt64LE().toString();
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1600, height: 1200 } });
    const source = sources.find((item) => item.id.split(':')[1] === handle);
    const image = encodeComputerObservation(source?.thumbnail, (bytes) => nativeImage.createFromBuffer(bytes));
    assert.ok(image);
    const mapping = resolveCaptureMapping({ ...image, ...inspection }); assert.ok(mapping);
    const content = screen.dipToScreenRect(window, window.getContentBounds());
    async function point(id, offset = 0) {
      const rect = await window.webContents.executeJavaScript(`(()=>{const r=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();return {x:r.x+r.width/2+${offset},y:r.y+r.height/2,width:innerWidth,height:innerHeight}})()`);
      const sx = content.x + rect.x * content.width / rect.width, sy = content.y + rect.y * content.height / rect.height;
      const mapped = mapNormalizedPoint(mapping, Math.round((sx - mapping.screenRect.x) * 1000 / (mapping.screenRect.width - 1)),
        Math.round((sy - mapping.screenRect.y) * 1000 / (mapping.screenRect.height - 1)), inspection.clientRect);
      assert.ok(mapped); return { x: mapped.screenX, y: mapped.screenY };
    }
    async function execute(type, action, verify) {
      const response = await helper('execute', { ...geometry, type, ...action });
      assert.equal(response.ok, true, `${type}: ${response.error || response.status}`);
      await sleep(180); await verify(); results.push({ type, verified: true });
    }
    await execute('click', { point: await point('click') }, async () => assert.equal(await window.webContents.executeJavaScript('result.clicks'), 1));
    await execute('double_click', { point: await point('double') }, async () => assert.equal(await window.webContents.executeJavaScript('result.doubles'), 1));
    await execute('scroll', { point: await point('scroll'), direction: 'down', notches: 2 }, async () => assert.ok(await window.webContents.executeJavaScript('document.getElementById("scroll").scrollTop>0')));
    await execute('drag', { start: await point('drag', -70), end: await point('drag', 70), durationMs: 500 }, async () => {
      assert.ok(await window.webContents.executeJavaScript('result.dragMoves>1&&result.dragReleased'));
    });
    const textResult = await helper('execute', { ...geometry, type: 'type_text', point: await point('notes'), text: '中文测试' });
    if (textResult.ok) {
      assert.equal(await window.webContents.executeJavaScript('document.getElementById("notes").value'), '中文测试');
      results.push({ type: 'type_text', verified: true });
    } else {
      assert.equal(textResult.error, 'text_target_not_safe'); assert.equal(textResult.uncertain, false);
      assert.equal(await window.webContents.executeJavaScript('document.getElementById("notes").value'), '');
      results.push({ type: 'type_text', verified: false, safelyRejected: true, reason: 'provider has no usable LabeledBy' });
      // Seed disposable test data, then test navigation without reading or
      // bypassing the real text-input label guard.
      await window.webContents.executeJavaScript('document.getElementById("notes").value="中文测试"');
      await execute('click', { point: await point('notes') }, async () => assert.ok(await window.webContents.executeJavaScript('document.activeElement.id==="notes"')));
    }
    await execute('hotkey', { combo: 'CTRL+A' }, async () => assert.equal(await window.webContents.executeJavaScript('document.getElementById("notes").selectionEnd-document.getElementById("notes").selectionStart'), 4));
    console.log(JSON.stringify({ dpi: inspection.dpi, results, externalWindowInputs: 0 }, null, 2));
    app.exit(0);
  } catch (error) { console.error(error.stack); console.log(JSON.stringify({ results })); app.exit(1); }
  finally { if (window && !window.isDestroyed()) window.destroy(); }
});
