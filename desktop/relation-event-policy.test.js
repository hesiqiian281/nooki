'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const policy = require('./relation-event-policy');
const { payload } = require('../ui/relation-events');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const draft = () => ({ personaId: 'p_12345678', mode: 'hybrid', revision: 3, action: 'confirm', kind: 'boundary',
  reason: '本人确认', quote: '不要叫我昵称', sourceMessageId: 'a'.repeat(32), confirmed: true });

test('confirmation is strictly scoped and cannot submit arbitrary score/tool/path changes', () => {
  const body = JSON.parse(policy.bodyFor({ ...draft(), trust: -99, affection: 100, tools: ['click'], path: 'x' }));
  assert.equal(body.persona_id, 'p_12345678');
  assert.equal(body.confirmed, true);
  assert.equal('trust' in body, false);
  assert.equal('tools' in body, false);
  assert.equal('path' in body, false);
});
test('malformed confirmations, enums, lengths and revision cannot pass main boundary', () => {
  for (const value of [{ personaId: 'name' }, { revision: true }, { revision: -1 }, { confirmed: false },
    { action: 'reset' }, { kind: 'payment' }, { sourceMessageId: [] }, { quote: 'x'.repeat(121) },
    { mode: 'other' }, { reason: 'x' }]) assert.throws(() => policy.bodyFor({ ...draft(), ...value }));
});
test('correction is an audit revision not a numerical undo', () => {
  const value = JSON.parse(policy.bodyFor({ ...draft(), action: 'correct', eventId: 'b'.repeat(32), confirmed: false, delta: 99 }));
  assert.equal(value.action, 'correct');
  assert.equal(value.event_id, 'b'.repeat(32));
  assert.equal('kind' in value, false);
  assert.equal('delta' in value, false);
});
test('UI freezes role/mode/revision from current context, not draft impersonation', () => {
  const value = payload({ personaId: 'p_12345678', mode: 'companion', relationship: { growth_revision: 5 } },
    { ...draft(), personaId: 'p_87654321', revision: 999 });
  assert.equal(value.personaId, 'p_12345678');
  assert.equal(value.revision, 5);
  assert.equal(value.mode, 'companion');
});
test('actual IPC registrations reject non-main callers before API; enforce bounded bodies', async () => {
  const handlers = new Map();
  const calls = [];
  const context = vm.createContext({ ipcMain: { handle: (key, handler) => handlers.set(key, handler) },
    isTrustedMainFrame: event => event.trusted, relationEventPolicy: policy, stageProfileIO: require('./stage-profile-io'),
    requestApi: (url, options) => { calls.push([url, options]); return { ok: true }; } });
  // 这两个处理器已搬进 ipc-memory-relation.js：直接调用注册函数，比切源码更贴近真实接线。
  const { registerMemoryRelationIpc } = require('./ipc-memory-relation');
  registerMemoryRelationIpc(context.ipcMain, { isTrustedMainFrame: context.isTrustedMainFrame,
    memoryPolicy: { validRole: () => true, bodyFor: () => '' }, relationEventPolicy: policy,
    stageProfileIO: require('./stage-profile-io'), requestApi: context.requestApi });
  // 注册函数同时注册 memory:* 两个通道；这里只断言 relation 这对，语义与原来一致。
  const relationHandlers = ['relation:event', 'relation:events'].map(key => handlers.get(key));
  assert.equal(relationHandlers.filter(Boolean).length, 2);
  for (const handler of relationHandlers) assert.equal((await handler({ trusted: false }, draft())).ok, false);
  assert.equal(calls.length, 0);
  assert.equal((await handlers.get('relation:event')({ trusted: true }, draft())).ok, true);
  assert.equal(calls[0][0], '/app/api/relation/event');
  assert.equal((await handlers.get('relation:events')({ trusted: true }, 'p_12345678&x=1')).ok, false);
  assert.equal(calls.length, 1);
});
