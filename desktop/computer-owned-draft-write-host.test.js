'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const { createComputerOwnedDraftHost } = require('./computer-owned-draft-host');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const ref = n => n.toString(16).padStart(48, '0'), filePath = 'D:\\synthetic-only\\new.txt';
const tick = () => new Promise(r => setImmediate(r));
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve }; };
function fixture() {
  const event = { senderFrame: {} }, events = [], calls = [], timers = new Map(); let clock = 1000, serial = 0, live = true;
  const hooks = { pick: () => filePath, confirm: () => true,
    inspect: a => ({ kind: 'new-local-text', path: a.filePath, parentIdentity: 'a'.repeat(64), exists: false, reparse: false }),
    write: async a => { assert.equal(await a.authorizeCommit(), true); return { status: 'saved', saved: true, textSha256: a.draft.textSha256, utf8Bytes: a.draft.utf8Bytes }; } };
  const deps = { trusted: e => e === event, available: () => live, busy: () => false, confirm: () => true, publish: x => events.push(x),
    selectDestination: () => filePath, confirmSave: () => true,
    selectWriteDestination: a => { calls.push(['pick', a]); return hooks.pick(a); },
    inspectDestination: a => { calls.push(['inspect', a]); return hooks.inspect(a); },
    confirmWrite: a => { calls.push(['confirm', a]); return hooks.confirm(a); },
    write: a => { calls.push(['write', a]); return hooks.write(a); },
    now: () => clock, setTimer: (fn, ms) => { const id = ++serial; timers.set(id, { fn, at: clock + ms }); return id; }, clearTimer: id => timers.delete(id) };
  const host = createComputerOwnedDraftHost(deps);
  return { host, event, events, hooks, calls, deps, timers, close: () => host.cancel(),
    advance: x => { clock = x; for (const [id, t] of [...timers]) if (t.at <= x && timers.has(id)) { timers.delete(id); t.fn(); } },
    unavailable: () => { live = false; },
    async start(maxSteps = 10) { const row = await host.start(event, { maxSteps, maxDurationSeconds: 120 }); assert.equal(row.ok, true);
      return host.edit(event, { requestId: ref(90), draftRef: row.draft.draftRef, expectedVersion: 0, text: '<b>完整新文稿🐳</b>' }).draft; },
    select: d => host.selectWrite(event, { draftRef: d.draftRef, expectedVersion: d.version }),
    save: p => host.saveFile(event, { draftRef: p.draft.draftRef, saveRef: p.saveRef, expectedVersion: p.draft.version }) };
}
test('A4b unique host confirms new WRITE with full body/path/version, shared budget and metadata-only receipt', async t => {
  const h = fixture(); t.after(h.close); const p = await h.select(await h.start());
  assert.equal(p.mode, 'write'); assert.equal(p.parentIdentity, undefined); assert.equal(p.saved, false);
  assert.equal(h.calls.some(c => c[0] === 'write'), false);
  const result = await h.save(p); assert.equal(result.saved, true); assert.equal(result.status, 'saved');
  const consent = h.calls.find(c => c[0] === 'confirm')[1]; assert.equal(consent.writesFile, true); assert.equal(consent.overwrite, false);
  assert.equal(consent.draft.text, p.draft.text); assert.equal(consent.path, filePath);
  const native = h.calls.find(c => c[0] === 'write')[1]; assert.equal(native.parentIdentity, 'a'.repeat(64));
  assert.equal(h.host.state(h.event).steps, 2); assert.equal(h.host.state(h.event).writeAvailable, false);
  assert.equal((await h.save(p)).ok, false); assert.equal((await h.select(p.draft)).status, 'unavailable');
  assert.equal(JSON.stringify([h.events, h.host.state(h.event), result]).includes(filePath), false);
  assert.equal(JSON.stringify([h.events, result]).includes(p.draft.text), false);
  h.close(); assert.equal(h.timers.size, 0); assert.equal(h.host.state(h.event).saveStatus, 'saved');
});
test('A4b CHECK candidate cannot save; WRITE candidate cannot be consumed by old check IPC', async t => {
  const h = fixture(); t.after(h.close); const d = await h.start();
  const check = await h.host.selectSave(h.event, { draftRef: d.draftRef, expectedVersion: d.version });
  assert.equal((await h.save(check)).ok, false);
  assert.equal((await h.host.confirmCheck(h.event, { draftRef: d.draftRef, saveRef: check.saveRef, expectedVersion: d.version })).saved, false);
  const write = await h.select(d); assert.equal(write.ok, true);
  assert.equal((await h.host.confirmCheck(h.event, { draftRef: d.draftRef, saveRef: write.saveRef, expectedVersion: d.version })).ok, false);
  assert.equal((await h.save(write)).saved, true);
});
test('A4b missing WRITE deps and forged frame/path/body/approval fields cause zero writer calls', async t => {
  const h = fixture(); t.after(h.close); const d = await h.start(); const p = await h.select(d);
  for (const raw of [{ draftRef: d.draftRef, saveRef: p.saveRef, expectedVersion: d.version, approved: true },
    { draftRef: d.draftRef, saveRef: p.saveRef, expectedVersion: d.version, filePath },
    { draftRef: d.draftRef, saveRef: ref(12), expectedVersion: d.version },
    { draftRef: d.draftRef, saveRef: p.saveRef, expectedVersion: 0 }]) assert.equal((await h.host.saveFile(h.event, raw)).ok, false);
  assert.equal((await h.host.saveFile({ senderFrame: h.event.senderFrame }, { draftRef: d.draftRef, saveRef: p.saveRef, expectedVersion: d.version })).ok, false);
  assert.equal(h.calls.some(c => c[0] === 'write'), false);
  for (const k of ['selectWriteDestination', 'confirmWrite', 'write']) {
    const host = createComputerOwnedDraftHost({ ...h.deps, [k]: null }); t.after(() => host.cancel());
    const s = await host.start(h.event, { maxSteps: 10, maxDurationSeconds: 120 });
    assert.equal(s.writeAvailable, false); assert.equal((await host.selectWrite(h.event, { draftRef: s.draft.draftRef, expectedVersion: 0 })).status, 'unavailable');
  }
});
test('A4b reviewed parent replacement is rejected BEFORE new consent; review expiry bounds native deadline', async t => {
  for (const change of [true, false]) {
    const h = fixture(); t.after(h.close); const p = await h.select(await h.start());
    if (change) h.hooks.inspect = a => ({ kind: 'new-local-text', path: a.filePath, parentIdentity: 'b'.repeat(64), exists: false, reparse: false });
    else h.advance(60999);
    const result = await h.save(p);
    if (change) { assert.equal(result.status, 'rejected'); assert.equal(h.calls.some(c => c[0] === 'confirm'), false); }
    else { assert.equal(result.saved, true); assert.equal(h.calls.find(c => c[0] === 'write')[1].expiresAtMs, 61000); }
  }
});
test('A4b denial and exhausted budget have zero writes and no publisher reconstruction', async t => {
  for (const mode of ['deny', 'budget']) {
    const h = fixture(); t.after(h.close); const p = await h.select(await h.start(mode === 'budget' ? 1 : 10));
    if (mode === 'deny') h.hooks.confirm = () => false;
    assert.equal((await h.save(p)).status, 'rejected'); assert.equal(h.calls.some(c => c[0] === 'write'), false);
    assert.equal((await h.select(p.draft)).status, 'unavailable'); assert.equal(h.host.state(h.event).steps, 1);
  }
});
test('A4b edits/end/hide/expiry during confirmation defeat late consent without native writes', async t => {
  for (const mode of ['edit', 'discard', 'end', 'hide', 'expiry']) {
    const h = fixture(); t.after(h.close); const p = await h.select(await h.start()), wait = deferred(); h.hooks.confirm = () => wait.promise;
    const saving = h.save(p); await tick();
    if (mode === 'edit') h.host.edit(h.event, { requestId: ref(91), draftRef: p.draft.draftRef, expectedVersion: p.draft.version, text: 'different' });
    if (mode === 'discard') h.host.discardCheck(h.event, { draftRef: p.draft.draftRef });
    if (mode === 'end') h.close(); if (mode === 'hide') { h.unavailable(); h.host.state(h.event); } if (mode === 'expiry') h.advance(61000);
    assert.equal((await saving).saved, false); wait.resolve(true); await tick(); assert.equal(h.calls.some(c => c[0] === 'write'), false);
  }
});
test('A4b issued unknown/cancelled writer terminates task; outstanding dependency retains busy until real settle', async t => {
  const h = fixture(); t.after(h.close); const p = await h.select(await h.start()), wait = deferred(); h.hooks.write = () => wait.promise;
  const saving = h.save(p); await tick(); h.close(); assert.equal((await saving).status, 'uncertain');
  assert.equal(h.host.state(h.event).active, false); assert.equal(h.host.state(h.event).saveStatus, 'uncertain');
  assert.equal(h.host.isBusy(), true);
  assert.equal((await h.host.start(h.event, { maxSteps: 10, maxDurationSeconds: 120 })).status, 'busy');
  wait.resolve({ status: 'saved', saved: true, textSha256: p.draft.textSha256, utf8Bytes: p.draft.utf8Bytes }); await tick();
  assert.equal(h.host.isBusy(), false); assert.equal(h.host.state(h.event).saveStatus, 'uncertain'); assert.equal(h.timers.size, 0);
});
test('A4b malformed saved receipt and native throw stop subsequent task work and never retry', async t => {
  for (const mode of ['hash', 'throw']) {
    const h = fixture(); t.after(h.close); const p = await h.select(await h.start());
    h.hooks.write = () => { if (mode === 'throw') throw Error('private'); return { status: 'saved', saved: true, textSha256: 'b'.repeat(64), utf8Bytes: p.draft.utf8Bytes }; };
    assert.equal((await h.save(p)).status, 'uncertain'); assert.equal(h.host.state(h.event).active, false);
    assert.equal((await h.save(p)).ok, false); assert.equal(h.calls.filter(c => c[0] === 'write').length, 1);
  }
});
test('A4b actual main has distinct default-deny WRITE prompt/fixed helper and retains child lifetime gate after cancellation', async t => {
  const event = { senderFrame: {} }, messages = []; let settle;
  const c = { createComputerOwnedDraftHost, ownedDraftModelTransport: { isBusy: () => false }, isTrustedMainFrame: e => e === event,
    quitting: false, systemScreenLocked: false, dataMigrationInProgress: false, computerNativeDialogDepth: 0,
    mainWindow: { isDestroyed: () => false, isVisible: () => true, webContents: { send: () => {} } }, tray: null,
    activeComputerAssist: null, activeComputerWebTask: null, computerV2Entry: { isBusy: () => false }, activeScreenAssistRun: null,
    screenAnalysisRequestInProgress: false, screenCaptureInProgress: false, uiaActionInProgress: false, uiaScanInProgress: false, activeComputerTargetCapture: null,
    helperPath: x => 'fixed/' + x,
    inspectWindowsTextDestination: a => ({ kind: 'new-local-text', path: a.filePath, parentIdentity: 'a'.repeat(64), exists: false, reparse: false }),
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath }), showMessageBox: async (_w, p) => { messages.push(p); return { response: 0 }; } },
    writeWindowsOwnedText: (a, options) => { assert.equal(options.scriptPath, 'fixed/windows-owned-text-write.ps1'); options.onStarted(); settle = options.onSettled;
      return new Promise(resolve => a.signal.addEventListener('abort', () => resolve({ status: 'uncertain', saved: false }), { once: true })); } };
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  vm.runInNewContext(sliceBetween(source, 'const computerOwnedDraftHost = createComputerOwnedDraftHost(', '// R3e3b:') + '\nglobalThis.host=computerOwnedDraftHost;', c);
  t.after(() => { c.host.cancel(); settle?.(); });
  const d = (await c.host.start(event, { maxSteps: 10, maxDurationSeconds: 120 })).draft;
  const p = await c.host.selectWrite(event, { draftRef: d.draftRef, expectedVersion: d.version });
  const saving = c.host.saveFile(event, { draftRef: d.draftRef, saveRef: p.saveRef, expectedVersion: d.version }); await tick();
  const prompt = messages.at(-1); assert.equal(prompt.defaultId, 1); assert.equal(prompt.cancelId, 1);
  assert.match(prompt.message, /真正写盘/); assert.ok(prompt.detail.includes(filePath)); assert.ok(prompt.detail.includes(p.draft.textSha256));
  assert.match(prompt.detail, /明文临时稿/); c.host.cancel(); assert.equal((await saving).status, 'uncertain');
  assert.equal(c.computerNativeDialogDepth, 1); assert.equal((await c.host.start(event, { maxSteps: 10, maxDurationSeconds: 120 })).status, 'busy');
  settle(); settle(); assert.equal(c.computerNativeDialogDepth, 0);
});
