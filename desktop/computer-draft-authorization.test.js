'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const crypto = require('node:crypto'), fs = require('node:fs');
const { getEventListeners } = require('node:events');
const { normalizeDraftEvidence, normalizeNewTextDestination, createComputerDraftAuthorizer } = require('./computer-draft-authorization');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const filePath = 'D:\\fixture\\待办.txt';
const empty = () => ({ rootHandle: '11', processId: 123, editorHandle: '12', documentId: '14',
  path: null, readOnly: false, codePage: 65001, modified: false, textSha256: hash(''), utf8Bytes: 0, utf16Length: 0 });
const dest = () => ({ kind: 'new-local-text', path: filePath, parentIdentity: hash('parent'), exists: false, reparse: false });
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
async function harness(options = {}) {
  const controller = new AbortController(), timers = new Map(); let clock = 1000, serial = 0;
  const state = { active: true, taskRef: 'a'.repeat(48), appRef: 'b'.repeat(48), generation: 1,
    snapshotToken: 'c'.repeat(48), policyRevision: 'd'.repeat(48), recipientRevision: 'e'.repeat(64) };
  const creation = { taskRef: state.taskRef, appRef: state.appRef, creationRef: 'f'.repeat(48),
    rootHandle: '11', processId: 123, editorHandle: '12', documentId: '14', previousDocumentId: '13' };
  const h = { controller, timers, state, creation, draft: empty(), destination: dest(),
    reads: 0, inspections: 0, confirmations: 0, verifications: 0, details: [], onVerify: null, onRead: null, onInspect: null, onConfirm: null };
  const args = { creation, expiresAtMs: 100000, signal: controller.signal, now: () => clock,
    getContext: () => state,
    setTimer: (fn, ms) => { const id = ++serial; timers.set(id, { fn, at: clock + ms }); return id; },
    clearTimer: id => timers.delete(id),
    verifyDraftScope: async (receipt, { signal }) => { h.verifications++;
      if (h.onVerify) return h.onVerify(receipt, signal); return true; },
    readDraft: async (receipt, { signal }) => { h.reads++; assert.ok(Object.isFrozen(receipt));
      if (h.onRead) return h.onRead(receipt, signal); return { ...h.draft }; },
    inspectDestination: async (path, { signal }) => { h.inspections++; assert.equal(path, filePath);
      if (h.onInspect) return h.onInspect(path, signal); return { ...h.destination }; },
    confirm: async (detail, { signal }) => { h.confirmations++; h.details.push(detail);
      if (h.onConfirm) return h.onConfirm(detail, signal); return true; }, ...options };
  h.args = args;
  h.tick = time => { clock = time; for (const [id, row] of [...timers]) if (row.at <= clock && timers.has(id)) { timers.delete(id); row.fn(); } };
  h.text = text => { h.draft = { ...h.draft, modified: true, textSha256: hash(text), utf8Bytes: Buffer.byteLength(text), utf16Length: text.length }; };
  h.fields = row => ({ saveRef: row.saveRef, requestId: '1'.repeat(48), appRef: state.appRef,
    generation: state.generation, snapshotToken: state.snapshotToken });
  h.auth = await createComputerDraftAuthorizer(args);
  return h;
}
async function prepared(h) {
  const row = await h.auth.prepareDestination(filePath); assert.ok(row); return h.fields(row);
}

test('B5b5a strict anonymous UTF-8 draft evidence rejects paths, read-only editors, content fields and impossible lengths', () => {
  assert.deepEqual(normalizeDraftEvidence(empty()), empty());
  for (const patch of [{ path: filePath }, { readOnly: true }, { codePage: 936 }, { text: 'private' },
    { editorHandle: 12 }, { documentId: '0' }, { processId: 0x100000000 }, { modified: 'false' },
    { utf8Bytes: -1 }, { utf8Bytes: 1048577 }, { utf16Length: 1 }, { textSha256: hash('other') }])
    assert.equal(normalizeDraftEvidence({ ...empty(), ...patch }), null);
  assert.equal(normalizeDraftEvidence([]), null);
});
test('B5b5a exact new text destinations deny existing/unknown/reparse/changed paths and non-local syntax', () => {
  assert.deepEqual(normalizeNewTextDestination(dest(), filePath), dest());
  for (const patch of [{ exists: true }, { exists: null }, { reparse: true }, { path: 'D:\\fixture\\other.txt' },
    { kind: 'file' }, { parentIdentity: '' }, { approved: true }])
    assert.equal(normalizeNewTextDestination({ ...dest(), ...patch }, filePath), null);
  for (const path of ['D:\\x.ps1', 'D:\\NUL.txt', 'D:\\x.txt:stream', '\\\\server\\x.txt', 'D:\\a\\..\\x.txt'])
    assert.equal(normalizeNewTextDestination({ ...dest(), path }, path), null);
});
test('B5b5a creation requires a private new-document receipt, task and empty initial native evidence', async () => {
  const base = await harness(); base.auth.revoke();
  for (const patch of [{ documentId: '13' }, { creationRef: '' }, { previousDocumentId: null }, { new: true }, { processId: -1 }])
    assert.equal(await createComputerDraftAuthorizer({ ...base.args, creation: { ...base.creation, ...patch } }), null);
  for (const patch of [{ documentId: '999' }, { modified: true }, { path: filePath },
    { textSha256: hash('hello'), utf8Bytes: 5, utf16Length: 5 }]) {
    const h = await harness({ readDraft: async () => ({ ...empty(), ...patch }) });
    assert.equal(h.auth, null); assert.equal(h.timers.size, 0);
    assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
  }
});
test('B5b5a draft checks bind new editor identity but allow owned text and a fresh frame before preparing save', async () => {
  const h = await harness(); h.text('今天：整理资料'); h.state.generation++; h.state.snapshotToken = '2'.repeat(48);
  const evidence = await h.auth.checkDraft(); assert.equal(evidence.textSha256, hash('今天：整理资料'));
  h.creation.documentId = '999'; // External receipt mutation cannot rebind the original editor.
  assert.equal((await h.auth.checkDraft()).documentId, '14');
  const request = await prepared(h); const grant = await h.auth.authorize(request); assert.ok(grant);
  const intent = await h.auth.take(grant, request); assert.ok(intent);
  assert.equal(intent.path, filePath); assert.equal(intent.overwrite, false);
  assert.equal(intent.taskRef, h.state.taskRef); assert.equal(intent.appRef, h.state.appRef);
  assert.equal(intent.creationRef, h.creation.creationRef); assert.equal(intent.policyRevision, h.state.policyRevision);
  assert.equal(intent.recipientRevision, h.state.recipientRevision);
  assert.equal(intent.draft.textSha256, evidence.textSha256);
  assert.equal(await h.auth.take(grant, request), null); h.auth.revoke();
});
test('B5b5a save proposal exposes only a ref while native confirmation binds exact path and immutable content version', async () => {
  const h = await harness(); h.text('你好');
  const row = await h.auth.prepareDestination(filePath);
  assert.deepEqual(Object.keys(row).sort(), ['kind', 'saveRef']); assert.match(row.saveRef, /^[a-f0-9]{48}$/);
  assert.ok(Object.isFrozen(row)); assert.equal(await h.auth.prepareDestination(filePath), null);
  const request = h.fields(row), grant = await h.auth.authorize(request);
  assert.deepEqual(Object.keys(grant), []); assert.ok(Object.isFrozen(grant));
  const detail = h.details[0]; assert.equal(detail.path, filePath); assert.equal(detail.overwrite, false);
  assert.equal(detail.draft.textSha256, hash('你好')); assert.equal(detail.draft.utf8Bytes, 6);
  assert.ok(Object.isFrozen(detail) && Object.isFrozen(detail.draft));
  assert.equal(detail.text, undefined); h.auth.revoke();
});
test('B5b5a forged/expanded/wrong-frame requests cannot obtain native consent or replay an approval', async () => {
  for (const mode of ['grant', 'path', 'approved', 'request', 'generation', 'snapshot', 'app', 'ref', 'array']) {
    const h = await harness(), request = await prepared(h), grant = await h.auth.authorize(request);
    const changed = { ...request };
    if (mode === 'path') changed.path = filePath;
    if (mode === 'approved') changed.approved = true;
    if (mode === 'request') changed.requestId = '2'.repeat(48);
    if (mode === 'generation') changed.generation++;
    if (mode === 'snapshot') changed.snapshotToken = '2'.repeat(48);
    if (mode === 'app') changed.appRef = '2'.repeat(48);
    if (mode === 'ref') changed.saveRef = '2'.repeat(48);
    if (mode === 'array') changed.saveRef = [request.saveRef];
    assert.equal(await h.auth.take(mode === 'grant' ? { ...grant } : grant, changed), null, mode);
    assert.equal(await h.auth.take(grant, request), null, `${mode}: burned`); h.auth.revoke();
  }
  const h = await harness(), request = await prepared(h);
  assert.equal(await h.auth.authorize({ ...request, approved: true }), null);
  assert.equal(h.confirmations, 0); h.auth.revoke();
});
test('B5b5a editor/document/path/encoding identity changes permanently close the draft scope', async () => {
  for (const patch of [{ documentId: '15' }, { editorHandle: '99' }, { rootHandle: '99' }, { processId: 124 },
    { path: filePath }, { readOnly: true }, { codePage: 936 }]) {
    const h = await harness(); h.draft = { ...h.draft, ...patch };
    assert.equal(await h.auth.checkDraft(), null); h.draft = empty();
    assert.equal(await h.auth.checkDraft(), null); assert.equal(h.timers.size, 0);
  }
});
test('B5b5a content changed during destination inspection or confirmation cannot adopt a stale save intent', async () => {
  for (const phase of ['prepare', 'confirm', 'take']) {
    const h = await harness(); h.text('first');
    if (phase === 'prepare') h.onInspect = () => { h.text('second'); return dest(); };
    const row = await h.auth.prepareDestination(filePath);
    if (phase === 'prepare') { assert.equal(row, null); continue; }
    const request = h.fields(row);
    if (phase === 'confirm') h.onConfirm = () => { h.text('second'); return true; };
    const grant = await h.auth.authorize(request);
    if (phase === 'confirm') { assert.equal(grant, null); continue; }
    h.onInspect = () => { h.text('second'); return dest(); };
    assert.equal(await h.auth.take(grant, request), null);
    assert.equal(await h.auth.take(grant, request), null);
  }
});
test('B5b5a parent replacement, file appearing and reparse uncertainty reject at confirm/take with no writes', async () => {
  for (const phase of ['confirm', 'take']) for (const patch of [{ exists: true }, { reparse: true }, { parentIdentity: hash('changed') }]) {
    const h = await harness(), request = await prepared(h);
    if (phase === 'confirm') h.onConfirm = () => { h.destination = { ...dest(), ...patch }; return true; };
    const grant = await h.auth.authorize(request);
    if (phase === 'confirm') assert.equal(grant, null);
    else { h.destination = { ...dest(), ...patch }; assert.equal(await h.auth.take(grant, request), null); }
    assert.equal(h.timers.size, 0);
  }
});
test('B5b5a paused/old-task/policy/model/frame/generation state never inherits pending consent', async () => {
  for (const patch of [{ active: false }, { taskRef: '2'.repeat(48) }, { appRef: '2'.repeat(48) },
    { policyRevision: '2'.repeat(48) }, { recipientRevision: '2'.repeat(64) }, { generation: 2 }, { snapshotToken: '2'.repeat(48) }]) {
    const h = await harness(), request = await prepared(h);
    h.onConfirm = () => { Object.assign(h.state, patch); return true; };
    assert.equal(await h.auth.authorize(request), null); assert.equal(h.confirmations, 1);
    assert.equal(await h.auth.take({}, request), null); h.auth.revoke();
  }
});
test('B5b5a denial/truthy consent burns the candidate, no automatic re-confirm/retry', async () => {
  for (const result of [false, 'yes', 1, { approved: true }, undefined]) {
    const h = await harness(), request = await prepared(h); h.onConfirm = () => result;
    assert.equal(await h.auth.authorize(request), null); assert.equal(await h.auth.authorize(request), null);
    assert.equal(h.confirmations, 1); h.auth.revoke();
  }
});
test('B5b5a restoring old policy/provider fields cannot revive a scope invalidated by a revision change', async () => {
  for (const key of ['policyRevision', 'recipientRevision']) {
    const h = await harness(), original = h.state[key];
    h.state[key] = '2'.repeat(original.length);
    assert.equal(await h.auth.prepareDestination(filePath), null);
    h.state[key] = original;
    assert.equal(await h.auth.checkDraft(), null); assert.equal(await h.auth.prepareDestination(filePath), null);
    assert.equal(h.confirmations, 0); assert.equal(h.timers.size, 0);
  }
});
test('B5b5a cancellation/deadline bounds an ignored callback, discards late approval and releases timers/listeners', { timeout: 2000 }, async () => {
  for (const phase of ['prepare', 'confirm', 'take']) for (const cancel of [true, false]) {
    const h = await harness(), late = defer(), entered = defer(); let child;
    const wait = (_value, signal) => { child = signal; entered.resolve(); return late.promise; };
    let operation, request;
    if (phase === 'prepare') { h.onInspect = wait; operation = h.auth.prepareDestination(filePath); }
    else {
      request = await prepared(h);
      if (phase === 'confirm') { h.onConfirm = wait; operation = h.auth.authorize(request); }
      else { const grant = await h.auth.authorize(request); h.onInspect = wait; operation = h.auth.take(grant, request); }
    }
    await entered.promise; assert.ok(child);
    if (cancel) h.controller.abort(); else h.tick(61000);
    assert.equal(await operation, null); assert.equal(child.aborted, true);
    late.resolve(phase === 'confirm' ? true : dest()); await flush();
    assert.equal(await h.auth.prepareDestination(filePath), null); assert.equal(h.timers.size, 0);
    assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
  }
});
test('B5b5a busy operation and pending grant exclude concurrent checks, prepare and duplicate take', async () => {
  const h = await harness(), request = await prepared(h), late = defer();
  h.onConfirm = () => late.promise; const authorizing = h.auth.authorize(request); await flush();
  assert.equal(await h.auth.authorize(request), null); assert.equal(await h.auth.prepareDestination(filePath), null);
  assert.equal(await h.auth.checkDraft(), null);
  late.resolve(true); const grant = await authorizing; assert.ok(grant);
  h.onInspect = null;
  const taking = h.auth.take(grant, request);
  assert.equal(await h.auth.take(grant, request), null);
  assert.ok(await taking); h.auth.revoke();
});
test('B5b5a candidate expires at 60 seconds, task at its own deadline, revocation is idempotent', async () => {
  const h = await harness(), request = await prepared(h); h.tick(61000);
  assert.equal(await h.auth.authorize(request), null); assert.equal(h.confirmations, 0);
  assert.ok(await h.auth.prepareDestination(filePath)); h.tick(100000);
  assert.equal(await h.auth.prepareDestination(filePath), null);
  h.auth.revoke(); h.auth.revoke(); assert.equal(h.timers.size, 0);
  assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
});
test('B5b5a scope verification before/after native evidence is mandatory, never a truthy identity claim', async () => {
  for (const phase of ['before', 'after']) for (const value of [false, 1, { verified: true }]) {
    const h = await harness(); let calls = 0;
    h.onVerify = () => { calls++; return phase === 'after' && calls === 1 ? true : value; };
    const reads = h.reads;
    assert.equal(await h.auth.checkDraft(), null);
    assert.equal(h.reads - reads, phase === 'after' ? 1 : 0);
    assert.equal(h.inspections, 0); assert.equal(h.confirmations, 0); assert.equal(h.timers.size, 0);
  }
});
test('B5b5a malformed dependencies/creation cannot silently fall back to filesystem or input adapters', async () => {
  const h = await harness(); h.auth.revoke();
  for (const patch of [{ inspectDestination: undefined }, { readDraft: undefined }, { verifyDraftScope: undefined }, { confirm: undefined },
    { signal: null }, { expiresAtMs: 1000 }, { expiresAtMs: 601001 }])
    assert.equal(await createComputerDraftAuthorizer({ ...h.args, ...patch }), null);
  const source = fs.readFileSync(require.resolve('./computer-draft-authorization'), 'utf8');
  assert.doesNotMatch(source, /node:fs|child_process|SendInput\(|writeFile\(|rename\(|unlink\(|setInterval\(/);
  for (const name of ['./main', './preload']) assert.doesNotMatch(fs.readFileSync(require.resolve(name), 'utf8'), /createComputerDraftAuthorizer|computer-draft-authorization/);
});
