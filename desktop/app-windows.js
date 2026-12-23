'use strict';

// 窗口与托盘创建族（createMainWindow / createPetWindow / createTray）整段从 main.js 原样搬出（批次 4 第十三刀）：
// createMainWindow（main.js 4380-4463）、createPetWindow（4465-4527）、createTray（4555-4566）三段不连续，
// 函数体一字未动，只有自由标识符改成注入的 deps。依赖全部惰性注入 —— 工厂创建时一个都不取值，
// 否则会把主进程的窗口槽（mainWindow / tray / petWindow）在装配那一刻就拍死。
// 33 个自由标识符里 8 个在段内会被赋值（mainWindow / quitting / activePetDragSession / petMenuOpen /
// petMenuOverlay / petMenuSide / petWindow / tray），所以它们 getter + setter 成对，其余 25 个只有 getter。
// buildTrayMenu（main.js 4529-4553）不属于本次搬迁，仍在 main.js：createTray 经 deps.buildTrayMenu 取它；
// 反过来，buildTrayMenu 里那处 createPetWindow 拿到的是 main.js 注入块绑定的同名函数。
// 这三个函数之间没有任何互调，所以这里没有「段内互调走本名」的情形。
// __dirname / process / Date / URL 不注入，按运行时全局直接用：本文件与 main.js 同处 desktop/，
// __dirname 指向同一目录，path.join / path.resolve 的基准因此与搬迁前完全一致。

function createAppWindows(deps) {
function createMainWindow() {
  deps.mainWindow = new deps.BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#767f8c',
      height: 48,
    },
    backgroundColor: '#0d1117',
    title: deps.dailyDshWindow ? '鲸鱼娘 R47 · 表情协议修复' : '栖隅 · Nooki',
    icon: deps.path.join(__dirname, '../ui/assets/whalebuddy-icon.png'),
    webPreferences: {
      preload: deps.path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      ...(deps.dailyDshWindow ? { additionalArguments: ['--whale-daily-dsh'] } : {}),
    },
  });
  deps.mainWindow.removeMenu?.();
  if (!deps.dailyDshWindow) require('./chat-context-menu').installEditingMenu(deps.mainWindow, deps.Menu);
  const mainFile = deps.path.resolve(__dirname, '..', 'ui', 'index.html');
  if (deps.dailyDshWindow) deps.configureMainWindow(deps.mainWindow, mainFile);
  else deps.mainWindow.loadFile(mainFile);
  const mainFileUrl = deps.pathToFileURL(mainFile).href;
  deps.mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainFileUrl) event.preventDefault();
  });
  deps.mainWindow.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return;
    if (deps.dailyDshWindow) { event.preventDefault(); return; }
    let target;
    try { target = new URL(event.url); }
    catch { event.preventDefault(); return; }
    if (target.origin === deps.BASE_URL) return;

    const napcatWebui = deps.isNapcatWebuiUrl(target.href);
    event.preventDefault();
    if (napcatWebui) {
      void deps.shell.openExternal(target.href).catch((error) => deps.log('NapCat WebUI external open failed', error.message));
      deps.log('Opened the configured NapCat WebUI outside the embedded console', `port=${target.port || '80'}`);
    } else if (target.protocol === 'https:') {
      void deps.shell.openExternal(target.href).catch((error) => deps.log('External console link open failed', error.message));
    } else {
      deps.log('Blocked unexpected embedded console navigation', `${target.protocol}//${target.host}${target.pathname}`);
    }
  });
  if (!deps.dailyDshWindow || !deps.hiddenMainWindow) deps.mainWindow.once('ready-to-show', () => deps.mainWindow.show());
  deps.mainWindow.webContents.on('did-start-loading', () => {
    if (deps.mainWindow.webContents.isLoadingMainFrame()) deps.computerOwnedDraftHost.invalidate();
    if (deps.mainWindow.webContents.isLoadingMainFrame() && (deps.activeComputerAssist || deps.computerV2Entry.isBusy())) void deps.cancelComputerAssist('renderer_reloaded');
  });
  deps.mainWindow.webContents.on('render-process-gone', () => {
    deps.computerOwnedDraftHost.invalidate();
    deps.revokePetPresentation();
    if (deps.activeComputerAssist || deps.computerV2Entry.isBusy()) void deps.cancelComputerAssist('renderer_gone');
  });
  deps.mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (deps.dailyDshWindow) return { action: 'deny' };
    if (url.startsWith('https://') || deps.isNapcatWebuiUrl(url)) {
      void deps.shell.openExternal(url).catch((error) => deps.log('External console link open failed', error.message));
    }
    return { action: 'deny' };
  });
  deps.mainWindow.on('close', (event) => {
    if (!deps.quitting) {
      event.preventDefault();
      if (deps.preferences.closeBehavior === 'exit') {
        deps.quitting = true;
        deps.app.quit();
      } else {
        deps.mainWindow.hide();
      }
    }
  });
  let trayTrimTimer = null;
  const clearTrayTrimTimer = () => {
    if (trayTrimTimer) {
      clearTimeout(trayTrimTimer);
      trayTrimTimer = null;
    }
  };
  deps.mainWindow.on('show', () => {
    clearTrayTrimTimer();
  });
  deps.mainWindow.on('hide', () => {
    deps.computerOwnedDraftHost.invalidate();
    deps.revokePetPresentation();
    deps.mainWindow.webContents.send('pet:presentation-revoked');
    deps.clearActiveScreenCapture();
    if (deps.activeComputerAssist || deps.computerV2Entry.isBusy()) void deps.cancelComputerAssist('workbench_hidden');
    deps.cancelActiveDesktopToolRequest('main_window_hidden');
    if (!deps.mainWindow.isDestroyed()) deps.mainWindow.webContents.send('screen:cleared');
    clearTrayTrimTimer();
    trayTrimTimer = setTimeout(() => {
      trayTrimTimer = null;
      if (!deps.mainWindow || deps.mainWindow.isDestroyed() || deps.mainWindow.isVisible()) return;
      try {
        const p = deps.session?.defaultSession?.clearCache?.();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* non-fatal cache trim */ }
      try { deps.onTrayHibernate?.(); } catch { /* non-fatal */ }
    }, 30000);
    trayTrimTimer.unref?.();
  });
  deps.mainWindow.on('closed', () => {
    clearTrayTrimTimer();
    deps.computerOwnedDraftHost.invalidate();
    deps.revokePetPresentation();
    deps.clearActiveScreenCapture();
    deps.mainWindow = null;
  });
  if (deps.dailyDshWindow) deps.mainWindow.loadFile(mainFile);
}

function createPetWindow() {
  deps.restoreDeferredWindows({ refreshLockState: true });
  if (deps.petWindow && !deps.petWindow.isDestroyed()) {
    deps.petWindow.show();
    deps.petWindow.focus();
    return;
  }
  const target = deps.preferredPetDisplay();
  const area = target.workArea;
  const bounds = deps.petWindowBounds(area);
  deps.petWindow = new deps.BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    webPreferences: {
      preload: deps.path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  deps.petWindow.loadURL(deps.PET_URL);
  deps.petWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== deps.PET_URL) event.preventDefault();
  });
  deps.petWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  deps.petWindow.on('hide', () => {
    deps.petWindow?.webContents?.send?.('pet:power-mode', 'paused');
    deps.revokePetPresentation();
    if (deps.mainWindow && !deps.mainWindow.isDestroyed()) deps.mainWindow.webContents.send('pet:presentation-revoked');
  });
  deps.petWindow.on('minimize', () => {
    deps.petWindow?.webContents?.send?.('pet:power-mode', 'paused');
  });
  deps.petWindow.on('show', () => {
    deps.petWindow?.webContents?.send?.('pet:power-mode', 'idle');
  });
  deps.petWindow.webContents.on('render-process-gone', () => deps.revokePetPresentation());
  deps.petWindow.webContents.once('did-finish-load', () => {
    if (deps.petClickThrough && deps.petWindow && !deps.petWindow.isDestroyed()) {
      deps.petWindow.setIgnoreMouseEvents(true, { forward: true });
    }
    deps.petWindow?.webContents.send('pet:click-through-state', deps.petClickThrough);
    deps.petWindow?.webContents.send('pet:activity-state', deps.getPetPresentation());
  });
  let lastDragReaction = 0;
  deps.petWindow.on('move', () => {
    if (!deps.petWindow || deps.petWindow.isDestroyed() || deps.petClickThrough || Date.now() < deps.ignorePetMoveReactionUntil) return;
    const now = Date.now();
    if (now - lastDragReaction < 1800) return;
    lastDragReaction = now;
    deps.petWindow.webContents.send('pet:dragged');
  });
  deps.petWindow.on('closed', () => {
    deps.revokePetPresentation();
    if (deps.mainWindow && !deps.mainWindow.isDestroyed()) deps.mainWindow.webContents.send('pet:presentation-revoked');
    deps.activePetDragSession = null;
    deps.petMenuOpen = false;
    deps.petMenuSide = 'right';
    deps.petMenuOverlay = false;
    deps.petWindow = null;
    deps.cancelActiveDesktopToolRequest('pet_window_closed');
  });
}

async function createTray() {
  try {
    const custom = deps.nativeImage?.createFromPath(deps.path.join(__dirname, '../ui/assets/whalebuddy-icon.png'));
    const icon = custom && !custom.isEmpty() ? custom.resize({ width: 24, height: 24 })
      : await deps.app.getFileIcon(process.execPath, { size: 'small' });
    deps.tray = new deps.Tray(icon);
  } catch {
    deps.log('Could not load tray icon; tray is disabled.');
    return;
  }
  deps.tray.setToolTip('栖隅 · Nooki');
  deps.tray.setContextMenu(deps.buildTrayMenu());
  deps.tray.on('double-click', () => { deps.restoreDeferredWindows({ refreshLockState: true }); deps.mainWindow?.show(); deps.mainWindow?.focus(); });
}

  return {
    createMainWindow,
    createPetWindow,
    createTray,
  };
}

module.exports = { createAppWindows };
