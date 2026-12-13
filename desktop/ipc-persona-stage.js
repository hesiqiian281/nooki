'use strict';
// 角色阶段配置这五个通道：校验来源 → 读写本地 JSON 或转发后端。
// mainWindow 是会被重新赋值的模块级状态，调用点用 getter 传，注册时拷值会指向旧窗口。
function registerPersonaStageIpc(ipcMain, deps) {
  const { isTrustedMainFrame, requestApi, stageProfileIO, dialog, fs } = deps;
  const mainWindow = () => deps.mainWindow;
  ipcMain.handle('persona:stage-get', (event, personaId) => {
    if (!isTrustedMainFrame(event) || !stageProfileIO.validId(personaId)) return { ok: false, error: '角色请求无效。' };
    return requestApi(`/app/api/persona/stage?persona_id=${encodeURIComponent(personaId)}`);
  });
  for (const kind of ['save', 'preview']) {
    ipcMain.handle(`persona:stage-${kind}`, (event, payload) => {
      if (!isTrustedMainFrame(event)) return { ok: false, error: '阶段配置请求来源无效。' };
      try {
        return requestApi('/app/api/persona/stage' + (kind === 'preview' ? '/preview' : ''), {
          method: 'POST', body: stageProfileIO.bodyFor(payload, kind),
        });
      } catch (error) { return { ok: false, error: error.message }; }
    });
  }
  ipcMain.handle('persona:stage-example', event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    return requestApi('/app/api/persona/stage/example');
  });
  ipcMain.handle('persona:stage-import', async event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      const picked = await dialog.showOpenDialog(mainWindow(), {
        title: '导入阶段配置到编辑草稿（不会自动保存）', properties: ['openFile'],
        filters: [{ name: '阶段配置', extensions: ['json'] }],
      });
      if (picked.canceled || !picked.filePaths.length) return { ok: false, canceled: true };
      const bundle = await stageProfileIO.readBundle(picked.filePaths[0]);
      return requestApi('/app/api/persona/stage/import', { method: 'POST', body: JSON.stringify(bundle) });
    } catch { return { ok: false, error: '导入失败：需要有效 UTF-8 JSON 阶段配置，且不超过 64 KB。' }; }
  });
  ipcMain.handle('persona:stage-export', async (event, personaId) => {
    if (!isTrustedMainFrame(event) || !stageProfileIO.validId(personaId)) return { ok: false, error: '角色请求无效。' };
    const result = await requestApi(`/app/api/persona/stage/export?persona_id=${encodeURIComponent(personaId)}`);
    if (!result?.ok) return result;
    try {
      const bytes = stageProfileIO.encodeBundle(result.bundle);
      const chosen = await dialog.showSaveDialog(mainWindow(), { title: '导出已保存的阶段配置',
        defaultPath: '角色阶段配置.json', filters: [{ name: '阶段配置', extensions: ['json'] }] });
      if (chosen.canceled || !chosen.filePath) return { ok: false, canceled: true };
      await fs.promises.writeFile(chosen.filePath, bytes);
      return { ok: true };
    } catch { return { ok: false, error: '导出失败，请检查配置大小或目标文件写入权限。' }; }
  });
}

module.exports = { registerPersonaStageIpc };
