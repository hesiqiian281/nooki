'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const { createComputerOwnedDraftHost } = require('./computer-owned-draft-host');
const { registerComputerOwnedDraftIpc } = require('./computer-owned-draft-ipc');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const ref = n => n.toString(16).padStart(48, '0');
const path = 'D:\\synthetic-only\\新草稿.txt', parent = 'a'.repeat(64);
const tick = () => new Promise(r => setImmediate(r));
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve }; };
function harness() {
  let clock = 1000, id = 0, live = true, otherBusy = false;
  const timer = new Map(), event = { senderFrame: {} }, events = [], calls = [], hooks = {
    select: () => path, inspect: args => ({ kind: 'new-local-text', path: args.filePath, parentIdentity: parent, exists: false, reparse: false }),
    confirm: () => true,
  };
  const args = { trusted: e => e === event, available: () => live, busy: () => otherBusy, confirm: () => true,
    selectDestination: opts => { calls.push(['pick', opts]); return hooks.select(opts); },
    inspectDestination: opts => { calls.push(['inspect', opts]); return hooks.inspect(opts); },
    confirmSave: opts => { calls.push(['confirm', opts]); return hooks.confirm(opts); }, publish: s => events.push(s),
    now: () => clock, setTimer: (fn, ms) => { const key = ++id; timer.set(key, { fn, at: clock + ms }); return key; }, clearTimer: key => timer.delete(key) };
  const host = createComputerOwnedDraftHost(args);
  return { host, args, event, events, calls, hooks, timer, close: () => host.cancel(), busy: () => { otherBusy = true; },
    unavailable: () => { live = false; },
    advance(at) { clock = at; for (const [key, row] of [...timer]) if (row.at <= at && timer.has(key)) { timer.delete(key); row.fn(); } },
    async start(text = '中文🐳\n<script>完整正文</script>') {
      const made = await host.start(event, { maxSteps: 10, maxDurationSeconds: 120 }); assert.equal(made.ok, true);
      const edited = host.edit(event, { requestId: ref(++id + 20), draftRef: made.draft.draftRef, expectedVersion: 0, text });
      assert.equal(edited.ok, true); return edited.draft;
    },
    select: draft => host.selectSave(event, { draftRef: draft.draftRef, expectedVersion: draft.version }),
    check: row => host.confirmCheck(event, { draftRef: row.draft.draftRef, saveRef: row.saveRef, expectedVersion: row.draft.version }),
  };
}

test('A3b one task authorizer exposes full owner-only review then consumes a check, never a file write grant', async t => {
  const h = harness(); t.after(h.close); const draft = await h.start(), review = await h.select(draft);
  assert.equal(review.ok, true); assert.equal(review.saved, false); assert.equal(review.path, path); assert.equal(review.draft.text, '中文🐳\n<script>完整正文</script>');
  assert.equal(review.expiresAtMs, 61000); assert.equal(h.host.state(h.event).saveState, 'review');
  assert.deepEqual(await h.check(review), { ok: true, status: 'checked', saved: false });
  const native = h.calls.find(r => r[0] === 'confirm')[1]; assert.equal(native.path, path); assert.equal(native.draft.text, review.draft.text);
  assert.equal(native.writesFile, false); assert.equal(native.signal.aborted, true); // fence disposed after check
  assert.equal((await h.check(review)).ok, false); assert.equal((await h.select(draft)).status, 'unavailable');
  assert.equal(h.host.state(h.event).saveAvailable, false); assert.equal(h.host.state(h.event).steps, 1);
  assert.equal(JSON.stringify([h.events, h.host.state(h.event)]).includes(path), false);
  assert.equal(JSON.stringify([h.events, h.host.state(h.event)]).includes('完整正文'), false);
});
test('A3b picker/confirm contracts reject wrong frame, old ref, fake path/body/approval before native calls', async t => {
  const h = harness(); t.after(h.close); const draft = await h.start();
  const good = { draftRef: draft.draftRef, expectedVersion: draft.version };
  for (const raw of [null, {}, { ...good, approved: true }, { ...good, path }, { ...good, text: 'forged' }, { ...good, draftRef: ref(1) }])
    assert.equal((await h.host.selectSave(h.event, raw)).ok, false);
  assert.equal((await h.host.selectSave({ senderFrame: h.event.senderFrame }, good)).ok, false); assert.equal(h.calls.length, 0);
  const row = await h.select(draft), check = { ...good, saveRef: row.saveRef };
  for (const raw of [{ ...check, approved: true }, { ...check, path }, { ...check, expectedVersion: 0 }, { ...check, saveRef: ref(1) }])
    assert.equal((await h.host.confirmCheck(h.event, raw)).ok, false);
  assert.equal((await h.host.confirmCheck({ senderFrame: {} }, check)).ok, false); assert.equal(h.calls.some(r => r[0] === 'confirm'), false);
});
test('A3b optional missing save dependencies cannot become default authority', async t => {
  for (const key of ['selectDestination', 'inspectDestination', 'confirmSave']) {
    const h = harness(); t.after(h.close); const host = createComputerOwnedDraftHost({ ...h.args, [key]: undefined }); t.after(() => host.cancel());
    const row = await host.start(h.event, { maxSteps: 10, maxDurationSeconds: 120 }); assert.equal(row.ok, true);
    assert.equal(row.saveAvailable, false); assert.equal((await host.selectSave(h.event, { draftRef: row.draft.draftRef, expectedVersion: 0 })).status, 'unavailable');
    assert.equal(h.calls.length, 0);
  }
});
test('A3b single flight picker, cancellation and edited draft defeat late selection; original draft remains', async t => {
  for (const mode of ['discard', 'edit', 'cancel', 'invalidate']) {
    const h = harness(); t.after(h.close); const draft = await h.start(), wait = deferred(); h.hooks.select = () => wait.promise;
    const p = h.select(draft); await tick(); assert.equal((await h.select(draft)).status, 'busy');
    if (mode === 'edit') h.host.edit(h.event, { requestId: ref(100), draftRef: draft.draftRef, expectedVersion: 1, text: 'new text' });
    else if (mode === 'discard') assert.equal(h.host.discardCheck(h.event, { draftRef: draft.draftRef }).ok, true);
    else h.host[mode]();
    assert.equal((await p).ok, false); wait.resolve(path); await tick();
    assert.equal(h.calls.some(r => r[0] === 'inspect'), false);
    if (['edit', 'discard'].includes(mode)) assert.equal(h.host.preview(h.event, { draftRef: draft.draftRef }).ok, true);
  }
});
test('A3b edits and restoring original text revoke review even when content hash is identical', async t => {
  const h = harness(); t.after(h.close); const draft = await h.start(), review = await h.select(draft);
  h.host.edit(h.event, { requestId: ref(100), draftRef: draft.draftRef, expectedVersion: 1, text: 'temporary' });
  h.host.edit(h.event, { requestId: ref(101), draftRef: draft.draftRef, expectedVersion: 2, text: review.draft.text });
  assert.equal((await h.check(review)).ok, false); assert.equal(h.calls.some(r => r[0] === 'confirm'), false);
  const fresh = h.host.preview(h.event, { draftRef: draft.draftRef }).draft;
  const next = await h.select(fresh); assert.equal(next.ok, true); assert.notEqual(next.saveRef, review.saveRef);
});
test('A3b state expiration does not leak or retain expired confirmation; fresh position needs fresh consent', async t => {
  const h = harness(); t.after(h.close); const draft = await h.start(), review = await h.select(draft); h.advance(61000);
  assert.equal(h.host.state(h.event).saveState, 'invalid'); assert.equal((await h.check(review)).ok, false);
  const next = await h.select(draft); assert.equal(next.ok, true); assert.equal(next.expiresAtMs, 121000);
  assert.equal(h.calls.some(r => r[0] === 'confirm'), false);
});
test('A3b native denial/throw and directory changes are not re-confirmed automatically', async t => {
  for (const mode of ['deny', 'throw', 'changed']) {
    const h = harness(); t.after(h.close); const row = await h.select(await h.start());
    h.hooks.confirm = () => {
      if (mode === 'throw') throw Error('private path/body');
      if (mode === 'changed') h.hooks.inspect = args => ({ kind: 'new-local-text', path: args.filePath, parentIdentity: 'b'.repeat(64), exists: false, reparse: false });
      return mode !== 'deny';
    };
    const result = await h.check(row); assert.equal(result.ok, false); assert.equal(JSON.stringify(result).includes('private'), false);
    assert.equal((await h.check(row)).ok, false); assert.equal(h.calls.filter(r => r[0] === 'confirm').length, 1);
    assert.equal(h.host.preview(h.event, { draftRef: row.draft.draftRef }).ok, true);
  }
});
test('A3b revoke during ignored native confirm immediately stops; late answer has no grant/body resurrection', async t => {
  for (const mode of ['discard', 'end', 'expire']) {
    const h = harness(); t.after(h.close); const row = await h.select(await h.start()), wait = deferred();
    h.hooks.confirm = () => wait.promise; const p = h.check(row); await tick();
    if (mode === 'discard') h.host.discardCheck(h.event, { draftRef: row.draft.draftRef });
    else if (mode === 'end') h.host.end(h.event, { draftRef: row.draft.draftRef }); else h.advance(121000);
    assert.equal((await p).ok, false); wait.resolve(true); await tick();
    assert.equal(h.host.state(h.event).saveState === 'checked', false);
  }
});
test('A3b native picker has sixty-second/original task ceiling, busy gate remains external until actual native settle', async t => {
  const h = harness(); t.after(h.close); const draft = await h.start(), wait = deferred(); h.hooks.select = () => wait.promise;
  const p = h.select(draft); await tick(); h.advance(61000); assert.equal((await p).ok, false);
  assert.equal(h.calls[0][1].signal.aborted, true); wait.resolve(path); await tick(); assert.equal(h.calls.length, 1);
  h.busy(); assert.equal((await h.select(draft)).status, 'busy');
});
test('A3b authorizer is not recreated on failed prepare and 128 preparations cannot be bypassed in one task', async t => {
  const h = harness(); t.after(h.close); const draft = await h.start();
  for (let i = 0; i < 128; i++) { const row = await h.select(draft); assert.equal(row.ok, true); h.host.discardCheck(h.event, { draftRef: draft.draftRef }); }
  assert.equal((await h.select(draft)).ok, false); assert.equal(h.calls.some(r => r[0] === 'confirm'), false);
  assert.equal(h.host.preview(h.event, { draftRef: draft.draftRef }).ok, true);
});
test('A3b IPC returns check result only, never executor/grant/model tool; cleanup removes timers', async t => {
  const h = harness(); t.after(h.close); const handlers = new Map(); registerComputerOwnedDraftIpc({ handle: (key, value) => handlers.set(key, value) }, h.host);
  const draft = await h.start(); const row = await handlers.get('computer:owned-draft-select-save')(h.event, { draftRef: draft.draftRef, expectedVersion: draft.version });
  const result = await handlers.get('computer:owned-draft-confirm-check')(h.event, { draftRef: draft.draftRef, saveRef: row.saveRef, expectedVersion: row.draft.version });
  assert.deepEqual(Object.keys(result).sort(), ['ok', 'saved', 'status']);
  h.host.cancel(); assert.equal(h.timer.size, 0);
});

function actualMainFixture() {
  const calls = [], wait = deferred(), event = { senderFrame: {} };
  const context = { createComputerOwnedDraftHost, ownedDraftModelTransport: { isBusy: () => false }, isTrustedMainFrame: e => e === event,
    quitting: false, systemScreenLocked: false, dataMigrationInProgress: false,
    mainWindow: { isDestroyed: () => false, isVisible: () => true, webContents: { send: () => {} } },
    computerNativeDialogDepth: 0, activeComputerAssist: null, activeComputerWebTask: null, computerV2Entry: { isBusy: () => false },
    activeScreenAssistRun: null, screenAnalysisRequestInProgress: false, screenCaptureInProgress: false,
    uiaActionInProgress: false, uiaScanInProgress: false, activeComputerTargetCapture: null, tray: null,
    helperPath: name => `fixed/${name}`, inspectWindowsTextDestination: (args, opts) => { calls.push(['inspect', args, opts]); return { kind: 'new-local-text', path: args.filePath, parentIdentity: parent, exists: false, reparse: false }; },
    dialog: { showMessageBox: async (_w, opts) => { calls.push(['message', opts]); return { response: 0 }; },
      showSaveDialog: async (_w, opts) => { calls.push(['picker', opts]); return wait.promise; } } };
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  vm.runInNewContext(sliceBetween(source, 'const computerOwnedDraftHost = createComputerOwnedDraftHost(', '// R3e3b:') + '\nglobalThis.host = computerOwnedDraftHost;', context);
  return { context, calls, wait, event };
}
test('A3b actual main picker depth survives cancelled host until real picker settles; no production writes', async t => {
  const { context: c, calls, wait, event } = actualMainFixture(); t.after(() => { c.host.cancel(); wait.resolve({ canceled: true }); });
  const made = await c.host.start(event, { maxSteps: 10, maxDurationSeconds: 120 });
  const p = c.host.selectSave(event, { draftRef: made.draft.draftRef, expectedVersion: 0 }); await tick();
  assert.equal(c.computerNativeDialogDepth, 1); c.host.cancel(); assert.equal((await p).ok, false);
  assert.equal(c.computerNativeDialogDepth, 1); assert.equal((await c.host.start(event, { maxSteps: 10, maxDurationSeconds: 120 })).status, 'busy');
  wait.resolve({ canceled: false, filePath: path }); await tick(); assert.equal(c.computerNativeDialogDepth, 0);
  assert.equal(calls.some(r => r[0] === 'inspect'), false);
});
test('A3b actual main fixed helper, no-save picker and default-deny native confirmation match full review', async t => {
  const { context: c, calls, wait, event } = actualMainFixture(); t.after(() => c.host.cancel()); wait.resolve({ canceled: false, filePath: path });
  const made = await c.host.start(event, { maxSteps: 10, maxDurationSeconds: 120 });
  const row = await c.host.selectSave(event, { draftRef: made.draft.draftRef, expectedVersion: 0 }); assert.equal(row.ok, true);
  const result = await c.host.confirmCheck(event, { draftRef: row.draft.draftRef, saveRef: row.saveRef, expectedVersion: 0 }); assert.equal(result.ok, true);
  const prompt = calls.filter(r => r[0] === 'message').at(-1)[1]; assert.equal(prompt.defaultId, 1); assert.equal(prompt.cancelId, 1);
  assert.ok(prompt.signal); assert.ok(prompt.detail.includes(path)); assert.ok(prompt.detail.includes(row.draft.textSha256));
  assert.equal(calls.find(r => r[0] === 'inspect')[2].scriptPath, 'fixed/windows-text-destination.ps1');
  assert.match(calls.find(r => r[0] === 'picker')[1].title, /不保存/); assert.equal(result.saved, false); assert.equal(c.computerNativeDialogDepth, 0);
});
