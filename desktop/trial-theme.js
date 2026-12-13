'use strict';
function register(ipcMain, deps, environment = process.env) {
  if (environment.WHALE_FULL_WORKBENCH_TRIAL !== '1') return;
  ipcMain.handle('app:trial-theme', (event, theme) => {
    if (!deps.isTrustedMainFrame(event) || !['light','deepsea'].includes(theme)) return {ok:false,error:'主题请求无效。'};
    try {
      deps.preferences=deps.writePreferences(deps.preferencesPath,{...deps.preferences,theme},deps.screen.getAllDisplays());
      return deps.getPreferencesPayload();
    } catch { return {ok:false,error:'主题未保存，其他设置未更改。'}; }
  });
}
module.exports={register};
