'use strict';
const BUILD_REVISION = require('../package.json').whaleExperienceRevision;
const PID = /^p_[a-f0-9]{8}$/;
const ASSET = /^u_[a-f0-9]{32}$/;
const STATUSES = new Set(['queued', 'suppressed', 'provider_unavailable', 'inflight', 'pending',
  'cooldown_or_changed', 'budget_or_calls', 'blocked', 'discarded', 'unknown', 'not_authorized', 'declined', 'presented']);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const denied = () => ({ ok: false, error: '当前角色或本地回执未确认；未自动重试' });
const validLabel = label => typeof label === 'string' && label.length <= 40 && !/[\u0000-\u001f\u007f]/.test(label);

function registerIpc(ipcMain, deps) {
  const view = deps.view || require('./r28-host-view');
  const token = deps.hostToken === undefined ? require('./r24-host-secret').token : deps.hostToken;
  const validToken = typeof token === 'string' && token.length > 0 && token.length <= 256
    && !/[\r\n]/.test(token);
  let ticking = false, labeling = false;
  const window = () => typeof deps.mainWindow === 'function' ? deps.mainWindow() : deps.mainWindow;
  function active(event, personaId, expected) {
    try {
      const win = window(), current = view.current();
      if (!validToken || deps.isTrustedMainFrame(event) !== true || typeof personaId !== 'string'
          || !PID.test(personaId) || !win || win.isDestroyed() || win.isVisible() !== true
          || current?.personaId !== personaId || !Number.isSafeInteger(current.epoch) || current.epoch < 0
          || typeof current.busy !== 'boolean') return null;
      if (expected && (current.epoch !== expected.epoch || current.busy !== expected.busy)) return null;
      return { personaId, epoch: current.epoch, busy: current.busy };
    } catch { return null; }
  }
  const privateRequest = (route, options = {}) => deps.requestApi('/app/api/r28/' + route, {
    timeoutMs: 10000, ...options, headers: { 'x-dsh-host-token': token },
  });
  const post = (route, body, timeoutMs = 10000) => privateRequest(route, {
    method: 'POST', body: JSON.stringify(body), timeoutMs,
  });
  const viewBody = current => ({ personaId: current.personaId, viewEpoch: current.epoch,
    visible: true, chatting: current.busy,
    focused: window()?.isFocused?.() === true && window()?.isMinimized?.() !== true && deps.systemScreenLocked === false });
  ipcMain.handle('r28:build', async (event, value) => {
    try {
      const win=window();
      if(value!==undefined || deps.isTrustedMainFrame(event)!==true || !win || win.isDestroyed() || win.isVisible()!==true)return denied();
      const result=await privateRequest('build');
      return typeof BUILD_REVISION==='string' && BUILD_REVISION.length>0 && result?.revision===BUILD_REVISION && result.schedulerOwner==='r28-desktop' && result.qqSenderEnabled===false
        ? {ok:true,revision:result.revision,schedulerOwner:result.schedulerOwner,newReminderQqSenderEnabled:false}:denied();
    } catch { return denied(); }
  });
  async function updateView(event, personaId, expected) {
    const current = active(event, personaId, expected);
    if (!current) return null;
    const receipt = await post('view', viewBody(current));
    return receipt?.ok === true && active(event, personaId, current) ? current : null;
  }

  ipcMain.handle('r28:view', async (event, personaId) => {
    try {
      const current = await updateView(event, personaId);
      return current ? { ok: true, ...viewBody(current) } : denied();
    } catch { return denied(); }
  });
  ipcMain.handle('r28:tick', async (event, personaId) => {
    if (ticking || !active(event, personaId)) return denied();
    ticking = true;
    try {
      const current = await updateView(event, personaId);
      if (!current) return denied();
      if (current.busy) return { ok: true, status: 'suppressed' };
      if (!active(event, personaId, current)) return denied();
      const result = await post('proactive/tick', { personaId }, 130000);
      return active(event, personaId, current) && result?.ok === true && STATUSES.has(result.status)
        ? { ok: true, status: result.status } : denied();
    } catch { return denied(); }
    finally { ticking = false; }
  });
  ipcMain.handle('r28:label', async (event, value) => {
    if (labeling || !exact(value, ['personaId', 'assetId', 'label'])
        || typeof value.assetId !== 'string' || !ASSET.test(value.assetId) || !validLabel(value.label)) return denied();
    const current = active(event, value.personaId);
    if (!current) return denied();
    // IPC data is normally cloned. Snapshot again so native approval never
    // reads a mutable caller object in source-level tests or future adapters.
    const payload = Object.freeze({ personaId: current.personaId, assetId: value.assetId, label: value.label.trim() });
    labeling = true;
    try {
      const answer = await deps.dialog.showMessageBox(window(), {
        type: 'question', title: '确认本角色表情标签',
        message: '保存这张本角色图片的简短标签？',
        detail: '目标角色：' + payload.personaId + '\n资源 ID：' + payload.assetId
          + '\n标签：' + (payload.label || '（清空，不参与模型选图）')
          + '\n标签和不透明 ID 会随该角色当前聊天发送给模型用于选图；图片不额外识图或外发。'
          + '\n标签只是描述，不产生工具或发送权限。确认期间切换角色后需重新确认。',
        buttons: ['取消', '保存标签'], defaultId: 0, cancelId: 0,
      });
      if (answer.response !== 1) return { ok: false, cancelled: true };
      if (!active(event, payload.personaId, current)) return denied();
      const result = await post('sticker/label', payload);
      return active(event, payload.personaId, current) && result?.ok === true
        && result.asset_id === payload.assetId && result.label === payload.label
        ? { ok: true, asset_id: result.asset_id, label: result.label } : denied();
    } catch { return denied(); }
    finally { labeling = false; }
  });
  ipcMain.handle('r37:sticker-presented', async (event,value) => {
    if(!exact(value,['personaId','assetId','messageId']) || !ASSET.test(value.assetId||'') || !/^[a-f0-9]{32}$/.test(value.messageId||'') || !active(event,value.personaId))return denied();
    try{return await deps.requestApi('/app/api/gallery/seen',{method:'POST',headers:{'x-dsh-host-token':token},body:JSON.stringify(value),timeoutMs:5000});}catch{return denied();}
  });
  ipcMain.handle('r28:target', async (event, personaId) => {
    const current = active(event, personaId);
    if (!current) return denied();
    try {
      const result = await privateRequest('delivery-target?persona_id=' + encodeURIComponent(personaId));
      if (!active(event, personaId, current) || result?.ok !== true || result.personaId !== personaId
          || result.defaultTarget !== 'desktop' || result.qqAvailable !== false
          || result.permissionStatus !== 'not_authorized' || result.schedulerOwner !== 'r28-desktop') return denied();
      return { ok: true, personaId, defaultTarget: 'desktop', qqAvailable: false,
        permissionStatus: 'not_authorized', schedulerOwner: 'r28-desktop' };
    } catch { return denied(); }
  });
}
module.exports = { registerIpc };
