'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sliceBetween } = require('../scripts/test-slice.cjs');

function fixture(send = async () => ({ ok: false, error: '未保存' })) {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, {
      hidden: false, disabled: false, checked: false, textContent: '', value: 'hybrid',
      addEventListener() {},
    });
    return elements.get(id);
  };
  const state = { busy: false, relationBusy: false, personaId: 'p_12345678' };
  const toasts = [];
  const stored = new Map();
  const context = vm.createContext({ state, $, renderPersonas() {}, loadHistory() {},
    sessionStorage: { setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    showToast: (text) => toasts.push(text), window: { addEventListener() {}, whaleApp: { setRelationTracking: send } } });
  const source = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  vm.runInContext(sliceBetween(source, 'function renderRelationship(', 'async function loadHistory('), context);
  const value = { enabled: true, tracking_enabled: true, injected: true,
    has_record: true, level: '熟悉', affection: 15, trust: 20, mood: 0, arousal: 25,
    mode: 'hybrid', migration: 'stable' };
  context.renderRelationship(value);
  return { context, $, state, value, toasts, stored };
}

test('relation panel renders a summary without inserting status into reply text', () => {
  const { context, $ } = fixture();
  assert.equal($('chat-relationship-summary').textContent, '关系养成 · 熟悉');
  assert.match($('chat-relationship-note').textContent, /不与 QQ/);
  context.renderRelationship(null);
  assert.equal($('chat-relationship').hidden, true);
});

test('work mode and legacy conflicts are explained without disabling work', () => {
  const { context, $, value } = fixture();
  context.renderRelationship({ ...value, enabled: false, mode: 'work', migration: 'ambiguous' });
  assert.match($('chat-relationship-note').textContent, /工作模式不注入或更新关系/);
  assert.match($('chat-relationship-note').textContent, /未自动合并/);
  assert.equal($('chat-relation-enabled').checked, true);
});

test('unsaved tracking toggle rolls back and unlocks controls', async () => {
  const { context, $, state, toasts } = fixture();
  $('chat-relation-enabled').checked = false;
  await context.setRelationTracking();
  assert.equal($('chat-relation-enabled').checked, true);
  assert.equal($('chat-relation-enabled').disabled, false);
  assert.equal($('chat-mode').disabled, false);
  assert.equal(state.relationBusy, false);
  assert.deepEqual(toasts, ['未保存']);
});

test('tracking toggle sends the selected role and mode without relationship values', async () => {
  let sent;
  const { context, $, value } = fixture(async (...args) => {
    sent = args;
    return { ok: true, relationship: { ...value, enabled: false, tracking_enabled: false } };
  });
  $('chat-relation-enabled').checked = false;
  await context.setRelationTracking();
  assert.deepEqual(sent, ['p_12345678', false, 'hybrid']);
  assert.equal($('chat-relation-enabled').checked, false);
});

test('an in-flight send blocks a tracking mutation', async () => {
  let calls = 0;
  const { context, $, state } = fixture(async () => { calls += 1; });
  state.busy = true;
  $('chat-relation-enabled').checked = false;
  await context.setRelationTracking();
  assert.equal(calls, 0);
  assert.equal($('chat-relation-enabled').checked, true);
});

test('unchanged manual retry keeps request ID; a different role or message gets a new ID', () => {
  const { context } = fixture();
  let serial = 0;
  context.crypto = { randomUUID: () => `request-${++serial}` };
  const payload = () => ({ text: '你好', personaId: 'p_12345678', mode: 'hybrid', quoteId: '',
    attachments: [{ data_url: 'data:image/png;base64,YQ==' }], attachmentIds: [] });
  const first = context.rememberChatRequest(payload());
  assert.equal(context.rememberChatRequest(payload()).requestId, first.requestId);
  assert.notEqual(context.rememberChatRequest({ ...payload(), personaId: 'p_87654321' }).requestId, first.requestId);
  assert.notEqual(context.rememberChatRequest({ ...payload(), text: '新消息' }).requestId, first.requestId);
});

test('persistent recovery handle contains no message or media body and clears after completion', () => {
  const { context, stored, state } = fixture();
  context.rememberChatRequest({ text: '私有正文', personaId: 'p_12345678', mode: 'hybrid', quoteId: '',
    attachments: [{ data_url: '私有图片' }], attachmentIds: [] });
  assert.deepEqual(Object.keys(JSON.parse(stored.get('desktop-pending-chat'))).sort(), ['personaId', 'requestId']);
  context.clearChatRequest();
  assert.equal(stored.size, 0);
  assert.equal(state.retryChatPayload, null);
});

test('recovery queries original request without submitting another model generation', async () => {
  const { context, state, toasts } = fixture();
  state.pendingChat = { personaId: state.personaId, requestId: 'request-1' };
  let queries = 0;
  let loads = 0;
  context.loadHistory = async () => { loads += 1; };
  context.window.whaleApp.chatRequestStatus = async (role, id) => {
    queries += 1;
    assert.equal(role, 'p_12345678');
    assert.equal(id, 'request-1');
    return { ok: true, status: 'completed', result: {} };
  };
  await context.recoverChatReply();
  assert.equal(queries, 1);
  assert.equal(loads, 1);
  assert.equal(state.pendingChat, null);
  assert.match(toasts[0], /没有重复增长/);
});

test('unknown recovery outcome stays pending and never automatically retries', async () => {
  const { context, state, $ } = fixture();
  state.pendingChat = { personaId: state.personaId, requestId: 'request-1' };
  context.window.whaleApp.chatRequestStatus = async () => ({ ok: true, status: 'unknown' });
  await context.recoverChatReply();
  assert.equal(state.pendingChat.requestId, 'request-1');
  assert.equal(state.relationBusy, false);
  assert.equal($('chat-mode').disabled, false);
});
