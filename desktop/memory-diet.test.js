'use strict';

const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { DEFAULT_PREFERENCES, normalizePreferences } = require('./preferences');
const { createAppWindows } = require('./app-windows');

test('lowMemoryMode preference defaults false and requires exact boolean true', () => {
  assert.equal(DEFAULT_PREFERENCES.lowMemoryMode, false);
  for (const val of [undefined, false, 1, 'true', '1', null, {}]) {
    assert.equal(normalizePreferences({ lowMemoryMode: val }).lowMemoryMode, false);
  }
  assert.equal(normalizePreferences({ lowMemoryMode: true }).lowMemoryMode, true);
});

test('main.js sets Chromium memory switches and honors boot lowMemoryMode before ready', () => {
  const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.ok(src.includes("appendSwitch?.('js-flags', '--max-old-space-size=192')"));
  assert.ok(src.includes("appendSwitch?.('disable-gpu-shader-disk-cache')"));
  assert.ok(src.includes('disableHardwareAcceleration?.()'));
  assert.ok(src.includes('lowMemoryActive: bootLowMemoryModeActive'));
  assert.ok(src.includes('lowMemoryRequiresRestart:'));
});

test('app-windows clears Chromium cache and invokes tray hibernate after hide', async () => {
  class FakeWindow extends EventEmitter {
    constructor() {
      super();
      this.visible = true;
      this.destroyed = false;
      this.webContents = new EventEmitter();
      this.webContents.send = () => {};
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.isLoadingMainFrame = () => false;
    }
    removeMenu() {}
    loadFile() {}
    show() { this.visible = true; this.emit('show'); }
    hide() { this.visible = false; this.emit('hide'); }
    isVisible() { return this.visible; }
    isDestroyed() { return this.destroyed; }
  }

  let cacheCleared = 0;
  let hibernated = 0;
  let mainWindow = null;
  const origSetTimeout = global.setTimeout;
  const origClearTimeout = global.clearTimeout;
  let scheduledFn = null;
  let scheduledDelay = 0;
  let clearedCount = 0;
  global.setTimeout = (fn, ms) => {
    scheduledFn = fn;
    scheduledDelay = ms;
    return { unref() {} };
  };
  global.clearTimeout = () => {
    clearedCount += 1;
    scheduledFn = null;
  };
  try {
    const { createMainWindow } = createAppWindows({
      BrowserWindow: FakeWindow,
      Menu: {},
      path,
      pathToFileURL: (p) => new URL(`file:///${p.replace(/\\/g, '/')}`),
      BASE_URL: 'http://127.0.0.1:18181',
      dailyDshWindow: true,
      hiddenMainWindow: true,
      configureMainWindow: () => {},
      computerOwnedDraftHost: { invalidate() {} },
      computerV2Entry: { isBusy() { return false; } },
      revokePetPresentation: () => {},
      clearActiveScreenCapture: () => {},
      cancelComputerAssist: async () => {},
      cancelActiveDesktopToolRequest: () => {},
      isNapcatWebuiUrl: () => false,
      shell: { openExternal: async () => {} },
      log: () => {},
      preferences: { closeBehavior: 'tray' },
      quitting: false,
      app: { quit() {} },
      session: {
        defaultSession: {
          clearCache: async () => { cacheCleared += 1; },
        },
      },
      onTrayHibernate: () => { hibernated += 1; },
      get mainWindow() { return mainWindow; },
      set mainWindow(v) { mainWindow = v; },
    });
    createMainWindow();
    mainWindow.hide();
    assert.equal(scheduledDelay, 30000);
    assert.equal(typeof scheduledFn, 'function');

    // Showing cancels pending timer
    mainWindow.show();
    assert.equal(scheduledFn, null);
    assert.ok(clearedCount >= 1);

    // Hiding again and letting timer fire trims cache & backend
    mainWindow.hide();
    scheduledFn();
    assert.equal(cacheCleared, 1);
    assert.equal(hibernated, 1);
  } finally {
    global.setTimeout = origSetTimeout;
    global.clearTimeout = origClearTimeout;
  }
});

test('renderer mini-terrarium uses 1x native buffer, lazy core sprites, zero CSS blurs, and console iframe unload', () => {
  const rendererSrc = fs.readFileSync(path.join(__dirname, '../ui/life-town-renderer.js'), 'utf8');
  const atlasSrc = fs.readFileSync(path.join(__dirname, '../ui/town/renderer-atlas.js'), 'utf8');
  assert.ok(atlasSrc.includes('function ensureCoreSprites()'));
  assert.ok(rendererSrc.includes('const MINI_HD = 1;'));

  const cssSrc = fs.readFileSync(path.join(__dirname, '../ui/life-terrarium.css'), 'utf8');
  assert.equal((cssSrc.match(/backdrop-filter\s*:/g) || []).length, 0, 'life-terrarium.css should have 0 backdrop-filter rules');

  const appSrc = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  assert.ok(appSrc.includes('function unloadConsoleFrame()'));
  assert.ok(appSrc.includes("frame.src = 'about:blank'"));
  assert.ok(appSrc.includes('low-memory-mode'));

  const htmlSrc = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  assert.ok(htmlSrc.includes('id="low-memory-mode"'));
});
