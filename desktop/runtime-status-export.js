'use strict';
// Candidate metadata only. No credential/config files or inherited enable flag.
const MARKER = 'r18-v1';
const FIELDS = Object.freeze({
  desktop_memory_intent_enabled: 'boolean', provider: 'provider', model: 'model', public_base_url: 'base',
  temperature: [0, 2], sampling_extras: 'boolean', top_p: [0, 1],
  frequency_penalty: [0, .6], presence_penalty: [0, .4],
  max_output_tokens: [1, 1048576, 'integer'], transport_retries: [0, 3, 'integer'],
});
const MODELS = new Set(['deepseek-flash', 'deepseek-pro', 'deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner']);
const BASES = new Set(['https://api.deepseek.com', 'https://api.deepseek.com/v1']);

function enabledFor(app, metadata) {
  return app?.isPackaged === true && metadata?.name === 'whalebuddy-r47-sticker-protocol'
    && metadata.main === 'desktop/daily-release-launch.js' && metadata.whaleReleaseChannel === 'r47-sticker-protocol-v1'
    && metadata.whaleRuntimeStatusExport === MARKER;
}
function installCandidateEnvironment(app, metadata, environment) {
  delete environment.DESKTOP_RUNTIME_STATUS_EXPORT;
  const enabled = enabledFor(app, metadata);
  if (enabled) environment.DESKTOP_RUNTIME_STATUS_EXPORT = MARKER;
  return enabled;
}
function record(value, names) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.keys(descriptors).length !== names.length
      || names.some(name => !descriptors[name] || !Object.hasOwn(descriptors[name], 'value'))) return null;
  return Object.fromEntries(names.map(name => [name, descriptors[name].value]));
}
function validateSnapshot(value) {
  const row = record(value, ['schema', 'scope', 'complete', 'values', 'unavailable']);
  if (!row || row.schema !== 1 || row.scope !== 'loaded_configuration_only' || typeof row.complete !== 'boolean') return null;
  const values = record(row.values, Object.keys(FIELDS));
  if (!values || !Array.isArray(row.unavailable)) return null;
  for (const [name, rule] of Object.entries(FIELDS)) {
    const v = values[name];
    if (v === null) continue;
    if (rule === 'boolean' ? typeof v !== 'boolean'
      : rule === 'provider' ? v !== 'deepseek'
      : rule === 'model' ? !MODELS.has(v)
      : rule === 'base' ? !BASES.has(v)
      : typeof v !== 'number' || !Number.isFinite(v) || v < rule[0] || v > rule[1]
        || rule[2] === 'integer' && !Number.isInteger(v)) return null;
  }
  if (values.provider !== 'deepseek' && (values.model !== null || values.public_base_url !== null)) return null;
  const missing = Object.keys(FIELDS).filter(name => values[name] === null);
  if (missing.length !== row.unavailable.length || missing.some((name, i) => name !== row.unavailable[i])
      || row.complete !== (missing.length === 0)) return null;
  return { schema: 1, scope: 'loaded_configuration_only', complete: row.complete, values, unavailable: missing };
}
function registerIpc(ipcMain, deps, metadata = require('../package.json')) {
  if (!enabledFor(deps.app, metadata)) return false;
  ipcMain.handle('app:runtime-status-export', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event) || payload !== undefined) return { ok: false, error: '状态导出请求来源或参数无效。' };
    try {
      const snapshot = validateSnapshot(await deps.requestApi('/app/api/runtime-status-export', { timeoutMs: 5000 }));
      return snapshot ? { ok: true, snapshot } : { ok: false, error: '未取得有效的脱敏状态，请核对候选版本。' };
    } catch {
      return { ok: false, error: '脱敏状态读取失败；没有重试或更改设置。' };
    }
  });
  return true;
}
module.exports = Object.freeze({ enabledFor, installCandidateEnvironment, validateSnapshot, registerIpc });
