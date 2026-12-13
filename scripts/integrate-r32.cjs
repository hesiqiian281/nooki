'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), home = path.join(root, '.runtime-cache/companion-ph1');
const prior = path.join(home, 'candidate-ph1-r31-history-startup');
const candidate = path.join(home, 'candidate-ph1-r32-chat-repairs');
assert(!fs.existsSync(path.join(candidate, 'manifest.json')), 'R32 is sealed');
function patch(name, transform, python = false) {
  const folder = python ? 'bundle/win-unpacked/resources/engine/' : 'stage/app/';
  const old = fs.readFileSync(path.join(prior, folder, name), 'utf8');
  const next = transform(old);
  fs.writeFileSync(path.join(candidate, folder, name), next);
}
function once(source, before, after) {
  if (!source.includes(before) && before.includes('\r\n')) before = before.replaceAll('\r\n', '\n');
  assert.equal(source.split(before).length, 2, before.slice(0, 100)); return source.replace(before, after);
}
patch('ui/app.js', source => {
  source = source.replaceAll('R31 · 历史加载修复', 'R32 · 图库提醒与分条修复');
  source = once(source, '  const imageNodes = [];\r\n  if (attachments.length) {', `  const bubbles = window.whaleChatPresentation.renderText(document, bubble, text,
    role === 'assistant' ? options.replyParts : options.userParts, role === 'user', undefined, attachments);
  const groups = role === 'user' && window.whaleChatPresentation.userGroups(text, options.userParts, attachments);
  const imageNodes = [];
  for (const [index, group] of (groups || [{ attachments }]).entries()) {
    const attachments = group.attachments, targetBubble = bubbles[index];
  if (attachments.length) {`);
  source = once(source, '      bubble.append(images);', "      targetBubble.insertBefore(images, targetBubble.querySelector('.bubble-text'));");
  source = once(source, '      bubble.append(files);', "      targetBubble.insertBefore(files, targetBubble.querySelector('.bubble-text'));");
  source = once(source, "  const bubbles = window.whaleChatPresentation.renderText(document, bubble, text,\r\n    role === 'assistant' ? options.replyParts : options.userParts, role === 'user');", '  }');
  source = once(source, 'userParts: queued?.parts, replaceRow: queued?.rows[0]', 'userParts: queued?.userParts || queued?.parts, replaceRow: queued?.rows[0]');
  source = once(source, '...(queued?.parts.length > 1 ? { userParts: queued.parts } : {}),', '...((queued?.userParts || queued?.parts)?.length > 1 ? { userParts: queued.userParts || queued.parts } : {}),');
  source = once(source, "  dispatch: items => sendMessage(null, { parts: items.map(item => item.text).filter(Boolean), rows: items.map(item => item.row),\r\n    attachments: items.flatMap(item => item.attachments), quote: items[0].quote || null }),", `  dispatch: items => {
    let image = 0, file = 0;
    const parts = items.map(item => item.text).filter(Boolean);
    const grouped = items.map(item => ({ text: item.text,
      images: item.attachments.filter(a => a.kind === 'image').map(() => image++),
      files: item.attachments.filter(a => a.kind !== 'image').map(() => file++) }));
    return sendMessage(null, { parts, userParts: image || file ? grouped : parts,
      rows: items.map(item => item.row), attachments: items.flatMap(item => item.attachments), quote: items[0].quote || null });
  },`);
  source = once(source, "configuredGallery: true, revision: 'ph1-r30-daily-integration',", "configuredGallery: true, revision: 'ph1-r32-chat-repairs', managementContainer: $('gallery-management'),");
  return source;
});
patch('desktop/ipc-chat.js', source => {
  const before = "    if (userParts !== undefined && (!Array.isArray(userParts) || userParts.length < 2 || userParts.length > 8\r\n        || userParts.some(part => typeof part !== 'string' || !part || part !== part.trim())\r\n        || userParts.join('\\n\\n') !== text || text.length > 4000 || payload?.quoteId)) {";
  return once(source, before, `    const grouped = require('../ui/chat-presentation').userGroups(text, userParts,
      [...attachments, ...attachmentIds.map(attachment_id => ({ attachment_id }))]);
    if (userParts !== undefined && ((!grouped && (!Array.isArray(userParts) || userParts.length < 2 || userParts.length > 8
        || userParts.some(part => typeof part !== 'string' || !part || part !== part.trim())
        || userParts.join('\\n\\n') !== text)) || text.length > 4000 || payload?.quoteId)) {`);
});
patch('plugins/desktop_app.py', source => {
  source = once(source, 'batch_parts = chat_presentation.user_batch(text, body["user_parts"])', `batch_parts = chat_presentation.user_batch(text, body["user_parts"],
                image_count=len(body.get("attachments") or []) if isinstance(body.get("attachments") or [], list) else -1,
                file_count=len(body.get("attachment_ids") or []) if isinstance(body.get("attachment_ids") or [], list) else -1)`);
  source = once(source, 'resolve_identity=capability_identity, revision="ph1-r30-daily-integration")', 'resolve_identity=capability_identity, revision="ph1-r32-chat-repairs", reuse_original_gallery=True)');
  source = once(source, 'desktop_memory_natural.failure_note(error), "invalid",\n                            warning=desktop_memory_natural.failure_note(error))',
    'desktop_memory_natural.failure_note(error, capability_context=bool(capability_eligible)), "invalid",\n                            warning=desktop_memory_natural.failure_note(error, capability_context=bool(capability_eligible)))');
  return source;
}, true);
patch('desktop/preload.js', source => once(source,
  "galleryCatalog: (personaId, offset = 0) => ipcRenderer.invoke('r29:gallery-catalog', { personaId, offset }),",
  "galleryCatalog: (personaId, offset = 0, query = '', tag = '') => ipcRenderer.invoke('r29:gallery-catalog', { personaId, offset, query, tag }),"));
patch('ui/index.html', source => {
  source = source.replaceAll('R31 · 历史加载修复', 'R32 · 图库提醒与分条修复');
  return once(source, '<section class="page settings-page" id="page-settings">', '<section class="page settings-page" id="page-settings">\n        <details class="settings-card" id="gallery-management"><summary>图库管理与诊断</summary></details>');
});
patch('core/memes.py', source => {
  const current = fs.readFileSync(path.join(root, 'engine/core/memes.py'), 'utf8');
  const start = current.indexOf('def _roots('), end = current.indexOf('def load(', start);
  assert(start > 0 && end > start);
  source = once(source, 'import stat', 'import stat\nimport sqlite3');
  source = once(source, 'import sqlite3', 'import sqlite3\nfrom contextlib import closing');
  const oldStart = source.indexOf('def _roots('), oldEnd = source.indexOf('def index_for_roots(', oldStart);
  assert(oldStart > 0 && oldEnd > oldStart);
  return source.slice(0, oldStart) + current.slice(start, end) + source.slice(oldEnd);
}, true);
for (const name of ['ui/chat-presentation.js', 'ui/r29-gallery-ui.js', 'ui/r29-gallery.css', 'desktop/r29-gallery-ipc.js'])
  fs.copyFileSync(path.join(root, name), path.join(candidate, 'stage/app', name));
for (const name of ['core/chat_presentation.py', 'core/r29_gallery_host.py', 'core/r29_legacy_gallery.py', 'core/desktop_memory_natural.py', 'core/natural_capability_router.py', 'core/desktop_daily_delivery.py', 'core/r26_capability_host.py'])
  fs.copyFileSync(path.join(root, 'engine', name), path.join(candidate, 'bundle/win-unpacked/resources/engine', name));
console.log('R32 existing user_parts wire extended; old text-only style preserved.');
