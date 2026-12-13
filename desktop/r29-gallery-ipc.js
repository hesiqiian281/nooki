'use strict';
const fs = require('node:fs'), path = require('node:path');
const PID = /^p_[a-f0-9]{8}$/, ASSET = /^u_[a-f0-9]{32}$/, GENERATION = /^[a-f0-9]{32}$/;
const STATUS = new Set(['ready', 'unauthorized', 'unavailable', 'capacity_exceeded']);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const denied = () => ({ ok: false, error: '图库操作未确认；请核对当前角色，没有自动重试' });
function canonicalDirectory(value, io = fs) {
  if (typeof value !== 'string' || value.length > 240 || !/^[a-z]:\\/i.test(value)
      || /[\u0000-\u001f]/.test(value)) throw Error('invalid_directory');
  const absolute = path.win32.resolve(value);
  if (absolute.toLowerCase() === path.win32.parse(absolute).root.toLowerCase()) throw Error('drive_root_denied');
  let part = path.win32.parse(absolute).root;
  for (const segment of absolute.slice(part.length).split('\\').filter(Boolean)) {
    part = path.win32.join(part, segment);
    const stat = io.lstatSync(part);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('directory_alias');
  }
  if (io.realpathSync(absolute).toLowerCase() !== absolute.toLowerCase()) throw Error('directory_alias');
  const stat = io.lstatSync(absolute);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('not_directory');
  return { root: absolute, dev: stat.dev, ino: stat.ino };
}
function metadata(raw, personaId) {
  if (raw?.ok !== true || raw.personaId !== personaId || typeof raw.authorized !== 'boolean'
      || !(typeof raw.generation === 'string' && GENERATION.test(raw.generation) || !raw.authorized && raw.generation === null)
      || ![null, '', 'managed', 'native'].includes(raw.source)
      || raw.authorized && !['managed', 'native'].includes(raw.source)) return null;
  return { ok: true, personaId, authorized: raw.authorized, generation: raw.generation, source: raw.source || null };
}
function catalog(raw, personaId, offset) {
  const safe = metadata(raw, personaId);
  if (!safe || raw.offset !== offset || !STATUS.has(raw.status) || !Array.isArray(raw.items) || raw.items.length > 64
      || raw.limit !== 64 || !(Number.isSafeInteger(raw.total) && raw.total >= 0 && raw.total <= 4096
        || ['unavailable', 'capacity_exceeded'].includes(raw.status) && raw.total === null)
      || typeof raw.more !== 'boolean' || raw.more && (raw.nextOffset !== offset + raw.items.length || !raw.items.length)
      || raw.more && (!Number.isSafeInteger(raw.total) || raw.nextOffset >= raw.total)
      || !raw.more && raw.nextOffset !== null || raw.status !== 'ready' && raw.items.length
      || raw.status === 'ready' && !safe.authorized
      || !safe.authorized && raw.items.length) return null;
  const items = [], seen = new Set();
  for (const item of raw.items) {
    if (typeof item?.asset_id !== 'string' || !ASSET.test(item.asset_id) || seen.has(item.asset_id)
        || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 40
        || /[\u0000-\u001f\u007f]/.test(item.label)) return null;
    seen.add(item.asset_id); items.push({ asset_id: item.asset_id, label: item.label });
  }
  const result = { ...safe, status: raw.status, items, offset, total: raw.total, limit: 64, more: raw.more, nextOffset: raw.nextOffset };
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.length > 128 || raw.tags.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 40 || /[\u0000-\u001f\u007f]/.test(tag))) return null;
    result.tags = raw.tags.slice();
  }
  return result;
}
function registerIpc(ipcMain, deps, { configuredGallery = false } = {}) {
  const view = deps.view || require('./r28-host-view'), io = deps.fs || fs;
  const token = deps.hostToken === undefined ? require('./r24-host-secret').token : deps.hostToken;
  const validToken = typeof token === 'string' && token.length > 0 && token.length <= 256 && !/[\r\n]/.test(token);
  const window = () => typeof deps.mainWindow === 'function' ? deps.mainWindow() : deps.mainWindow;
  let authorizing = false, revoking = false;
  function active(event, personaId, expected) {
    try {
      const win = window(), current = view.current();
      if (!validToken || deps.isTrustedMainFrame(event) !== true || !PID.test(personaId || '')
          || !win || win.isDestroyed() || win.isVisible() !== true || current?.personaId !== personaId
          || !Number.isSafeInteger(current.epoch) || current.epoch < 0
          || (configuredGallery ? typeof current.busy !== 'boolean' : current.busy !== false)
          || expected && (current.epoch !== expected.epoch || current.busy !== expected.busy)) return null;
      return { personaId, epoch: current.epoch, busy: current.busy };
    } catch { return null; }
  }
  const get = (route, privateCall = false) => deps.requestApi('/app/api/gallery/' + route,
    { timeoutMs: 10000, ...(privateCall ? { headers: { 'x-dsh-host-token': token } } : {}) });
  const post = (route, body) => deps.requestApi('/app/api/gallery/' + route,
    { method: 'POST', body: JSON.stringify(body), timeoutMs: 10000, headers: { 'x-dsh-host-token': token } });
  async function sync(event, personaId, expected) {
    const current = active(event, personaId, expected); if (!current) return null;
    const receipt = await deps.requestApi('/app/api/r28/view', { method: 'POST', timeoutMs: 10000,
      headers: { 'x-dsh-host-token': token }, body: JSON.stringify({ personaId, viewEpoch: current.epoch, visible: true, chatting: current.busy }) });
    return receipt?.ok === true && active(event, personaId, current) ? current : null;
  }
  ipcMain.handle('r29:gallery-state', async (event, personaId) => {
    try {
      const current = await sync(event, personaId); if (!current) return denied();
      const result = metadata(await get('state?persona_id=' + encodeURIComponent(personaId)), personaId);
      return active(event, personaId, current) && result ? result : denied();
    } catch { return denied(); }
  });
  ipcMain.handle('r29:gallery-catalog', async (event, value) => {
    if ((!exact(value, ['personaId', 'offset']) && !exact(value, ['personaId', 'offset', 'query', 'tag']))
        || !Number.isSafeInteger(value.offset) || value.offset < 0 || value.offset > 4096
        || value.query !== undefined && (typeof value.query !== 'string' || value.query.length > 120 || /[\u0000-\u001f\u007f]/.test(value.query))
        || value.tag !== undefined && (typeof value.tag !== 'string' || value.tag.length > 40 || /[\u0000-\u001f\u007f]/.test(value.tag))) return denied();
    const personaId = value.personaId, offset = value.offset;
    try {
      const current = await sync(event, personaId); if (!current) return denied();
      const filters = (value.query ? '&query=' + encodeURIComponent(value.query) : '') + (value.tag ? '&tag=' + encodeURIComponent(value.tag) : '');
      const result = catalog(await get('catalog?persona_id=' + encodeURIComponent(personaId) + '&offset=' + offset + filters), personaId, offset);
      return active(event, personaId, current) && result ? result : denied();
    } catch { return denied(); }
  });
  ipcMain.handle('r29:gallery-authorize', async (event, value) => {
    if (authorizing || !exact(value, ['personaId', 'source']) || !['managed', 'native'].includes(value.source)) return denied();
    const personaId = value.personaId, source = value.source, before = active(event, personaId);
    if (!before || before.busy) return denied(); authorizing = true;
    try {
      if (!await sync(event, personaId, before)) return denied();
      let root;
      if (source === 'managed') { const result = await get('managed-root', true); root = result?.ok === true ? result.root : null; }
      else {
        const chosen = await deps.dialog.showOpenDialog(window(), { title: '选择含分类子目录的已有图库根（不导入、不复制）', properties: ['openDirectory'] });
        if (chosen.canceled) return { ok: false, cancelled: true };
        if (!Array.isArray(chosen.filePaths) || chosen.filePaths.length !== 1) return denied();
        root = chosen.filePaths[0];
      }
      if (!active(event, personaId, before)) return denied();
      const directory = canonicalDirectory(root, io);
      const answer = await deps.dialog.showMessageBox(window(), { type: 'question', title: '关联当前角色的已有图库',
        message: '仅关联此现有图库根，不复制或重新导入图片？',
        detail: '目标角色：' + personaId + '\n目录：' + directory.root
          + '\n应选择包含 happy、baka 等分类子目录的图库根，不是单张图片或整个磁盘。仅读取根下一层分类中的受控栅格图片，不递归。每个角色只关联一个目录。'
          + '\n该角色可浏览此根内现有及以后追加的分类图片；原管理器仍按其已有导入目录管理，不会迁移图片。'
          + '\nAI 只接收可用标签及不透明 ID，不额外识图，不发送原文件名或路径；图片只有在你选择并点击发送后，才走现有图片附件视觉通道。'
          + '\n原图库管理仍是唯一导入/分类入口。选中只入待发区，点击发送才走原图片理解通道；本次不授权 QQ 私聊或群聊发送，原QQ通道设置不变。切换角色、隐藏窗口或忙碌后需重新确认。',
        buttons: ['取消', '关联当前角色'], defaultId: 0, cancelId: 0 });
      if (answer.response !== 1) return { ok: false, cancelled: true };
      if (!active(event, personaId, before)) return denied();
      const after = canonicalDirectory(directory.root, io);
      if (after.root !== directory.root || after.dev !== directory.dev || after.ino !== directory.ino) return denied();
      if (!await sync(event, personaId, before)) return denied();
      const raw = await post('authorize', { personaId, root: directory.root, source }), result = metadata(raw, personaId);
      return active(event, personaId, before) && result?.authorized === true && result.source === source ? result : denied();
    } catch { return denied(); }
    finally { authorizing = false; }
  });
  ipcMain.handle('r29:gallery-revoke', async (event, personaId) => {
    if (revoking) return denied(); const before = active(event, personaId); if (!before || before.busy) return denied(); revoking = true;
    try {
      if (!await sync(event, personaId, before)) return denied();
      const result = metadata(await post('revoke', { personaId }), personaId);
      return active(event, personaId, before) && result && (result.authorized === false || configuredGallery && result.source === 'managed') ? result : denied();
    } catch { return denied(); }
    finally { revoking = false; }
  });
}
module.exports = { registerIpc, canonicalDirectory, metadata, catalog };
