'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const crypto = require('node:crypto'), { getEventListeners } = require('node:events');
const { createComputerOwnedDrafts } = require('./computer-owned-drafts');
const { createComputerOwnedDraftAgent } = require('./computer-owned-draft-agent');
const { createComputerOwnedDraftPublisher } = require('./computer-owned-draft-publisher');
const { normalizeOwnedDraftModelAction, normalizeOwnedDraftRecipient, OWNED_DRAFT_MODEL_TOOLS } = require('./computer-owned-draft-model-protocol');
const ref = n => n.toString(16).padStart(48, '0'), hash = s => crypto.createHash('sha256').update(s).digest('hex');
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const append = (text, version) => ({ tool: 'owned_draft_append', arguments: { text, expectedVersion: version } });
const finish = version => ({ tool: 'owned_draft_finish', arguments: { expectedVersion: version } });
async function harness(maxSteps = 10, expiresAtMs = 121000) {
  const controller = new AbortController(), timers = new Map(), requests = [], mutations = [], stops = [], confirmations = [];
  let clock = 1000, next = 100, steps = 0, scopeCalls = 0;
  const recipient = { configured: true, recipient: 'https://synthetic.invalid', model: 'fake-tools', revision: hash('fake-config') };
  const context = { active: true, taskRef: ref(1), appRef: ref(2), policyRevision: ref(3), recipientRevision: recipient.revision };
  const setTimer = (fn, ms) => { const id = ++next; timers.set(id, { fn, at: clock + ms }); return id; };
  const clearTimer = id => timers.delete(id), now = () => clock;
  const ledgerHooks = { scope: () => true, step: () => true };
  const store = createComputerOwnedDrafts({ taskRef: context.taskRef, appRef: context.appRef, expiresAtMs,
    signal: controller.signal, getContext: () => context, verifyScope: (s, opts) => ledgerHooks.scope(s, opts), authorizeCreate: () => true,
    consumeStep: (s, opts) => { if (steps >= maxSteps) return false; steps++; return ledgerHooks.step(s, opts); }, now, setTimer, clearTimer });
  const created = await store.create({ requestId: ref(4) }); assert.equal(created.ok, true);
  const draftRef = created.draft.draftRef;
  const hooks = { scope: () => true, recipient: () => recipient, consent: () => true,
    call: request => finish(request.draft.version), read: raw => store.preview(raw),
    append: (raw, opts) => store.appendModel(raw, opts), budget: () => ({ maxSteps, steps }), mutation: v => mutations.push(v) };
  const args = { taskRef: context.taskRef, appRef: context.appRef, draftRef, recipient, expiresAtMs, signal: controller.signal,
    getContext: () => context, verifyScope: (c, opts) => { scopeCalls++; return hooks.scope(c, opts); },
    getRecipient: opts => hooks.recipient(opts), confirmModel: (v, opts) => { confirmations.push(v); return hooks.consent(v, opts); },
    readDraft: raw => hooks.read(raw), appendModel: (raw, opts) => hooks.append(raw, opts), readBudget: () => hooks.budget(),
    callModel: (v, opts) => { requests.push({ request: v, opts }); return hooks.call(v, opts); },
    onMutation: v => hooks.mutation(v), onStop: reason => stops.push(reason), now, setTimer, clearTimer };
  const agent = createComputerOwnedDraftAgent(args); assert.ok(agent);
  return { agent, args, context, recipient, hooks, ledgerHooks, requests, confirmations, mutations, stops, store, draftRef, controller, timers,
    steps: () => steps, scopeCalls: () => scopeCalls, preview: () => store.preview({ draftRef }),
    saveStep: () => { if (steps >= maxSteps) return false; steps++; return true; },
    edit: text => store.editUser({ requestId: ref(++next), draftRef, expectedVersion: store.preview({ draftRef }).version, text }),
    advance(at) { clock = at; for (const [id, row] of [...timers]) if (row.at <= at && timers.has(id)) { timers.delete(id); row.fn(); } },
    close() { agent.cancel(); store.revoke(); } };
}

test('A5a protocol offers only append/finish; strict fields, single atomic action, UTF-16/Unicode and bounded output', () => {
  assert.deepEqual(OWNED_DRAFT_MODEL_TOOLS.map(v => v.function.name), ['owned_draft_append', 'owned_draft_finish']);
  assert.ok(Object.isFrozen(OWNED_DRAFT_MODEL_TOOLS[0].function.parameters.properties.text));
  assert.ok(normalizeOwnedDraftModelAction(append('🐳'.repeat(140), 0)));
  for (const bad of [append('🐳'.repeat(141), 0), append('\ud800', 0), append('x\u0081', 0), append('', 0), append('x', true),
    append('x', -1), append('x', 1.1), { ...append('x', 0), approved: true }, [append('x', 0)],
    { tool: 'owned_draft_append', arguments: { ...append('x', 0).arguments, path: 'D:\\private.txt' } },
    { tool: 'owned_draft_finish', arguments: { expectedVersion: 0, text: 'secret' } },
    { tool: 'computer_click', arguments: { x: 0, y: 0 } }, { tool: 'save_file', arguments: {} }]) assert.equal(normalizeOwnedDraftModelAction(bad), null);
  const raw = append('x', 0), normalized = normalizeOwnedDraftModelAction(raw); raw.arguments.text = 'changed';
  assert.equal(normalized.arguments.text, 'x'); assert.ok(Object.isFrozen(normalized.arguments));
});

test('A5a recipient rejects credentials, paths, missing/unknown fields, unconfigured and invalid revision', () => {
  const raw = { configured: true, recipient: 'https://synthetic.invalid/', model: 'fake', revision: hash('fake') };
  assert.equal(normalizeOwnedDraftRecipient(raw).recipient, 'https://synthetic.invalid');
  for (const recipient of ['file:///private', 'https://u:p@synthetic.invalid', 'https://synthetic.invalid/api', 'https://synthetic.invalid/?key=x'])
    assert.equal(normalizeOwnedDraftRecipient({ ...raw, recipient }), null);
  for (const bad of [{ ...raw, configured: false }, { ...raw, apiKey: 'private' }, { ...raw, model: '' }, { ...raw, revision: ref(5) }])
    assert.equal(normalizeOwnedDraftRecipient(bad), null);
});

test('A5a requires existing owned ledger, synchronous shared budget, pinned recipient and every trusted dependency', async t => {
  const h = await harness(); t.after(h.close);
  for (const key of ['getContext', 'verifyScope', 'getRecipient', 'confirmModel', 'readDraft', 'appendModel', 'readBudget', 'callModel', 'onMutation', 'onStop', 'signal'])
    assert.equal(createComputerOwnedDraftAgent({ ...h.args, [key]: undefined }), null, key);
  for (const expiresAtMs of [1000, 601001, Infinity, 1234.5]) assert.equal(createComputerOwnedDraftAgent({ ...h.args, expiresAtMs }), null);
  assert.equal(createComputerOwnedDraftAgent({ ...h.args, getContext: () => ({ ...h.context, recipientRevision: hash('other') }) }), null);
  assert.equal(createComputerOwnedDraftAgent({ ...h.args, readDraft: () => Promise.resolve(h.preview()) }), null);
  assert.equal(createComputerOwnedDraftAgent({ ...h.args, readBudget: () => Promise.resolve({ maxSteps: 10, steps: 1 }) }), null);
  assert.equal(createComputerOwnedDraftAgent({ ...h.args, draftRef: ref(999) }), null);
});

test('A5a real ledger receives CAS append only after distinct task/full-body/recipient consent; one shared budget', async t => {
  const h = await harness(); t.after(h.close); h.edit('原文 <script>inert</script>');
  h.hooks.call = request => h.requests.length <= 2 ? append('🐳新正文', request.draft.version) : finish(request.draft.version);
  const result = await h.agent.run({ task: '在原文后追加说明' });
  assert.equal(result.status, 'completed'); assert.equal(result.appends, 2); assert.equal(result.modelRequests, 3);
  assert.equal(h.steps(), 3); assert.equal(h.preview().text, '原文 <script>inert</script>🐳新正文🐳新正文');
  const consent = h.confirmations[0]; assert.equal(consent.operation, 'model-owned-draft'); assert.equal(consent.writesFile, false);
  assert.equal(consent.readsScreen, false); assert.equal(consent.storesHistory, false); assert.equal(consent.sendsTaskAndDraft, true);
  assert.equal(consent.draft.text, '原文 <script>inert</script>'); assert.equal(consent.recipient.revision, h.recipient.revision);
  assert.deepEqual(h.mutations.map(v => Object.keys(v)), [['version', 'utf8Bytes'], ['version', 'utf8Bytes']]);
  assert.deepEqual(h.stops, ['completed']); assert.equal(h.agent.isBusy(), false);
  assert.equal(h.timers.size, 1, 'only existing host ledger task timer remains');
  assert.equal(getEventListeners(h.controller.signal, 'abort').length, 1);
  assert.equal((await h.agent.run({ task: 'cannot resume' })).status, 'unavailable');
});

test('A5a invalid start cannot inject authority or touch model; false/truthy/throwing consent never calls model', async t => {
  const h = await harness(); t.after(h.close);
  for (const raw of [null, {}, [], { task: '' }, { task: 'x'.repeat(1001) }, { task: '\ud800' }, { task: 'x', approved: true }, { task: 'x', path: 'D:\\x.txt' }])
    assert.equal((await h.agent.run(raw)).status, 'denied');
  assert.equal(h.agent.getStatus().attempted, false); assert.equal(h.confirmations.length, 0);
  for (const consent of [false, 'true', { approved: true }, 'throws']) {
    const s = await harness(); t.after(s.close); s.hooks.consent = () => { if (consent === 'throws') throw Error('private error'); return consent; };
    const result = await s.agent.run({ task: 'fake' }); assert.notEqual(result.ok, true);
    assert.equal(s.requests.length, 0); assert.equal(s.steps(), 1); assert.equal(s.preview().text, '');
  }
});

test('A5a save step is reserved; low budget makes zero model calls, exhausted generation retains draft for explicit save', async t => {
  for (const max of [1, 2, 3, 40]) {
    const h = await harness(max); t.after(h.close); h.hooks.call = request => append('x', request.draft.version);
    const result = await h.agent.run({ task: 'fake' }); assert.equal(result.status, 'step_limit');
    assert.equal(h.steps(), max > 1 ? max - 1 : 1); assert.equal(h.requests.length, Math.max(0, max - 2));
    assert.equal(result.appends, Math.max(0, max - 2)); assert.equal(h.preview().text.length, result.appends);
    if (max <= 2) assert.equal(h.confirmations.length, 0);
  }
});

test('A5a malformed/parallel/forbidden/oversized model tool stops before append, no retry or generic broker fallback', async t => {
  const bads = [[append('x', 0), finish(0)], { tool: 'set_text', arguments: { text: 'x', ref: 1 } },
    { tool: 'owned_draft_create', arguments: {} }, { tool: 'owned_draft_save', arguments: { approved: true } },
    { tool: 'owned_draft_append', arguments: { expectedVersion: 0, text: 'x', requestId: ref(1) } }, append('x'.repeat(281), 0),
    { content: 'text without a tool' }];
  for (const response of bads) {
    const h = await harness(); t.after(h.close); h.hooks.call = () => response;
    assert.equal((await h.agent.run({ task: 'fake' })).status, 'invalid_response');
    assert.equal(h.requests.length, 1); assert.equal(h.steps(), 1); assert.equal(h.preview().text, '');
  }
});

test('A5a changing recipient origin/model/key revision before, during or after consent/turn refuses transfer or append', async t => {
  for (const phase of ['before', 'consent', 'turn']) for (const field of ['recipient', 'model', 'revision']) {
    const h = await harness(); t.after(h.close);
    const change = () => { h.hooks.recipient = () => ({ ...h.recipient, [field]: field === 'recipient' ? 'https://other.invalid' : field === 'model' ? 'other' : hash('key-changed') }); };
    if (phase === 'before') change();
    if (phase === 'consent') h.hooks.consent = () => { change(); return true; };
    if (phase === 'turn') h.hooks.call = r => { change(); return append('x', r.draft.version); };
    assert.equal((await h.agent.run({ task: 'fake' })).status, 'recipient_changed');
    assert.equal(h.requests.length, phase === 'turn' ? 1 : 0); assert.equal(h.steps(), 1);
  }
});

test('A5a task/policy/scope changes or scope truthiness cannot authorize a turn', async t => {
  for (const change of [() => false, () => 'true', () => { throw Error('private'); }]) {
    const h = await harness(); t.after(h.close); h.hooks.scope = change;
    assert.equal((await h.agent.run({ task: 'fake' })).ok, false); assert.equal(h.requests.length, 0);
  }
  for (const field of ['active', 'taskRef', 'appRef', 'policyRevision', 'recipientRevision']) {
    const h = await harness(); t.after(h.close); h.hooks.consent = () => { h.context[field] = field === 'active' ? false : ref(77); return true; };
    assert.equal((await h.agent.run({ task: 'fake' })).ok, false); assert.equal(h.requests.length, 0);
  }
});

test('A5a manual edit/restore during consent or model call preserves input; no new unconsented draft body transfer', async t => {
  for (const phase of ['consent', 'turn']) {
    const h = await harness(); t.after(h.close); h.edit('initial');
    const edit = () => { h.edit('private new manual text'); h.edit('initial'); };
    if (phase === 'consent') h.hooks.consent = () => { edit(); return true; };
    else h.hooks.call = request => { edit(); return append('model', request.draft.version); };
    assert.equal((await h.agent.run({ task: 'fake' })).status, 'conflict');
    assert.equal(h.requests.length, phase === 'turn' ? 1 : 0); assert.equal(h.preview().text, 'initial');
    assert.equal(JSON.stringify(h.requests).includes('private new manual text'), false); assert.equal(h.steps(), 1);
  }
});

test('A5a model version and CAS conflict during actual ledger append cannot overwrite human input', async t => {
  const h = await harness(); t.after(h.close); h.hooks.call = () => append('x', 999);
  assert.equal((await h.agent.run({ task: 'fake' })).status, 'conflict'); assert.equal(h.steps(), 1);
  const s = await harness(); t.after(s.close); s.hooks.call = r => append('model', r.draft.version);
  s.hooks.append = raw => { s.edit('human'); return s.store.appendModel(raw); };
  assert.equal((await s.agent.run({ task: 'fake' })).status, 'conflict'); assert.equal(s.preview().text, 'human');
  assert.equal(s.requests.length, 1); assert.equal(s.mutations.length, 0);
});

test('A5a append needs true receipt, matching current bytes/version/hash and actual shared step consumption', async t => {
  for (const mode of ['fake', 'no-step', 'corrupt', 'throw', 'async-hook']) {
    const h = await harness(); t.after(h.close); h.hooks.call = r => append('x', r.draft.version);
    if (mode === 'fake') h.hooks.append = raw => ({ ok: true, draft: { draftRef: raw.draftRef, version: 1 } });
    if (mode === 'no-step') h.hooks.append = () => h.edit('x');
    if (mode === 'corrupt') h.hooks.append = async raw => { const r = await h.store.appendModel(raw); return { ...r, draft: { ...r.draft, textSha256: hash('wrong') } }; };
    if (mode === 'throw') h.hooks.append = () => { throw Error('private'); };
    if (mode === 'async-hook') h.hooks.mutation = () => Promise.resolve();
    assert.equal((await h.agent.run({ task: 'fake' })).status, 'append_uncertain'); assert.equal(h.requests.length, 1);
  }
});

test('A5a full-size Unicode body is bounded and authorized; overflow is refused before consuming append budget', async t => {
  const h = await harness(); t.after(h.close); h.edit('🐳'.repeat(16384));
  h.hooks.call = r => append('x', r.draft.version);
  assert.equal((await h.agent.run({ task: 'fake' })).status, 'draft_limit'); assert.equal(h.steps(), 1);
  assert.equal(h.requests[0].request.draft.text, h.preview().text); assert.equal(h.confirmations[0].draft.utf8Bytes, 65536);
  assert.ok(h.agent.getStatus().payloadBytesReserved <= 73728); assert.equal(h.mutations.length, 0);
});

test('A5a cancellation during model call returns promptly but holds busy until original dependency settles; late tool never appends', async t => {
  const h = await harness(); t.after(h.close); const wait = deferred(); h.hooks.call = () => wait.promise;
  const pending = h.agent.run({ task: 'fake' }); await tick(); assert.equal(h.requests.length, 1);
  h.agent.cancel(); const result = await pending; assert.equal(result.status, 'cancelled'); assert.equal(result.settling, true);
  assert.equal(h.requests[0].opts.signal.aborted, true); assert.equal(h.agent.isBusy(), true);
  assert.equal((await h.agent.run({ task: 'fake' })).status, 'unavailable');
  wait.resolve(append('late', 0)); await tick(); assert.equal(h.agent.isBusy(), false); assert.equal(h.preview().text, '');
  assert.equal(h.steps(), 1); assert.deepEqual(h.stops, ['cancelled']);
});

test('A5a decline/cancel during pending consent discards late grant and retains unsettled-dependency gate', async t => {
  const h = await harness(); t.after(h.close); const wait = deferred(); h.hooks.consent = () => wait.promise;
  const pending = h.agent.run({ task: 'fake' }); await tick(); assert.equal(h.confirmations.length, 1);
  h.controller.abort(); assert.equal((await pending).status, 'cancelled'); assert.equal(h.agent.isBusy(), true);
  wait.resolve(true); await tick(); assert.equal(h.requests.length, 0); assert.equal(h.agent.isBusy(), false);
  assert.equal(h.timers.size, 0); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
});

test('A5a private append abort fences actual ledger callbacks, preserves human draft, does not refund already debited steps', async t => {
  for (const mode of ['scope', 'step']) {
    const h = await harness(); t.after(h.close); h.edit('human initial'); const wait = deferred();
    h.hooks.call = r => append('late fragment', r.draft.version);
    h.ledgerHooks[mode] = () => wait.promise;
    const pending = h.agent.run({ task: 'fake' }); await tick(); assert.equal(h.requests.length, 1);
    h.agent.cancel(); assert.equal((await pending).status, 'cancelled');
    assert.equal(h.preview().text, 'human initial'); assert.equal(h.steps(), mode === 'step' ? 2 : 1);
    wait.resolve(true); await tick(); assert.equal(h.preview().text, 'human initial'); assert.equal(h.mutations.length, 0);
    assert.equal(h.edit('human retained').ok, true); assert.equal(h.requests.length, 1);
  }
});

test('A5a private append signal options reject forged/extra arguments; parent task abort still revokes the ledger', async t => {
  const h = await harness(); t.after(h.close);
  for (const opts of [null, [], { signal: null }, { signal: {} }, { signal: 'fake' }, { signal: new AbortController().signal, approved: true }]) {
    assert.equal((await h.store.appendModel({ requestId: ref(900), draftRef: h.draftRef, expectedVersion: 0, text: 'x' }, opts)).status, 'denied');
  }
  const child = new AbortController(); child.abort();
  assert.equal((await h.store.appendModel({ requestId: ref(900), draftRef: h.draftRef, expectedVersion: 0, text: 'x' }, { signal: child.signal })).status, 'cancelled');
  assert.equal(h.steps(), 1); h.controller.abort(); assert.equal(h.preview(), null);
  const s = await harness(); t.after(s.close); const wait = deferred(), liveChild = new AbortController();
  s.ledgerHooks.scope = () => wait.promise;
  const pending = s.store.appendModel({ requestId: ref(901), draftRef: s.draftRef, expectedVersion: 0, text: 'late' }, { signal: liveChild.signal });
  await tick(); s.controller.abort(); assert.equal((await pending).status, 'cancelled');
  assert.equal(liveChild.signal.aborted, false, 'parent abort independently stops the private append');
  assert.equal(getEventListeners(liveChild.signal, 'abort').length, 0); wait.resolve(true); await tick(); assert.equal(s.preview(), null);
});

test('A5a copied structured reply cannot change text/version while post-model recipient checks wait', async t => {
  const h = await harness(); t.after(h.close); const response = append('approved fragment', 0);
  h.hooks.call = r => h.requests.length === 1 ? response : finish(r.draft.version);
  h.hooks.recipient = () => { if (h.requests.length === 1) { response.arguments.text = 'changed after response'; response.arguments.expectedVersion = 999; } return h.recipient; };
  assert.equal((await h.agent.run({ task: 'fake' })).status, 'completed'); assert.equal(h.preview().text, 'approved fragment');
});

test('A5a one original 60-second preparation deadline includes recipient lookup and confirmation, never renews', async t => {
  const h = await harness(10, 301000); t.after(h.close);
  let first = true; h.hooks.recipient = () => { if (first) { first = false; h.advance(5000); } return h.recipient; };
  const wait = deferred(); h.hooks.consent = () => wait.promise;
  const pending = h.agent.run({ task: 'fake' }); await tick(); assert.equal(h.confirmations[0].expiresAtMs, 61000);
  h.advance(61000); assert.equal((await pending).ok, false); assert.equal(h.requests.length, 0);
  wait.resolve(true); await tick(); assert.equal(h.agent.isBusy(), false);
});

test('A5a 30-second model and 8-second scope limits, original shorter task expiry, no timeout retries', async t => {
  for (const mode of ['model', 'scope', 'task']) {
    const h = await harness(10, mode === 'task' ? 4000 : 121000); t.after(h.close); const wait = deferred();
    if (mode === 'scope') h.hooks.scope = () => wait.promise; else h.hooks.call = () => wait.promise;
    const pending = h.agent.run({ task: 'fake' }); await tick();
    if (mode !== 'scope') assert.equal(h.requests[0].opts.expiresAtMs, mode === 'task' ? 4000 : 31000);
    h.advance(mode === 'task' ? 4000 : mode === 'scope' ? 9000 : 31000);
    const result = await pending; assert.equal(result.ok, false); assert.equal(result.settling, true);
    assert.equal(h.requests.length, mode === 'scope' ? 0 : 1);
    wait.resolve(mode === 'scope' ? true : append('late', 0)); await tick(); assert.equal(h.steps(), 1);
  }
});

test('A5a main shared budget cannot be inflated or replaced while waiting for model result', async t => {
  for (const value of [{ maxSteps: 40, steps: 1 }, { maxSteps: 10, steps: 0 }, { maxSteps: 10, steps: 3 }, { maxSteps: 10, steps: true }]) {
    const h = await harness(); t.after(h.close); h.hooks.call = r => { h.hooks.budget = () => value; return append('x', r.draft.version); };
    assert.equal((await h.agent.run({ task: 'fake' })).status, 'budget_changed'); assert.equal(h.steps(), 1); assert.equal(h.requests.length, 1);
  }
});

test('A5a concurrent start is denied before a second confirmation; per-request payload/tool objects are frozen and secret-free', async t => {
  const h = await harness(); t.after(h.close); const wait = deferred(); h.hooks.consent = () => wait.promise;
  const pending = h.agent.run({ task: 'private task' }); await tick();
  assert.equal((await h.agent.run({ task: 'other' })).status, 'unavailable'); assert.equal(h.confirmations.length, 1);
  wait.resolve(true); assert.equal((await pending).status, 'completed');
  const request = h.requests[0].request; assert.ok(Object.isFrozen(request)); assert.ok(Object.isFrozen(request.draft));
  assert.equal(request.maxOutputTokens, 512); assert.equal(request.draft.version, 0);
  assert.doesNotMatch(JSON.stringify(request), /apiKey|path|senderFrame|policyRevision|appRef|draftRef/);
  assert.doesNotMatch(JSON.stringify(h.agent.getStatus()), /private task|synthetic|fake-tools|text|revision/i);
});

test('A5a generated local draft remains saveable through separate A4 WRITE confirmation, never reuses model consent', async t => {
  const h = await harness(4); t.after(h.close); h.hooks.call = r => h.requests.length === 1 ? append('generated', r.draft.version) : finish(r.draft.version);
  assert.equal((await h.agent.run({ task: 'fake' })).status, 'completed'); let writes = 0, consents = 0;
  const publisher = createComputerOwnedDraftPublisher({ taskRef: h.context.taskRef, appRef: h.context.appRef, draftRef: h.draftRef,
    signal: h.controller.signal, expiresAtMs: h.args.expiresAtMs, getContext: () => h.context, verifyScope: () => true,
    readDraft: () => h.preview(), inspectDestination: async ({ filePath }) => ({ kind: 'new-local-text', path: filePath,
      parentIdentity: hash('fake-parent'), exists: false, reparse: false }),
    confirmWrite: v => { consents++; assert.equal(v.operation, 'publish-new-owned-text'); assert.equal(v.draft.text, 'generated'); return true; },
    consumeStep: h.saveStep,
    write: async v => { writes++; assert.equal(await v.authorizeCommit(), true); return { status: 'saved', saved: true,
      textSha256: v.draft.textSha256, utf8Bytes: v.draft.utf8Bytes }; }, now: h.args.now,
    setTimer: h.args.setTimer, clearTimer: h.args.clearTimer });
  const result = await publisher.publish({ filePath: 'D:\\synthetic-only\\new.txt' });
  assert.equal(result.status, 'saved'); assert.equal(writes, 1); assert.equal(consents, 1); assert.equal(h.confirmations.length, 1);
  assert.equal(h.steps(), 3);
});

test('A5 agent has no direct main/renderer caller, arbitrary filesystem/native/model HTTP fallback or generic broker registration', () => {
  const source = fs.readFileSync(require.resolve('./computer-owned-draft-agent'), 'utf8');
  assert.doesNotMatch(source, /require\(['"](?:node:)?(?:fs|child_process|http|https)|fetch\(|requestApi\(|SendInput|editUser\(|writeFile|appendFile|clipboard|console\./);
  for (const file of ['./main', './preload', '../ui/computer-owned-draft-ui'])
    assert.doesNotMatch(fs.readFileSync(require.resolve(file), 'utf8'), /createComputerOwnedDraftAgent|owned_draft_append|owned-draft-model\/v1/);
  assert.doesNotMatch(fs.readFileSync(require.resolve('../engine/core/desktop_tool_broker.py'), 'utf8'), /owned_draft_append|owned_draft_finish/);
});
