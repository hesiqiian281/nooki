'use strict';
// Narrow edits over the sealed R29 copy; no user profile or new scheduler/store.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), candidate = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration');
const app = path.join(candidate, 'stage/app'), engine = path.join(candidate, 'bundle/win-unpacked/resources/engine');
const changes = new Map();
function file(base, name) {
  const target = path.join(base, name);
  if (!changes.has(target)) { const before = fs.readFileSync(target, 'utf8'); changes.set(target, { before, after: before.replace(/\r\n/g, '\n') }); }
  return changes.get(target);
}
function change(base, name, before, after) {
  const value = file(base, name); assert.equal(value.after.split(before).length, 2, name + ': ' + before.slice(0, 70));
  value.after = value.after.replace(before, after);
}
function copy(base, name, source = name) {
  const target = path.join(base, name), before = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
  changes.set(target, { before, after: fs.readFileSync(path.join(root, source), 'utf8') });
}
for (const name of ['ui/chat-burst.js', 'ui/r29-gallery-ui.js']) copy(app, name);
for (const name of ['core/r29_legacy_gallery.py', 'core/r29_gallery_host.py']) copy(engine, name, 'engine/' + name);
change(app, 'desktop/r28-daily-ipc.js', "result?.revision==='ph1-r29-existing-gallery'", "result?.revision==='ph1-r30-daily-integration'");
change(app, 'desktop/ipc-chat.js', '|| payload?.quoteId || attachments.length || attachmentIds.length)', '|| payload?.quoteId)');
change(app, 'desktop/ipc-chat.js', '仅支持合计4000字符、2–8条无引用无附件文本。', '仅支持合计4000字符、2–8段原文及本批附件，引用须单独发送。');
const name = 'ui/app.js';
change(app, name, "  if (state.chatBurst?.state().count) { showToast('请先发送或取消待发文字，再添加图片。'); return added; }\n", '');
change(app, name, '  if (state.busy || state.uploading || !current()) return added;', '  if (state.uploading || !current()) return added;');
change(app, name, 'if (!current() || state.busy || state.uploading || state.relationBusy || state.attachmentDeletions)', 'if (!current() || state.uploading || state.relationBusy || state.attachmentDeletions)');
change(app, name, "if (state.dropAdding || state.busy || state.uploading || state.relationBusy || state.chatBurst?.state().count) return showToast('请先完成当前操作或处理待发文字。');", "if (state.dropAdding || state.uploading || state.relationBusy) return showToast('请先完成当前附件操作。');");
change(app, name, "  if (state.chatBurst?.state().count) return showToast('请先发送或取消待发文字，再添加附件。');\n", '');
const busy = file(app, name);
busy.after = busy.after.replaceAll("$('attach-any').disabled = state.uploading || state.busy;", "$('attach-any').disabled = state.uploading;")
  .replaceAll("$('image-input').disabled = state.uploading || state.busy;", "$('image-input').disabled = state.uploading;")
  .replaceAll("$('file-input').disabled = state.uploading || state.busy;", "$('file-input').disabled = state.uploading;")
  .replaceAll("$('send-button').disabled = state.uploading || state.busy || state.attachmentDeletions > 0;", "$('send-button').disabled = state.uploading || state.attachmentDeletions > 0;");
change(app, name, '      if (state.busy || state.uploading) return;', '      if (state.uploading) return;');
change(app, name, 'function rememberChatRequest(payload) {', 'function rememberChatRequest(payload, fresh = false) {');
change(app, name, "  const same = previous && ['text', 'personaId', 'mode', 'quoteId']", "  const same = !fresh && previous && ['text', 'personaId', 'mode', 'quoteId']");
change(app, name, "  if (!text && !state.attachments.length) return;\n  if (state.attachments.some((item) => item.kind !== 'image' && !item.attachment_id)) {", "  const pendingAttachments = queued ? queued.attachments : state.attachments.map(item => ({ ...item }));\n  if (!text && !pendingAttachments.length) return;\n  if (pendingAttachments.some((item) => item.kind !== 'image' && !item.attachment_id)) {");
change(app, name, '  const pendingAttachments = queued ? [] : state.attachments.map((item) => ({ ...item }));\n', '');
change(app, name, "  $('send-button').disabled = !queued;\n  $('chat-input').disabled = !queued;\n  $('attach-any').disabled = true;\n  $('image-input').disabled = true;\n  $('file-input').disabled = true;", "  $('send-button').disabled = state.uploading || state.attachmentDeletions > 0;\n  $('chat-input').disabled = false;\n  setAttachmentBusy(state.uploading);");
change(app, name, "  const quoted = !queued && state.quote ? { role: state.quote.role, content: state.quote.content } : null;\n  const quoteId = !queued ? state.quote?.messageId || '' : '';", "  const quoted = queued ? queued.quote : state.quote ? { role: state.quote.role, content: state.quote.content } : null;\n  const quoteId = queued ? queued.quote?.messageId || '' : state.quote?.messageId || '';");
change(app, name, '      ...(queued?.parts.length > 1 ? { userParts: queued.parts } : {}),\n    });', '      ...(queued?.parts.length > 1 ? { userParts: queued.parts } : {}),\n    }, Boolean(queued));');
change(app, name, "    setAttachmentBusy(false);\n    $('send-button').innerHTML", "    setAttachmentBusy(state.uploading);\n    state.chatBurst?.touch();\n    $('send-button').innerHTML");
const renderStart = busy.after.indexOf('  if (pending || value.running) {', busy.after.indexOf('function renderBurstState'));
const renderEnd = busy.after.indexOf('\n}', renderStart);
assert(renderStart > 0 && renderEnd > renderStart);
busy.after = busy.after.slice(0, renderStart) + `  setAttachmentBusy(state.uploading);
  $('chat-input').disabled = state.relationBusy === true;
  $('send-button').disabled = state.relationBusy || state.uploading || state.attachmentDeletions > 0;` + busy.after.slice(renderEnd);
change(app, name, '  dispatch: items => sendMessage(null, { parts: items.map(item => item.text), rows: items.map(item => item.row) }),', `  context: () => state.personaId, maxSingleChars: 8000,
  accept: items => {
    if (items.length > 1 && items.some(item => item.quote)) return false;
    const all = [];
    for (const item of items) for (const attachment of item.attachments) {
      if (validateAttachmentCandidate(all, attachment)) return false;
      all.push(attachment);
    }
    return true;
  },
  dispatch: items => sendMessage(null, { parts: items.map(item => item.text).filter(Boolean), rows: items.map(item => item.row),
    attachments: items.flatMap(item => item.attachments), quote: items[0].quote || null }),`);
const submitStart = busy.after.indexOf('function submitChatInput(event) {'), submitEnd = busy.after.indexOf('\nwindow.whaleChatInteractions.installDrop', submitStart);
assert(submitStart > 0 && submitEnd > submitStart);
busy.after = busy.after.slice(0, submitStart) + `function submitChatInput(event) {
  event?.preventDefault();
  const burst = state.chatBurst, input = $('chat-input'), text = input.value.trim();
  if (burst?.state().composing || state.page !== 'chat' || state.relationBusy || state.uploading || state.attachmentDeletions) return;
  if (!burst) return sendMessage(event);
  const attachments = state.attachments.map(item => ({ ...item })), quote = state.quote ? { ...state.quote } : null;
  if (!text && !attachments.length) return;
  if (attachments.some(item => item.kind !== 'image' && !item.attachment_id)) return showToast('请先完成上传或移除未就绪附件。');
  const row = appendMessage('user', text, Date.now() / 1000, '', quote, attachments, { scroll: true });
  row.classList.add('queued-user');
  if (!burst.enqueue(text, { row, attachments, quote })) {
    row.remove(); return showToast('本批超过8条/4000字符或附件限额，引用须单独发送；草稿已保留。');
  }
  state.attachments = []; clearQuote(); renderAttachmentList();
  input.value = ''; burst.input('', false); input.focus();
}` + busy.after.slice(submitEnd);
change(app, name, "unavailable: () => state.page !== 'chat' || state.busy || state.relationBusy || state.uploading || Boolean(state.chatBurst?.state().count),", "unavailable: () => state.page !== 'chat' || state.relationBusy || state.uploading,");
change(app, name, '  state.chatBurst.cancel().forEach(item => item.row.remove());', `  const cancelled = state.chatBurst.cancel();
  cancelled.forEach(item => item.row.remove());
  for (const attachment of cancelled.flatMap(item => item.attachments)) if (attachment.kind !== 'image' && attachment.attachment_id) {
    void window.whaleApp.deleteAttachment(attachment.attachment_id).then(result => {
      if (result?.ok !== true) showToast('待发已取消，附件清理未确认；未发送，未自动重试。');
    }).catch(() => showToast('待发已取消，附件清理未确认；未发送，未自动重试。'));
  }`);
change(app, name, '  isBusy: () => state.busy || state.uploading || state.relationBusy || state.attachmentDeletions > 0,', "  configuredGallery: true, revision: 'ph1-r30-daily-integration',\n  isBusy: () => state.uploading || state.relationBusy || state.attachmentDeletions > 0,");
change(engine, 'plugins/desktop_app.py', '        if body.get("quote_id") or body.get("attachments") or body.get("attachment_ids"):\n            return _error("攒批仅支持无引用、无附件的普通文本", 400)', '        if body.get("quote_id"):\n            return _error("带引用的消息须单独发送", 400)');
const backend = file(engine, 'plugins/desktop_app.py');
const install = backend.after.indexOf('r29_gallery_host.install('), installEnd = backend.after.indexOf(')', install);
assert(install > 0 && installEnd > install);
backend.after = backend.after.slice(0, installEnd) + ', revision="ph1-r30-daily-integration"' + backend.after.slice(installEnd);
if (!process.argv.includes('--apply')) { console.log(JSON.stringify({ dryRun: true, files: [...changes.keys()].map(name => path.relative(candidate, name)) })); process.exit(0); }
const evidence = path.join(root, '.runtime-cache/r30-daily-integration-20261112/stage-first'); fs.mkdirSync(evidence);
for (const [target, value] of changes) {
  const relative = path.relative(candidate, target), backup = path.join(evidence, relative);
  if (value.before !== null) { fs.mkdirSync(path.dirname(backup), { recursive: true }); fs.writeFileSync(backup, value.before, { flag: 'wx' }); }
  fs.writeFileSync(target, value.before?.includes('\r\n') ? value.after.replace(/\r?\n/g, '\r\n') : value.after);
}
console.log(JSON.stringify({ changed: changes.size, privateDataRead: 0, applicationStarted: false }));
