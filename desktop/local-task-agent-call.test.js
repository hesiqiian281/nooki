'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const api = require('../scripts/lib/local-task-parent-binding.contract');
const { createLocalAgentCall, createLocalAgentCallForTest } = require('../scripts/lib/local-task-agent-call.contract');
const { createAgentAudit } = require('../scripts/lib/local-task-agent-audit.contract');
const { createLocalTaskScope } = require('./local-task-scope.contract');
const { createParentHarness, deferred } = require('../scripts/fixtures/local-task-parent-test-ports.cjs');

for (const intent of [{ capability: 'write', arguments: {} }, { capability: 'local_read', arguments: { path: 'PRIVATE' } },
  { capability: 'local_read', arguments: {}, approved: true }, {}, null]) {
  test('C3-1 malformed intent is rejected before audit or original step consumption ' + JSON.stringify(intent), async t => {
    const h = createParentHarness(t), result = await createLocalAgentCall(h.binding).run(intent);
    assert.equal(result.code, 'arguments_invalid'); assert.equal(result.stepConsumed, false);
    assert.equal(api.parentAuditDirectory(h.binding), null); assert.equal(h.counters().consumes, 0);
  });
}

test('C3-1 intent accessors are not evaluated', async t => {
  const h = createParentHarness(t); let reads = 0;
  const intent = { capability: 'local_read', get arguments() { reads++; return {}; } };
  assert.equal((await createLocalAgentCall(h.binding).run(intent)).code, 'arguments_invalid'); assert.equal(reads, 0);
});

test('C3-1 parent opportunity is shared across callers and late repeated intents', async t => {
  const h = createParentHarness(t), block = deferred();
  const first = createLocalAgentCallForTest(h.binding, { ...h.clockPorts, beforeHost: () => block.promise });
  const pending = first.run();
  const second = await createLocalAgentCall(h.binding).run(); assert.equal(second.code, 'busy');
  block.resolve(); assert.equal((await pending).code, 'completed');
  assert.equal((await first.run()).code, 'already_used');
  assert.equal((await createLocalAgentCall(h.binding).run()).code, 'already_used'); assert.equal(h.counters().consumes, 1);
});

for (const point of ['beforeHost', 'beforePublish']) test('C3-1 cancellation at ' + point + ' withholds result without refund', async t => {
  const h = createParentHarness(t);
  const result = await createLocalAgentCallForTest(h.binding, { ...h.clockPorts, [point]: () => h.controller.abort() }).run();
  assert.equal(result.code, 'cancelled'); assert.equal(result.stepConsumed, true); assert(!result.view);
  assert.equal(result.hostRead, point === 'beforeHost' ? 'not_dispatched' : 'read_verified'); assert.equal(h.timers.size, 0);
  assert.match(h.audit(), /withheld/); assert.equal(h.state.remainingSteps, 0);
});

test('C3-1 original ten-second deadline is not renewed by waiting eight seconds', async t => {
  const h = createParentHarness(t); let observed;
  const result = await createLocalAgentCallForTest(h.binding, { ...h.clockPorts,
    beforeHost: () => h.advance(8000),
    createScope: options => { observed = options.expiresAtMs; return createLocalTaskScope(options); },
    beforePublish: () => h.advance(3000),
  }).run();
  assert.equal(observed, 10000); assert.equal(result.code, 'expired'); assert(!result.view); assert.equal(h.counters().consumes, 1);
});

for (const event of ['parent_bound', 'tool_reserved', 'host_terminal', 'projection_ready']) {
  test('C3-1 audit failure at ' + event + ' withholds metadata and keeps honest accounting', async t => {
    const h = createParentHarness(t, { ports: { createAudit: () => {
      const journal = createAgentAudit(); return { ...journal, append(kind, fields) { if (kind === event) throw new Error('PRIVATE'); journal.append(kind, fields); } };
    } } });
    const result = await createLocalAgentCallForTest(h.binding, h.clockPorts).run();
    assert.equal(result.code, 'audit_failed'); assert(!result.view);
    assert.equal(result.stepConsumed, event !== 'parent_bound');
    assert.equal(result.hostRead === 'not_dispatched', ['parent_bound', 'tool_reserved'].includes(event));
    assert(!JSON.stringify(result).includes('PRIVATE'));
  });
}

const altered = [
  ['reference', r => ({ ...r, evidence: { kind: 'host-observation', reference: 'wrong' } })],
  ['hash', r => ({ ...r, output: { ...r.output, sha256: '0'.repeat(64) } })],
  ['extra', r => ({ ...r, private: 'PRIVATE' })],
  ['getter', r => ({ ...r, output: { ...r.output, get bytes() { throw new Error('must_not_read'); } } })],
  ['unicode', r => ({ ...r, output: { ...r.output, bytes: '\ud800' } })],
];
for (const [name, change] of altered) test('C3-1 altered host result ' + name + ' cannot create a model projection', async t => {
  const h = createParentHarness(t);
  const result = await createLocalAgentCallForTest(h.binding, { ...h.clockPorts, createScope(options) {
    const scope = createLocalTaskScope(options); return { ...scope, dispatch: async request => change(await scope.dispatch(request)) };
  } }).run();
  assert.equal(result.code, 'result_invalid'); assert.equal(result.stepConsumed, true); assert(!result.projection);
});

test('C3-1 closing the scope can fail without claiming successful cleanup or replaying', async t => {
  const h = createParentHarness(t);
  const result = await createLocalAgentCallForTest(h.binding, { ...h.clockPorts, createScope(options) {
    const scope = createLocalTaskScope(options); return { ...scope, close() { scope.close(); throw new Error('PRIVATE'); } };
  } }).run();
  assert.equal(result.code, 'cleanup_failed'); assert.equal(result.cleanup, 'failed'); assert(!result.view);
  assert.equal(api.closeParent(h.binding).cleanup, 'failed');
});

test('C3-1 cancelled waiting host work remains pending until its actual promise settles', async t => {
  const h = createParentHarness(t), block = deferred();
  const call = createLocalAgentCallForTest(h.binding, { ...h.clockPorts, beforeHost: () => block.promise });
  const pending = call.run(); h.controller.abort();
  assert.equal(call.status().pending, true); assert.equal(api.closeParent(h.binding).cleanup, 'pending');
  block.resolve(); const result = await pending;
  assert.equal(result.code, 'cancelled'); assert.equal(result.hostRead, 'not_dispatched');
  assert.equal(api.parentStatus(h.binding).cleanup, 'complete');
});

test('C3-1 metadata and audit exclude content, file identity, authorization refs and paths', async t => {
  const h = createParentHarness(t), result = await createLocalAgentCallForTest(h.binding, h.clockPorts).run();
  const snapshot = api.makeModelSnapshot(h.binding, result.projection), ticket = api.reserveModelTicket(h.binding, snapshot);
  const wire = api.takeModelTicket(h.binding, ticket, snapshot).content;
  assert.deepEqual(Object.keys(JSON.parse(wire)).sort(), ['byteCount', 'status', 'truncated']);
  assert(!/sha256|scopeRef|rootRef|dev|ino|mtime|content|[A-Z]:\\/.test(wire + h.audit()));
  const fixtureText = fs.readFileSync(require('node:path').resolve(__dirname, '../scripts/fixtures/local-task-capability.fixture.json'), 'utf8');
  assert(!wire.includes(fixtureText)); await api.trackModelSettlement(h.binding, ticket, Promise.resolve());
});

test('C3-1 local thirty-second ceiling cannot use a longer original parent deadline', async t => {
  const h = createParentHarness(t, { state: { expiresAtMs: 1060000 } });
  const result = await createLocalAgentCallForTest(h.binding, { ...h.clockPorts, beforeHost: () => h.advance(31000) }).run();
  assert.equal(result.code, 'expired'); assert.equal(result.hostRead, 'not_dispatched'); assert.equal(h.counters().consumes, 1);
});

test('C3-1 final parent journal close failure is reported separately from a verified read', async t => {
  const h = createParentHarness(t, { ports: { createAudit: () => {
    const journal = createAgentAudit(); return { ...journal, close() { journal.close(); throw new Error('PRIVATE'); } };
  } } });
  const result = await createLocalAgentCallForTest(h.binding, h.clockPorts).run(); assert.equal(result.code, 'completed');
  assert.equal(api.closeParent(h.binding).cleanup, 'failed');
  assert.throws(() => api.makeModelSnapshot(h.binding, result.projection));
});

test('C3-1 test-only ports are explicit and reject null, accessors and unknown dependencies', t => {
  const h = createParentHarness(t);
  for (const ports of [null, { path: () => {} }, { get createScope() { throw new Error('getter'); } }])
    assert.throws(() => createLocalAgentCallForTest(h.binding, ports), error => error.code === 'parent_invalid');
  assert.throws(() => createLocalAgentCall(h.binding, {}), error => error.code === 'parent_invalid');
});

test('C3-1 audit initialization failure consumes no original step or host call', async t => {
  const h = createParentHarness(t, { ports: { createAudit: () => { throw new Error('PRIVATE'); } } });
  const result = await createLocalAgentCallForTest(h.binding, h.clockPorts).run();
  assert.equal(result.code, 'audit_failed'); assert.equal(result.stepConsumed, false);
  assert.equal(result.hostRead, 'not_dispatched'); assert.equal(h.counters().consumes, 0);
});

test('C3-1 a timer cleanup exception is not reported as a successful projection', async t => {
  const h = createParentHarness(t);
  const result = await createLocalAgentCallForTest(h.binding, { ...h.clockPorts,
    clearTimer(timer) { h.clockPorts.clearTimer(timer); throw new Error('PRIVATE'); },
  }).run();
  assert.equal(result.code, 'cleanup_failed'); assert(!result.projection); assert.equal(h.timers.size, 0);
});

for (const point of ['beforeHost', 'beforePublish']) test('C3-1 original model balance reaching zero at ' + point + ' forbids further read or publication', async t => {
  const h = createParentHarness(t);
  const result = await createLocalAgentCallForTest(h.binding, { ...h.clockPorts,
    [point]: () => { h.state.remainingModelRequests = 0; },
  }).run();
  assert.equal(result.code, 'budget_exhausted'); assert(!result.view);
  assert.equal(result.hostRead, point === 'beforeHost' ? 'not_dispatched' : 'read_verified');
  assert.equal(h.counters().consumes, 1);
});
