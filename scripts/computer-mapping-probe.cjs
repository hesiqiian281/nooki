'use strict';

// Native, no-input marker probe. Only this disposable test window is captured.
const { app, BrowserWindow, desktopCapturer, nativeImage, screen } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { encodeComputerObservation } = require('../desktop/computer-observation');
const { createComputerTargetBinding, resolveNativeDisplayId } = require('../desktop/computer-window-target');
const { resolveCaptureMapping, mapNormalizedPoint } = require('../desktop/computer-geometry');
app.setPath('userData', path.resolve(__dirname, '..', '.runtime-cache', `mapping-probe-${Date.now()}`));
app.commandLine.appendSwitch('disable-gpu');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function inspect(window, title) {
  const handle = window.getNativeWindowHandle().readBigUInt64LE().toString();
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      path.resolve(__dirname, '../desktop/windows-input.ps1'), '-Mode', 'inspect', '-WindowHandle', handle,
      '-ExpectedProcessId', String(process.pid), '-ExpectedTitleBase64', Buffer.from(title).toString('base64')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; let error = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('inspect timeout')); }, 15000);
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { error += chunk; });
    child.on('error', reject);
    child.on('close', () => { clearTimeout(timer); try { resolve(JSON.parse(output.replace(/^\uFEFF/, '').trim())); }
      catch { reject(new Error(error || 'invalid inspection')); } });
  });
}
app.whenReady().then(async () => {
  const rows = []; let window;
  try {
    const displays = screen.getAllDisplays();
    for (const display of displays) {
      const title = `Whale Mapping Probe ${Date.now()}`;
      window = new BrowserWindow({ title, x: display.workArea.x + 30, y: display.workArea.y + 30,
        width: Math.min(680, display.workArea.width - 60), height: Math.min(480, display.workArea.height - 60),
        show: false, backgroundColor: '#ffffff', webPreferences: { sandbox: true, nodeIntegration: false } });
      const markers = [[.2, .2], [.8, .2], [.5, .5], [.2, .8], [.8, .8]];
      const html = `<title>${title}</title><body style="margin:0;background:white">${markers.map(([x, y]) =>
        `<i style="position:absolute;left:${x * 100}%;top:${y * 100}%;width:16px;height:16px;transform:translate(-50%,-50%);background:#ff0000"></i>`).join('')}</body>`;
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      window.show(); window.hide(); window.show(); window.restore(); await sleep(450);
      const inspection = await inspect(window, title);
      if (!inspection.ok) throw new Error(`inspect: ${inspection.status}; ${inspection.error || ''}`);
      const handle = window.getNativeWindowHandle().readBigUInt64LE().toString();
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1600, height: 1200 } });
      const source = sources.find((s) => s.id.split(':')[1] === handle);
      if (!source) throw new Error('own window capture missing');
      const encoded = encodeComputerObservation(source.thumbnail, (bytes) => nativeImage.createFromBuffer(bytes));
      if (!encoded) throw new Error('encoded screenshot invalid');
      const displayId = resolveNativeDisplayId(inspection.display.rect, displays, (bounds) => screen.dipToScreenRect(null, bounds), source.display_id);
      const binding = createComputerTargetBinding({ source: { id: source.id, name: source.name, displayId },
        inspection, imageWidth: encoded.imageWidth, imageHeight: encoded.imageHeight, displays });
      if (!binding) throw new Error(`binding rejected: ${JSON.stringify({ sourceId: source.id, displayId: source.display_id,
        image: [encoded.imageWidth, encoded.imageHeight], inspection })}`);
      const mapping = resolveCaptureMapping({ ...encoded, windowRect: binding.windowRect, clientRect: binding.clientRect });
      if (!mapping) throw new Error('mapping rejected');
      const decoded = nativeImage.createFromBuffer(Buffer.from(encoded.dataUrl.split(',')[1], 'base64'));
      fs.writeFileSync(path.resolve(__dirname, '..', '.runtime-cache', `mapping-marker-${display.id}.png`), decoded.toPNG());
      const bitmap = decoded.toBitmap();
      // HTML markers belong to the web-content rectangle, not the Win32 client
      // rectangle: a native application menu can occupy part of the latter.
      const markerBounds = screen.dipToScreenRect(window, window.getContentBounds());
      const checks = markers.map(([x, y]) => {
        const rect = binding.clientRect;
        const sx = markerBounds.x + Math.round(markerBounds.width * x), sy = markerBounds.y + Math.round(markerBounds.height * y);
        const nx = Math.round((sx - mapping.screenRect.x) * 1000 / (mapping.screenRect.width - 1));
        const ny = Math.round((sy - mapping.screenRect.y) * 1000 / (mapping.screenRect.height - 1));
        const point = mapNormalizedPoint(mapping, nx, ny, rect);
        if (!point) return { found: false };
        const offset = (point.imageY * encoded.imageWidth + point.imageX) * 4;
        return { found: bitmap[offset + 2] > 170 && bitmap[offset + 1] < 100 && bitmap[offset] < 100,
          physicalError: Math.max(Math.abs(point.screenX - sx), Math.abs(point.screenY - sy)) };
      });
      rows.push({ displayId: String(display.id), scaleFactor: display.scaleFactor, dpi: binding.dpi,
        geometry: { windowRect: binding.windowRect, clientRect: binding.clientRect,
          contentBounds: screen.dipToScreenRect(window, window.getContentBounds()),
          viewport: await window.webContents.executeJavaScript('({width:innerWidth,height:innerHeight})') },
        negativeOrigin: display.bounds.x < 0 || display.bounds.y < 0, image: [encoded.imageWidth, encoded.imageHeight],
        mappingKind: mapping.kind, checks });
      sources.length = 0; window.destroy(); window = null;
    }
    console.log(JSON.stringify({ inputCount: 0, rows }, null, 2));
    process.exitCode = rows.every((r) => r.checks.every((c) => c.found)) ? 0 : 1;
  } catch (error) { console.error(error.stack); process.exitCode = 1; }
  finally { if (window && !window.isDestroyed()) window.destroy(); app.exit(process.exitCode || 0); }
});
