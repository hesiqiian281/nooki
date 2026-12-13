'use strict';
// 桌宠这七个 IPC：状态全部集中在 main.js 的模块级 let 上，所以依赖走「getter + setter」——
// 读用 deps.x、写用 deps.x = …（访问器属性），不在注册时拷任何值，否则计时器与上下文会指向旧副本。
function registerPetIpc(ipcMain, deps) {
  const { isTrustedMainFrame, isTrustedPetFrame, setPetClickThrough, createPetWindow, setPetMenuOpen,
    revokePetPresentation, petExpressionGate, setPetActivity } = deps;
  ipcMain.handle('pet:open', (event) => {
    if (!isTrustedMainFrame(event)) return false;
    setPetClickThrough(false);
    createPetWindow();
    return true;
  });
  ipcMain.handle('pet:set-menu-open', (event, open) => {
    if (!isTrustedPetFrame(event) || typeof open !== 'boolean') return null;
    return setPetMenuOpen(open);
  });
  ipcMain.handle('pet:set-expression-context', (event, context) => {
    if (!isTrustedMainFrame(event) || !petExpressionGate.context(context)) return false;
    deps.petExpressionContextId = context.contextId;
    revokePetPresentation(false);
    return true;
  });
  ipcMain.handle('pet:set-expression-state', (event, source, state) => {
    if (!isTrustedMainFrame(event)) return false;
    const accepted = petExpressionGate.accept(source, state);
    if (!accepted) return false;
    setPetActivity(accepted.activity, accepted.emotion);
    clearTimeout(deps.petExpressionExpiryTimer);
    deps.petExpressionExpiryTimer = setTimeout(() => {
      if (deps.petSpeechActive) setPetActivity('speaking', deps.petEmotion, true);
      else setPetActivity('idle', 'neutral');
    }, accepted.expires_at - Date.now());
    return true;
  });
  ipcMain.handle('pet:set-activity', (event, activity, emotion, holdUntilStopped, source) => {
    if (!isTrustedMainFrame(event)) return false;
    if (deps.petExpressionContextId) {
      if (activity === 'thinking') {
        if (!petExpressionGate.begin(source)) return false;
        clearTimeout(deps.petExpressionExpiryTimer);
        clearTimeout(deps.petExpressionRequestTimer);
        deps.petExpressionRequestTimer = setTimeout(() => {
          revokePetPresentation();
          if (deps.mainWindow && !deps.mainWindow.isDestroyed()) deps.mainWindow.webContents.send('pet:presentation-revoked');
        }, 300000);
      } else if (!petExpressionGate.matches(source)) return false;
    }
    setPetActivity(activity, emotion || undefined, holdUntilStopped === true);
    return true;
  });
  ipcMain.handle('pet:set-mouth-level', (event, value) => {
    if (!isTrustedMainFrame(event)) return false;
    const level = Number(value);
    if (!Number.isFinite(level) || level < 0 || level > 1) return false;
    const now = Date.now();
    if (now - deps.lastPetMouthUpdate < 25) return true;
    deps.lastPetMouthUpdate = now;
    if (deps.petWindow && !deps.petWindow.isDestroyed()) deps.petWindow.webContents.send('pet:mouth-level', level);
    return true;
  });
  ipcMain.handle('pet:set-click-through', (event, enabled) => {
    if (!isTrustedPetFrame(event) && !isTrustedMainFrame(event)) return false;
    if (!deps.petWindow || deps.petWindow.isDestroyed()) return false;
    setPetClickThrough(Boolean(enabled));
    return true;
  });
  ipcMain.handle('pet:set-companion-life', (event, payload) => {
    if (!isTrustedMainFrame(event)) return false;
    if (!deps.petWindow || deps.petWindow.isDestroyed()) return false;
    const safe = payload && typeof payload === 'object' ? {
      slot: String(payload.slot || '').slice(0, 20),
      slotLabel: String(payload.slotLabel || payload.slot_label || '').slice(0, 20),
      moodLabel: String(payload.moodLabel || payload.mood_label || '').slice(0, 32),
      now: String(payload.now || '').slice(0, 140),
      emotion: String(payload.emotion || 'neutral').slice(0, 20),
      resting: Boolean(payload.resting),
    } : null;
    if (!safe) return false;
    deps.petWindow.webContents.send('pet:companion-life', safe);
    return true;
  });
}


// 桌宠拖拽三部曲：ipcMain.on（不是 handle），会话状态 activePetDragSession 会被赋值，故 getter + setter。
function registerPetDragIpc(ipcMain, deps) {
  const { isTrustedPetFrame, createPetDragSession, updatePetDragSession, screen } = deps;
  ipcMain.on('pet:drag-begin', (event) => {
    if (!isTrustedPetFrame(event) || deps.petClickThrough || !deps.petWindow || deps.petWindow.isDestroyed()) return;
    deps.activePetDragSession = createPetDragSession(
      event.sender.id,
      screen.getCursorScreenPoint(),
      deps.petWindow.getBounds(),
    );
  });
  ipcMain.on('pet:drag-move', (event) => {
    if (!isTrustedPetFrame(event) || deps.petClickThrough || !deps.petWindow || deps.petWindow.isDestroyed()
        || deps.activePetDragSession?.senderId !== event.sender.id) return;
    const update = updatePetDragSession(
      deps.activePetDragSession,
      event.sender.id,
      screen.getCursorScreenPoint(),
      screen.getAllDisplays().map((display) => display.workArea),
    );
    if (update?.moved) deps.petWindow.setPosition(update.bounds.x, update.bounds.y, false);
  });
  ipcMain.on('pet:drag-end', (event) => {
    if (isTrustedPetFrame(event) && deps.activePetDragSession?.senderId === event.sender.id) {
      deps.activePetDragSession = null;
    }
  });
}

module.exports = { registerPetIpc, registerPetDragIpc };
