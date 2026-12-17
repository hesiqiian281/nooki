'use strict';

const { createDshAgentManager } = require('./manager');

function registerDshAgentIpc(ipcMain, deps) {
  const {
    app,
    dialog,
    shell,
    safeStorage,
    isTrustedMainFrame,
    getMainWindow,
    onWorkLifecycle = null,
    defaultCwd = '',
    log = () => {},
  } = deps;

  function emitToMain(eventName, payload) {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      if (eventName === 'state' && payload?.pendingApproval) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.flashFrame?.(true);
      }
      win.webContents.send(`agent:${eventName}`, payload);
    }
    if (typeof onWorkLifecycle === 'function') {
      try {
        onWorkLifecycle(eventName, payload);
      } catch { /* ignore lifecycle hook failures */ }
    }
  }

  // Tool permission confirmation is rendered directly inside the Agent drawer approval card
  // (resolved via trusted IPC `agent:approve`) instead of popping a blocking OS modal dialog.
  const manager = createDshAgentManager({
    userDataDir: app.getPath('userData'),
    defaultCwd,
    safeStorage,
    showApprovalDialog: null,
    emitEvent: emitToMain,
    log,
  });

  function guard(event) {
    if (!isTrustedMainFrame(event)) {
      return { ok: false, error: '未受信任的页面请求。' };
    }
    return null;
  }

  ipcMain.handle('agent:state', (event) => {
    const denied = guard(event);
    if (denied) return denied;
    return { ok: true, state: manager.snapshot() };
  });

  ipcMain.handle('agent:update-config', async (event, patch) => {
    const denied = guard(event);
    if (denied) return denied;
    try {
      return await manager.updateConfig(patch && typeof patch === 'object' ? patch : {});
    } catch (err) {
      log('Agent update-config failed', err?.message || String(err));
      return { ok: false, error: String(err?.message || '保存 Agent 设置失败') };
    }
  });

  ipcMain.handle('agent:choose-cwd', async (event) => {
    const denied = guard(event);
    if (denied) return denied;
    const win = getMainWindow();
    const currentCwd = manager.store.loadConfig().cwd;
    const picked = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
      title: '选择 Agent 默认工作目录',
      defaultPath: currentCwd || undefined,
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths?.length) {
      return { ok: false, canceled: true };
    }
    return manager.updateConfig({ cwd: picked.filePaths[0] });
  });

  ipcMain.handle('agent:open-profile-dir', async (event) => {
    const denied = guard(event);
    if (denied) return denied;
    manager.store.syncRuntimeProfile();
    await shell.openPath(manager.store.profileDir);
    return { ok: true, path: manager.store.profileDir };
  });

  ipcMain.handle('agent:run', async (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const data = payload && typeof payload === 'object' ? payload : {};
    return manager.runTask({
      prompt: data.prompt,
      cwd: data.cwd || '',
      source: data.source || 'drawer',
      personaId: data.personaId || '',
      chatContext: data.chatContext || '',
      sessionId: data.sessionId || '',
      action: data.action || '',
      title: data.title || '',
      images: Array.isArray(data.images) ? data.images : [],
    });
  });

  ipcMain.handle('agent:create-session', async (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const data = payload && typeof payload === 'object' ? payload : {};
    let cwd = String(data.cwd || '').trim();
    if (data.pickCwd === true) {
      const win = getMainWindow();
      const picked = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
        title: '为新项目会话选择工作目录',
        defaultPath: manager.store.loadConfig().cwd || undefined,
        properties: ['openDirectory'],
      });
      if (picked.canceled || !picked.filePaths?.length) {
        return { ok: false, canceled: true };
      }
      cwd = picked.filePaths[0];
    }
    return manager.createSession({ title: data.title || '', cwd });
  });

  ipcMain.handle('agent:switch-session', async (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const id = typeof payload === 'string' ? payload : payload?.sessionId;
    return manager.switchSession(String(id || ''));
  });

  ipcMain.handle('agent:rename-session', (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const data = payload && typeof payload === 'object' ? payload : {};
    return manager.renameSession(String(data.sessionId || ''), String(data.title || ''));
  });

  ipcMain.handle('agent:delete-session', async (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const id = typeof payload === 'string' ? payload : payload?.sessionId;
    return manager.deleteSession(String(id || ''));
  });

  ipcMain.handle('agent:install-plugin', async (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const spec = typeof payload === 'string' ? payload : payload?.spec;
    return manager.installPlugin(String(spec || ''));
  });

  ipcMain.handle('agent:remove-plugin', async (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const name = typeof payload === 'string' ? payload : payload?.name;
    return manager.removePlugin(String(name || ''));
  });

  ipcMain.handle('agent:stop', async (event) => {
    const denied = guard(event);
    if (denied) return denied;
    return manager.stopCurrent();
  });

  ipcMain.handle('agent:interject', async (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const data = payload && typeof payload === 'object' ? payload : { text: payload };
    return manager.interject(data.text, {
      source: data.source || '',
      personaId: data.personaId || '',
      chatContext: data.chatContext || '',
      images: Array.isArray(data.images) ? data.images : [],
    });
  });

  ipcMain.handle('agent:resume-with-snapshot', async (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const taskId = typeof payload === 'string' ? payload : payload?.taskId;
    return manager.resumeTaskWithSnapshot(String(taskId || ''));
  });

  ipcMain.handle('agent:reset-session', async (event) => {
    const denied = guard(event);
    if (denied) return denied;
    return manager.resetSession();
  });

  ipcMain.handle('agent:approve', (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const data = payload && typeof payload === 'object' ? payload : {};
    return manager.resolveApproval(data.approvalId, data.allow === true, {
      allowKindForTask: data.allowKindForTask === true,
    });
  });

  ipcMain.handle('agent:list-models', async (event, payload) => {
    const denied = guard(event);
    if (denied) return denied;
    const data = payload && typeof payload === 'object' ? payload : {};
    const cfg = manager.store.loadConfig();
    let baseUrl = String(data.baseUrl || cfg.baseUrl || '').trim().replace(/\/+$/, '');
    if (baseUrl.endsWith('/chat/completions')) {
      baseUrl = baseUrl.slice(0, -'/chat/completions'.length).replace(/\/+$/, '');
    }
    const apiKey = String(data.apiKey || '').trim() || manager.store.loadApiKey();
    if (!baseUrl) return { ok: false, error: '请先填写 Base URL。' };
    if (!apiKey) return { ok: false, error: '请先填写 API Key。' };
    try {
      const response = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 401 || response.status === 403) {
        return { ok: false, error: `API Key 无效或未授权（HTTP ${response.status}）` };
      }
      if (!response.ok) {
        return { ok: false, error: `拉取模型失败（HTTP ${response.status}），可直接手填模型名。` };
      }
      const body = await response.json();
      let models = [];
      if (Array.isArray(body?.data)) {
        models = body.data.map((m) => m?.id).filter((id) => typeof id === 'string' && id.trim());
      } else if (Array.isArray(body?.models)) {
        models = body.models.map((m) => m?.name || m?.id).filter((id) => typeof id === 'string' && id.trim());
      }
      return { ok: true, models: [...new Set(models)].slice(0, 200) };
    } catch (err) {
      log('Agent list-models failed', err?.message || String(err));
      return { ok: false, error: '无法连接到模型列表接口，请检查 Base URL 或网络。' };
    }
  });

  return manager;
}

module.exports = Object.freeze({ registerDshAgentIpc });
