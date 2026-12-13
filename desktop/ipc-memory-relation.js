'use strict';
// 记忆与关系这两组 IPC 只做「校验来源 → 转成后端请求」，不读写任何窗口/任务状态，
// 所以能整体搬出 main.js：registerIpc 只把依赖传进来，调用顺序与判定文案保持原样。
function registerMemoryRelationIpc(ipcMain, deps) {
  const { isTrustedMainFrame, memoryPolicy, relationEventPolicy, stageProfileIO, requestApi } = deps;
  ipcMain.handle('memory:view', (event, personaId) => {
    if (!isTrustedMainFrame(event) || !memoryPolicy.validRole(personaId)) return { ok: false, error: '记忆请求来源或角色无效。' };
    return requestApi(`/app/api/memory?persona_id=${encodeURIComponent(personaId)}`);
  });
  ipcMain.handle('memory:mutate', (event, payload) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try { return requestApi('/app/api/memory', { method: 'POST', body: memoryPolicy.bodyFor(payload) }); }
    catch (error) { return { ok: false, error: error.message }; }
  });
  ipcMain.handle('memory:natural-respond', (event, payload) => {
    if (!isTrustedMainFrame(event) || !payload || !memoryPolicy.validRole(payload.personaId)
        || typeof payload.proposalId !== 'string' || !/^[a-f0-9]{32}$/.test(payload.proposalId)
        || typeof payload.confirmed !== 'boolean'
        || Object.keys(payload).some(key => !['personaId', 'proposalId', 'confirmed'].includes(key))) {
      return { ok: false, error: '记忆确认参数无效。' };
    }
    return requestApi('/app/api/memory/natural/respond', { method: 'POST', body: JSON.stringify({
      persona_id: payload.personaId, proposal_id: payload.proposalId, confirmed: payload.confirmed,
    }) });
  });
  ipcMain.handle('relation:event', (event, payload) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return requestApi('/app/api/relation/event', { method: 'POST', body: relationEventPolicy.bodyFor(payload) });
    } catch (error) { return { ok: false, error: error.message }; }
  });
  ipcMain.handle('relation:events', (event, personaId) => {
    if (!isTrustedMainFrame(event) || typeof personaId !== 'string' || (personaId && !stageProfileIO.validId(personaId))) return { ok: false, error: '角色请求无效。' };
    return requestApi(`/app/api/relation/events?persona_id=${encodeURIComponent(personaId)}`);
  });
}

module.exports = { registerMemoryRelationIpc };
