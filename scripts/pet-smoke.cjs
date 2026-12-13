'use strict';

// Isolated Live2D boot probe. It neither starts the bot nor reads user data.
const { app, BrowserWindow, protocol } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { PET_HOST, PET_SCHEME, petAssetContentType, resolvePetAssetPath } = require('../desktop/pet-assets');

const profile = path.resolve(__dirname, '..', '.runtime-cache', `pet-smoke-profile-${process.pid}`);
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
protocol.registerSchemesAsPrivileged([{
  scheme: PET_SCHEME.slice(0, -1),
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..', 'ui');
  protocol.handle(PET_SCHEME.slice(0, -1), async (request) => {
    process.stdout.write(`asset request: ${request.url}\n`);
    const file = resolvePetAssetPath(root, request.url);
    process.stdout.write(`asset file: ${file}; Response=${typeof Response}\n`);
    if (!file) return new Response('Not found', { status: 404 });
    try {
      return new Response(await fs.promises.readFile(file), {
        headers: { 'content-type': petAssetContentType(file), 'cache-control': 'no-store' },
      });
    } catch {
      process.stderr.write(`missing: ${file}\n`);
      return new Response('Not found', { status: 404 });
    }
  });
  const window = new BrowserWindow({
    width: 320, height: 340, show: false, transparent: true,
    webPreferences: { preload: path.join(__dirname, 'pet-smoke-preload.cjs'),
      contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  window.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) process.stderr.write(`renderer: ${String(message).slice(0, 250)}\n`);
  });
  window.webContents.on('did-fail-load', (_event, code, reason, url) => {
    process.stderr.write(`load failure: ${code} ${reason} ${url}\n`);
  });
  try {
    if (process.env.PET_SMOKE_FILE === '1') await window.loadFile(path.join(root, 'pet.html'));
    else await window.loadURL(`${PET_SCHEME}//${PET_HOST}/pet.html`);
  } catch (error) {
    process.stderr.write(`pet smoke failed before render: ${error.message}\n`);
    window.destroy();
    app.exit(1);
    return;
  }
  const deadline = Date.now() + 24000;
  let result;
  do {
    await new Promise(resolve => setTimeout(resolve, 500));
    result = await window.webContents.executeJavaScript(`({
      live2d: document.getElementById('pet-window').dataset.live2d,
      label: document.getElementById('pet-label').textContent,
      canvasWidth: document.getElementById('live2d-canvas').width,
      canvasHeight: document.getElementById('live2d-canvas').height
    })`);
  } while (result.live2d === 'loading' && Date.now() < deadline);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.live2d === 'ready') {
    const image = await window.webContents.capturePage();
    const output = path.join(profile, 'pet-smoke.png');
    fs.writeFileSync(output, image.toPNG());
    process.stdout.write(`preview: ${output}\n`);
  }
  process.exitCode = result.live2d === 'ready' ? 0 : 1;
  window.destroy();
  app.quit();
}).catch((error) => {
  process.stderr.write(`pet smoke setup failed: ${error.stack || error.message}\n`);
  app.exit(1);
});
