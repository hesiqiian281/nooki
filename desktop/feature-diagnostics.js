'use strict';
// Read-only, fixed endpoint. No arbitrary URL/path, no config/credential reader.
const STATES = new Set(['available', 'disabled', 'offline', 'failed', 'unverified', 'separate', 'not_integrated']);
function project(value) {
  if (value?.schema !== 1 || value.scope !== 'channel_inventory_only'
      || !STATES.has(value.backend) || !Array.isArray(value.features) || value.features.length > 200) return null;
  const tri = v => typeof v === 'boolean' ? v : null;
  const features = [];
  for (const f of value.features) {
    if (!f || !/^[a-zA-Z0-9_-]{1,64}$/.test(f.id) || !STATES.has(f.qq) || !STATES.has(f.desktop)) return null;
    features.push({ id: f.id, title: String(f.title || f.id).slice(0, 80), switch: tri(f.switch),
      qq: f.qq, desktop: f.desktop, note: String(f.note || '').slice(0, 180) });
  }
  return { schema: 1, backend: value.backend, qq_enabled: tri(value.qq_enabled), qq_connected: tri(value.qq_connected),
    features, limitations: Array.isArray(value.limitations) ? value.limitations.slice(0, 5).map(v => String(v).slice(0, 200)) : [] };
}
function registerIpc(ipcMain, deps) {
  ipcMain.handle('app:feature-diagnostics', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event) || payload !== undefined) return { ok: false, error: '诊断请求无效' };
    try {
      const snapshot = project(await deps.requestApi('/app/api/feature-diagnostics', { timeoutMs: 5000 }));
      if (!snapshot) return { ok: false, error: '当前后端不支持此诊断或响应无效' };
      return { ok: true, snapshot, version: String(deps.app.getVersion()).slice(0, 40),
        appName: String(deps.app.getName()).slice(0, 80), packaged: deps.app.isPackaged === true };
    } catch { return { ok: false, error: '本机服务未连通或读取失败；未重试、未执行任务' }; }
  });
}
module.exports = { project, registerIpc };
