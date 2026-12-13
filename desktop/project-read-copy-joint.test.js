'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { EventEmitter } = require('node:events');
const parents = require('./local-code-parent');
const { createOwnedCopyReadSessionForTest } = require('./project-read-copy-session');
const { createOwnedProjectReadSessionForTest } = require('./project-read-owned-session');
const { createOwnedCopyNativePortForTest, installedProjectPython } = require('./project-read-native-port');
const { createOwnedCopyReadHostForTest } = require('./project-read-owned-host');
const { installOwnedCopyReadIPCForTest, STATE, ACTION } = require('./project-read-owned-ipc');
const { createOwnedCodeJournalForTest } = require('./local-code-journal');
const fs = require('node:fs'), path = require('node:path');
const binding = () => ({ runId: '1'.repeat(48), parentRef: '2'.repeat(48), rootRef: '3'.repeat(48), rootVersion: 'copy-v1', recipientVersion: 'local-only-v1', generation: 1 });
function parent() {
  const b = binding(), controller = new AbortController();
  const p = parents.createOwnedNativeCodeParentForTest({ enabled: true, intent: { version: 'synthetic-code-intent-v1', operation: 'read-owned-native' },
    binding: b, current: () => ({ binding: b }), signal: controller.signal, deadline: performance.now()/1000+20, expiresAtMs: Date.now()+20000 });
  return { p, b, controller };
}
const zero = () => ({ readBytes: 0, readBytesUnknown: false, physicalReadUpperBound: 0, readCalls: 0,
  openAttempts: 0, cleanupPending: false, captureId: null, manifestId: null });
const event = (expiresAtMs, stage = 'selection_started') => ({ contractVersion: 'cooperative-local-copy-v1', selectionRef: '4'.repeat(48),
  manifestDigest: stage === 'selection_started' ? null : '5'.repeat(64), stage, expiresAtMs, localOnly: true });

test('T2-C all explicit factories default off, never loading a worker or opening a root', () => {
  for (const factory of [createOwnedCopyReadSessionForTest, createOwnedCopyNativePortForTest, createOwnedCopyReadHostForTest, installOwnedCopyReadIPCForTest]) {
    assert.equal(factory(), null); assert.throws(() => factory({ enabled: 1 }));
  }
  assert.throws(() => createOwnedCopyReadSessionForTest({ enabled: true, parent: { source: 'synthetic-code-parent-v1' } }));
});
for (const first of ['owned-pr3-v1', 'cooperative-local-copy-v1']) test('T2-C original parent cannot be rebound across contracts after '+first, () => {
  const { p } = parent();
  parents.claimOwnedNativeSessionForTest(p, first);
  for (const other of ['owned-pr3-v1', 'cooperative-local-copy-v1']) assert.throws(() => parents.claimOwnedNativeSessionForTest(p, other));
  assert.equal(parents.closeSyntheticCodeParent(p).cleanup, 'complete');
  assert.throws(() => parents.claimOwnedNativeSessionForTest(p, first));
});
test('T2-C original journal durably records metadata while same action remains pending, without minting budget', () => {
  const { p } = parent(); parents.claimOwnedNativeSessionForTest(p, 'cooperative-local-copy-v1');
  const step = parents.reserveOwnedNativeStepForTest(p), expires = parents.ownedNativeParentLimitsForTest(p).expiresAtMs;
  assert.equal(parents.recordOwnedNativeCopyEventForTest(p, event(expires)), true);
  assert.equal(parents.syntheticCodeParentStatus(p).used, 1);
  parents.settleOwnedNativeStepForTest(p, step, zero());
  assert.equal(parents.recordOwnedNativeCopyEventForTest(p, event(expires, 'metadata_ready')), true);
  assert.equal(parents.closeSyntheticCodeParent(p).cleanup, 'complete');
  const raw = parents.inspectSyntheticCodeJournalForTest(p).bytes.toString('utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(raw.map(r => r.stage), ['reserved', 'recorded', 'settled', 'recorded', 'closing']);
  assert.equal(raw.at(-1).actionsUsed, 1);
});
test('T2-C journal metadata rejects body, path, fake stage, wrong contract or approval without digest', () => {
  const { p } = parent(), expires = parents.ownedNativeParentLimitsForTest(p).expiresAtMs;
  for (const change of [{ rootPath: 'D:\\user' }, { body: 'untrusted' }, { stage: 'submitted' }, { contractVersion: 'old' }, { stage: 'approved' }]) {
    const journal = createOwnedCodeJournalForTest({ enabled: true });
    journal.append({ requestId: '6'.repeat(48), sequence: 1, operation: 'query', stage: 'reserved', code: 'started', actionsUsed: 0 });
    assert.throws(() => journal.append({ requestId: '7'.repeat(48), sequence: 1, operation: 'cooperative_copy', stage: 'recorded',
      code: 'synthetic_result', actionsUsed: 1, copyEvent: { ...event(expires), ...change } }));
    journal.close();
  }
  parents.closeSyntheticCodeParent(p);
});
for (const change of ['duplicate', 'expiry', 'selection', 'digest']) test('T2-C original audit rejects stage replay or context replacement: '+change, () => {
  const { p } = parent(); parents.claimOwnedNativeSessionForTest(p, 'cooperative-local-copy-v1');
  const expires = parents.ownedNativeParentLimitsForTest(p).expiresAtMs;
  const step = parents.reserveOwnedNativeStepForTest(p);
  parents.recordOwnedNativeCopyEventForTest(p, event(expires)); parents.settleOwnedNativeStepForTest(p, step, zero());
  parents.recordOwnedNativeCopyEventForTest(p, event(expires, 'metadata_ready'));
  const next = event(expires, 'approved');
  if (change === 'duplicate') next.stage = 'metadata_ready';
  if (change === 'expiry') next.expiresAtMs++;
  if (change === 'selection') next.selectionRef = '9'.repeat(48);
  if (change === 'digest') next.manifestDigest = '9'.repeat(64);
  assert.throws(() => parents.recordOwnedNativeCopyEventForTest(p, next));
  assert.equal(parents.closeSyntheticCodeParent(p).cleanup, 'complete');
});

function ipcSetup(confirm) {
  const contents = new EventEmitter(), frame = { parent: null, processId: 5, routingId: 7, url: 'file:///own.html' };
  contents.mainFrame = frame; contents.isDestroyed = () => false;
  const window = { webContents: contents, isDestroyed: () => false }, handlers = new Map(), calls = [];
  const state = { phase: 'awaiting_confirmation', source: 'fixed-owned-cooperative-copy', expiresAtMs: Date.now()+30000,
    confirmation: { contractVersion: 'cooperative-local-copy-v1', metadataDigest: '8'.repeat(64), files: [{ relative: 'src/a.js', byteCount: 25 }] } };
  const host = { state: () => state, command: async (...args) => { calls.push(args); return {}; }, close: async () => { calls.push(['close']); state.phase = 'closed'; } };
  const ipcMain = { handle: (k, fn) => handlers.set(k, fn), removeHandler: k => handlers.delete(k) };
  const ipc = installOwnedCopyReadIPCForTest({ enabled: true, window, ipcMain, host, confirmRead: confirm, pageURL: frame.url });
  const e = { sender: contents, senderFrame: frame };
  const get = () => handlers.get(STATE)(e, {});
  const act = (operation, args = {}, origin = e) => handlers.get(ACTION)(origin, { documentRef: get().state.documentRef, operation, arguments: args });
  return { state, contents, frame, e, ipc, calls, act, handlers };
}
test('T2-C native host confirms exact contract/digest, renderer cannot provide approval or paths', async () => {
  const c = ipcSetup(async d => ({ accepted: true, contractVersion: d.contractVersion, metadataDigest: d.metadataDigest }));
  for (const [op, args] of [['confirm', { accepted: true }], ['select', { rootPath: 'D:\\user' }], ['write', {}]]) assert.equal((await c.act(op, args)).ok, false);
  assert.equal((await c.act('confirm', {}, { ...c.e, senderFrame: { ...c.frame } })).ok, false);
  await c.act('confirm');
  assert.deepEqual(c.calls[0], ['approve', { nativeDecision: true, contractVersion: 'cooperative-local-copy-v1', metadataDigest: '8'.repeat(64) }]);
  await c.ipc.close();
});
for (const decision of [true, { accepted: true, contractVersion: 'old', metadataDigest: '8'.repeat(64) },
  { accepted: true, contractVersion: 'cooperative-local-copy-v1', metadataDigest: '9'.repeat(64) }]) {
  test('T2-C bare/mismatched native confirmation cannot reach parent: '+JSON.stringify(decision), async () => {
    const c = ipcSetup(async () => decision);
    const rejected = await c.act('confirm');
    assert.equal(rejected.ok, false); assert.equal(rejected.code, 'approval_invalid');
    assert.equal(c.calls.some(r => r[0] === 'approve'), false); await c.ipc.close();
  });
}
test('T2-C late agreement after cancel is burned and original frame navigation retires host', async () => {
  let resolve; const c = ipcSetup(() => new Promise(r => { resolve = r; }));
  const pending = c.act('confirm');
  await c.act('cancel'); resolve({ accepted: true, ...c.state.confirmation });
  assert.equal((await pending).ok, false);
  assert.equal(c.calls.some(r => r[0] === 'approve'), false);
  c.contents.emit('did-start-navigation', {}, 'file:///other', false, true);
  await c.ipc.close(); assert.equal(c.handlers.size, 0);
});
test('T2-C real original parent session cannot be replaced by PR3, has no worker before selection and local wire excludes float clock', async () => {
  const { p, b, controller } = parent();
  const frame = { parent: null, detached: false, processId: 1, routingId: 1 }, contents = { mainFrame: frame };
  const auth = { window: { webContents: contents }, contents, frame, document: {}, generation: 1, processId: 1, routingId: 1, recipientRevision: 'local-only-v1' };
  const args = { enabled: true, parent: p, binding: b, authBinding: auth, currentAuth: () => auth,
    python: installedProjectPython(), signal: controller.signal, confirmLocalRead: async () => false };
  const session = createOwnedCopyReadSessionForTest(args);
  assert.equal(session.state().native.started, false);
  require('./local-code-channel').encode(session.state());
  assert.throws(() => createOwnedProjectReadSessionForTest(args));
  assert.equal((await session.close()).root, null);
});
test('T2-C ordinary startup and original strong worker do not load cooperative entries; hidden/cache roots stay denied', () => {
  const root = path.resolve(__dirname, '..');
  for (const name of ['desktop/main.js', 'desktop/source-launch.js', 'desktop/preload.js', 'engine/bot.py', 'scripts/fixtures/project-read-native-worker.py']) {
    assert(!/project[-_]read[-_]copy/.test(fs.readFileSync(path.join(root, name), 'utf8')));
  }
  const contract = require('./project-read-copy-contract');
  assert.equal(contract.rootAllowed('D:\\owned\\.runtime-cache\\copy', ['C:\\Users']), false);
  assert.equal(contract.rootAllowed('D:\\owned\\.git\\copy', ['C:\\Users']), false);
});
