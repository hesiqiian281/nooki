'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const { createComputerOwnedDraftHost } = require('./computer-owned-draft-host');
const { createComputerOwnedDraftTransport } = require('./computer-owned-draft-transport');
const { registerComputerOwnedDraftIpc } = require('./computer-owned-draft-ipc');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const recipient = { configured: true, recipient: 'https://fixture.example', model: 'fixture-text', revision: 'b'.repeat(64) };
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve }; };
const tick = () => new Promise(r => setImmediate(r));
function fixture() {
  const event = { senderFrame: {} }, dialogs = [], transfers = [], handlers = new Map(), notices = [];
  const hooks = { confirm: () => ({ response: 0 }), turn: raw => transfers.length === 1
    ? { tool: 'owned_draft_append', arguments: { expectedVersion: raw.draft.version, text: '合成文稿' } }
    : { tool: 'owned_draft_finish', arguments: { expectedVersion: raw.draft.version } } };
  const pinned = { origin: 'http://127.0.0.1:18181', token: 'fixture-token', epoch: 'fixture-1' };
  const transport = createComputerOwnedDraftTransport({ getBackend: () => pinned,
    fetchImpl: async (url, options) => {
      let value;
      if (url.endsWith('/recipient')) value = { ok: true, recipient };
      else if (url.endsWith('/control')) value = { ok: true, known: true, settling: false };
      else { const raw = JSON.parse(options.body).request; transfers.push(raw); value = { ok: true, action: await hooks.turn(raw, options) }; }
      return new Response(JSON.stringify(value));
    } });
  const c = { createComputerOwnedDraftHost, ownedDraftModelTransport: transport, isTrustedMainFrame: e => e === event,
    quitting: false, systemScreenLocked: false, dataMigrationInProgress: false,
    mainWindow: { isDestroyed: () => false, isVisible: () => true, webContents: { send: (_, payload) => notices.push(payload) } },
    computerNativeDialogDepth: 0, activeComputerAssist: null, activeComputerWebTask: null,
    computerV2Entry: { isBusy: () => false }, activeScreenAssistRun: null, screenAnalysisRequestInProgress: false,
    screenCaptureInProgress: false, uiaActionInProgress: false, uiaScanInProgress: false, activeComputerTargetCapture: null, tray: null,
    helperPath: p => 'fixture/' + p,
    inspectWindowsTextDestination: async a => ({ kind: 'new-local-text', path: a.filePath, parentIdentity: 'c'.repeat(64), exists: false, reparse: false }),
    writeWindowsOwnedText: async a => ({ status: 'saved', saved: true, textSha256: a.draft.textSha256, utf8Bytes: a.draft.utf8Bytes }),
    dialog: { showMessageBox: async (_, options) => { dialogs.push(options); return hooks.confirm(options); },
      showSaveDialog: async () => ({ canceled: false, filePath: 'D:\\synthetic-only\\new.txt' }) } };
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  vm.runInNewContext(sliceBetween(source, 'const computerOwnedDraftHost = createComputerOwnedDraftHost(', '// R3e3b:') + '\nglobalThis.host = computerOwnedDraftHost;', c);
  registerComputerOwnedDraftIpc({ handle: (name, fn) => handlers.set(name, fn) }, c.host);
  return { c, host: c.host, event, hooks, transfers, dialogs, notices, transport,
    start: () => handlers.get('computer:owned-draft-start-model')(event, { maxSteps: 5, maxDurationSeconds: 120, task: '合成任务' }),
    generate: draft => handlers.get('computer:owned-draft-generate')(event, { draftRef: draft.draftRef }),
    stop: draft => handlers.get('computer:owned-draft-stop-generation')(event, { draftRef: draft.draftRef }),
    close: () => c.host.cancel(), pinned };
}

test('A5 actual MAIN/native options + trusted IPC + real host/ledger/agent + synthetic transport generate one shared draft', async t => {
  const h = fixture(); t.after(h.close); const started = await h.start();
  assert.equal(started.mode, 'model'); assert.equal(h.transfers.length, 0);
  const result = await h.generate(started.draft);
  assert.equal(result.status, 'completed'); assert.equal(result.appends, 1);
  const draft = h.host.preview(h.event, { draftRef: started.draft.draftRef });
  assert.equal(draft.draft.text, '合成文稿'); assert.equal(draft.steps, 2); assert.equal(draft.state, 'ready');
  assert.equal(h.dialogs.length, 2);
  assert.match(h.dialogs[1].detail, /合成任务[\s\S]*https:\/\/fixture.example[\s\S]*fixture-text/);
  assert.equal(h.dialogs[1].defaultId, 1); assert.equal(h.dialogs[1].cancelId, 1);
  assert.equal(h.transfers.length, 2); assert.equal(h.transfers[1].draft.text, '合成文稿');
  assert.doesNotMatch(JSON.stringify(h.notices), /合成任务|合成文稿|fixture-token/);
  assert.equal((await h.generate(started.draft)).ok, false); // No second generation/reauthorization.
  assert.equal(h.host.state(h.event).modelSettling, false);
  const selected = await h.host.selectWrite(h.event, { draftRef: started.draft.draftRef, expectedVersion: 1 });
  assert.equal(selected.mode, 'write'); assert.equal(h.dialogs.length, 2);
  const saved = await h.host.saveFile(h.event, { draftRef: started.draft.draftRef, saveRef: selected.saveRef, expectedVersion: 1 });
  assert.equal(saved.status, 'saved'); assert.equal(h.dialogs.length, 3); assert.match(h.dialogs[2].message, /真正写盘/);
});

test('A5 local-only task cannot generate; foreign sender and injected task/ref/path cannot acquire model permission', async t => {
  const h = fixture(); t.after(h.close);
  const local = await h.host.start(h.event, { maxSteps: 5, maxDurationSeconds: 120 });
  assert.equal((await h.generate(local.draft)).ok, false); assert.equal(h.transfers.length, 0);
  h.close();
  const started = await h.start();
  assert.equal((await h.host.generate({ senderFrame: {} }, { draftRef: started.draft.draftRef })).ok, false);
  assert.equal((await h.host.generate(h.event, { draftRef: started.draft.draftRef, approved: true })).ok, false);
  assert.equal((await h.host.startModel(h.event, { maxSteps: 5, maxDurationSeconds: 120, task: 'x', path: 'x' })).ok, false);
  assert.equal(h.transfers.length, 0);
});

test('A5 default-deny native model permission false or truthy response does not send a turn', async t => {
  for (const response of [1, '0', true]) {
    const h = fixture(); t.after(h.close); const started = await h.start();
    h.hooks.confirm = () => ({ response });
    assert.equal((await h.generate(started.draft)).status, 'denied');
    assert.equal(h.transfers.length, 0); assert.equal(h.host.preview(h.event, { draftRef: started.draft.draftRef }).draft.text, '');
  }
});

test('A5 stop retains human draft, ignores late model append and holds global busy through actual transport settlement', async t => {
  const h = fixture(); t.after(h.close); const wait = deferred(), entered = deferred();
  h.hooks.turn = async () => { entered.resolve(); return wait.promise; };
  const started = await h.start(), pending = h.generate(started.draft);
  await entered.promise;
  const stopped = h.stop(started.draft); assert.equal(stopped.ok, true);
  assert.equal((await pending).status, 'cancelled');
  assert.equal(h.host.state(h.event).modelSettling, true);
  const edited = h.host.edit(h.event, { requestId: 'd'.repeat(48), draftRef: started.draft.draftRef, expectedVersion: 0, text: '人工接管' });
  assert.equal(edited.ok, true);
  assert.equal((await h.host.selectWrite(h.event, { draftRef: started.draft.draftRef, expectedVersion: 1 })).status, 'busy');
  h.close(); assert.equal((await h.start()).status, 'busy');
  wait.resolve({ tool: 'owned_draft_append', arguments: { expectedVersion: 0, text: '迟到正文' } });
  await tick(); await tick();
  assert.equal(h.host.state(h.event).settling, false); assert.equal(h.host.isBusy(), false);
});

test('A5 cancellation during model native permission preserves actual native dialog gate, late acceptance cannot send', async t => {
  const h = fixture(); t.after(h.close); const started = await h.start(), wait = deferred();
  h.hooks.confirm = () => wait.promise;
  const pending = h.generate(started.draft); await tick();
  assert.equal(h.c.computerNativeDialogDepth, 1); h.close();
  assert.equal((await pending).status, 'cancelled'); assert.equal((await h.start()).status, 'busy');
  wait.resolve({ response: 0 }); await tick();
  assert.equal(h.transfers.length, 0); assert.equal(h.c.computerNativeDialogDepth, 0); assert.equal(h.host.isBusy(), false);
});

test('A5 reserve save step, initial human-edited draft refused and sensitive body stays out of metadata', async t => {
  const h = fixture(); t.after(h.close);
  const started = await h.host.startModel(h.event, { maxSteps: 2, maxDurationSeconds: 120, task: '合成任务' });
  assert.equal((await h.generate(started.draft)).status, 'step_limit'); assert.equal(h.transfers.length, 0);
  h.close(); const next = await h.start();
  h.host.edit(h.event, { requestId: 'd'.repeat(48), draftRef: next.draft.draftRef, expectedVersion: 0, text: '人工正文' });
  assert.equal((await h.generate(next.draft)).status, 'conflict'); assert.equal(h.transfers.length, 0);
});
