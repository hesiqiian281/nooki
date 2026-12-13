'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const fs = require('node:fs'), { getEventListeners } = require('node:events');
const { normalizeOwnedDraftSnapshot, createComputerOwnedDraftAuthorizer } = require('./computer-owned-draft-authorization');
const { createComputerOwnedDrafts } = require('./computer-owned-drafts');
const { normalizeDraftEvidence } = require('./computer-draft-authorization');
const ref = n => n.toString(16).padStart(48, '0'), hash = text => crypto.createHash('sha256').update(text).digest('hex');
const path = 'D:\\synthetic-only\\新文稿.txt';
function draft(text = '你好🐳\n完整正文\t<script>text</script>', version = 1) {
  return { kind: 'app-owned-text', taskRef: ref(1), appRef: ref(2), draftRef: ref(3), version,
    modified: version !== 0, text, textSha256: hash(text), utf8Bytes: Buffer.byteLength(text), utf16Length: text.length };
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(r => setImmediate(r));
function harness(expiry = 121000) {
  const controller = new AbortController(), timers = new Map(); let clock = 1000, timerId = 0;
  const state = { active: true, taskRef: ref(1), appRef: ref(2), policyRevision: ref(4), recipientRevision: '5'.repeat(64) };
  const data = { draft: draft(), parent: '6'.repeat(64), exists: false, reparse: false };
  const calls = { scope: 0, read: 0, inspect: 0, confirm: 0 }, confirmations = [];
  const hooks = { scope: () => true, read: () => data.draft,
    inspect: p => ({ kind: 'new-local-text', path: p, parentIdentity: data.parent, exists: data.exists, reparse: data.reparse }),
    confirm: () => true };
  const args = { taskRef: ref(1), appRef: ref(2), draftRef: ref(3), expiresAtMs: expiry, signal: controller.signal,
    getContext: () => state, verifyScope: (id, opts) => { calls.scope++; return hooks.scope(id, opts); },
    readDraft: (id, opts) => { calls.read++; return hooks.read(id, opts); },
    inspectDestination: (p, opts) => { calls.inspect++; return hooks.inspect(p, opts); },
    confirm: (row, opts) => { calls.confirm++; confirmations.push(row); return hooks.confirm(row, opts); }, now: () => clock,
    setTimer: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, at: clock + ms }); return id; }, clearTimer: id => timers.delete(id) };
  const auth = createComputerOwnedDraftAuthorizer(args);
  const advance = at => { clock = at; for (const [id, t] of [...timers]) if (t.at <= at) { timers.delete(id); t.fn(); } };
  return { args, auth, controller, state, data, hooks, calls, confirmations, timers, advance, close: () => auth?.revoke() };
}
async function candidate(h) { const row = await h.auth.prepareDestination(path); assert.ok(row); return row; }
// authorize accepts only saveRef, while candidate has a kind for downstream UI.
function request(row) { return { saveRef: row.saveRef }; }

test('A3a strict owned snapshot verifies full Unicode body/hash/length/version and rejects external evidence', () => {
  const raw = draft(), value = normalizeOwnedDraftSnapshot(raw);
  assert.ok(value); assert.ok(Object.isFrozen(value)); raw.text = 'changed'; assert.notEqual(value.text, raw.text);
  assert.equal(normalizeDraftEvidence(value), null);
  for (const patch of [{ kind: 'external-text' }, { version: -1 }, { version: 1.1 }, { modified: false }, { textSha256: hash('other') },
    { utf8Bytes: 1 }, { utf16Length: 1 }, { taskRef: '' }, { rootHandle: '12' }, { path }]) {
    assert.equal(normalizeOwnedDraftSnapshot({ ...draft(), ...patch }), null);
  }
  assert.ok(normalizeOwnedDraftSnapshot(draft('', 0)));
});
test('A3a body limits are 64KiB UTF8, reject invalid Unicode/control characters without truncation', () => {
  for (const text of ['\ud800', '\udc00', '\u0000', '\u0085', '中'.repeat(21846), 'x'.repeat(65537)]) {
    assert.equal(normalizeOwnedDraftSnapshot(draft(text)), null);
  }
  assert.ok(normalizeOwnedDraftSnapshot(draft('x'.repeat(65536))));
  assert.ok(normalizeOwnedDraftSnapshot(draft('中'.repeat(21845))));
});
test('A3a requires trusted callbacks, pinned identity, unexpired original task, no default grant', () => {
  const h = harness();
  for (const k of ['signal', 'getContext', 'verifyScope', 'readDraft', 'inspectDestination', 'confirm']) {
    assert.equal(createComputerOwnedDraftAuthorizer({ ...h.args, [k]: undefined }), null);
  }
  for (const expiresAtMs of [1000, 601001, 1001.1, Infinity]) assert.equal(createComputerOwnedDraftAuthorizer({ ...h.args, expiresAtMs }), null);
  assert.equal(createComputerOwnedDraftAuthorizer({ ...h.args, draftRef: '' }), null);
  const c = new AbortController(); c.abort(); assert.equal(createComputerOwnedDraftAuthorizer({ ...h.args, signal: c.signal }), null);
  h.close();
});
test('A3a candidate is opaque and confirmation receives exact full body/path/version; intent remains private', async () => {
  const h = harness(), row = await candidate(h);
  assert.deepEqual(Object.keys(row).sort(), ['kind', 'saveRef']); assert.ok(Object.isFrozen(row));
  const grant = await h.auth.authorize(request(row)); assert.ok(grant); assert.deepEqual(Object.keys(grant), []);
  const confirmation = h.confirmations[0]; assert.equal(confirmation.path, path); assert.deepEqual(confirmation.draft, draft());
  assert.equal(confirmation.writesFile, false); assert.equal(confirmation.overwrite, false);
  assert.ok(Object.isFrozen(confirmation)); assert.ok(Object.isFrozen(confirmation.draft)); assert.ok(Object.isFrozen(confirmation.context));
  const intent = await h.auth.take(grant); assert.equal(intent.operation, 'save-new-owned-text');
  assert.equal(intent.path, path); assert.equal(intent.parentIdentity, h.data.parent); assert.deepEqual(intent.draft, draft());
  assert.deepEqual(intent.context, Object.fromEntries(['taskRef', 'appRef', 'policyRevision', 'recipientRevision'].map(k => [k, h.state[k]])));
  assert.ok(Object.isFrozen(intent)); assert.equal(intent.expiresAtMs, 61000);
  assert.equal(await h.auth.take(grant), null); assert.equal(await h.auth.prepareDestination(path), null);
  assert.equal(h.auth.getStatus().issued, true); assert.equal(h.timers.size, 0); h.close();
});
test('A3a invalid paths never call destination or consent and cannot inherit prior grant', async () => {
  for (const bad of ['\\\\host\\x.txt', 'D:\\a\\..\\x.txt', 'D:\\a\\x.txt:stream', 'D:\\a\\CON.txt', 'D:\\a\\x.exe', 'D:\\a\\x.txt ', { path }]) {
    const h = harness(); assert.equal(await h.auth.prepareDestination(bad), null);
    assert.equal(h.calls.inspect, 0); assert.equal(h.calls.confirm, 0); h.close();
  }
  const h = harness(), row = await candidate(h), grant = await h.auth.authorize(request(row));
  assert.equal(await h.auth.prepareDestination('invalid'), null); assert.equal(await h.auth.take(grant), null); h.close();
});
test('A3a renderer approved/path/body/identity fields and wrong refs cannot authorize', async () => {
  const h = harness(), row = await candidate(h);
  for (const raw of [null, [], {}, row, { saveRef: ref(100) }, { saveRef: row.saveRef, approved: true },
    { saveRef: row.saveRef, path }, { saveRef: row.saveRef, text: 'fake' }, { saveRef: row.saveRef, taskRef: ref(1) }]) {
    assert.equal(await h.auth.authorize(raw), null);
  }
  assert.equal(h.calls.confirm, 0); h.close();
});
test('A3a only strict true confirmation can yield a grant; rejected candidate is consumed', async () => {
  for (const result of [false, undefined, 'true', { approved: true }, 1]) {
    const h = harness(), row = await candidate(h); h.hooks.confirm = () => result;
    assert.equal(await h.auth.authorize(request(row)), null); assert.equal(h.calls.confirm, 1);
    h.hooks.confirm = () => true; assert.equal(await h.auth.authorize(request(row)), null); h.close();
  }
});
test('A3a forged or serialized capability burns pending grant; no replay', async () => {
  for (const fake of [{}, { approved: true }, null]) {
    const h = harness(), row = await candidate(h), grant = await h.auth.authorize(request(row));
    assert.equal(await h.auth.take(fake), null); assert.equal(await h.auth.take(grant), null); h.close();
  }
});
test('A3a pending grant and consumed intent are single flight, never double consumed', async () => {
  const h = harness(), row = await candidate(h), grant = await h.auth.authorize(request(row));
  assert.equal(await h.auth.authorize(request(row)), null);
  const wait = deferred(); h.hooks.inspect = () => wait.promise;
  const take = h.auth.take(grant); await tick();
  assert.equal(await h.auth.take(grant), null); assert.equal(await h.auth.prepareDestination(path), null);
  wait.resolve({ kind: 'new-local-text', path, parentIdentity: h.data.parent, exists: false, reparse: false });
  assert.ok(await take); assert.equal(h.calls.confirm, 1); h.close();
});
test('A3a destination selection changes revoke old capability and require fresh confirmation', async () => {
  const h = harness(), row = await candidate(h), grant = await h.auth.authorize(request(row));
  const other = await h.auth.prepareDestination('D:\\synthetic-only\\other.txt'); assert.ok(other);
  assert.equal(await h.auth.authorize(request(row)), null); assert.equal(await h.auth.take(grant), null);
  assert.equal(h.auth.getStatus().hasCandidate, false); h.close();
});
test('A3a existing file/reparse/changed directory identity reject before or after confirmation', async () => {
  for (const stage of ['prepare', 'confirm', 'take']) for (const key of ['exists', 'reparse', 'parent']) {
    const h = harness();
    const change = () => { h.data[key] = key === 'parent' ? (stage === 'prepare' ? 'invalid' : '7'.repeat(64)) : true; };
    if (stage === 'prepare') change();
    const row = await h.auth.prepareDestination(path);
    if (stage === 'prepare') { assert.equal(row, null); assert.equal(h.calls.confirm, 0); h.close(); continue; }
    if (stage === 'confirm') h.hooks.confirm = () => { change(); return true; };
    const grant = await h.auth.authorize(request(row));
    if (stage === 'confirm') assert.equal(grant, null);
    else { change(); assert.equal(await h.auth.take(grant), null); }
    h.close();
  }
});
test('A3a wrong destination evidence/path or extension fields fail closed', async () => {
  for (const patch of [{ path: 'D:\\different.txt' }, { parentIdentity: 'bad' }, { exists: 'false' }, { kind: 'file' }, { extra: true }]) {
    const h = harness(), original = h.hooks.inspect; h.hooks.inspect = p => ({ ...original(p), ...patch });
    assert.equal(await h.auth.prepareDestination(path), null); assert.equal(h.calls.confirm, 0); h.close();
  }
});
test('A3a edit then restore original text still invalidates version at confirm/take', async () => {
  for (const stage of ['before', 'during', 'after']) {
    const h = harness(), row = await candidate(h), changed = () => { h.data.draft = draft(h.data.draft.text, 3); };
    if (stage === 'before') changed();
    if (stage === 'during') h.hooks.confirm = () => { changed(); return true; };
    const grant = await h.auth.authorize(request(row));
    if (stage === 'after') { assert.ok(grant); changed(); assert.equal(await h.auth.take(grant), null); }
    else assert.equal(grant, null);
    h.close();
  }
});
test('A3a body change while destination preflight awaits is not adopted', async () => {
  const h = harness(), wait = deferred(), original = h.hooks.inspect;
  h.hooks.inspect = () => wait.promise; const p = h.auth.prepareDestination(path); await tick();
  h.data.draft = draft('new text', 2); wait.resolve(original(path));
  assert.equal(await p, null); assert.equal(h.calls.confirm, 0); h.close();
});
test('A3a scope and snapshot failures do not call consent or disclose exceptions', async () => {
  for (const hook of ['scope', 'read', 'inspect']) for (const result of [false, null, 'true', 'throw']) {
    const h = harness(); h.hooks[hook] = () => { if (result === 'throw') throw Error('secret body/path'); return result; };
    assert.equal(await h.auth.prepareDestination(path), null); assert.equal(h.calls.confirm, 0);
    assert.equal(JSON.stringify(h.auth.getStatus()).includes('secret'), false); h.close();
  }
});
test('A3a identity/context/provider changes permanently revoke even when restored', async () => {
  for (const key of ['taskRef', 'appRef', 'policyRevision', 'recipientRevision', 'active']) {
    const h = harness(), row = await candidate(h), old = h.state[key];
    h.state[key] = key === 'active' ? false : key === 'recipientRevision' ? '7'.repeat(64) : ref(90);
    assert.equal(await h.auth.authorize(request(row)), null); h.state[key] = old;
    assert.equal(await h.auth.authorize(request(row)), null); assert.equal(await h.auth.prepareDestination(path), null); h.close();
  }
});
test('A3a draft reference mismatch never uses another task draft', async () => {
  for (const key of ['taskRef', 'appRef', 'draftRef']) {
    const h = harness(); h.data.draft[key] = ref(99);
    assert.equal(await h.auth.prepareDestination(path), null); assert.equal(h.calls.confirm, 0); h.close();
  }
});
test('A3a cancel during native confirmation ignores late acceptance without retry', async () => {
  const h = harness(), row = await candidate(h), wait = deferred(); let child;
  h.hooks.confirm = (_row, opts) => { child = opts.signal; return wait.promise; };
  const p = h.auth.authorize(request(row)); await tick(); assert.equal(h.calls.confirm, 1);
  h.controller.abort(); assert.equal(await p, null); assert.equal(child.aborted, true);
  wait.resolve(true); await tick(); assert.equal(h.auth.getStatus().hasGrant, false); assert.equal(h.timers.size, 0); h.close();
});
test('A3a candidate invalidation during prepare/confirm/take defeats late results', async () => {
  for (const stage of ['prepare', 'confirm', 'take']) {
    const h = harness(), wait = deferred(), original = h.hooks.inspect;
    let p;
    if (stage === 'prepare') { h.hooks.inspect = () => wait.promise; p = h.auth.prepareDestination(path); }
    else {
      const row = await candidate(h);
      if (stage === 'confirm') { h.hooks.confirm = () => wait.promise; p = h.auth.authorize(request(row)); }
      else { const grant = await h.auth.authorize(request(row)); h.hooks.inspect = () => wait.promise; p = h.auth.take(grant); }
    }
    await tick(); h.auth.invalidateCandidate(); wait.resolve(stage === 'confirm' ? true : original(path));
    assert.equal(await p, null); assert.equal(h.auth.getStatus().hasGrant, false); h.close();
  }
});
test('A3a candidate deadline is fixed at selection, not extended by confirmation/take', async () => {
  const h = harness(), row = await candidate(h); h.advance(30000);
  const grant = await h.auth.authorize(request(row)); assert.equal(h.confirmations[0].expiresAtMs, 61000);
  h.advance(61000); assert.equal(await h.auth.take(grant), null); assert.equal(h.auth.getStatus().hasGrant, false); h.close();
});
test('A3a confirmation deadline respects a shorter task and discards ignoring-abort callback', async () => {
  const h = harness(2500), row = await candidate(h), wait = deferred();
  h.hooks.confirm = () => wait.promise; const p = h.auth.authorize(request(row)); await tick();
  assert.equal(h.confirmations[0].expiresAtMs, 2500); h.advance(2500); assert.equal(await p, null);
  wait.resolve(true); await tick(); assert.equal(h.auth.getStatus().hasGrant, false); h.close();
});
test('A3a preflight and consumption timeout at eight seconds; zero automatic retries', async () => {
  for (const stage of ['prepare', 'take']) {
    const h = harness(), wait = deferred(); let p;
    if (stage === 'take') { const row = await candidate(h), grant = await h.auth.authorize(request(row)); h.hooks.inspect = () => wait.promise; p = h.auth.take(grant); }
    else { h.hooks.inspect = () => wait.promise; p = h.auth.prepareDestination(path); }
    await tick(); h.advance(9000); assert.equal(await p, null); wait.resolve(null); await tick();
    assert.equal(h.auth.getStatus().closed, true); assert.equal(h.timers.size, 0); h.close();
  }
});
test('A3a destination attempts have a bounded 128 ceiling and metadata-only status', async () => {
  const h = harness();
  for (let i = 0; i < 128; i++) { assert.ok(await h.auth.prepareDestination(path)); h.auth.invalidateCandidate(); }
  assert.equal(await h.auth.prepareDestination(path), null); assert.equal(h.calls.confirm, 0);
  const state = h.auth.getStatus(); assert.equal(state.attempts, 128);
  assert.deepEqual(Object.keys(state).sort(), ['attempts', 'busy', 'closed', 'hasCandidate', 'hasGrant', 'issued']);
  h.close(); assert.equal(h.timers.size, 0); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
});
test('A3a real A1 ledger integration pins edited body and detects edit-restore without filesystem writes', async () => {
  const h = harness(); h.auth.revoke();
  const store = createComputerOwnedDrafts({ ...h.args, verifyScope: () => true, authorizeCreate: () => true, consumeStep: () => true });
  const made = await store.create({ requestId: ref(10) }); assert.equal(made.ok, true);
  const edit = (text, version, id) => store.editUser({ requestId: ref(id), draftRef: made.draft.draftRef, expectedVersion: version, text });
  assert.equal(edit('真实内存草稿🐳', 0, 11).ok, true);
  const auth = createComputerOwnedDraftAuthorizer({ ...h.args, draftRef: made.draft.draftRef, readDraft: id => store.preview({ draftRef: id.draftRef }) });
  const row = await auth.prepareDestination(path); assert.ok(row);
  const grant = await auth.authorize(request(row)); assert.ok(grant); assert.equal(h.confirmations[0].draft.text, '真实内存草稿🐳');
  edit('临时改动', 1, 12); edit('真实内存草稿🐳', 2, 13);
  assert.equal(await auth.take(grant), null); assert.equal(store.preview({ draftRef: made.draft.draftRef }).version, 3);
  auth.revoke(); store.revoke(); assert.equal(h.timers.size, 0);
});
test('A3 contract remains private: no direct filesystem/input/network/IPC sink and old external contract remains strict', () => {
  const source = fs.readFileSync(require.resolve('./computer-owned-draft-authorization'), 'utf8');
  assert.doesNotMatch(source, /require\(['"](?:node:)?(?:fs|child_process|electron|https?|net)['"]\)|writeFile|appendFile|SendInput|clipboard\.|ipcMain/);
  for (const file of ['./main', './preload', './computer-owned-draft-ipc']) {
    assert.doesNotMatch(fs.readFileSync(require.resolve(file), 'utf8'), /require\(['"]\.\/computer-owned-draft-authorization['"]\)/);
  }
  assert.equal(normalizeDraftEvidence(normalizeOwnedDraftSnapshot(draft())), null);
});

test('A3a explicit revoke/invalidation immediately aborts ignoring-cancellation confirmation', async () => {
  for (const stop of ['revoke', 'invalidateCandidate']) {
    const h = harness(), row = await candidate(h), wait = deferred(); let child;
    h.hooks.confirm = (_row, opts) => { child = opts.signal; return wait.promise; };
    const p = h.auth.authorize(request(row)); await tick(); h.auth[stop]();
    assert.equal(await p, null); assert.equal(child.aborted, true);
    assert.equal(h.timers.size, 0); wait.resolve(true); await tick();
    assert.equal(h.auth.getStatus().hasGrant, false); h.close();
  }
});

test('A3a confirmation busy gate prevents parallel confirmation or re-selection', async () => {
  const h = harness(), row = await candidate(h), wait = deferred();
  h.hooks.confirm = () => wait.promise; const p = h.auth.authorize(request(row)); await tick();
  assert.equal(await h.auth.authorize(request(row)), null); assert.equal(await h.auth.prepareDestination(path), null);
  assert.equal(h.calls.confirm, 1); wait.resolve(true); assert.ok(await p); h.close();
});

test('A3a thrown or malformed confirmation never returns detail or retries', async () => {
  const h = harness(), row = await candidate(h);
  h.hooks.confirm = () => { throw Error('private path and body'); };
  assert.equal(await h.auth.authorize(request(row)), null); assert.equal(await h.auth.authorize(request(row)), null);
  assert.equal(h.calls.confirm, 1); assert.equal(h.auth.getStatus().closed, true); h.close();
});

test('A3a final asynchronous scope callback cannot change body just before grant or intent commit', async () => {
  for (const stage of ['confirm', 'take']) {
    const h = harness(), row = await candidate(h); let grant;
    if (stage === 'take') grant = await h.auth.authorize(request(row));
    let scopes = 0;
    h.hooks.scope = () => { if (++scopes === (stage === 'take' ? 2 : 4)) h.data.draft = draft('late edit', 2); return true; };
    assert.equal(stage === 'take' ? await h.auth.take(grant) : await h.auth.authorize(request(row)), null); h.close();
  }
});

test('A3a async draft readers cannot bypass the synchronous ledger commit fence', async () => {
  for (const fails of [false, true]) {
    const h = harness(); h.hooks.read = async () => { if (fails) throw Error('private async body'); return h.data.draft; };
    assert.equal(await h.auth.prepareDestination(path), null); assert.equal(h.calls.confirm, 0); await tick(); h.close();
  }
});

test('A3b private candidate preview binds complete body/position/deadline and refuses stale, forged, extra and expired refs', async () => {
  const h = harness(), row = await candidate(h);
  const preview = h.auth.previewCandidate(request(row)); assert.equal(preview.path, path); assert.deepEqual(preview.draft, draft());
  assert.equal(preview.expiresAtMs, 61000); assert.ok(Object.isFrozen(preview));
  for (const bad of [null, row, { saveRef: ref(1) }, { saveRef: row.saveRef, approved: true }]) assert.equal(h.auth.previewCandidate(bad), null);
  h.data.draft = draft('edited', 2); assert.equal(h.auth.previewCandidate(request(row)), null); assert.equal(h.auth.getStatus().closed, true); h.close();
});
test('A3b private preview rejects Promise readers and does not expose a pending grant as a preview', async () => {
  const h = harness(), row = await candidate(h); const grant = await h.auth.authorize(request(row)); assert.ok(grant);
  assert.equal(h.auth.previewCandidate(request(row)), null); h.close();
  const other = harness(), candidateRow = await candidate(other); other.hooks.read = async () => { throw Error('private async text'); };
  assert.equal(other.auth.previewCandidate(request(candidateRow)), null); await tick(); assert.equal(other.auth.getStatus().closed, true); other.close();
});
