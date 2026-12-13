'use strict';

// Standalone layout probe: opens only the local UI file, never starts the bot.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const profile = process.env.WHALE_LAYOUT_SMOKE_PROFILE
  ? path.resolve(process.env.WHALE_LAYOUT_SMOKE_PROFILE)
  : path.resolve(__dirname, '..', '.runtime-cache', 'layout-smoke-profile');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-gpu');

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 1100,
    height: 700,
    show: false,
    webPreferences: { sandbox: false, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await window.loadURL(pathToFileURL(path.resolve(__dirname, '..', 'ui', 'index.html')).href);
    const result = await window.webContents.executeJavaScript(`(() => {
      document.querySelectorAll('.page').forEach(page => page.classList.remove('active'));
      const settings = document.getElementById('page-settings');
      settings.classList.add('active');
      const before = settings.scrollTop;
      const clientHeight = settings.clientHeight;
      const scrollHeight = settings.scrollHeight;
      settings.scrollTop = 500;
      return { before, after: settings.scrollTop, clientHeight, scrollHeight,
        visible: getComputedStyle(settings).display,
        mainHeight: document.querySelector('.main').clientHeight };
    })()`);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.after > 0 && result.scrollHeight > result.clientHeight ? 0 : 1;
  } catch (error) {
    process.stderr.write(`${error.stack || error}\n`);
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.quit();
  }
});
