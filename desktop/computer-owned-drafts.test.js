'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const fs = require('node:fs'), { getEventListeners } = require('node:events');
const { createComputerOwnedDrafts, MAX_OWNED_DRAFT_BYTES, MAX_MODEL_TEXT_UNITS } = require('./computer-owned-drafts');
const { normalizeDraftEvidence } = require('./computer-draft-authorization');
const ref = n => n.toString(16).padStart(48, '0');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function harness() {
  const controller = new AbortController(), timers = new Map(); let clock = 1000, next = 0;
  const state = { active: true, taskRef: ref(1), appRef: ref(2), policyRevision: ref(3), recipientRevision: '4'.repeat(64) };
  const calls = { scope: 0, consent: 0, step: 0 }, hook = { scope: () => true, consent: () => true, step: () => true };
  const args = { taskRef: state.taskRef, appRef: state.appRef, expiresAtMs: 121000, signal: controller.signal,
    getContext: () => state, verifyScope: (s, opts) => { calls.scope++; return hook.scope(s, opts); },
    authorizeCreate: (s, opts) => { calls.consent++; return hook.consent(s, opts); },
    consumeStep: (s, opts) => { calls.step++; return hook.step(s, opts); }, now: () => clock,
    setTimer: (fn, ms) => { const id = ++next; timers.set(id, { fn, at: clock + ms }); return id; }, clearTimer: id => timers.delete(id) };
  const store = createComputerOwnedDrafts(args);
  function advance(at) { clock = at; for (const [id, row] of [...timers]) if (row.at <= at) { timers.delete(id); row.fn(); } }
  const edit = (draft, text, id = 10) => ({ requestId: ref(id), draftRef: draft.draftRef, expectedVersion: draft.version, text });
  return { controller, timers, state, calls, hook, args, store, advance, edit, close: () => store?.revoke() };
}
async function created(h) { const row = await h.store.create({ requestId: ref(5) }); assert.equal(row.ok, true); return row.draft; }

test('A1 requires bounded task, main context, explicit scope/consent/budget dependencies; no default authority', () => {
  const h = harness();
  for (const key of ['getContext', 'verifyScope', 'authorizeCreate', 'consumeStep', 'signal']) {
    assert.equal(createComputerOwnedDrafts({ ...h.args, [key]: undefined }), null);
  }
  for (const expiry of [1000, 601001, Infinity, 1200.5]) assert.equal(createComputerOwnedDrafts({ ...h.args, expiresAtMs: expiry }), null);
  assert.equal(createComputerOwnedDrafts({ ...h.args, taskRef: '' }), null);
  const aborted = new AbortController(); aborted.abort(); assert.equal(createComputerOwnedDrafts({ ...h.args, signal: aborted.signal }), null);
  h.close();
});

test('A1 creates one empty, task-bound app-owned draft with local consent and budget, not external-window evidence', async () => {
  const h = harness(), draft = await created(h);
  assert.equal(draft.kind, 'app-owned-text'); assert.equal(draft.taskRef, h.state.taskRef); assert.equal(draft.appRef, h.state.appRef);
  assert.match(draft.draftRef, /^[a-f0-9]{48}$/); assert.equal(draft.version, 0); assert.equal(draft.textSha256, hash(''));
  assert.equal(draft.utf8Bytes, 0); assert.equal(draft.utf16Length, 0); assert.equal(draft.modified, false);
  assert.equal(h.calls.consent, 1); assert.equal(h.calls.step, 1); assert.ok(Object.isFrozen(draft));
  assert.equal(normalizeDraftEvidence(draft), null); assert.equal((await h.store.create({ requestId: ref(6) })).ok, false);
  assert.equal(h.calls.consent, 1); h.close();
});

test('A1 create rejects paths, renderer approved flags, text, identity fields and malformed requests before callbacks', async () => {
  const h = harness();
  for (const raw of [null, [], {}, { requestId: ref(5), approved: true }, { requestId: ref(5), text: 'hello' },
    { requestId: ref(5), path: 'D:\\test.txt' }, { requestId: ref(5), rootHandle: '12' }, { requestId: 'bad' }]) {
    assert.equal((await h.store.create(raw)).ok, false);
  }
  assert.equal(h.calls.scope, 0); assert.equal(h.calls.consent, 0); assert.equal(h.calls.step, 0); h.close();
});

test('A1 only strict true consent succeeds; decline is terminal without creating or spending budget', async () => {
  for (const value of [false, undefined, 'true', { approved: true }]) {
    const h = harness(); h.hook.consent = () => value;
    assert.deepEqual(await h.store.create({ requestId: ref(5) }), { ok: false, status: 'denied' });
    assert.equal(h.calls.step, 0); assert.equal(h.store.getStatus().hasDraft, false);
    h.hook.consent = () => true; assert.equal((await h.store.create({ requestId: ref(6) })).ok, false); h.close();
  }
});

test('A1 scope/budget denial or throw does not adopt a draft or retry', async () => {
  for (const stage of ['scope', 'step']) for (const result of [false, 'true', null, 'throw']) {
    const h = harness(); h.hook[stage] = () => { if (result === 'throw') throw Error('private path'); return result; };
    const row = await h.store.create({ requestId: ref(5) }); assert.equal(row.ok, false);
    assert.equal(JSON.stringify(row).includes('private'), false); assert.equal(h.store.getStatus().hasDraft, false); h.close();
  }
});

test('A1 bounded model append supports Unicode and metadata-only responses, with exact version/hash', async () => {
  const h = harness(), first = await created(h);
  const row = await h.store.appendModel(h.edit(first, '你好🐳\n下一行\t内容'));
  assert.equal(row.ok, true); assert.equal(row.draft.version, 1); assert.equal(row.draft.modified, true);
  assert.equal(row.draft.textSha256, hash('你好🐳\n下一行\t内容')); assert.equal(row.draft.utf8Bytes, Buffer.byteLength('你好🐳\n下一行\t内容'));
  assert.equal(Object.hasOwn(row.draft, 'text'), false); assert.equal(h.calls.step, 2);
  const preview = h.store.preview({ draftRef: first.draftRef }); assert.ok(Object.isFrozen(preview));
  assert.equal(preview.text, '你好🐳\n下一行\t内容'); assert.deepEqual(h.store.readEvidence({ draftRef: first.draftRef }), row.draft); h.close();
});

test('A1 model append rejects oversized/invalid text, extension fields and forged/stale refs without spending steps', async () => {
  const h = harness(), draft = await created(h), request = h.edit(draft, 'hello');
  for (const patch of [{ text: '' }, { text: 'x'.repeat(MAX_MODEL_TEXT_UNITS + 1) }, { text: '\u0000' },
    { text: '\ud800' }, { text: '\udc00' }, { text: '\ud800A' }, { text: '\u0085' }, { path: 'D:\\x.txt' },
    { approved: true }, { source: 'user' }, { expectedVersion: -1 }, { expectedVersion: 0.5 },
    { expectedVersion: 1 }, { draftRef: ref(90) }, { requestId: '' }]) assert.equal((await h.store.appendModel({ ...request, ...patch })).ok, false);
  assert.equal(h.calls.step, 1); assert.equal(h.store.preview({ draftRef: draft.draftRef }).text, ''); h.close();
});

test('A1 human replacement has independent CAS and does not spend model steps, including clear/no-op', async () => {
  const h = harness(), original = await created(h);
  const edit = h.store.editUser(h.edit(original, '人工整理的正文', 11)); assert.equal(edit.ok, true); assert.equal(edit.draft.version, 1);
  assert.equal(h.calls.step, 1); assert.equal(h.store.editUser(h.edit(original, '旧页面覆盖', 12)).status, 'conflict');
  const same = h.store.editUser(h.edit(edit.draft, '人工整理的正文', 13)); assert.equal(same.draft.version, 1);
  const cleared = h.store.editUser(h.edit(same.draft, '', 14)); assert.equal(cleared.draft.version, 2); assert.equal(cleared.draft.textSha256, hash(''));
  assert.equal(cleared.draft.modified, true); h.close();
});

test('A1 human editing during model budget wait is preserved; consumed step is not refunded or retried', async () => {
  const h = harness(), draft = await created(h), entered = deferred(), late = deferred();
  h.hook.step = () => { entered.resolve(); return late.promise; };
  const pending = h.store.appendModel(h.edit(draft, '模型旧尾巴', 10)); await entered.promise;
  const user = h.store.editUser(h.edit(draft, '用户新正文', 11)); assert.equal(user.ok, true);
  late.resolve(true); assert.deepEqual(await pending, { ok: false, status: 'conflict' });
  assert.equal(h.store.preview({ draftRef: draft.draftRef }).text, '用户新正文'); assert.equal(h.calls.step, 2);
  assert.equal((await h.store.appendModel(h.edit(user.draft, '不得重放', 10))).ok, false); assert.equal(h.calls.step, 2); h.close();
});

test('A1 request identity is burned and concurrent model calls never share pending budget', async () => {
  const h = harness(), draft = await created(h), entered = deferred(), late = deferred();
  h.hook.step = () => { entered.resolve(); return late.promise; };
  const pending = h.store.appendModel(h.edit(draft, 'one', 10)); await entered.promise;
  assert.deepEqual(await h.store.appendModel(h.edit(draft, 'two', 11)), { ok: false, status: 'busy' });
  late.resolve(true); const row = await pending; assert.equal(row.ok, true);
  assert.equal((await h.store.appendModel(h.edit(row.draft, 'replay', 10))).ok, false);
  assert.equal(h.store.editUser(h.edit(row.draft, 'replay as user', 10)).ok, false); assert.equal(h.calls.step, 2); h.close();
});

test('A1 snapshots/requests are copied before await; caller mutation cannot rebind text or consent', async () => {
  const h = harness(), entered = deferred(), late = deferred(), request = { requestId: ref(5) }; let detail;
  h.hook.consent = d => { detail = d; entered.resolve(); return late.promise; };
  const creation = h.store.create(request); await entered.promise; request.requestId = ref(99);
  assert.ok(Object.isFrozen(detail)); assert.ok(Object.isFrozen(detail.context)); assert.equal(detail.requestId, ref(5));
  late.resolve(true); const draft = (await creation).draft;
  const stepEntered = deferred(), stepLate = deferred(), append = h.edit(draft, 'original', 10);
  h.hook.step = () => { stepEntered.resolve(); return stepLate.promise; };
  const pending = h.store.appendModel(append); await stepEntered.promise; append.text = 'mutated'; append.draftRef = ref(90);
  stepLate.resolve(true); assert.equal((await pending).ok, true); assert.equal(h.store.preview({ draftRef: draft.draftRef }).text, 'original'); h.close();
});

test('A1 task/app/policy/provider/active changes permanently revoke; restoring values cannot revive body', async () => {
  for (const field of ['taskRef', 'appRef', 'policyRevision', 'recipientRevision', 'active']) {
    const h = harness(), draft = await created(h), old = h.state[field];
    h.state[field] = field === 'active' ? false : field === 'recipientRevision' ? '9'.repeat(64) : ref(99);
    assert.equal(h.store.preview({ draftRef: draft.draftRef }), null); h.state[field] = old;
    assert.equal(h.store.readEvidence({ draftRef: draft.draftRef }), null); assert.equal(h.store.getStatus().hasDraft, false); h.close();
  }
});

test('A1 cancellation of ignored consent/budget callbacks cannot commit late drafts or text; cleanup is idempotent', async () => {
  for (const stage of ['consent', 'step']) {
    const h = harness(), draft = stage === 'step' ? await created(h) : null, entered = deferred(), late = deferred();
    h.hook[stage] = () => { entered.resolve(); return late.promise; };
    const pending = stage === 'consent' ? h.store.create({ requestId: ref(5) }) : h.store.appendModel(h.edit(draft, 'late', 10));
    await entered.promise; h.controller.abort(); assert.equal((await pending).ok, false); late.resolve(true);
    await Promise.resolve(); assert.equal(h.store.getStatus().hasDraft, false); h.close(); h.close();
    assert.equal(h.timers.size, 0); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
  }
});

test('A1 fixed preparation/model deadlines and original task deadline bound ignored callbacks', async () => {
  for (const mode of ['consent', 'append', 'task']) {
    const h = harness(), draft = mode === 'consent' ? null : await created(h), entered = deferred(), late = deferred();
    h.hook[mode === 'consent' ? 'consent' : 'step'] = () => { entered.resolve(); return late.promise; };
    const pending = mode === 'consent' ? h.store.create({ requestId: ref(5) }) : h.store.appendModel(h.edit(draft, 'late'));
    await entered.promise; h.advance(mode === 'consent' ? 61000 : mode === 'append' ? 9000 : 121000);
    assert.equal((await pending).ok, false); late.resolve(true); assert.equal(h.store.getStatus().hasDraft, false);
    assert.equal(h.timers.size, 0); h.close();
  }
});

test('A1 state changes during scope/consent/budget cannot adopt a successor task', async () => {
  for (const stage of ['scope', 'consent', 'step']) {
    const h = harness(); h.hook[stage] = () => { h.state.recipientRevision = 'f'.repeat(64); return true; };
    assert.equal((await h.store.create({ requestId: ref(5) })).ok, false);
    assert.equal(h.store.getStatus().hasDraft, false); h.close();
  }
});

test('A1 64 KiB UTF-8/UTF-16 limits reject unbounded human replacement and model growth without losing existing draft', async () => {
  const h = harness(), draft = await created(h);
  for (const text of ['x'.repeat(MAX_OWNED_DRAFT_BYTES + 1), '鲸'.repeat(21846), '\ud800', '\u0000']) {
    assert.equal(h.store.editUser(h.edit(draft, text, 10)).ok, false);
  }
  const full = h.store.editUser(h.edit(draft, 'x'.repeat(MAX_OWNED_DRAFT_BYTES), 11)); assert.equal(full.ok, true);
  assert.equal((await h.store.appendModel(h.edit(full.draft, 'x', 12))).ok, false); assert.equal(h.calls.step, 1);
  assert.equal(h.store.readEvidence({ draftRef: draft.draftRef }).utf8Bytes, MAX_OWNED_DRAFT_BYTES); h.close();
});

test('A1 local 40-step ceiling remains enforced even with an always-true host budget callback', async () => {
  const h = harness(); let draft = await created(h);
  for (let i = 0; i < 39; i++) { const row = await h.store.appendModel(h.edit(draft, 'x', 10 + i)); assert.equal(row.ok, true); draft = row.draft; }
  assert.equal(h.calls.step, 40); assert.equal(h.store.getStatus().steps, 40);
  assert.equal((await h.store.appendModel(h.edit(draft, 'overflow', 99))).ok, false); assert.equal(h.calls.step, 40);
  assert.equal(h.store.getStatus().hasDraft, false); h.close();
});

test('A1 replay ledger is bounded; human edit flood cannot grow refs or memory indefinitely', async () => {
  const h = harness(); let draft = await created(h);
  for (let i = 0; i < 127; i++) { const row = h.store.editUser(h.edit(draft, String(i), 100 + i)); assert.equal(row.ok, true); draft = row.draft; }
  assert.equal(h.store.editUser(h.edit(draft, 'overflow', 1000)).ok, false);
  assert.equal(h.store.preview({ draftRef: draft.draftRef }).text, '126'); assert.equal(h.calls.step, 1); h.close();
});

test('A1 ref-only preview rejects cross-instance refs/extra fields and cannot leak through status/errors/evidence', async () => {
  const h = harness(), j = harness(), draft = await created(h); await created(j);
  h.store.editUser(h.edit(draft, '<script>private</script>', 10));
  assert.equal(j.store.preview({ draftRef: draft.draftRef }), null);
  assert.equal(h.store.preview({ draftRef: draft.draftRef, approved: true }), null);
  assert.equal(JSON.stringify(h.store.getStatus()).includes('private'), false);
  assert.equal(JSON.stringify(h.store.readEvidence({ draftRef: draft.draftRef })).includes('private'), false);
  assert.deepEqual(Object.keys(h.store.getStatus()).sort(), ['busy', 'hasDraft', 'state', 'steps']);
  h.advance(121000); assert.equal(h.store.preview({ draftRef: draft.draftRef }), null); assert.equal(h.timers.size, 0); h.close(); j.close();
});

test('A1 private ledger has no persistence/input/native adapters or direct renderer/model exposure', () => {
  const source = fs.readFileSync(require.resolve('./computer-owned-drafts'), 'utf8');
  assert.doesNotMatch(source, /require\(['"](?:node:fs|node:child_process|electron|\.\/windows-)/);
  assert.doesNotMatch(source, /writeFile|SendInput|spawn\(|innerHTML/);
  for (const file of ['./main', './preload']) assert.doesNotMatch(fs.readFileSync(require.resolve(file), 'utf8'), /computer-owned-drafts|createComputerOwnedDrafts/);
});
