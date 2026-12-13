'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createComputerOwnedDraftHost } = require('./computer-owned-draft-host');
const { registerComputerOwnedDraftIpc } = require('./computer-owned-draft-ipc');
const { isTrustedWebContentsFrame } = require('./ipc-trust');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const ref = n => n.toString(16).padStart(48, '0');
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve }; };
function harness() {
  let clock = 1000, timerId = 0, live = true, otherBusy = false, consents = 0;
  const timers = new Map(), events = [], main = { webContents: { id: 7, getURL: () => 'file:///app/index.html' }, isDestroyed: () => false };
  const event = { sender: { id: 7 }, senderFrame: { parent: null, url: main.webContents.getURL() } };
  const hooks = { consent: () => true };
  const args = { trusted: e => isTrustedWebContentsFrame(e, main), available: () => live, busy: () => otherBusy,
    confirm: options => { consents++; return hooks.consent(options); }, publish: row => events.push(row), now: () => clock,
    setTimer: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, at: clock + ms }); return id; }, clearTimer: id => timers.delete(id) };
  const host = createComputerOwnedDraftHost(args);
  return { host, args, event, main, events, timers, hooks, consentCount: () => consents,
    start: (raw = { maxSteps: 10, maxDurationSeconds: 120 }, e = event) => host.start(e, raw),
    edit: (draft, text, id = 10) => host.edit(event, { requestId: ref(id), draftRef: draft.draftRef, expectedVersion: draft.version, text }),
    advance(at) { clock = at; for (const [id, row] of [...timers]) if (row.at <= clock && timers.has(id)) { timers.delete(id); row.fn(); } },
    unavailable() { live = false; }, busy() { otherBusy = true; }, close: () => host.cancel() };
}
test('A2 host requires explicit authority, one singleton, and exact human limits', async t => {
  const h = harness(); t.after(h.close);
  for (const key of ['trusted', 'available', 'busy', 'confirm', 'publish']) assert.throws(() => createComputerOwnedDraftHost({ ...h.args, [key]: null }));
  for (const raw of [null, {}, [], { maxSteps: 0, maxDurationSeconds: 120 }, { maxSteps: 41, maxDurationSeconds: 120 },
    { maxSteps: 10, maxDurationSeconds: 601 }, { maxSteps: 10, maxDurationSeconds: 0 }, { maxSteps: '10', maxDurationSeconds: 120 },
    { maxSteps: 1.1, maxDurationSeconds: 120 }, { maxSteps: 10, maxDurationSeconds: 120, approved: true },
    { maxSteps: 10, maxDurationSeconds: 120, taskRef: ref(3) }, { maxSteps: 10, maxDurationSeconds: 120, text: 'private' }]) assert.equal((await h.start(raw)).ok, false);
  assert.equal(h.consentCount(), 0); assert.equal(h.host.isBusy(), false);
});
test('A2 rejects pet, console iframe, detached and foreign main frames before consent or body access', async t => {
  const h = harness(); t.after(h.close);
  const invalid = [null, { ...h.event, sender: { id: 8 } }, { ...h.event, senderFrame: { parent: {}, url: h.event.senderFrame.url } },
    { ...h.event, senderFrame: { parent: null, url: 'http://127.0.0.1:18181' } }, { ...h.event, senderFrame: null }];
  for (const event of invalid) assert.equal((await h.start(undefined, event)).ok, false);
  const result = await h.start(); h.edit(result.draft, 'private');
  for (const event of [...invalid, { ...h.event, senderFrame: { ...h.event.senderFrame } }]) {
    assert.equal(h.host.state(event).ok, false);
    assert.equal(h.host.preview(event, { draftRef: result.draft.draftRef }).ok, false);
    assert.equal(h.host.end(event, { draftRef: result.draft.draftRef }).ok, false);
    assert.equal(h.host.edit(event, { requestId: ref(40), draftRef: result.draft.draftRef, expectedVersion: 1, text: 'overwrite' }).ok, false);
  }
  assert.equal(h.host.preview(h.event, { draftRef: result.draft.draftRef }).draft.text, 'private');
});
test('A2 claim precedes native await, decline is terminal, late consent cannot resurrect cancelled task', async t => {
  const h = harness(); t.after(h.close); const wait = deferred(); h.hooks.consent = () => wait.promise;
  const first = h.start(); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.start()).status, 'busy'); assert.equal(h.consentCount(), 1);
  assert.equal(h.host.end(h.event, { draftRef: '' }).ok, true);
  wait.resolve(true); assert.equal((await first).ok, false); assert.equal(h.host.state(h.event).active, false);
  h.hooks.consent = () => false; assert.equal((await h.start()).ok, false); assert.equal(h.host.isBusy(), false);
  h.hooks.consent = () => true; const next = await h.start(); assert.equal(next.ok, true); assert.equal(next.draft.text, '');
});
test('A2 local draft preview, CAS human edits, metadata-only state/broadcasts and bounded expiry', async t => {
  const h = harness(); t.after(h.close); const row = await h.start();
  assert.equal(row.expiresAtMs, 121000); assert.equal(row.steps, 1); assert.equal(row.draft.version, 0);
  const edited = h.edit(row.draft, '<script>私有🐳</script>'); assert.equal(edited.ok, true);
  assert.equal(Object.hasOwn(edited.draft, 'text'), false); assert.equal(edited.draft.version, 1);
  assert.equal(h.edit(row.draft, 'stale', 11).status, 'conflict');
  assert.equal(h.host.preview(h.event, { draftRef: row.draft.draftRef }).draft.text, '<script>私有🐳</script>');
  assert.equal(JSON.stringify([h.host.state(h.event), h.events]).includes('私有'), false);
  assert.equal(h.host.state(h.event).steps, 1); h.advance(121000);
  assert.equal(h.host.state(h.event).active, false); assert.equal(h.timers.size, 0);
  assert.equal(h.host.preview(h.event, { draftRef: row.draft.draftRef }).ok, false);
  assert.equal(h.events.at(-1).active, false);
});
test('A2 cross-task refs, unknown fields, renderer source/path/identity cannot reach human editor', async t => {
  const h = harness(); t.after(h.close); const first = await h.start();
  const valid = { requestId: ref(10), draftRef: first.draft.draftRef, expectedVersion: 0, text: 'hello' };
  for (const raw of [{ ...valid, path: 'D:\\private.txt' }, { ...valid, source: 'model' }, { ...valid, approved: true },
    { ...valid, taskRef: first.draft.taskRef }, { ...valid, version: 0 }, { ...valid, draftRef: ref(99) }, { ...valid, requestId: 'bad' }]) assert.equal(h.host.edit(h.event, raw).ok, false);
  assert.equal(h.host.preview(h.event, { draftRef: first.draft.draftRef, approved: true }).ok, false);
  assert.equal(h.host.end(h.event, { draftRef: first.draft.draftRef, approved: true }).ok, false);
  h.host.cancel(); const next = await h.start(); assert.notEqual(next.draft.taskRef, first.draft.taskRef);
  assert.equal(h.host.edit(h.event, valid).ok, false); assert.equal(h.host.preview(h.event, { draftRef: first.draft.draftRef }).ok, false);
  assert.equal(h.host.preview(h.event, { draftRef: next.draft.draftRef }).draft.text, '');
});
test('A2 task budget, Unicode bytes, edit/replay ceilings are preserved through actual registry', async t => {
  const h = harness(); t.after(h.close); let row = await h.start({ maxSteps: 1, maxDurationSeconds: 600 });
  assert.equal(row.ok, true); assert.equal(h.edit(row.draft, '中'.repeat(22000)).ok, false);
  assert.equal(h.edit(row.draft, '\ud800').ok, false);
  for (let i = 0; i < 127; i++) { const result = h.edit(row.draft, String(i), 100 + i); assert.equal(result.ok, true); row.draft = result.draft; }
  assert.equal(h.edit(row.draft, 'overflow', 1000).ok, false);
  assert.equal(h.host.state(h.event).steps, 1);
  assert.equal(h.host.preview(h.event, { draftRef: row.draft.draftRef }).draft.text, '126');
});
test('A2 active revocation events cannot be undone; cancel is idempotent and invalidated refs stay retired', async t => {
  const h = harness(); t.after(h.close); const row = await h.start(); h.edit(row.draft, 'sensitive');
  h.host.invalidate(); h.host.invalidate(); assert.equal(h.host.isBusy(), false); assert.equal(h.timers.size, 0);
  const next = await h.start(); assert.equal(next.ok, true); assert.equal(next.draft.text, '');
  assert.equal(h.host.preview(h.event, { draftRef: row.draft.draftRef }).ok, false);
  h.unavailable(); assert.equal(h.host.state(h.event).active, false); assert.equal(h.timers.size, 0);
});
test('A2 unavailable/busy/throwing environment and late native confirmation fail closed without error leakage', async t => {
  for (const mode of ['unavailable', 'busy', 'throw', 'late']) {
    const h = harness(); t.after(h.close);
    if (mode === 'unavailable') h.unavailable();
    if (mode === 'busy') h.busy();
    if (mode === 'throw') h.hooks.consent = () => { throw Error('private path'); };
    if (mode === 'late') h.hooks.consent = () => { h.advance(61000); return true; };
    const result = await h.start(); assert.equal(result.ok, false); assert.equal(JSON.stringify(result).includes('private'), false);
    assert.equal(h.host.isBusy(), false); assert.equal(h.timers.size, 0);
  }
});
test('A2 terminal ledger stops at 128 tasks rather than evicting, creation limit does not grow indefinitely', async t => {
  const h = harness(); t.after(h.close);
  for (let i = 0; i < 128; i++) { assert.equal((await h.start()).ok, true); assert.equal(h.host.cancel(), true); }
  assert.equal((await h.start()).status, 'task_limit'); assert.equal(h.consentCount(), 128); assert.equal(h.timers.size, 0);
});
test('A5 host IPC has thirteen dedicated human controls, delegates sender unchanged; no append or raw executor', async t => {
  const h = harness(); t.after(h.close); const handlers = new Map();
  registerComputerOwnedDraftIpc({ handle: (key, callback) => handlers.set(key, callback) }, h.host);
  assert.equal(handlers.size, 13); assert.equal(handlers.has('computer:owned-draft-append-model'), false);
  assert.equal(handlers.has('computer:owned-draft-save-file'), true);
  assert.equal(handlers.has('computer:owned-draft-write-native'), false);
  const row = await handlers.get('computer:owned-draft-start')(h.event, { maxSteps: 10, maxDurationSeconds: 120 });
  const edit = handlers.get('computer:owned-draft-edit')(h.event, { requestId: ref(1), draftRef: row.draft.draftRef, expectedVersion: 0, text: 'from human' });
  assert.equal(edit.ok, true);
  assert.equal(handlers.get('computer:owned-draft-preview')({ ...h.event, sender: { id: 123 } }, { draftRef: row.draft.draftRef }).ok, false);
});
test('A2 main lifetime hooks, sole registry, native confirmation, preload boundaries and no model/native/write integration', () => {
  const main = fs.readFileSync(require.resolve('./main'), 'utf8'), preload = fs.readFileSync(require.resolve('./preload'), 'utf8');
  // createMainWindow 已搬进 desktop/app-windows.js（批次 4 第十三刀），窗口生命周期钩子
  // （did-start-loading / render-process-gone / hide / closed）跟着走了，源码级断言两份一起扫，
  // 与下面 pauseComputerAssist 那条同理。
  const appWindows = fs.readFileSync(require.resolve('./app-windows'), 'utf8'), lifetime = main + '\n' + appWindows;
  assert.equal((main.match(/createComputerOwnedDraftHost\(/g) || []).length, 1);
  for (const hook of ['did-start-loading', 'render-process-gone', 'hide', 'closed', 'lock-screen', 'before-quit']) {
    const at = lifetime.indexOf(`'${hook}'`); assert.ok(at >= 0); assert.match(lifetime.slice(at, at + 400), /computerOwnedDraftHost\.invalidate/);
  }
  assert.match(main, /buttons: \['创建临时草稿', '取消'\], defaultId: 1, cancelId: 1/);
  // pauseComputerAssist / cancelComputerAssist 已搬进 desktop/computer-assist-control.js（批次 4 第十一刀），
  // 这条源码级断言跟着指向新模块，并把搬出去的 deps. 前缀算进来。
  const control = fs.readFileSync(require.resolve('./computer-assist-control'), 'utf8');
  assert.match(control, /const ownedDraftCancelled = deps\.computerOwnedDraftHost.cancel\(reason\)/);
  assert.match(main, /结束并清空本地临时草稿/);
  const host = fs.readFileSync(require.resolve('./computer-owned-draft-host'), 'utf8');
  assert.doesNotMatch(host, /node:fs|node:child_process|fetch\(|writeFile|innerHTML|windows-/);
  assert.match(host, /appendModel: \(request, options\) => row.store.appendModel\(request, options\)/);
  assert.doesNotMatch(preload, /appendOwnedDraft|appendModel|createComputerOwnedDrafts/);
});
test('A2 actual main native confirmation forwards abort/default-deny, retains native gate until callback settles', async t => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'), wait = deferred(), calls = [];
  const event = { senderFrame: {} }; let options;
  const context = { createComputerOwnedDraftHost, ownedDraftModelTransport: { isBusy: () => false }, isTrustedMainFrame: e => e === event,
    quitting: false, systemScreenLocked: false, dataMigrationInProgress: false,
    mainWindow: { isDestroyed: () => false, isVisible: () => true, webContents: { send: (...args) => calls.push(args) } },
    computerNativeDialogDepth: 0, activeComputerAssist: null, activeComputerWebTask: null,
    computerV2Entry: { isBusy: () => false }, activeScreenAssistRun: null, screenAnalysisRequestInProgress: false,
    screenCaptureInProgress: false, uiaActionInProgress: false, uiaScanInProgress: false, activeComputerTargetCapture: null, tray: null,
    dialog: { showMessageBox: async (_window, value) => { options = value; return wait.promise; } } };
  const chunk = sliceBetween(source, 'const computerOwnedDraftHost = createComputerOwnedDraftHost(', '// R3e3b:');
  vm.runInNewContext(chunk + '\nglobalThis.host = computerOwnedDraftHost;', context);
  t.after(() => { context.host.cancel(); wait.resolve({ response: 1 }); });
  const pending = context.host.start(event, { maxSteps: 10, maxDurationSeconds: 120 });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(options?.signal); assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1);
  assert.equal(context.computerNativeDialogDepth, 1); context.host.cancel();
  assert.equal((await pending).ok, false); assert.equal(options.signal.aborted, true);
  assert.equal(context.computerNativeDialogDepth, 1);
  assert.equal((await context.host.start(event, { maxSteps: 10, maxDurationSeconds: 120 })).status, 'busy');
  wait.resolve({ response: 0 }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.computerNativeDialogDepth, 0); assert.equal(context.host.state(event).active, false);
  assert.equal(JSON.stringify(calls).includes('text'), false);
});
test('A2 actual v2 entry gate refuses owned draft without model or native preparation', () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  const gate = source.match(/  busy: (\(\) => Boolean\(computerOwnedDraftHost\.isBusy\(\)[\s\S]*?\)),\r?\n/)[1];
  const context = { computerOwnedDraftHost: { isBusy: () => true } };
  vm.runInNewContext('globalThis.blocked = ' + gate + ';', context);
  assert.equal(context.blocked(), true); // Early short circuit: no other native/model dependencies invoked.
});
