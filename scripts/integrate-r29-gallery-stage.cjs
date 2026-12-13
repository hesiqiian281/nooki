'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const root = path.resolve(__dirname, '..'), stage = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery/stage/app');
const files = new Map();
function entry(name) {
  if (!files.has(name)) { const before = fs.readFileSync(path.join(stage, name), 'utf8'); files.set(name, { before, after: before.replace(/\r\n/g, '\n') }); }
  return files.get(name);
}
function change(name, from, to) {
  const value = entry(name); if (value.after.split(from).length !== 2) throw Error('expected_unique_anchor:' + name + ':' + from.slice(0, 60));
  value.after = value.after.replace(from, to);
}
function copy(name) {
  const target = path.join(stage, name); files.set(name, { before: fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null,
    after: fs.readFileSync(path.join(root, name), 'utf8') });
}
copy('desktop/r29-gallery-ipc.js'); copy('ui/r29-gallery-ui.js'); copy('ui/r29-gallery.css');
change('desktop/preload.js', "  r28Build: () => ipcRenderer.invoke('r28:build'),", `  r28Build: () => ipcRenderer.invoke('r28:build'),
  galleryState: personaId => ipcRenderer.invoke('r29:gallery-state', personaId),
  galleryCatalog: (personaId, offset = 0) => ipcRenderer.invoke('r29:gallery-catalog', { personaId, offset }),
  authorizeGallery: value => ipcRenderer.invoke('r29:gallery-authorize', value),
  revokeGallery: personaId => ipcRenderer.invoke('r29:gallery-revoke', personaId),`);
change('desktop/preload.js', "  importSticker: value => ipcRenderer.invoke('r27:import', value),", "  importSticker: () => Promise.resolve({ ok: false, error: '请在原图库管理中导入或分类；当前入口不再复制图片' }),");
change('desktop/preload.js', "  labelSticker: value => ipcRenderer.invoke('r28:label', value),", "  labelSticker: () => Promise.resolve({ ok: false, error: '标签沿用原图库分类；当前入口不再维护第二套标签' }),");
change('desktop/r28-daily-ipc.js', "result?.revision==='ph1-r28-unified-daily'", "result?.revision==='ph1-r29-existing-gallery'");
change('ui/r27-daily-ui.js', 'function mountSettings(container){', 'function mountSettings(container,settings={}){');
change('ui/r27-daily-ui.js', 'resources.append(resourceStatus,listButton,importButton,catalog,preview);label.append(toggle);',
  'resources.append(resourceStatus,listButton,importButton,catalog,preview);if(settings.hideResources===true){resources.hidden=true;listButton.disabled=importButton.disabled=true;}label.append(toggle);');
change('ui/index.html', '<title>鲸鱼娘 R28 · 统一日常能力</title>', '<title>鲸鱼娘 R29 · 原图库接入</title>');
change('ui/index.html', '  <link rel="stylesheet" href="daily-layout.css">', '  <link rel="stylesheet" href="daily-layout.css">\n  <link rel="stylesheet" href="r29-gallery.css">');
change('ui/index.html', '            <div class="attachment-list" id="attachment-list" hidden></div>', '            <div class="attachment-list" id="attachment-list" hidden></div>\n            <section id="chat-gallery" hidden aria-label="已有表情图库"></section>');
change('ui/index.html', '<input id="image-input" type="file"', '<button class="attach-button" id="open-chat-gallery" type="button" aria-expanded="false" aria-controls="chat-gallery">图库</button><input id="image-input" type="file"');
change('ui/index.html', '<script src="r28-work-progress-ui.js"></script><script src="app.js"></script>', '<script src="r28-work-progress-ui.js"></script><script src="r29-gallery-ui.js"></script><script src="app.js"></script>');
change('ui/app.js', "'R28 · 统一日常能力'", "'R29 · 原图库接入'");
change('ui/app.js', "'鲸鱼娘 R28 · 统一日常能力'", "'鲸鱼娘 R29 · 原图库接入'");
change('ui/app.js', '  window.whaleR28Daily?.setPersona(id);', '  window.whaleR28Daily?.setPersona(id);\n  window.whaleR29Gallery?.setPersona(id);');
change('ui/app.js', '  window.whaleR28Daily?.resetMessages();', '  window.whaleR28Daily?.resetMessages();\n  window.whaleR29Gallery?.reset();');
const queueImage = `async function queueGalleryImage(payload, context) {
  const personaId = state.personaId, historyGeneration = state.historyGeneration;
  const current = () => context?.personaId === personaId && state.personaId === personaId
    && state.historyGeneration === historyGeneration && typeof context?.current === 'function' && context.current();
  if (!current() || state.busy || state.uploading || state.relationBusy || state.attachmentDeletions) return false;
  window.WhaleDesktopStickerView.source(payload, context.assetId);
  const suffix = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }[payload.mime];
  if (!suffix) return false;
  const bytes = Uint8Array.from(atob(payload.base64), value => value.charCodeAt(0));
  const file = new File([bytes], '图库图片' + suffix, { type: payload.mime });
  const added = await addImages([file], { current });
  if (!current()) {
    for (const item of added) { const index = state.attachments.indexOf(item); if (index >= 0) state.attachments.splice(index, 1); }
    renderAttachmentList(); return false;
  }
  return added.some(item => state.attachments.includes(item));
}
function openOriginalGalleryManager() {
  if (!state.baseUrl) { showToast('后台还未就绪，请稍后重试。'); return; }
  if (state.consoleDirty && !window.confirm('阶段草稿尚未保存，确认放弃草稿并打开原图库管理吗？')) return;
  setPage('console');
  const frame = $('console-frame'); frame.src = state.baseUrl + '/console#tab-gallery';
  frame.dataset.consoleOrigin = state.baseUrl + '/console'; state.consoleDirty = false;
}

`;
change('ui/app.js', 'function readFileAsDataUrl(file) {', queueImage + 'function readFileAsDataUrl(file) {');
const app = entry('ui/app.js'), imageStart = app.after.indexOf('async function addImages('), imageEnd = app.after.indexOf('async function addDroppedFiles(', imageStart);
if (imageStart < 0 || imageEnd <= imageStart) throw Error('addImages_function_boundary');
let image = app.after.slice(imageStart, imageEnd);
function imageChange(from, to) { if (image.split(from).length !== 2) throw Error('addImages_anchor:' + from); image = image.replace(from, to); }
imageChange("async function addImages(fileList) {\n  if (state.chatBurst?.state().count) return showToast('请先发送或取消待发文字，再添加图片。');", "async function addImages(fileList, { current = () => true } = {}) {\n  const added = [];\n  if (state.chatBurst?.state().count) { showToast('请先发送或取消待发文字，再添加图片。'); return added; }");
imageChange('  if (state.busy || state.uploading) return;', '  if (state.busy || state.uploading || !current()) return added;');
imageChange('    for (const file of Array.from(fileList || [])) {', '    for (const file of Array.from(fileList || [])) {\n      if (!current()) break;');
imageChange('        state.attachments.push({', '        const dataUrl = await readFileAsDataUrl(file);\n        if (!current()) break;\n        const changedLimit = validateAttachmentCandidate(state.attachments, candidate);\n        if (changedLimit) { skipped++; lastError = changedLimit; continue; }\n        const item = {');
imageChange('          data_url: await readFileAsDataUrl(file),\n        });', '          data_url: dataUrl,\n        };\n        state.attachments.push(item); added.push(item);');
const imageClose = image.lastIndexOf('\n}');
image = image.slice(0, imageClose) + '\n  return added;' + image.slice(imageClose);
app.after = app.after.slice(0, imageStart) + image + app.after.slice(imageEnd);
change('ui/app.js', "window.whaleR27Daily?.mountSettings(document.getElementById('page-settings'));", "window.whaleR27Daily?.mountSettings(document.getElementById('page-settings'), { hideResources: true });");
change('ui/app.js', "window.whaleR28Daily?.mountSettings(document.getElementById('page-settings'));", `// R29 reuses the original console gallery. No second importer/manual-label settings.
window.whaleR29Gallery = window.WhaleR29Gallery?.create(document, window.whaleApp, {
  getPersona: () => state.personaId, isVisible: () => document.visibilityState === 'visible',
  isBusy: () => state.busy || state.uploading || state.relationBusy || state.attachmentDeletions > 0,
  queueImage: queueGalleryImage, openManager: openOriginalGalleryManager,
});
window.whaleR29Gallery?.setPersona(state.personaId);
window.whaleR29Gallery?.mount(document.getElementById('open-chat-gallery'), document.getElementById('chat-gallery'));`);
change('ui/app.js', "window.whaleR28WorkProgress?.clear(); window.whaleR28Daily?.setPersona('');", "window.whaleR28WorkProgress?.clear(); window.whaleR29Gallery?.setPersona(''); window.whaleR28Daily?.setPersona('');");
if (!process.argv.includes('--apply')) { console.log(JSON.stringify({ dryRun: true, stage, files: [...files.keys()] }, null, 2)); process.exit(0); }
const record = path.join(root, '.runtime-cache/r29-gallery-20261112/ui-stage-' + Date.now()), sha = value => crypto.createHash('sha256').update(value).digest('hex');
fs.mkdirSync(record, { recursive: true }); const manifest = [];
for (const [name, value] of files) {
  if (value.before?.includes('\r\n')) value.after = value.after.replace(/\r?\n/g, '\r\n');
  if (value.before !== null) { const backup = path.join(record, 'before', name); fs.mkdirSync(path.dirname(backup), { recursive: true }); fs.writeFileSync(backup, value.before); }
  const target = path.join(stage, name); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, value.after);
  manifest.push({ file: name, before: value.before === null ? null : sha(value.before), after: sha(value.after) });
}
fs.writeFileSync(path.join(record, 'manifest.json'), JSON.stringify({ schema: 1, stage, script: 'scripts/integrate-r29-gallery-stage.cjs', files: manifest }, null, 2));
console.log(JSON.stringify({ applied: true, record, files: manifest.length }));
