'use strict';
// Only an owned fixture and decoration; never activates user apps, injects input, captures the desktop or calls a model.
const { app, BrowserWindow, screen } = require('electron');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { createComputerOverlay } = require('../desktop/computer-overlay');
const { watchOverlayTarget } = require('../desktop/windows-overlay-watch');
app.setPath('userData', path.resolve(__dirname, '..', '.runtime-cache', `computer-overlay-${Date.now()}`));
app.commandLine.appendSwitch('disable-gpu');
if (process.env.WHALE_SMOKE_GPU_DIAGNOSTIC === '1') app.commandLine.appendSwitch('disable-gpu-sandbox');
app.on('web-contents-created', (_event, contents) => {
  contents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, done) => done({ cancel: true }));
});
const handle = window => window.getNativeWindowHandle().readBigUInt64LE().toString();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function inspect(target, overlay) {
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(__dirname, 'computer-overlay-native-probe.ps1')], { input: JSON.stringify({ target, overlay, processId: process.pid }),
    encoding: 'utf8', timeout: 8000, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error('Owned fixture native probe unavailable');
  const row = JSON.parse(result.stdout.trim()); if (!row.ok) throw new Error(row.error || 'Native probe rejected'); return row;
}
app.whenReady().then(async () => {
  let fixture, overlay, watch; let exit = 1;
  try {
    const area = screen.getPrimaryDisplay().workArea;
    fixture = new BrowserWindow({ x: area.x + 80, y: area.y + 100, width: 440, height: 260, show: false,
      alwaysOnTop: true, focusable: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    fixture.setMenu(null);
    await fixture.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<title>Whale B3 owned fixture</title><body style="background:rgb(24,63,81);color:white"><h2>Owned B3 fixture</h2><input placeholder="No input will be sent"></body>'));
    fixture.showInactive(); await delay(250);
    const target = handle(fixture), before = inspect(target);
    const binding = { sourceId: `window:${target}:0`, processId: process.pid, title: fixture.getTitle(),
      windowRect: before.windowRect, clientRect: before.clientRect, dpi: before.dpi };
    let nativeState;
    watch = watchOverlayTarget(binding, Date.now() + 15000, { onState: state => { nativeState = state; } });
    const watcherReady = await watch.ready;
    const nativeWatch = watcherReady && nativeState?.alive && nativeState.visible && !nativeState.locked
      && ['x','y','width','height'].every(key => nativeState.clientRect[key] === before.clientRect[key]) && nativeState.dpi === before.dpi;
    watch.stop();
    // Decoration-only synthetic foreground evidence. Production still requires real foreground and native input gates.
    overlay = createComputerOverlay({ createWindow: options => new BrowserWindow(options),
      toDipRect: rect => screen.screenToDipRect(null, rect), toPhysicalRect: rect => screen.dipToScreenRect(null, rect),
      workArea: rect => screen.getDisplayMatching(screen.screenToDipRect(null, rect)).workArea,
      watchTarget: (_binding, _expires, callbacks) => { callbacks.onState({ ...nativeState, foreground: true });
        return { ready: Promise.resolve(true), stop() {} }; } });
    const started = await overlay.start(binding, Date.now() + 15000); if (!started) throw new Error('Decoration start failed');
    const point = { screenX: before.clientRect.x + 50, screenY: before.clientRect.y + 50 };
    await overlay.prepare('computer_click', { point }); await delay(200);
    const withLayer = inspect(target, handle(overlay.windows()[0]));
    const decoration = await overlay.windows()[0].webContents.executeJavaScript(`({
      label: document.getElementById('label').textContent,
      rings: document.querySelectorAll('circle').length,
      bridgeOnly: !!window.whaleDecoration && !window.whaleApp
    })`);
    let hiddenDuringCapture = false, ownCapture = false;
    await overlay.withoutDecoration(async () => {
      hiddenDuringCapture = !overlay.windows()[0].isVisible();
      const image = await fixture.capturePage(); ownCapture = !image.isEmpty();
    });
    const restored = overlay.windows()[0].isVisible(); overlay.dispose();
    const after = inspect(target);
    const foregroundUnchanged = before.foreground === withLayer.foreground && before.foreground === after.foreground;
    const clickthrough = withLayer.hitFixture && Boolean(withLayer.overlayStyle & 0x20);
    const nonactivating = Boolean(withLayer.overlayStyle & 0x08000000) && foregroundUnchanged;
    const captureExcludedFlag = withLayer.overlayAffinity === 0x11;
    const marker = decoration.rings === 1 && /尚未发出/.test(decoration.label) && decoration.bridgeOnly;
    const passed = Boolean(nativeWatch && started && clickthrough && nonactivating && captureExcludedFlag && marker && hiddenDuringCapture && ownCapture && restored && overlay.windows().length === 0);
    console.log(JSON.stringify({ passed, nativeWatch, started, clickthrough, nonactivating, captureExcludedFlag, marker,
      hiddenDuringCapture, ownFixtureCaptureOnly: ownCapture, restored, disposed: overlay.windows().length === 0,
      foregroundUnchanged, syntheticDecorationForeground: true, nativeInputs: 0, modelCalls: 0, desktopCaptures: 0 }));
    exit = passed ? 0 : 1;
  } catch (error) { console.error(JSON.stringify({ passed: false, error: error.message })); }
  finally { watch?.stop(); overlay?.dispose(); if (fixture && !fixture.isDestroyed()) fixture.destroy(); app.exit(exit); }
});
