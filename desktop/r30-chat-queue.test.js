'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const release = process.env.R30_TEST_BASELINE === '1' ? 'candidate-ph1-r29-existing-gallery' : 'candidate-ph1-r30-daily-integration';
const stage = path.resolve(__dirname, '../.runtime-cache/companion-ph1', release, 'stage/app');
const source = fs.readFileSync(path.join(stage, 'ui/app.js'), 'utf8');
const { createBurst } = require(path.join(stage, 'ui/chat-burst'));
const { validateAttachmentCandidate } = require(path.join(stage, 'ui/attachment-limits'));
function piece(start, end) { const a = source.indexOf(start), b = source.indexOf(end, a); assert(a >= 0 && b > a); return source.slice(a, b); }
function fixture() {
  const elements = new Map(), calls = [], rows = [], replies = [], timers = new Map(), deletes = []; let clock = 0;
  const node = () => ({ value: '', disabled: false, hidden: false, dataset: {}, events: {},
    addEventListener(event, callback) { this.events[event] = callback; }, classList: { add() {} }, focus() {}, remove() {}, querySelector: () => null });
  const $ = id => { if (!elements.has(id)) elements.set(id, node()); return elements.get(id); };
  $('chat-mode').value = 'hybrid';
  const state = { page: 'chat', personaId: 'p_12345678', attachments: [], quote: null, busy: false, relationBusy: false, uploading: false,
    attachmentDeletions: 0, historyGeneration: 0, preferences: {} };
  const noop = () => {}, window = {
    whaleChatBurst: { createBurst: options => createBurst({ ...options, schedule: fn => { timers.set(++clock, fn); return clock; }, clear: id => timers.delete(id) }) },
    whaleChatDelivery: { flushAll: noop, waiting: node }, whaleChatScroll: { shouldFollowChatAppend: () => false },
    whaleChatPresentation: { memoryNotice: () => false }, whaleApp: {
      send: payload => { calls.push(payload); return new Promise(resolve => replies.push(resolve)); },
      deleteAttachment: async id => { deletes.push(id); return { ok: true }; },
    },
  };
  const context = vm.createContext({ state, $, window, document: { visibilityState: 'visible' }, console,
    sessionStorage: { setItem: noop, removeItem: noop }, crypto: require('node:crypto').webcrypto,
    petExpressionRequestId: '', showToast: noop, renderAttachmentList: noop, clearQuote: () => { state.quote = null; },
    appendMessage: (role, text, _at, _id, quote, attachments, options) => { const row = node(); rows.push({ role, text, quote, attachments, options, row }); return row; },
    activePersonaName: () => '合成角色', currentPetSource: () => ({}), petActivity: noop, samePetSource: () => true,
    renderRelationship: noop, publishReplyExpression: noop, validateAttachmentCandidate,
  });
  vm.runInContext(piece('function setAttachmentBusy(', 'function setAttachmentTransfer(')
    + piece('function rememberChatRequest(', 'async function recoverChatReply(')
    + piece('async function sendMessage(', 'async function retryBackend(')
    + piece('function renderBurstState(', 'window.whaleChatInteractions.installDrop('), context);
  vm.runInContext(piece("$('chat-burst-cancel').addEventListener(", "$('chat-input').addEventListener('input'"), context);
  const submit = (text = '', attachments = []) => { $('chat-input').value = text; state.attachments.push(...attachments); context.submitChatInput(); };
  const finish = (index, result = { ok: true, text: '合成运输正文', created_at: 1, user_message_id: 'user', message_id: 'reply' }) => replies[index](result);
  return { context, state, $, calls, rows, submit, finish, timers, deletes };
}
const image = id => ({ kind: 'image', name: id + '.png', size: 3, data_url: 'owned-' + id });

test('actual composer accepts an image during reply; next draft and upload state survive completion', async () => {
  const f = fixture(); f.submit('第一批', [image('a')]); const first = f.state.chatBurst.flush();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].attachments[0].data_url, 'owned-a');
  assert.equal(f.$('chat-input').disabled, false); assert.equal(f.$('image-input').disabled, false);
  f.submit('第二批', [image('b')]); assert.equal(f.state.chatBurst.state().count, 1);
  f.$('chat-input').value = '尚未提交的第三段'; f.state.attachments.push(image('c')); f.state.uploading = true;
  f.finish(0); await first;
  assert.equal(f.$('chat-input').value, '尚未提交的第三段'); assert.equal(f.state.attachments[0].data_url, 'owned-c');
  assert.equal(f.state.uploading, true); assert.equal(f.calls.length, 1);
  f.state.uploading = false; await f.state.chatBurst.flush(); assert.equal(f.calls.length, 1);
  // The user explicitly clears the unsubmitted third draft before continuing.
  f.state.attachments = []; f.$('chat-input').value = ''; const second = f.state.chatBurst.flush();
  assert.equal(f.calls[1].text, '第二批'); assert.equal(f.calls[1].attachments[0].data_url, 'owned-b');
  f.finish(1); await second; f.state.chatBurst.dispose();
});

test('actual dispatch preserves text parts and attachment order in one bounded batch', async () => {
  const f = fixture(); f.submit('第一句'); f.submit('', [image('a'), image('b')]); f.submit('第三句');
  const pending = f.state.chatBurst.flush(); const payload = f.calls[0];
  assert.equal(payload.text, '第一句\n\n第三句'); assert.deepEqual(Array.from(payload.userParts), ['第一句', '第三句']);
  assert.deepEqual(Array.from(payload.attachments, item => item.data_url), ['owned-a', 'owned-b']);
  assert.equal(f.rows.filter(row => row.role === 'user').at(-1).attachments.length, 2);
  f.finish(0); await pending; f.state.chatBurst.dispose();
});

test('unknown reply pauses next batch, never resends original, and a new queued turn gets a new ID', async () => {
  const f = fixture(); f.submit('相同原话', [image('a')]); const first = f.state.chatBurst.flush();
  f.submit('相同原话', [image('a')]); f.finish(0, { ok: false, input_recorded: true, user_message_id: 'retained' }); await first;
  assert.equal(f.state.chatBurst.state().paused, true); await f.state.chatBurst.flush(); assert.equal(f.calls.length, 1);
  f.state.chatBurst.resume(); const second = f.state.chatBurst.flush(); assert.equal(f.calls.length, 2);
  assert.notEqual(f.calls[0].requestId, f.calls[1].requestId);
  f.finish(1); await second; f.state.chatBurst.dispose();
});

test('attachment overflow retains the draft; cancelling pending images performs no send', async () => {
  const f = fixture(); f.submit('已排队', Array.from({ length: 4 }, (_, i) => image(String(i))));
  f.submit('草稿不丢', [image('extra')]); assert.equal(f.state.chatBurst.state().count, 1);
  assert.equal(f.$('chat-input').value, '草稿不丢'); assert.equal(f.state.attachments.length, 1);
  assert.equal(f.state.chatBurst.cancel()[0].attachments.length, 4);
  await f.state.chatBurst.flush(); assert.equal(f.calls.length, 0); f.state.chatBurst.dispose();
});

test('actual cancel only deletes next-batch uploaded attachments, never the in-flight batch', async () => {
  const f = fixture(), firstId = 'a'.repeat(22), nextId = 'b'.repeat(22);
  const file = attachment_id => ({ kind: 'document', name: 'owned.txt', size: 8, attachment_id });
  f.submit('已开始', [file(firstId)]); const running = f.state.chatBurst.flush();
  f.submit('下一批', [file(nextId)]); f.$('chat-burst-cancel').events.click(); await Promise.resolve();
  assert.deepEqual(f.deletes, [nextId]); assert.deepEqual(Array.from(f.calls[0].attachmentIds), [firstId]);
  assert.equal(f.state.chatBurst.state().count, 0); assert.equal(f.calls.length, 1);
  f.finish(0); await running; f.state.chatBurst.dispose();
});
