'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../scripts/lib/local-task-parent-binding.contract');
const { createLocalAgentCall, createLocalAgentCallForTest } = require('../scripts/lib/local-task-agent-call.contract');
const { inspectAgentAudit } = require('../scripts/lib/local-task-agent-audit.contract');
const { createParentHarness, deferred } = require('../scripts/fixtures/local-task-parent-test-ports.cjs');
const refused = (fn, code) => assert.throws(fn, error => error.code === code);

test('C3-1 same synthetic parent pays two model reservations and one real fixed-host read', async t => {
  const h = createParentHarness(t);
  const first = api.makeModelSnapshot(h.binding), initial = api.reserveModelTicket(h.binding, first);
  assert.match(api.takeModelTicket(h.binding, initial, first).content, /固定合成夹具/);
  await api.trackModelSettlement(h.binding, initial, Promise.resolve());
  const result = await createLocalAgentCallForTest(h.binding, h.clockPorts).run();
  assert.equal(result.code, 'completed'); assert.equal(result.view.byteCount, 439);
  assert.equal(result.stepConsumed, true); assert.equal(result.modelDelivery, 'not_sent');
  const snapshot = api.makeModelSnapshot(h.binding, result.projection), ticket = api.reserveModelTicket(h.binding, snapshot);
  assert.deepEqual(JSON.parse(api.takeModelTicket(h.binding, ticket, snapshot).content), result.view);
  await api.trackModelSettlement(h.binding, ticket, Promise.resolve());
  assert.deepEqual(h.counters(), { consumes: 1, modelReserves: 2 });
  assert.equal(h.state.remainingSteps, 0); assert.equal(h.state.remainingModelRequests, 0);
  assert.equal(api.closeParent(h.binding).cleanup, 'complete'); assert.equal(h.timers.size, 0);
  assert.equal(inspectAgentAudit(h.audit()).state, 'closed');
});

test('C3-1 constructing unused bindings and call contracts does not open audit or timers', t => {
  const h = createParentHarness(t); const call = createLocalAgentCall(h.binding);
  assert.deepEqual(call.status(), { started: false, pending: false });
  assert.equal(api.parentAuditDirectory(h.binding), null); assert.equal(api.parentStatus(h.binding).signalListener, false);
});

test('C3-1 copied parent handle and raw model metadata are not authority', async t => {
  const h = createParentHarness(t);
  refused(() => createLocalAgentCall({ ...h.binding }), 'parent_invalid');
  refused(() => api.makeModelSnapshot(h.binding, { status: 'read_verified', byteCount: 439, truncated: false }), 'result_invalid');
  refused(() => api.reserveModelTicket(h.binding, { kind: 'local-model-snapshot' }), 'recipient_denied');
});

test('C3-1 copied read ticket, repeated claim and forged model ticket are refused', t => {
  const h = createParentHarness(t), ticket = api.reserveLocalRead(h.binding);
  refused(() => api.claimLocalRead(h.binding, { ...ticket }), 'parent_invalid');
  api.claimLocalRead(h.binding, ticket); refused(() => api.claimLocalRead(h.binding, ticket), 'parent_invalid');
  api.finishLocalRead(h.binding, ticket, true);
  refused(() => api.reserveLocalRead(h.binding), 'already_used');
  refused(() => api.takeModelTicket(h.binding, {}, {}), 'recipient_denied');
});

for (const [key, value, code] of [
  ['remainingSteps', 0, 'budget_exhausted'], ['remainingModelRequests', 0, 'budget_exhausted'],
  ['usageValid', false, 'budget_exhausted'], ['localReadAllowed', false, 'parent_denied'],
  ['modelMetadataAllowed', false, 'recipient_denied'],
]) test('C3-1 original parent gate ' + key + ' rejects without a new budget or journal', async t => {
  const h = createParentHarness(t, { state: { [key]: value } });
  const result = await createLocalAgentCallForTest(h.binding, h.clockPorts).run();
  assert.equal(result.code, code); assert.equal(result.hostRead, 'not_dispatched');
  assert.deepEqual(h.counters(), { consumes: 0, modelReserves: 0 }); assert.equal(api.parentAuditDirectory(h.binding), null);
});

for (const key of ['owner', 'generation', 'backendRevision', 'policyRevision', 'recipientRevision', 'expiresAtMs']) {
  test('C3-1 witnessed ' + key + ' change is sticky even after restoring its value', t => {
    const h = createParentHarness(t), original = h.state[key];
    h.state[key] = key === 'owner' ? {} : typeof original === 'number' ? original + 1 : original + '-changed';
    assert(api.parentStatus(h.binding).stopped); h.state[key] = original;
    assert(api.parentStatus(h.binding).stopped); refused(() => api.reserveLocalRead(h.binding), api.parentStatus(h.binding).stopped);
  });
}

test('C3-1 a raised parent remaining balance cannot renew an existing binding', t => {
  const h = createParentHarness(t); h.state.remainingSteps = 2;
  refused(() => api.reserveLocalRead(h.binding), 'parent_invalid'); assert.equal(h.counters().consumes, 0);
});

for (const [mono, wall] of [[NaN, 1000001], [0, 999999], [-1, 1000001]]) {
  test('C3-1 invalid or regressing clock is permanently denied ' + mono + '/' + wall, t => {
    const h = createParentHarness(t); h.setClock(mono, wall);
    assert.equal(api.parentStatus(h.binding).stopped, 'clock_invalid'); h.setClock(1, 1000001);
    refused(() => api.reserveLocalRead(h.binding), 'clock_invalid');
  });
}

test('C3-1 cancellation before dispatch has zero host work and no listener leak', async t => {
  const h = createParentHarness(t); h.controller.abort();
  const r = await createLocalAgentCall(h.binding).run(); assert.equal(r.code, 'cancelled');
  assert.equal(r.hostRead, 'not_dispatched'); assert.equal(api.closeParent(h.binding).signalListener, false);
});

test('C3-1 actual model promise settlement, not cancellation, releases busy', async t => {
  const h = createParentHarness(t), task = deferred();
  const snapshot = api.makeModelSnapshot(h.binding), ticket = api.reserveModelTicket(h.binding, snapshot);
  api.takeModelTicket(h.binding, ticket, snapshot);
  refused(() => api.takeModelTicket(h.binding, ticket, snapshot), 'recipient_denied');
  const tracking = api.trackModelSettlement(h.binding, ticket, task.promise);
  assert.equal(api.closeParent(h.binding).cleanup, 'pending');
  assert.equal(api.parentStatus(h.binding).modelInFlight, true);
  task.resolve(); await tracking;
  assert.equal(api.parentStatus(h.binding).cleanup, 'complete'); assert.equal(api.parentStatus(h.binding).signalListener, false);
});

test('C3-1 a model snapshot is single-use and different snapshots do not match a ticket', async t => {
  const h = createParentHarness(t), snapshot = api.makeModelSnapshot(h.binding), other = api.makeModelSnapshot(h.binding);
  const ticket = api.reserveModelTicket(h.binding, snapshot);
  refused(() => api.takeModelTicket(h.binding, ticket, other), 'recipient_denied');
  api.takeModelTicket(h.binding, ticket, snapshot); await api.trackModelSettlement(h.binding, ticket, Promise.resolve());
  refused(() => api.reserveModelTicket(h.binding, snapshot), 'recipient_denied'); assert.equal(h.counters().modelReserves, 1);
});

test('C3-1 reentrant debit cannot reserve a second local read', t => {
  let h, nested;
  h = createParentHarness(t, { onConsume: () => { try { api.reserveLocalRead(h.binding); } catch (e) { nested = e.code; } } });
  const ticket = api.reserveLocalRead(h.binding); assert.equal(nested, 'busy');
  assert.equal(h.counters().consumes, 1); api.finishLocalRead(h.binding, ticket, true);
});

test('C3-1 reserved but untaken model ticket closes without a phantom pending promise', t => {
  const h = createParentHarness(t), snapshot = api.makeModelSnapshot(h.binding);
  const ticket = api.reserveModelTicket(h.binding, snapshot);
  assert.equal(api.closeParent(h.binding).cleanup, 'complete');
  assert.equal(h.state.remainingModelRequests, 1);
  refused(() => api.takeModelTicket(h.binding, ticket, snapshot), 'closed');
  assert.equal(inspectAgentAudit(h.audit()).state, 'closed');
});

test('C3-1 rejected model work consumes its reservation and prevents subsequent reads', async t => {
  const h = createParentHarness(t), snapshot = api.makeModelSnapshot(h.binding);
  const ticket = api.reserveModelTicket(h.binding, snapshot); api.takeModelTicket(h.binding, ticket, snapshot);
  await api.trackModelSettlement(h.binding, ticket, Promise.reject(new Error('PRIVATE')));
  assert.equal(api.parentStatus(h.binding).stopped, 'model_failed'); assert.equal(h.counters().modelReserves, 1);
  assert.equal((await createLocalAgentCall(h.binding).run()).hostRead, 'not_dispatched');
  assert(!h.audit().includes('PRIVATE'));
});

test('C3-1 receipt usage or recipient changes after take still withhold further work', async t => {
  const h = createParentHarness(t), snapshot = api.makeModelSnapshot(h.binding);
  const ticket = api.reserveModelTicket(h.binding, snapshot); api.takeModelTicket(h.binding, ticket, snapshot);
  h.state.usageValid = false;
  await api.trackModelSettlement(h.binding, ticket, Promise.resolve());
  assert.equal((await createLocalAgentCall(h.binding).run()).code, 'budget_exhausted');
  assert.equal(h.counters().consumes, 0);
});

test('C3-1 model tickets and projections cannot cross parent instances', async t => {
  const a = createParentHarness(t), b = createParentHarness(t);
  const snapshot = api.makeModelSnapshot(a.binding), ticket = api.reserveModelTicket(a.binding, snapshot);
  refused(() => api.reserveModelTicket(b.binding, snapshot), 'recipient_denied');
  refused(() => api.takeModelTicket(b.binding, ticket, snapshot), 'recipient_denied');
  api.takeModelTicket(a.binding, ticket, snapshot); await api.trackModelSettlement(a.binding, ticket, Promise.resolve());
  const result = await createLocalAgentCallForTest(a.binding, a.clockPorts).run();
  refused(() => api.makeModelSnapshot(b.binding, result.projection), 'result_invalid');
});

test('C3-1 error code getters from trusted parent faults are not invoked', t => {
  const h = createParentHarness(t); let reads = 0;
  h.parent.snapshot = () => { throw { get code() { reads++; return 'completed'; } }; };
  assert.equal(api.parentStatus(h.binding).stopped, 'parent_invalid'); assert.equal(reads, 0);
});

test('C3-1 callbacks cannot lie about a debit or expose a budget setter', t => {
  const h = createParentHarness(t); h.parent.consumeStep = () => true;
  refused(() => api.reserveLocalRead(h.binding), 'parent_invalid');
  assert.deepEqual(Object.keys(h.binding), ['kind']); assert.equal(api.parentStatus(h.binding).readInFlight, false);
});

test('C3-1 the two-turn local ceiling cannot borrow a larger original model balance', async t => {
  const h = createParentHarness(t, { state: { remainingModelRequests: 10 } });
  const initial = api.makeModelSnapshot(h.binding), first = api.reserveModelTicket(h.binding, initial);
  api.takeModelTicket(h.binding, first, initial); await api.trackModelSettlement(h.binding, first, Promise.resolve());
  const read = await createLocalAgentCallForTest(h.binding, h.clockPorts).run();
  const after = api.makeModelSnapshot(h.binding, read.projection), second = api.reserveModelTicket(h.binding, after);
  api.takeModelTicket(h.binding, second, after); await api.trackModelSettlement(h.binding, second, Promise.resolve());
  refused(() => api.reserveModelTicket(h.binding, api.makeModelSnapshot(h.binding, read.projection)), 'budget_exhausted');
  assert.equal(h.state.remainingModelRequests, 8); assert.equal(h.counters().modelReserves, 2);
});

test('C3-1 inactive parent and malformed authority options do not create permissions', t => {
  const h = createParentHarness(t); h.unavailable(); refused(() => api.reserveLocalRead(h.binding), 'parent_invalid');
  assert.throws(() => api.createLocalParentBindingForTest({ approved: true }), e => e.code === 'parent_invalid');
  assert.throws(() => api.createLocalParentBindingForTest(h.parent, null), e => e.code === 'parent_invalid');
  assert.equal(api.parentAuditDirectory(h.binding), null);
});
