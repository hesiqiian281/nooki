'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { EventEmitter } = require('node:events');
const parentAPI = require('./local-code-parent');
const { createOwnedProjectReadHostForTest } = require('./project-read-owned-host');
const { createOwnedProjectReadSessionForTest } = require('./project-read-owned-session');
const { createOwnedProjectNativePortForTest } = require('./project-read-native-port');
const { installOwnedProjectReadIPCForTest, STATE, ACTION } = require('./project-read-owned-ipc');
const binding = () => ({ runId: '1'.repeat(48), parentRef: '2'.repeat(48), rootRef: '3'.repeat(48), rootVersion: 'v1', recipientVersion: 'v1', generation: 1 });
test('PR3 every independent entry defaults off before ports or runtime access', () => {
  for (const factory of [createOwnedProjectReadHostForTest, createOwnedProjectReadSessionForTest, createOwnedProjectNativePortForTest, installOwnedProjectReadIPCForTest]) {
    assert.equal(factory(), null); assert.throws(() => factory({ enabled: 1 }));
  }
  assert.throws(() => createOwnedProjectReadSessionForTest({ enabled: true, parent: { source: 'synthetic-code-parent-v1' } }));
});
test('PR3 native I/O cannot decrease, exceed frozen original bytes, clear unknown or reuse an action', () => {
  const b = binding(), abort = new AbortController();
  const parent = parentAPI.createOwnedNativeCodeParentForTest({ enabled: true, intent: { version: 'synthetic-code-intent-v1', operation: 'read-owned-native' },
    binding: b, current: () => ({ binding: b }), signal: abort.signal, deadline: performance.now()/1000+30, expiresAtMs: Date.now()+30000, nativeReadBytes: 64 });
  const first = parentAPI.reserveOwnedNativeStepForTest(parent);
  const io = { readBytes: 8, readBytesUnknown: true, physicalReadUpperBound: 64, readCalls: 1, openAttempts: 3,
    cleanupPending: true, captureId: '4'.repeat(48), manifestId: '5'.repeat(64) };
  assert.equal(parentAPI.settleOwnedNativeStepForTest(parent, first, io, false), true);
  assert.throws(() => parentAPI.settleOwnedNativeStepForTest(parent, first, io));
  const step = parentAPI.reserveOwnedNativeStepForTest(parent);
  for (const change of [{ physicalReadUpperBound: 65 }, { readBytes: 0 }, { readCalls: 0 }, { readBytesUnknown: false }, { captureId: '6'.repeat(48) }]) {
    assert.throws(() => parentAPI.settleOwnedNativeStepForTest(parent, step, { ...io, ...change }));
  }
  parentAPI.settleOwnedNativeStepForTest(parent, step, { ...io, cleanupPending: false }, false);
  parentAPI.finalizeOwnedNativeIOForTest(parent, { ...io, cleanupPending: false });
  assert.equal(parentAPI.closeSyntheticCodeParent(parent).cleanup, 'complete');
  const events = parentAPI.inspectSyntheticCodeJournalForTest(parent).bytes.toString('utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.at(-1).nativeIO, { ...io, cleanupPending: false });
  assert.equal(events.at(-1).actionsUsed, 2);
});
function setup(confirmRead = async () => true) {
  const contents = new EventEmitter(), frame = { parent: null, processId: 5, routingId: 7, url: 'file:///own.html' };
  contents.mainFrame = frame; contents.isDestroyed = () => false;
  const window = { webContents: contents, isDestroyed: () => false }, handlers = new Map(), calls = [];
  const state = { phase: 'awaiting_confirmation', expiresAtMs: Date.now()+30000 };
  const host = { state: () => state, command: async (...v) => { calls.push(v); return {}; }, close: async () => { state.phase = 'closed'; calls.push(['close']); } };
  const ipcMain = { handle: (k, fn) => handlers.set(k, fn), removeHandler: k => handlers.delete(k) };
  const ipc = installOwnedProjectReadIPCForTest({ enabled: true, window, ipcMain, host, confirmRead, pageURL: frame.url });
  const event = { sender: contents, senderFrame: frame };
  const get = (e = event, args = {}) => handlers.get(STATE)(e, args);
  const act = (operation, args = {}, e = event, ref = get().state.documentRef) => handlers.get(ACTION)(e, { documentRef: ref, operation, arguments: args });
  return { contents, frame, event, ipc, handlers, calls, get, act, state };
}
test('PR3 read-only IPC rejects foreign frame/window/token, caller root, extra approval and write', async () => {
  const c = setup();
  assert.equal(c.get({ ...c.event, sender: {} }).ok, false);
  assert.equal(c.get({ ...c.event, senderFrame: { ...c.frame } }).ok, false);
  for (const [op, args] of [['write', {}], ['select', { root: 'D:\\user' }], ['confirm', { nativeDecision: true }]]) assert.equal((await c.act(op, args)).ok, false);
  assert.equal((await c.act('select', {}, c.event, '0'.repeat(48))).ok, false);
  assert.equal(c.calls.length, 0);
  await c.act('confirm'); assert.deepEqual(c.calls[0], ['approve', { nativeDecision: true }]);
  await c.ipc.close(); assert.equal(c.handlers.size, 0);
});
test('PR3 cancellation while native dialog pending burns the late agreement', async () => {
  let resolve; const c = setup(() => new Promise(r => { resolve = r; }));
  const confirmation = c.act('confirm');
  await c.act('cancel'); resolve(true);
  assert.equal((await confirmation).ok, false);
  assert.equal(c.calls.some(x => x[0] === 'approve'), false);
  await c.ipc.close();
});
test('PR3 changed main frame and navigation revoke without continuing an old document', async () => {
  const c = setup(); c.contents.mainFrame = { ...c.frame };
  assert.equal(c.get().ok, false);
  c.contents.emit('did-start-navigation', {}, 'file:///own.html', false, true);
  await Promise.resolve();
  assert.equal(c.calls.some(x => x[0] === 'close'), true);
  await c.ipc.close();
});
test('PR3 denied native decision is forwarded as false, never supplied by renderer', async () => {
  const c = setup(async () => false);
  await c.act('confirm'); assert.deepEqual(c.calls[0], ['approve', { nativeDecision: false }]);
  await c.ipc.close();
});
