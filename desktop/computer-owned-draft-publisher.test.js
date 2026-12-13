'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { getEventListeners } = require('node:events');
const { createComputerOwnedDraftPublisher } = require('./computer-owned-draft-publisher');
const hash = s => crypto.createHash('sha256').update(s).digest('hex'), ref = c => c.repeat(48);
function fixture() {
  let clock = 1000, next = 0;
  const timers = new Map(), controller = new AbortController();
  const context = { active: true, taskRef: ref('a'), appRef: ref('b'), policyRevision: ref('d'), recipientRevision: hash('local') };
  const text = '无覆盖文本 😀\n';
  let draft = { kind: 'app-owned-text', taskRef: ref('a'), appRef: ref('b'), draftRef: ref('c'), version: 1, modified: true,
    text, textSha256: hash(text), utf8Bytes: Buffer.byteLength(text), utf16Length: text.length };
  const h = { context, controller, timers, consents: [], writes: [], steps: 0, scopes: 0, inspections: 0,
    destination: { kind: 'new-local-text', path: 'D:\\fixture\\new.txt', parentIdentity: hash('parents'), exists: false, reparse: false },
    edit: () => { draft = { ...draft, version: draft.version + 1 }; },
    tick: v => { clock = v; for (const [id, t] of [...timers]) if (t.at <= v && timers.has(id)) { timers.delete(id); t.fn(); } },
    flush: async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); } };
  h.deps = { taskRef: ref('a'), appRef: ref('b'), draftRef: ref('c'), expiresAtMs: 121000, signal: controller.signal,
    getContext: () => context, readDraft: () => draft,
    verifyScope: () => { h.scopes++; return true; },
    inspectDestination: () => { h.inspections++; return h.destination; },
    confirmWrite: v => { h.consents.push(v); return true; }, consumeStep: () => { h.steps++; return true; },
    write: async v => { h.writes.push(v); if (!await v.authorizeCommit()) return { status: 'uncertain', saved: false };
      return { status: 'saved', saved: true, textSha256: v.draft.textSha256, utf8Bytes: v.draft.utf8Bytes }; },
    now: () => clock, setTimer: (fn, ms) => { const id = ++next; timers.set(id, { fn, at: clock + ms }); return id; }, clearTimer: id => timers.delete(id) };
  h.create = () => createComputerOwnedDraftPublisher(h.deps);
  h.request = { filePath: h.destination.path }; return h;
}
test('A4a new write consent is full-body/path/version, strict and separate from check-only A3 intents', async () => {
  const h = fixture(), publisher = h.create(), result = await publisher.publish(h.request);
  assert.equal(result.saved, true); assert.equal(h.steps, 1); assert.equal(h.writes.length, 1); assert.equal(h.consents.length, 1);
  const c = h.consents[0]; assert.equal(c.operation, 'publish-new-owned-text'); assert.equal(c.writesFile, true);
  assert.equal(c.overwrite, false); assert.equal(c.draft.text, '无覆盖文本 😀\n'); assert.equal(c.path, h.request.filePath);
  assert.ok(Object.isFrozen(c.draft)); assert.equal(h.writes[0].expiresAtMs, 9000);
  assert.deepEqual(publisher.getStatus(), { closed: true, attempted: true, issued: true, state: 'saved' });
  assert.equal(h.timers.size, 0); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
  assert.deepEqual(await publisher.publish(h.request), { status: 'rejected', saved: false });
});
test('A4a missing scope/budget/WRITE consent/native writer/synchronous snapshot dependencies refuse construction or issue', async () => {
  for (const name of ['consumeStep', 'write', 'verifyScope', 'confirmWrite', 'inspectDestination', 'getContext', 'readDraft']) {
    const h = fixture(); h.deps[name] = null; assert.equal(h.create(), null, name);
  }
  const h = fixture(); h.deps.readDraft = () => Promise.reject(Error('private'));
  const p = h.create(); assert.equal((await p.publish(h.request)).status, 'rejected'); await h.flush(); assert.equal(h.writes.length, 0);
});
test('A4a A3 intent/check grant/extra fields and paths are never accepted as write authority', async () => {
  for (const request of [{}, { filePath: 'D:\\x.ps1' }, { filePath: '\\\\host\\x.txt' },
    { operation: 'save-new-owned-text', overwrite: false, path: 'D:\\fixture\\new.txt' },
    { filePath: 'D:\\fixture\\new.txt', grant: {} }, { filePath: 'D:\\fixture\\new.txt', approved: true }]) {
    const h = fixture(), p = h.create(); assert.equal((await p.publish(request)).status, 'rejected'); assert.equal(h.writes.length, 0); p.revoke();
  }
});
test('A4a cancelled or truthy WRITE consent does not debit budget, stage files or retry', async () => {
  for (const value of [false, 1, 'yes', {}, 'throw']) {
    const h = fixture(); h.deps.confirmWrite = () => { if (value === 'throw') throw Error('private'); return value; };
    const p = h.create(); assert.equal((await p.publish(h.request)).status, 'rejected');
    assert.equal(h.steps, 0); assert.equal(h.writes.length, 0); assert.equal(p.getStatus().closed, true); assert.equal(h.timers.size, 0);
  }
});
test('A4a destination appears/changes parent/reparse between consent and issue: zero write calls', async () => {
  for (const mode of ['parent', 'exists', 'reparse', 'path']) {
    const h = fixture(); h.deps.confirmWrite = () => {
      h.destination = { ...h.destination, ...(mode === 'parent' ? { parentIdentity: hash('changed') } : mode === 'exists' ? { exists: true }
        : mode === 'reparse' ? { reparse: true } : { path: 'D:\\else\\new.txt' }) }; return true;
    };
    assert.equal((await h.create().publish(h.request)).status, 'rejected'); assert.equal(h.writes.length, 0); assert.equal(h.steps, 0);
  }
});
test('A4a edit-and-restore version, context and scope changes invalidate confirmed write', async () => {
  for (const mode of ['draft', 'policy', 'recipient', 'task', 'inactive', 'scope', 'budget']) {
    const h = fixture(); h.deps.confirmWrite = () => {
      if (mode === 'draft') h.edit(); if (mode === 'policy') h.context.policyRevision = ref('e');
      if (mode === 'recipient') h.context.recipientRevision = hash('other'); if (mode === 'task') h.context.taskRef = ref('f');
      if (mode === 'inactive') h.context.active = false; if (mode === 'scope') h.deps.verifyScope = () => false;
      return true;
    };
    // Closures below allow scope failure after confirmation without replacing
    // a captured dependency on the already-constructed publisher.
    if (mode === 'scope') h.deps.verifyScope = () => h.consents.length === 0;
    if (mode === 'scope') h.deps.confirmWrite = v => { h.consents.push(v); return true; };
    if (mode === 'budget') h.deps.consumeStep = () => false;
    assert.equal((await h.create().publish(h.request)).status, 'rejected', mode); assert.equal(h.writes.length, 0, mode);
  }
});
test('A4a concurrent calls and later replay cause one native attempt only', async () => {
  const h = fixture(); let release; h.deps.confirmWrite = () => new Promise(r => { release = r; });
  const p = h.create(), first = p.publish(h.request); await h.flush();
  assert.equal((await p.publish(h.request)).status, 'rejected'); release(true); assert.equal((await first).saved, true);
  assert.equal((await p.publish(h.request)).status, 'rejected'); assert.equal(h.writes.length, 1);
});
test('A4a cancellation during ignored consent/native calls cannot accept late values or restart', async () => {
  for (const phase of ['confirmWrite', 'write']) {
    const h = fixture(); let release; h.deps[phase] = () => new Promise(r => { release = r; });
    const p = h.create(), pending = p.publish(h.request); await h.flush(); assert.equal(typeof release, 'function');
    h.controller.abort(); assert.equal((await pending).status, phase === 'write' ? 'uncertain' : 'rejected');
    release(true); await h.flush(); assert.equal(h.timers.size, 0); assert.equal(p.getStatus().closed, true);
  }
});
test('A4a preparation deadline is never renewed by long confirmation; original shorter task wins', async () => {
  for (const mode of ['prepare', 'task']) {
    const h = fixture(); if (mode === 'task') h.deps.expiresAtMs = 1100;
    h.deps.confirmWrite = () => { h.tick(mode === 'task' ? 1099 : 60999); return true; };
    assert.equal((await h.create().publish(h.request)).saved, true);
    assert.equal(h.writes[0].expiresAtMs, mode === 'task' ? 1100 : 61000);
  }
});
test('A4a loss of scope at staged commit, malformed receipt or native throw is uncertain and terminal', async () => {
  for (const mode of ['commit', 'throw', 'hash', 'bytes', 'extra']) {
    const h = fixture(); h.deps.write = async v => {
      h.writes.push(v);
      if (mode === 'commit') { h.edit(); assert.equal(await v.authorizeCommit(), false); return { status: 'uncertain', saved: false }; }
      if (mode === 'throw') throw Error('private');
      return { status: 'saved', saved: true, textSha256: mode === 'hash' ? hash('bad') : v.draft.textSha256,
        utf8Bytes: mode === 'bytes' ? 1 : v.draft.utf8Bytes, ...(mode === 'extra' ? { text: 'private' } : {}) };
    };
    const p = h.create(); assert.equal((await p.publish(h.request)).status, 'uncertain', mode); assert.equal(h.writes.length, 1);
    assert.equal((await p.publish(h.request)).status, 'rejected'); assert.equal(h.timers.size, 0);
  }
});

test('A4a synchronous ledger/context callbacks aborting on final check cannot restore authority', async () => {
  for (const name of ['getContext', 'readDraft']) {
    const h = fixture(), original = h.deps[name];
    h.deps[name] = () => { const value = original(); h.controller.abort(); return value; };
    const p = h.create(); assert.equal((await p.publish(h.request)).status, 'rejected');
    assert.equal(h.writes.length, 0); assert.equal(h.timers.size, 0);
  }
});

test('A4a exhausted/nonboolean budget and task expiry are terminal, never invoke native writer', async () => {
  for (const value of [false, 1, 'true', 'expired']) {
    const h = fixture(); h.deps.consumeStep = () => { if (value === 'expired') h.tick(121000); return value; };
    const p = h.create(); assert.equal((await p.publish(h.request)).status, 'rejected');
    assert.equal(h.writes.length, 0); assert.equal(p.getStatus().closed, true); assert.equal(h.timers.size, 0);
  }
});
