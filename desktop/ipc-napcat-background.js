'use strict';
// NapCat 与后台任务两组 IPC：只做「校验来源 → 校验参数 → 转发后端请求」，不碰窗口/任务状态。
// backendQqEnabled 与 preferences 在 main.js 里会被重新赋值，所以用 getter 取值 ——
// 注册时把值拷进来会让改完设置后仍读旧目录。
function registerNapcatBackgroundIpc(ipcMain, deps) {
  const { isTrustedMainFrame, requestApi, inspectNapcatDirectory, shell } = deps;
  ipcMain.handle('napcat:runtime-logs', (event, action) => {
    if (!isTrustedMainFrame(event) || !['start','poll','stop','clear'].includes(action)) return { ok: false, error: '日志请求无效。' };
    return requestApi('/app/api/napcat/runtime-logs', { method: 'POST', body: JSON.stringify({ action }) });
  });
  ipcMain.handle('napcat:connection', event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '诊断请求来源无效。' };
    return requestApi('/app/api/napcat/connection');
  });
  ipcMain.handle('napcat:repair', async (event, id) => {
    if (!isTrustedMainFrame(event) || !/^[a-f0-9]{32}$/.test(id || '')) return { ok: false, error: '连接核对标识无效。' };
    const win = deps.mainWindow;
    if (!win || win.isDestroyed() || win.isVisible?.() === false || deps.backendQqEnabled !== true) return { ok: false, error: '请先在工作台启用 QQ 通道。' };
    const preview = await requestApi('/app/api/napcat/repair-preview?repair_id=' + id);
    if (!preview?.ok) return { ok: false, error: preview?.error || '连接核对已失效，请重新检测。' };
    const reply = await deps.dialog.showMessageBox(win, { type: 'question', title: '连接到当前工作台',
      message: '将刚核对的单一 OneBot 目标连接到当前工作台？',
      detail: `仅将你选择的第 ${preview.index + 1} 条本机客户端（端口 ${preview.from_port}）切换到 ${preview.expected_url}，启用它，并${preview.align_auth ? '在本机同步当前工作台认证（不显示令牌）' : '保留认证'}。其他客户端不变；旧项目机器人可能断开。QQ 登录不变、不重启、不自动重试。`,
      buttons: ['取消', '确认切换连接'], defaultId: 0, cancelId: 0, noLink: true });
    if (reply.response !== 1 || win.isDestroyed() || deps.mainWindow !== win || win.isVisible?.() === false
        || deps.backendQqEnabled !== true) return { ok: false, cancelled: true };
    return requestApi('/app/api/napcat/repair', { method: 'POST', body: JSON.stringify({ repair_id: id }) });
  });
  ipcMain.handle('napcat:managed-status', event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    return deps.napcatStartHost.status();
  });
  ipcMain.handle('napcat:managed-start', (event, payload) => {
    if (!isTrustedMainFrame(event) || payload !== undefined) return { ok: false, error: '启动请求无效。' };
    return deps.napcatStartHost.start();
  });
  ipcMain.handle('napcat:status', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: 'NapCat 状态请求来源无效。' };
    return requestApi('/app/api/napcat/status');
  });
  ipcMain.handle('napcat:qrcode', (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: 'NapCat 二维码请求来源无效。' };
    return requestApi('/app/api/napcat/qrcode');
  });
  ipcMain.handle('napcat:open-webui', async (event) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: 'NapCat 面板请求来源无效。' };
    try {
      if (deps.backendQqEnabled !== true) return { ok: false, error: 'QQ 通道未启用；请在设置中启用并重启本机服务。' };
      if (!deps.preferences.napcatDir) return { ok: false, error: '请先关联 NapCat 安装目录。' };
      const { port } = inspectNapcatDirectory(deps.preferences.napcatDir);
      await shell.openExternal(`http://127.0.0.1:${port}/webui/`);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message || 'NapCat WebUI 无法打开。' };
    }
  });

  ipcMain.handle('background:status', (event, force) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '后台任务请求来源无效。' };
    const pid=require('./r28-host-view').current().personaId;
    return requestApi('/app/api/background/status' + (force ? '?refresh=1' : '?refresh=0')+(/^p_[a-f0-9]{8}$/.test(pid||'')?'&persona_id='+pid:''));
  });
  ipcMain.handle('background:submit', (event, payload) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '后台任务请求来源无效。' };
    const prompt = String(payload?.prompt || '').trim();
    if (!prompt || prompt.length > 8000) return { ok: false, error: '后台任务正文不能为空且最多 8000 个字符。' };
    if (payload?.confirmed !== true || payload?.scopeAcknowledged !== true) {
      return { ok: false, error: '请先确认任务正文和 DSH 可访问目录。' };
    }
    return requestApi('/app/api/background/submit', {
      method: 'POST',
      body: JSON.stringify({ prompt, confirmed: true, scope_acknowledged: true, owner_persona_id:require('./r28-host-view').current().personaId }),
    });
  });
  ipcMain.handle('background:cancel', (event, taskIdValue) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '后台任务请求来源无效。' };
    const taskId = String(taskIdValue || '');
    if (!/^[a-f0-9]{32}$/.test(taskId)) return { ok: false, error: '后台任务标识无效。' };
    return requestApi('/app/api/background/cancel', {
      method: 'POST',
      body: JSON.stringify({ task_id: taskId }),
    });
  });
}

module.exports = { registerNapcatBackgroundIpc };
