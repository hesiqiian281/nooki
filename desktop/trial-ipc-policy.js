'use strict';
// Install BEFORE requiring main. Fail closed for new channels. Existing handlers
// retain their frame and payload validation. Profile isolation is a prerequisite.
const SAFE = new Set(['trial:model-state','trial:configure-model','trial:cancel-work','app:trial-theme','app:state','app:model-status','app:preferences','app:open-chat','app:quit',
  'chat:history','chat:personas','chat:relation-tracking','chat:request-status','chat:send',
  'chat:media','chat:attachment-meta','memory:view','relation:events','persona:stage-get','persona:stage-example']);
function install(ipcMain, environment = process.env) {
  if (environment.WHALE_FULL_WORKBENCH_TRIAL !== '1') return false;
  const original = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => original(channel, SAFE.has(channel) ? listener : async () => ({
    ok: false, error: '独立试用版尚未开放这项操作。仅支持聊天与批准后的本机只读检查；正式版保持不变。', trial_blocked: true,
  }));
  return true;
}
module.exports = { install, SAFE };
