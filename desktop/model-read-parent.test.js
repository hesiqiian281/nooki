'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const api = require('./model-read-parent.contract');
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function clock() {
  const time = { mono: 1000, wall: 200000 }, timers = new Map(); let next = 0;
  const ports = { mono: () => time.mono, wall: () => time.wall,
    set: (fn, ms) => { const id = ++next; timers.set(id, { fn, due: time.mono + ms }); return id; },
    clear: id => { timers.delete(id); } };
  return { time, timers, ports, advance(ms, fire = false) { time.mono += ms; time.wall += ms; if (fire) for (const [id, v] of [...timers]) if (v.due <= time.mono) { timers.delete(id); v.fn(); } } };
}
function harness(t, options = {}) {
  const c = clock(), files = options.files || [{ path: 'README.md', content: 'own fixture 鲸鱼娘\n' }, { path: 'src/a.js', content: 'const x = 1;\n' }];
  const source = api.createReadSourceForTest({ enabled: true, files });
  const budget = api.createReadBudgetForTest({ enabled: true, clock: c.ports, maxRequests: options.maxRequests ?? 4, requestsUsed: options.requestsUsed ?? 2,
    maxOutputTokens: 128, totalLimit: options.totalLimit ?? 100, reported: options.reported ?? 3 });
  c.advance(options.delay || 0);
  const model = api.createFixedReadModelPortForTest({ enabled: true, hold: options.modelHold || false, outcome: options.outcome || 'valid' });
  const state = { frame: {}, backend: {}, source, budget, recipientRevision: 'recipient1', policyRevision: 'policy1', networkRevision: 'network1',
    dailyRevision: 'daily1', goalRevision: 'goal1', enabled: true, visible: true, locked: false, quitting: false, migrating: false };
  const listeners = new Set(), projections = [], waiting = [];
  const host = { clock: c.ports, context: () => state,
    subscribeSafety: fn => {
      listeners.add(fn); if (options.subscribeSync) fn(options.subscribeSync);
      if (options.subscribeThrows) throw Error('partial registration');
      return () => { listeners.delete(fn); if (options.removeThrows) throw Error('private raw error'); };
    },
    confirm: (p, signal) => {
      projections.push(p);
      if (options.onConfirm) return options.onConfirm(p, signal);
      if (p.stage === options.holdStage) { const d = deferred(); waiting.push(d); return d.promise; }
      return Promise.resolve({ approved: p.stage !== options.denyStage });
    } };
  const ports = { enabled: true, source, budget, model, host, syntheticMeterReady: options.meterReady !== false };
  const parent = api.createReadParentForTest(ports), intent = { version: api.VERSION, operation: 'read-and-propose', goal: 'Explain own files and suggest a replacement.' };
  const started = parent.begin(intent), owner = started.owner;
  const h = { c, files, source, budget, model, state, listeners, projections, waiting, host, ports, parent, owner, intent, started,
    fire: reason => { for (const fn of [...listeners]) fn(reason); },
    ready: async (until = 'forward') => { for (const stage of ['source', 'metadata', 'body', 'forward']) { const r = await parent.confirm(owner, stage); if (!r.ok || stage === until) return r; } } };
  t.after(async () => { if (owner) parent.stop(owner); model.release(); for (const d of waiting) d.resolve({ approved: false }); await tick(); listeners.clear(); c.timers.clear(); });
  return h;
}

test('MR7 all disabled constructors ignore host, files, budget and sender getters', () => {
  for (const name of ['createReadSourceForTest', 'createReadBudgetForTest', 'createFixedReadModelPortForTest', 'createReadParentForTest']) {
    const opts = { get host() { throw Error('touched'); }, get files() { throw Error('touched'); }, get model() { throw Error('touched'); } };
    assert.deepEqual(api[name](opts), name === 'createReadParentForTest' ? { enabled: false, code: 'disabled' } : null);
    assert.throws(() => api[name]({ enabled: 'true' }), /enablement_invalid/);
  }
});
test('MR7 one own task has four independent consents, frozen human-readable request and same original ledger', async t => {
  const h = harness(t); assert(h.started.ok);
  assert.equal(h.parent.status(h.owner).captureBytes, 0);
  await h.ready('metadata'); assert.equal(h.parent.status(h.owner).captureBytes, 0); assert.equal(h.model.status().calls, 0);
  await h.parent.confirm(h.owner, 'body'); assert(h.parent.status(h.owner).captureBytes > 0); assert.equal(h.model.status().calls, 0);
  await h.parent.confirm(h.owner, 'forward');
  assert.deepEqual(h.projections.map(p => p.stage), ['source', 'metadata', 'body', 'forward']);
  const p = h.projections[3], frozen = JSON.parse(p.requestPreview);
  assert.equal(frozen.files[0].content, h.files[0].content); assert.equal(frozen.goal, h.intent.goal);
  assert.equal(frozen.model, 'deepseek-flash'); assert.equal(frozen.thinking.type, 'disabled'); assert.equal(frozen.stream, false);
  for (const k of ['taskRef', 'captureRef', 'sourceRef', 'budgetOwnerRef']) assert.match(frozen.binding[k], /^[a-f0-9]{48}$/);
  assert.equal(frozen.binding.generation, 1); assert.match(frozen.inputDigest, /^[a-f0-9]{64}$/);
  assert.equal(createHash('sha256').update(p.requestPreview).digest('hex'), p.requestHash);
  assert.equal(p.actualExternalSendAvailable, false); assert(Object.isFrozen(p)); assert(Object.isFrozen(p.files));
  const d = await h.parent.dispatch(h.owner); assert.equal(d.code, 'fixture_model_settled');
  assert.equal(h.model.status().calls, 1); assert.equal(h.model.status().requestHash, p.requestHash);
  assert.deepEqual(api.inspectReadBudgetForTest(h.budget), { requestsUsed: 3, reported: 13, outstanding: 0, claimed: true, invalid: false, maxRequests: 4, maxOutputTokens: 128 });
  const s = h.parent.status(h.owner); assert.equal(s.cleanup, 'complete'); assert.equal(s.contentAvailable, false); assert.equal(s.actionsUsed, 7);
  assert.equal(api.inspectReadSourceForTest(h.source).contentAvailable, false);
  for (const k of ['productionReady', 'parentBudgetBound', 'modelForwardingAllowed', 'auditBound', 'resumable']) assert.equal(s[k], false);
  assert.equal(h.listeners.size, 0); assert.equal(h.c.timers.size, 0);
  assert.equal((await h.parent.dispatch(h.owner)).ok, false); assert.equal(h.model.status().calls, 1);
});
for (const stage of ['source', 'metadata', 'body', 'forward']) test('MR7 refusal at ' + stage + ' never dispatches or retries', async t => {
  const h = harness(t, { denyStage: stage }); const r = await h.ready(stage); assert.equal(r.code, stage + '_denied');
  const s = h.parent.status(h.owner); assert.equal(s.captureBytes > 0, stage === 'forward'); assert.equal(s.contentAvailable, false);
  assert.equal(s.cleanup, 'complete'); assert.equal(h.model.status().calls, 0); assert.equal(api.inspectReadBudgetForTest(h.budget).requestsUsed, 2);
  assert.equal(api.inspectReadSourceForTest(h.source).contentAvailable, false);
  await h.parent.confirm(h.owner, stage); assert.equal(h.projections.filter(p => p.stage === stage).length, 1);
});
for (const stage of ['source', 'metadata', 'body', 'forward']) test('MR7 cancel at ' + stage + ' keeps ORIGINAL confirmation pending; late consent cannot revive', async t => {
  const h = harness(t, { holdStage: stage });
  for (const s of ['source', 'metadata', 'body', 'forward']) { if (s === stage) break; await h.parent.confirm(h.owner, s); }
  const pending = h.parent.confirm(h.owner, stage); assert.equal(h.waiting.length, 1);
  assert.equal((await h.parent.confirm(h.owner, stage)).code, 'work_pending');
  h.parent.stop(h.owner); assert.equal((await pending).code, 'cancelled');
  assert.equal(h.parent.status(h.owner).cleanup, 'pending'); assert.equal(h.parent.status(h.owner).confirmationsPending, 1);
  assert.equal(h.parent.status(h.owner).contentAvailable, false);
  h.waiting[0].resolve({ approved: true }); await tick();
  assert.equal(h.parent.status(h.owner).code, 'cancelled'); assert.equal(h.parent.status(h.owner).cleanup, 'complete');
  assert.equal(h.model.status().calls, 0); assert.equal(h.parent.begin(h.intent).code, 'parent_reused');
});
for (const [key, value, reason] of [
  ['frame', {}, 'frame_changed'], ['backend', {}, 'backend_changed'], ['source', {}, 'binding_changed'], ['budget', {}, 'binding_changed'],
  ['recipientRevision', 'recipient2', 'recipient_changed'], ['policyRevision', 'policy2', 'policy_changed'], ['networkRevision', 'network2', 'network_changed'],
  ['dailyRevision', 'daily2', 'daily_changed'], ['goalRevision', 'goal2', 'goal_changed'], ['enabled', false, 'disabled'], ['visible', false, 'hidden'],
  ['locked', true, 'locked'], ['quitting', true, 'quitting'], ['migrating', true, 'migrating'],
]) test('MR7 forward approval cannot rebind ' + key, async t => {
  const h = harness(t, { holdStage: 'forward' }); await h.ready('body'); const p = h.parent.confirm(h.owner, 'forward');
  h.state[key] = value; h.waiting[0].resolve({ approved: true }); assert.equal((await p).code, reason);
  assert.equal(h.model.status().calls, 0); assert.equal(h.parent.status(h.owner).contentAvailable, false);
});
for (const reason of ['frame_changed', 'locked', 'hidden', 'backend_exited', 'quitting', 'migrating', 'unknown-safety']) test('MR7 latched safety event ' + reason + ' survives context restoration', async t => {
  const h = harness(t); await h.ready(); h.fire(reason);
  assert.equal((await h.parent.dispatch(h.owner)).code, reason === 'unknown-safety' ? 'lifecycle_invalid' : reason);
  assert.equal(h.model.status().calls, 0);
});
test('MR7 source factory snapshots inputs; changing caller files cannot replace consent payload', async t => {
  const h = harness(t); await h.ready('body'); h.files[0].content = 'changed'; h.files.reverse(); await h.parent.confirm(h.owner, 'forward');
  const data = JSON.parse(h.projections.at(-1).requestPreview); assert.equal(data.files[0].path, 'README.md'); assert.match(data.files[0].content, /鲸鱼娘/);
  assert.throws(() => { h.projections.at(-1).requestPreview = 'replacement'; }, TypeError);
});
test('MR7 same bytes in distinct new tasks have distinct task, capture and budget binding', async t => {
  const a = harness(t), b = harness(t); await a.ready(); await b.ready();
  const x = JSON.parse(a.projections.at(-1).requestPreview), y = JSON.parse(b.projections.at(-1).requestPreview);
  assert.notEqual(x.binding.taskRef, y.binding.taskRef); assert.notEqual(x.binding.captureRef, y.binding.captureRef);
  assert.notEqual(x.binding.budgetOwnerRef, y.binding.budgetOwnerRef); assert.notEqual(a.projections.at(-1).requestHash, b.projections.at(-1).requestHash);
});
test('MR7 copied/old owner, source, budget or callback model cannot become new authority', t => {
  const h = harness(t); assert.equal(h.parent.status({ ...h.owner }).code, 'owner_invalid');
  for (const [key, replacement] of [['source', {}], ['budget', {}], ['model', { start: () => { throw Error('must not execute'); } }]]) {
    assert.throws(() => api.createReadParentForTest({ ...h.ports, [key]: replacement }), /parent_ports_invalid/);
  }
  assert.equal(h.parent.status(Object.freeze({ modelSlots: 0 })).code, 'owner_invalid');
});
test('MR7 claimed original budget/model cannot be renewed by another factory after stop', t => {
  const h = harness(t); h.parent.stop(h.owner); const other = api.createReadParentForTest(h.ports);
  assert.equal(other.begin(h.intent).code, 'parent_reused'); assert.equal(api.inspectReadBudgetForTest(h.budget).requestsUsed, 2);
});
for (const intent of [{ version: 'local-fixture-intent-v1', operation: 'run-fixed-fixture', goal: 'x' },
  { version: api.VERSION, operation: 'read-and-propose', goal: 'x', modelSlots: 2 },
  { version: api.VERSION, operation: 'read-and-propose', goal: '' }]) test('MR7 rejects incompatible intent ' + JSON.stringify(intent), t => {
  const h = harness(t); assert.equal(h.parent.begin(intent).code, 'intent_invalid'); assert.equal(h.model.status().calls, 0);
});
test('MR7 metering blocker never opens forward dialog, even when caller flips original options', async t => {
  const h = harness(t, { meterReady: false }); h.ports.syntheticMeterReady = true; await h.ready('body');
  assert.equal((await h.parent.confirm(h.owner, 'forward')).code, 'metering_blocked');
  assert.equal(h.projections.length, 3); assert.equal(h.model.status().calls, 0); assert.equal(h.parent.status(h.owner).contentAvailable, false);
});
test('MR7 total ledger limit combines prior reported usage and this one fixed attempt', async t => {
  const h = harness(t, { totalLimit: 12 }); await h.ready('body'); assert.equal((await h.parent.confirm(h.owner, 'forward')).code, 'budget_exhausted');
  assert.equal(h.projections.length, 3); assert.equal(h.model.status().calls, 0);
});
test('MR7 original budget invalidation after approval prevents reservation', async t => {
  const h = harness(t); await h.ready(); api.invalidateReadBudgetForTest(h.budget);
  assert.equal((await h.parent.dispatch(h.owner)).code, 'budget_invalid'); assert.equal(api.inspectReadBudgetForTest(h.budget).requestsUsed, 2);
});
test('MR7 fixed final request bound denies whole request before forward dialog', async t => {
  const h = harness(t, { files: [{ path: 'a.txt', content: 'a'.repeat(16384) }] }); await h.ready('body');
  assert.equal((await h.parent.confirm(h.owner, 'forward')).code, 'input_limit'); assert.equal(h.projections.length, 3); assert.equal(h.model.status().calls, 0);
});
for (const stage of ['ready', 'forward', 'source']) test('MR7 wrong order ' + stage + ' is terminal without source/model side effects', async t => {
  const h = harness(t); if (stage === 'source') await h.parent.confirm(h.owner, 'source');
  assert.equal((await h.parent.confirm(h.owner, stage)).code, 'order_invalid'); assert.equal(h.model.status().calls, 0);
});
test('MR7 source/body consent alone cannot authorize dispatch', async t => {
  const h = harness(t); await h.ready('body'); assert.equal((await h.parent.dispatch(h.owner)).code, 'dispatch_denied'); assert.equal(h.model.status().calls, 0);
});
for (const kind of ['cancel', 'timer', 'late-response']) test('MR7 in-flight ' + kind + ' never refunds/replays and retains actual settlement', async t => {
  const h = harness(t, { modelHold: true }); await h.ready(); const work = h.parent.dispatch(h.owner);
  assert.equal((await h.parent.dispatch(h.owner)).code, 'work_pending');
  assert.equal(api.inspectReadBudgetForTest(h.budget).outstanding, 1);
  if (kind === 'cancel') h.parent.stop(h.owner); else h.c.advance(60001, kind === 'timer');
  if (kind !== 'late-response') {
    await work; assert.equal(h.parent.status(h.owner).cleanup, 'pending'); assert.equal(h.parent.status(h.owner).workPending, 1);
  }
  h.model.release(); await work; await tick();
  const s = h.parent.status(h.owner); assert.equal(s.code, kind === 'cancel' ? 'cancelled' : 'expired'); assert.equal(s.cleanup, 'complete');
  assert.equal(s.contentAvailable, false); assert.equal(s.modelCallsStarted, 1);
  assert.equal(api.inspectReadBudgetForTest(h.budget).reported, 13); assert.equal(api.inspectReadBudgetForTest(h.budget).requestsUsed, 3);
  await h.parent.dispatch(h.owner); assert.equal(h.model.status().calls, 1);
});
for (const outcome of ['unknown', 'failed']) test('MR7 ' + outcome + ' reply cannot turn reservation into not-started', async t => {
  const h = harness(t, { outcome }); await h.ready(); assert.equal((await h.parent.dispatch(h.owner)).code, 'model_unknown');
  assert.equal(h.parent.status(h.owner).attempt, 'unknown'); assert.equal(h.parent.status(h.owner).cleanup, 'complete');
  assert.equal(api.inspectReadBudgetForTest(h.budget).reported, 3); assert.equal(api.inspectReadBudgetForTest(h.budget).requestsUsed, 3);
});
test('MR7 original deadline includes pre-parent delay and all consent time', async t => {
  const h = harness(t, { delay: 50000 }); assert.equal(h.parent.status(h.owner).expiresAtMs, 260000);
  h.c.advance(9999); await h.ready('body'); h.c.advance(1);
  assert.equal((await h.parent.confirm(h.owner, 'forward')).code, 'expired'); assert.equal(h.model.status().calls, 0);
});
for (const domain of ['mono', 'wall']) test('MR7 backwards ' + domain + ' and clock rebinding stop without renewal', async t => {
  const h = harness(t); await h.ready('body'); h.c.time[domain]--;
  assert.equal((await h.parent.confirm(h.owner, 'forward')).code, 'clock_invalid'); assert.equal(h.model.status().calls, 0);
});
test('MR7 replacing clock function cannot move original deadline', t => {
  const h = harness(t); h.c.ports.mono = () => 1000; assert.equal(h.parent.status(h.owner).code, 'clock_invalid');
});
for (const response of [{ approved: 'yes' }, { approved: true, newBudget: true }, null]) test('MR7 invalid consent result ' + JSON.stringify(response), async t => {
  const h = harness(t, { onConfirm: () => Promise.resolve(response) }); assert.equal((await h.parent.confirm(h.owner, 'source')).code, 'confirmation_failed');
});
test('MR7 arbitrary thenable is not original dialog Promise', async t => {
  const h = harness(t, { onConfirm: () => ({ then() { throw Error('not invoked'); } }) });
  assert.equal((await h.parent.confirm(h.owner, 'source')).code, 'confirmation_failed'); assert.equal(h.parent.status(h.owner).cleanup, 'complete');
});
test('MR7 dialog rejection is finite and does not leak underlying error', async t => {
  const h = harness(t, { onConfirm: () => Promise.reject(Error('private error secret')) });
  assert.equal((await h.parent.confirm(h.owner, 'source')).code, 'confirmation_failed'); assert(!JSON.stringify(h.parent.status(h.owner)).includes('private'));
});
test('MR7 unsubscribe failure stays cleanup-failed, never complete', t => {
  const h = harness(t, { removeThrows: true }); h.parent.stop(h.owner); assert.equal(h.parent.status(h.owner).cleanup, 'failed');
});
test('MR7 invalid source schema is rejected without getter execution or path normalization', () => {
  for (const file of [{ path: '../a.txt', content: 'x' }, { path: 'CONFIG.txt', content: 'x' }, { path: 'a.txt', content: '\ud800' },
    { path: 'a.txt', get content() { throw Error('getter executed'); } }]) assert.throws(() => api.createReadSourceForTest({ enabled: true, files: [file] }), /source_invalid/);
});

test('MR7 hole/symbol/accessor array cannot replace a fixed file with an inherited callback', () => {
  const sparse = new Array(1); sparse[Symbol('substitute')] = { path: 'a.txt', content: 'x' };
  const custom = new Array(1); custom.map = () => { throw Error('must not execute'); };
  const access = [{ path: 'a.txt', content: 'x' }]; Object.defineProperty(access, '0', { get() { throw Error('must not execute'); }, enumerable: true });
  for (const files of [sparse, custom, access]) assert.throws(() => api.createReadSourceForTest({ enabled: true, files }), /source_invalid/);
});
test('MR7 released source cannot be recycled with a fresh budget and model', t => {
  const a = harness(t), b = harness(t);
  const reuse = api.createReadParentForTest({ ...b.ports, source: a.source, host: { ...b.host, context: () => ({ ...b.state, source: a.source }) } });
  a.parent.stop(a.owner); assert.equal(reuse.begin(b.intent).code, 'parent_reused');
  assert.equal(api.inspectReadSourceForTest(a.source).contentAvailable, false);
  assert.equal(api.inspectReadBudgetForTest(b.budget).requestsUsed, 2);
});
test('MR7 full pre-existing request budget denies forward confirmation', async t => {
  const h = harness(t, { requestsUsed: 4 }); await h.ready('body');
  assert.equal((await h.parent.confirm(h.owner, 'forward')).code, 'budget_exhausted'); assert.equal(h.projections.length, 3);
});
test('MR7 final canonical UTF8 limit accepts exactly 16384 bytes and refuses 16385', async t => {
  const base = harness(t, { files: [{ path: 'a.txt', content: '' }] }); await base.ready();
  const overhead = Buffer.byteLength(base.projections.at(-1).requestPreview);
  for (const [size, expected] of [[16384, 'forward_approved'], [16385, 'input_limit']]) {
    // The byteCount field grows from one digit to five at this boundary.
    const n = size - overhead - 4;
    const h = harness(t, { files: [{ path: 'a.txt', content: 'x'.repeat(n) }] });
    await h.ready('body'); const r = await h.parent.confirm(h.owner, 'forward'); assert.equal(r.code, expected);
    if (r.ok) assert.equal(Buffer.byteLength(h.projections.at(-1).requestPreview), size);
    assert.equal(h.model.status().calls, 0);
  }
});

test('MR7 new candidate cannot be recognized as old private or R3 parent', t => {
  const h = harness(t);
  assert.equal(require('./local-agent-runtime/parent.contract').isPrivateParentFactory(h.parent), false);
  assert.equal(require('./project-read-local-parent').isLocalCopyParent(h.parent), false);
  assert.throws(() => require('./local-agent-private-admission').createPrivateAdmission({ enabled: true, parents: h.parent }), /admission_ports_invalid/);
});
test('MR7 reentrant revocation while attaching lifecycle removes the actual registration', t => {
  const h = harness(t, { subscribeSync: 'locked' }); assert.equal(h.started.code, 'locked');
  assert.equal(h.parent.status(h.owner).cleanup, 'complete'); assert.equal(h.listeners.size, 0); assert.equal(h.c.timers.size, 0);
  assert.equal(api.inspectReadSourceForTest(h.source).contentAvailable, false);
});
test('MR7 partially installed throwing lifecycle cannot claim successful cleanup', t => {
  const h = harness(t, { subscribeThrows: true }); assert.equal(h.started.code, 'lifecycle_unavailable');
  assert.equal(h.parent.status(h.owner).cleanup, 'failed'); assert.equal(h.listeners.size, 1);
  assert.equal(h.parent.status(h.owner).contentAvailable, false); assert.equal(h.model.status().calls, 0);
});
test('MR7 final approval does not exempt dispatch from a last-moment recipient change', async t => {
  const h = harness(t); await h.ready(); h.state.recipientRevision = 'recipient2';
  assert.equal((await h.parent.dispatch(h.owner)).code, 'recipient_changed');
  assert.equal(api.inspectReadBudgetForTest(h.budget).requestsUsed, 2); assert.equal(h.model.status().calls, 0);
});
test('MR7 total ledger bound accepts exactly fixed cost plus prior reported usage', async t => {
  const h = harness(t, { totalLimit: 13 }); await h.ready(); assert.equal((await h.parent.dispatch(h.owner)).ok, true);
  assert.equal(api.inspectReadBudgetForTest(h.budget).reported, 13);
});
test('MR7 non-finite clock and invalid context schema stop without raw-error leakage', async t => {
  const a = harness(t); a.c.time.mono = NaN; assert.equal(a.parent.status(a.owner).code, 'clock_invalid');
  const b = harness(t); Object.defineProperty(b.state, 'recipientRevision', { enumerable: true, get() { throw Error('private error'); } });
  assert.equal(b.parent.status(b.owner).code, 'context_invalid');
  assert.equal((await b.parent.confirm(b.owner, 'source')).code, 'context_invalid');
});
