'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const presentation = require('../ui/chat-presentation');
const source = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
function fixture() {
  const nodes = new Map();
  const node = () => ({ hidden: false, value: 'hybrid', dataset: {}, children: [], textContent: '',
    classList: { toggle() {} }, setAttribute() {}, addEventListener() {},
    append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
    querySelectorAll() { return []; }, remove() {} });
  const $ = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const state = { personaId: 'p_12345678', personas: [{ id: 'p_12345678', name: '猫娘' }],
    page: 'chat', relationship: { persona_name: '猫娘' }, attachments: [] };
  const context = vm.createContext({ state, $, crypto: { randomUUID: () => 'context' },
    document: { createElement: node, querySelector: () => $('avatar') },
    window: { addEventListener() {}, whaleApp: {} }, stopActiveSpeech() {},
    localStorage: { setItem() {} }, clearQuote() {}, showToast() {}, sessionStorage: {},
    appendMessage(...args) { $('messages').children.push(args); } });
  vm.runInContext(sliceBetween(source, 'const activePersonaName =', 'const { validateAttachmentCandidate }'), context);
  vm.runInContext(sliceBetween(source, 'function renderPersonas()', 'function applyPreferences('), context);
  vm.runInContext(sliceBetween(source, 'function renderRelationship(', 'function rememberChatRequest('), context);
  vm.runInContext('let petExpressionContextId, petExpressionRequestId;'
    + sliceBetween(source, 'function historyScope()', 'async function sendMessage('), context);
  return { context, state, $ };
}
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
test('switching to default clears the old role name even if its history fails', async () => {
  const { context, $, state } = fixture();
  context.window.whaleApp.history = async () => ({ ok: false, error: '离线' });
  await context.selectPersona('');
  assert.equal(state.relationship, null);
  assert.equal($('chat-persona-name').textContent, '默认会话');
  assert.doesNotMatch($('chat-input').placeholder, /猫娘/);
});
test('a real default binding is labelled as default, without changing the explicit role', () => {
  const { context, $, state } = fixture();
  state.personaId = '';
  context.renderRelationship({ enabled: false, persona_name: '猫娘' });
  assert.equal($('chat-persona-name').textContent, '默认会话 · 猫娘');
  assert.match($('chat-relationship-note').textContent, /独立角色会话.*分开/);
  state.personaId = 'p_12345678'; context.renderRelationship(null);
  assert.equal($('chat-persona-name').textContent, '猫娘');
});
test('A to B to A rejects the oldest same-role history and its private messages', async () => {
  const { context, $, state } = fixture();
  const old = deferred(), current = deferred(); let calls = 0;
  context.window.whaleApp.history = () => (++calls === 1 ? old.promise : current.promise);
  const first = context.loadHistory();
  state.personaId = ''; const last = context.loadHistory();
  state.personaId = 'p_12345678'; // same identity again before the first reply returns
  const latest = context.loadHistory();
  current.resolve({ ok: true, relationship: { persona_name: '新猫' }, messages: [{ role: 'assistant', content: '最新' }] });
  await Promise.all([last, latest]);
  old.resolve({ ok: true, relationship: { persona_name: '旧猫' }, messages: [{ role: 'assistant', content: '过时私有内容' }] });
  await first;
  assert.equal(state.relationship.persona_name, '新猫');
  assert.deepEqual($('messages').children.map(args => args[1]), ['最新']);
});
test('a failed history transport does not leave the previous role or reject unhandled', async () => {
  const { context, $, state } = fixture(); state.personaId = '';
  context.window.whaleApp.history = async () => { throw new Error('offline'); };
  await context.loadHistory();
  assert.equal(state.relationship, null);
  assert.equal($('chat-persona-name').textContent, '默认会话');
  assert.match($('chat-subtitle').textContent, /无法读取/);
});
test('only typed host receipts become clear confirmation bubbles, never generated character speech', () => {
  const { context } = fixture();
  const rows = []; context.document.createElement = () => ({ dataset: {}, children: [],
    setAttribute() {}, addEventListener() {}, append(...items) { this.children.push(...items); } });
  context.window.whaleChatScroll = { shouldFollowChatAppend: () => false };
  context.window.whaleChatPresentation = presentation;
  context.formatTime = () => '12:00'; context.activePersonaName = () => '猫娘';
  context.$('message-list').append = row => rows.push(row);
  vm.runInContext(sliceBetween(source, 'function appendMessage(', 'let petExpressionContextId ='), context);
  const row = context.appendMessage('assistant', '已保存长期记忆。', 1, 'receipt', null, [], { memoryNotice: 'remember:ok' });
  assert.equal(row.className, 'message memory-notice');
  assert.equal(row.children[0].className, 'bubble memory-confirmation');
  assert.equal(row.children[0].children[0].textContent, '好，这件事记住了。');
  assert.match(row.children[0].children[1].textContent, /主机确认.*仅此会话/);
  assert.equal(row.children.length, 2); // confirmation and time only: no avatar, quote or TTS
  assert.equal(rows.length, 1);
  assert.equal(presentation.memoryNotice('已保存长期记忆。'), '');
  assert.equal(presentation.memoryNotice('remember:unknown'), '');
});
for (const notice of ['remember:ok', 'chat:failed']) {
test(`live host status ${notice} never triggers speech or character expression`, async () => {
  const { context, state, $ } = fixture(); const appended = [], activity = [];
  let expressions = 0, speech = 0;
  state.preferences = { ttsAutoRead: true };
  $('chat-input').value = '记住：我喜欢茶';
  context.window.whaleChatPresentation = presentation;
  context.appendMessage = (...args) => { appended.push(args); return { dataset: {}, querySelector: () => ({}), remove() {} }; };
  context.currentPetSource = () => ({});
  context.rememberChatRequest = payload => ({ ...payload, requestId: 'one' });
  context.clearChatRequest = () => {};
  context.petActivity = async (...args) => { activity.push(args[0]); };
  context.publishReplyExpression = () => { expressions += 1; };
  context.speakMessage = () => { speech += 1; };
  context.renderAttachmentList = context.setAttachmentBusy = () => {};
  context.$('chat-input').focus = () => {};
  context.window.whaleApp.send = async () => ({ ok: true,
    text: notice === 'chat:failed' ? '模型返回空白正文，本轮未完成。' : '已保存长期记忆。', memory_notice: notice });
  const old = deferred(); context.window.whaleApp.history = () => old.promise;
  const pendingHistory = context.loadHistory();
  vm.runInContext(sliceBetween(source, 'async function sendMessage(', 'async function retryBackend('), context);
  await context.sendMessage();
  old.resolve({ ok: true, relationship: { persona_name: '旧角色' }, messages: [{ role: 'assistant', content: '旧历史' }] });
  await pendingHistory;
  assert.equal(appended.length, 2);
  assert.equal(appended[1][6].memoryNotice, notice);
  assert.deepEqual(activity, ['thinking', 'idle']);
  assert.equal(expressions, 0); assert.equal(speech, 0);
  assert.equal(state.busy, false); assert.equal($('chat-error').hidden, true);
});
}
test('recovery with missing history preserves the original typed receipt without resubmission', async () => {
  const { context, state } = fixture(); const appended = [];
  state.pendingChat = { personaId: state.personaId, requestId: 'recover' };
  context.clearChatRequest = () => {};
  context.loadHistory = async () => {};
  context.appendMessage = (...args) => appended.push(args);
  context.window.whaleApp.chatRequestStatus = async () => ({ status: 'completed', result: {
    history_warning: '历史待恢复', text: '未执行长期记忆操作：没有唯一匹配', memory_notice: 'delete:failed',
    web_lookup: { summary: '查证未完成', detail: '主机诊断记录' },
  } });
  vm.runInContext(sliceBetween(source, 'async function recoverChatReply()', "$('recover-chat-reply').addEventListener"), context);
  await context.recoverChatReply();
  assert.equal(appended.length, 1);
  assert.equal(appended[0][6].memoryNotice, 'delete:failed');
  assert.equal(appended[0][6].webLookup.detail, '主机诊断记录');
  assert.equal(state.relationBusy, false);
});
test('history restores host lookup details separately without treating reply text as a receipt', async () => {
  const { context, $ } = fixture();
  const receipt = { summary: '仅搜索摘要', detail: '<script>literal</script>challenge' };
  context.window.whaleApp.history = async () => ({ ok: true, messages: [
    { role: 'assistant', content: '合成回答', web_lookup: receipt },
    { role: 'assistant', content: '模型说已经查证' },
  ] });
  await context.loadHistory();
  const rows = $('messages').children;
  assert.equal(rows.length, 2);
  assert.equal(rows[0][1], '合成回答');
  assert.equal(rows[0][6].webLookup, receipt);
  assert.equal(rows[1][6].webLookup, undefined);
});
test('failed and legacy receipts retain exact plain-text details, not a success label', () => {
  const document = { createElement() { return {}; } };
  for (const notice of ['delete:failed', 'legacy']) {
    const row = { setAttribute() {}, append(...items) { this.children = items; } };
    const raw = '<img onerror=x>操作未完成';
    presentation.renderMemoryNotice(document, row, raw, notice, '12:00');
    assert.equal(row.children[0].textContent, raw);
    assert.equal(row.children[0].innerHTML, undefined);
    assert.doesNotMatch(row.children[0].textContent, /已保存/);
  }
});

test('M8 actual retry identity reuses unfinished request but fresh same words get a new id', () => {
  const { context, state } = fixture(); let next = 0; const saved = [];
  context.crypto.randomUUID = () => 'owned-' + (++next);
  context.sessionStorage = { setItem(_key, value) { saved.push(JSON.parse(value)); }, removeItem() {} };
  vm.runInContext(sliceBetween(source, 'function rememberChatRequest(', 'async function recoverChatReply()'), context);
  const payload = () => ({ text: '提醒我今天交python作业', personaId: state.personaId,
    mode: 'companion', quoteId: '', attachmentIds: [], attachments: [] });
  const first = context.rememberChatRequest(payload());
  assert.equal(context.rememberChatRequest(payload()).requestId, first.requestId);
  context.clearChatRequest();
  const repeated = context.rememberChatRequest(payload());
  assert.notEqual(repeated.requestId, first.requestId);
  assert.deepEqual(Object.keys(saved[0]).sort(), ['personaId', 'requestId']);
  assert(!JSON.stringify(saved).includes('python'));
});
test('M8 recovery blocks concurrent query and role switch and never regenerates', async () => {
  const { context, state } = fixture(); const wait = deferred(); let queries = 0;
  let sends = 0; let histories = 0;
  context.window.whaleApp.sendChat = async () => { sends += 1; throw new Error('unexpected resubmit'); };
  context.window.whaleApp.chatRequestStatus = async () => { queries += 1; return wait.promise; };
  context.loadHistory = async () => { histories += 1; };
  context.clearChatRequest = () => { state.pendingChat = null; };
  state.pendingChat = { personaId: state.personaId, requestId: 'owned-query' };
  vm.runInContext(sliceBetween(source, 'async function recoverChatReply()', "$('recover-chat-reply').addEventListener"), context);
  const originalPersona = state.personaId;
  const recovering = context.recoverChatReply();
  await context.recoverChatReply();
  await context.selectPersona('p_87654321');
  assert.equal(state.personaId, originalPersona);
  wait.resolve({ status: 'completed_without_history' });
  await recovering;
  assert.equal(queries, 1); assert.equal(sends, 0); assert.equal(histories, 0);
  assert.equal(state.pendingChat, null); assert.equal(state.relationBusy, false);
});
