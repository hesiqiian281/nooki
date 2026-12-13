'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const recipe = require('./local-agent-runtime/messages.contract');
const oldRecipe = require('../scripts/lib/local-agent-session.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const ROOT = path.resolve(__dirname, '..');
const INTENT = Object.freeze({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' });
const RECEIPT = Object.freeze({ outcome: 'completed', usageState: 'valid' });
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function harness(t) {
  const config = structuredClone(fixture.configuration), receiver = recipe.configuration(config), calls = [];
  let mono = 100, wall = 100000, listener = null, proposal;
  const timers = new Map(); let next = 1;
  const context = { frame: {}, backend: {}, recipient: { kind: 'text-metadata', ...receiver },
    policyRevision: config.policyRevision, networkRevision: config.networkRevision, locked: false, visible: true,
    backendReady: true, busy: false, quitting: false, migrating: false };
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: ROOT, resourcesPath: ROOT }), getContext: () => context,
    confirm: value => { proposal = value; return Promise.resolve({ response: 0 }); },
    subscribeSafety: callback => { listener = callback; return () => { listener = null; }; },
    clock: { mono: () => mono, wall: () => wall, set: (fn, ms) => { const id = next++; timers.set(id, { fn, at: mono + ms }); return id; }, clear: id => timers.delete(id) }
  } });
  const owner = (await candidate.parents.begin(INTENT)).owner;
  let failConfig = false, execute = () => Promise.resolve(RECEIPT);
  const ports = { configuration: () => { if (failConfig) throw Error('do-not-export-private-detail'); return config; },
    execute: (body, authority) => { calls.push({ body, authority }); return execute(body, authority); } };
  const session = candidate.createTextSession(owner, ports);
  t.after(() => candidate.parents.close());
  return { candidate, parents: candidate.parents, owner, ports, config, context, calls, session, proposal,
    initial: () => recipe.message(receiver, fixture.configuration.maxOutputTokens, 'initial'),
    result: view => recipe.message(receiver, fixture.configuration.maxOutputTokens, 'result', view),
    setExecute: fn => { execute = fn; }, failConfig: () => { failConfig = true; }, recoverConfig: () => { failConfig = false; },
    emit: reason => listener?.(reason), advance: ms => { mono += ms; wall += ms; for (const v of [...timers.values()]) if (v.at <= mono) v.fn(); } };
}
async function initialRound(h) {
  const offered = h.session.prepare(h.initial()); assert.equal(offered.code, 'prepared');
  assert.equal((await h.session.dispatch(offered.ticket)).code, 'model_settled'); await flush();
  const read = h.session.read(); assert.equal(read.code, 'read_verified'); return read.view;
}
test('runtime fixed messages match old JS and Python byte-for-byte on the supported fixture', () => {
  const rec = recipe.configuration(fixture.configuration);
  const payload = { recipient: rec, initial: recipe.message(rec, 64, 'initial'), result: recipe.message(rec, 64, 'result', fixture.view) };
  assert.equal(recipe.canonical(rec), oldRecipe.canonical(oldRecipe.configuration(fixture.configuration)));
  assert.equal(recipe.canonical(payload.initial), oldRecipe.canonical(oldRecipe.message(rec, 64, 'initial')));
  assert.equal(recipe.canonical(payload.result), oldRecipe.canonical(oldRecipe.message(rec, 64, 'result', fixture.view)));
  const script = 'import json,sys; from core.local_agent_offline_contract import configuration,message,canonical; f=json.load(sys.stdin); r=configuration(f["configuration"]); print(canonical({"recipient":r,"initial":message(r,64,"initial"),"result":message(r,64,"result",f["view"])}))';
  const child = spawnSync(path.join(ROOT, 'engine/.venv/Scripts/python.exe'), ['-c', script], { cwd: path.join(ROOT, 'engine'), windowsHide: true,
    input: JSON.stringify(fixture), encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr); assert.equal(child.stdout.trim(), recipe.canonical(payload));
});
for (const change of [{ endpoint: 'http://synthetic.invalid/v1' }, { endpoint: 'https://127.0.0.1/v1' }, { endpoint: 'https://127.1' },
  { endpoint: 'https://synthetic.invalid:443/v1' }, { endpoint: 'https://user:secret@synthetic.invalid/v1' },
  { endpoint: 'https://synthetic.invalid/v1?key=secret' }, { endpoint: 'https://synthetic.invalid/v1#x' },
  { endpoint: 'https://synthetic.invalid/v1/../v2' }, { model: true }, { epoch: false }, { epoch: -1 },
  { credentialRevision: 'not-a-key' }, { maxOutputTokens: 0 }, { maxOutputTokens: 513 }, { maxOutputTokens: 1.5 }, { dailyLimit: false }, { dailyLimit: -1 }, { approved: true }]) {
  test('recipient configuration rejects coercion / ambiguous fields: ' + JSON.stringify(change), () => {
    assert.throws(() => recipe.configuration({ ...fixture.configuration, ...change }), /invalid/);
  });
}
test('canonicalization rejects accessors without executing them, symbols, sparse arrays, classes and cycles', () => {
  let reads = 0;
  const getter = Object.defineProperty({}, 'key', { enumerable: true, get() { reads++; return 'secret'; } });
  const arrayGetter = []; Object.defineProperty(arrayGetter, '0', { enumerable: true, get() { reads++; return 1; } });
  const cycle = {}; cycle.self = cycle;
  for (const value of [getter, arrayGetter, { [Symbol('x')]: 1 }, new Array(1), new Date(), cycle, NaN, 1.5, '\ud800', 'x'.repeat(16385)]) assert.throws(() => recipe.canonical(value));
  assert.equal(reads, 0);
});
test('full isolated sequence uses original owner, exactly two model slots and one verified read', async t => {
  const h = await harness(t), view = await initialRound(h);
  assert.deepEqual(view, fixture.view); assert(Object.isFrozen(view));
  const offered = h.session.prepare(h.result(view)); assert.equal(offered.code, 'prepared');
  assert.equal((await h.session.dispatch(offered.ticket)).code, 'model_settled'); await flush();
  assert.deepEqual(h.session.status(), { code: 'sequence_settled', phase: 'settled', models: 2, steps: 1,
    executions: 2, observedSettlements: 2, pending: false, deliveryUnknown: false, listenerPending: false });
  assert.equal(h.parents.status().modelSlotsUsed, 2); assert.equal(h.parents.status().stepsUsed, 1); assert.equal(h.parents.status().pendingWork, 0);
  assert.equal(h.session.prepare(h.initial()).code, 'phase_denied'); assert.deepEqual(h.candidate.capabilities, []);
  assert.equal(h.calls.length, 2); assert(h.calls.every(c => c.authority.remainingMs <= 30000 && c.authority.expiresAtMs === 130000));
});
test('native confirmation includes pinned recipient and no credential material', async t => {
  const h = await harness(t);
  assert.deepEqual(h.proposal.recipient, h.context.recipient); assert(Object.isFrozen(h.proposal.recipient));
  assert(!JSON.stringify(h.proposal).includes('credentialRevision'));
  assert.equal(h.parents.authority({}).code, 'owner_invalid'); assert.equal(h.parents.revoke(h.owner, 'invented_error').code, 'reason_invalid');
});
test('constructor failure is sanitized, reserves nothing and never uses a default executor', async t => {
  const h = await harness(t); h.parents.finish(h.owner);
  const fresh = (await h.parents.begin(INTENT)).owner;
  for (const ports of [{ configuration: () => h.config }, { ...h.ports, defaultEnabled: true },
    { configuration: () => { throw Error('sensitive-native-detail'); }, execute: h.ports.execute }]) {
    assert.throws(() => h.candidate.createTextSession(fresh, ports), /text_ports_invalid|recipient_unavailable/);
  }
  assert.equal(h.calls.length, 0); assert.equal(h.parents.status().modelSlotsUsed, 0);
});
test('configuration cannot substitute a receiver after the native proposal was approved', async t => {
  const h = await harness(t); h.parents.finish(h.owner);
  const fresh = (await h.parents.begin(INTENT)).owner;
  assert.throws(() => h.candidate.createTextSession(fresh, { configuration: () => ({ ...h.config, model: 'not-approved' }), execute: h.ports.execute }), /recipient_denied/);
  assert.equal(h.calls.length, 0); assert.equal(h.parents.status().modelSlotsUsed, 0);
});
for (const key of ['model', 'messages', 'tools', 'max_tokens', 'stream', 'parallel_tool_calls', 'tool_choice', 'approved']) {
  test('complete body mutation is withheld before any model slot / execute: ' + key, async t => {
    const h = await harness(t), body = structuredClone(h.initial());
    const changes = { model: 'other', messages: [{ role: 'user', content: 'read C:/Users' }], tools: [], max_tokens: 65,
      stream: true, parallel_tool_calls: true, tool_choice: 'required', approved: true };
    body[key] = changes[key]; assert.equal(h.session.prepare(body).code, 'message_denied');
    assert.equal(h.calls.length, 0); assert.equal(h.parents.status().modelSlotsUsed, 0);
  });
}
test('published fixed recipe cannot be mutated, including nested tool arguments', async t => {
  const h = await harness(t), body = h.initial();
  assert.throws(() => { body.tools[0].function.name = 'shell'; }); assert.throws(() => { body.tools[0].function.parameters.properties.path = {}; });
  assert.equal(h.session.prepare(body).code, 'prepared'); assert.equal(h.parents.status().modelSlotsUsed, 1);
});
for (const [field, change] of [['epoch', 2], ['endpoint', 'https://synthetic.invalid/v2'], ['credentialRevision', 'e'.repeat(64)],
  ['model', 'another'], ['maxOutputTokens', 65], ['dailyLimit', 100], ['policyRevision', 'policy2'], ['networkRevision', 'network2']]) {
  test('prepared ticket pins full configuration and cannot revive after restore: ' + field, async t => {
    const h = await harness(t), offer = h.session.prepare(h.initial()), old = h.config[field]; h.config[field] = change;
    assert.equal((await h.session.dispatch(offer.ticket)).code, 'configuration_changed'); h.config[field] = old;
    assert.equal((await h.session.dispatch(offer.ticket)).code, 'configuration_changed'); await flush();
    assert.equal(h.parents.status().code, 'configuration_changed'); assert.equal(h.parents.status().pendingWork, 0);
    assert.equal(h.calls.length, 0); assert.equal(h.parents.status().modelSlotsUsed, 1);
  });
}
test('configuration read exception is sanitized, terminal, and does not restart after recovery', async t => {
  const h = await harness(t), ticket = h.session.prepare(h.initial()).ticket; h.failConfig();
  assert.equal((await h.session.dispatch(ticket)).code, 'configuration_unavailable'); h.recoverConfig();
  assert.equal(h.session.status().code, 'configuration_unavailable'); assert.equal(h.calls.length, 0);
});
test('one session per private owner; cloned, cross-owner or duplicate tickets never execute', async t => {
  const a = await harness(t), b = await harness(t), offer = a.session.prepare(a.initial()), other = b.session.prepare(b.initial());
  assert.throws(() => a.candidate.createTextSession(a.owner, a.ports), /session_exists/);
  assert.throws(() => a.candidate.createTextSession(JSON.parse(JSON.stringify(a.owner)), a.ports), /owner_invalid/);
  assert.equal((await a.session.dispatch(JSON.parse(JSON.stringify(offer.ticket)))).code, 'ticket_denied');
  assert.equal((await a.session.dispatch(other.ticket)).code, 'ticket_denied');
  const work = deferred(); a.setExecute(() => work.promise);
  const first = a.session.dispatch(offer.ticket); assert.equal((await a.session.dispatch(offer.ticket)).code, 'ticket_denied');
  assert.equal(a.calls.length, 1); work.resolve(RECEIPT); await first; await flush();
  assert.equal((await a.session.dispatch(offer.ticket)).code, 'ticket_denied');
});
test('read cannot precede settlement or repeat; returned metadata cannot inject result bytes', async t => {
  const h = await harness(t); assert.equal(h.session.read().code, 'phase_denied');
  const view = await initialRound(h); assert.equal(h.session.read().code, 'phase_denied');
  const forged = { ...view, byteCount: 1 };
  assert.equal(h.session.prepare(h.result(forged)).code, 'message_denied');
  assert.equal(h.parents.status().stepsUsed, 1); assert.equal(h.calls.length, 1);
});
test('caller cannot provide a path or foreign projection to the fixed read', async t => {
  const h = await harness(t), ticket = h.session.prepare(h.initial()).ticket;
  await h.session.dispatch(ticket); await flush();
  assert.equal(h.session.read({ path: ROOT }).code, 'phase_denied'); assert.equal(h.parents.status().stepsUsed, 0);
  assert.equal(h.session.read().view.byteCount, 439);
});
test('independent parent counter use is detected before dispatch', async t => {
  const h = await harness(t); h.parents.consumeStep(h.owner);
  assert.equal(h.session.prepare(h.initial()).code, 'parent_counter_changed'); assert.equal(h.calls.length, 0);
});
test('prepare cannot race an already pending reservation or add a third call', async t => {
  const h = await harness(t), offer = h.session.prepare(h.initial());
  assert.equal(h.session.prepare(h.initial()).code, 'phase_denied'); assert.equal(h.parents.status().modelSlotsUsed, 1);
  await h.session.dispatch(offer.ticket); await flush(); const view = h.session.read().view;
  const last = h.session.prepare(h.result(view)); await h.session.dispatch(last.ticket); await flush();
  assert.equal(h.session.prepare(h.result(view)).code, 'phase_denied'); assert.equal(h.calls.length, 2);
});
test('cancelled untaken reservation settles locally but is not refunded or sent', async t => {
  const h = await harness(t), ticket = h.session.prepare(h.initial()).ticket; h.parents.cancel(h.owner); await flush();
  assert.equal((await h.session.dispatch(ticket)).code, 'cancelled'); assert.equal(h.session.status().pending, false);
  assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.parents.status().modelSlotsUsed, 1); assert.equal(h.calls.length, 0);
});
for (const reason of ['cancelled', 'expired', 'locked', 'frame_changed', 'backend_exited']) {
  test('in-flight ' + reason + ' stops logical dispatch, waits actual settlement, and never reads/retries', async t => {
    const h = await harness(t), work = deferred(); h.setExecute(() => work.promise);
    const ticket = h.session.prepare(h.initial()).ticket, running = h.session.dispatch(ticket);
    if (reason === 'cancelled') h.parents.cancel(h.owner);
    else if (reason === 'expired') h.advance(30000);
    else h.emit(reason);
    assert.equal((await running).code, reason); assert.equal(h.parents.status().phase, 'cleanup_pending');
    assert.equal(h.session.status().pending, true); assert.equal(h.session.status().listenerPending, false);
    assert.equal((await h.parents.begin(INTENT)).code, 'parent_busy'); work.resolve(RECEIPT); await flush();
    assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.session.status().observedSettlements, 1);
    assert.equal(h.session.read().code, reason); assert.equal(h.calls.length, 1); assert.equal(h.parents.status().stepsUsed, 0);
  });
}
for (const receipt of [{}, { outcome: 'completed' }, { outcome: 'completed', usageState: 'unknown' },
  { outcome: 'completed', usageState: true }, { outcome: 'completed', usageState: 'valid', approved: true }]) {
  test('trusted service receipt must be exact; raw/unknown/extra cannot authorize read: ' + JSON.stringify(receipt), async t => {
    const h = await harness(t); h.setExecute(() => Promise.resolve(receipt));
    assert.equal((await h.session.dispatch(h.session.prepare(h.initial()).ticket)).code, 'receipt_denied'); await flush();
    assert.equal(h.session.read().code, 'receipt_denied'); assert.equal(h.parents.status().code, 'receipt_denied');
    assert.equal(h.parents.status().pendingWork, 0);
  });
}
test('late rejected execution is consumed without overwriting the cancellation reason', async t => {
  const h = await harness(t), work = deferred(); h.setExecute(() => work.promise);
  const running = h.session.dispatch(h.session.prepare(h.initial()).ticket); h.parents.cancel(h.owner);
  assert.equal((await running).code, 'cancelled'); work.reject(Error('private failure')); await flush();
  assert.equal(h.session.status().code, 'cancelled'); assert.equal(h.session.status().observedSettlements, 1); assert.equal(h.parents.status().pendingWork, 0);
});
test('actual Promise rejection has an explicit terminal reason and consumes its original slot', async t => {
  const h = await harness(t); h.setExecute(() => Promise.reject(Error('private failure')));
  assert.equal((await h.session.dispatch(h.session.prepare(h.initial()).ticket)).code, 'execution_failed'); await flush();
  assert.equal(h.parents.status().code, 'execution_failed'); assert.equal(h.parents.status().modelSlotsUsed, 1);
});
for (const mode of ['throw', 'non_promise']) {
  test('missing actual settlement handle remains unknown / pending: ' + mode, async t => {
    const h = await harness(t); h.setExecute(() => { if (mode === 'throw') throw Error('unknown start'); return RECEIPT; });
    assert.equal((await h.session.dispatch(h.session.prepare(h.initial()).ticket)).code, 'execution_unknown');
    assert.equal(h.session.status().deliveryUnknown, true); assert.equal(h.parents.status().phase, 'cleanup_pending');
    assert.equal((await h.parents.begin(INTENT)).code, 'parent_busy'); assert.equal(h.session.read().code, 'execution_unknown');
  });
}
test('synchronous cancellation inside executor cannot hide a late actual result', async t => {
  const h = await harness(t); h.setExecute(() => { h.parents.cancel(h.owner); return Promise.resolve(RECEIPT); });
  assert.equal((await h.session.dispatch(h.session.prepare(h.initial()).ticket)).code, 'cancelled'); await flush();
  assert.equal(h.session.status().observedSettlements, 1); assert.equal(h.parents.status().pendingWork, 0);
});
test('sequence does not return a manufactured Python budget receipt or business success', async t => {
  const h = await harness(t), view = await initialRound(h);
  await h.session.dispatch(h.session.prepare(h.result(view)).ticket); await flush();
  assert.equal(h.session.status().code, 'sequence_settled'); assert(!Object.hasOwn(h.session.status(), 'goalVerified'));
  assert(!Object.hasOwn(h.session.status(), 'pythonBudget')); assert.equal(h.candidate.capabilities.length, 0);
});
