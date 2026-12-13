'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, deferred } = require('../scripts/fixtures/local-task-fixture-ui-test-ports.cjs');
const { registerFixtureUiIpc } = require('../scripts/lib/local-task-fixture-ui-ipc.contract');
function ipc() {
  const handlers = new Map(), removed = [];
  return { handlers, removed, handle(name, fn) { if (handlers.has(name)) throw new Error('duplicate'); handlers.set(name, fn); },
    removeHandler(name) { removed.push(name); handlers.delete(name); }, invoke(name, ...args) { return handlers.get(name)(...args); } };
}

test('C2-1 IPC registers exactly four fixed channels and never exposes a generic invoke or file operation', async t => {
  const h = fixture(t), bus = ipc(), unregister = registerFixtureUiIpc(bus, h.host);
  assert.deepEqual([...bus.handlers.keys()], ['local-task:fixture-state', 'local-task:fixture-start', 'local-task:fixture-cancel', 'local-task:fixture-clear']);
  const state = bus.invoke('local-task:fixture-state', h.event);
  const started = bus.invoke('local-task:fixture-start', h.event, { documentRef: state.documentRef, intentId: 'f'.repeat(32) });
  assert.equal(started.phase, 'running'); await h.host.drain();
  const done = bus.invoke('local-task:fixture-state', h.event); assert.equal(done.phase, 'succeeded');
  assert.equal(done.content, undefined); await unregister(); assert.equal(bus.handlers.size, 0);
});

test('C2-1 IPC rejects missing/extra arguments and forged grants; none creates a C1 caller', async t => {
  const h = fixture(t), bus = ipc(), unregister = registerFixtureUiIpc(bus, h.host);
  const state = bus.invoke('local-task:fixture-state', h.event);
  assert.equal(bus.invoke('local-task:fixture-state', h.event, {}).reason, 'request_invalid');
  assert.equal(bus.invoke('local-task:fixture-start', h.event).reason, 'request_invalid');
  const raw = { documentRef: state.documentRef, intentId: 'e'.repeat(32) };
  assert.equal(bus.invoke('local-task:fixture-start', h.event, raw, {}).reason, 'request_invalid');
  assert.equal(bus.invoke('local-task:fixture-start', h.event, { ...raw, enabled: true }).reason, 'request_invalid');
  assert.equal(bus.invoke('local-task:fixture-start', h.event, { ...raw, result: { ok: true } }).reason, 'request_invalid');
  assert.equal(h.counts.factories, 0); assert.equal(h.host.diagnostics().acceptedRuns, 0); await unregister();
});

test('C2-1 IPC lost start response is followed only by state/duplicate intent, never another read', async t => {
  const h = fixture(t), bus = ipc(), unregister = registerFixtureUiIpc(bus, h.host);
  const doc = bus.invoke('local-task:fixture-state', h.event), payload = { documentRef: doc.documentRef, intentId: 'c'.repeat(32) };
  bus.invoke('local-task:fixture-start', h.event, payload); // caller never receives this reply.
  await h.host.drain(); const state = bus.invoke('local-task:fixture-state', h.event);
  assert.equal(bus.invoke('local-task:fixture-start', h.event, payload).runId, state.runId);
  assert.equal(h.counts.runs, 1); await unregister();
});

test('C2-1 IPC collision rollback removes only newly owned channels and preserves existing handlers', async t => {
  const h = fixture(t), bus = ipc(), unrelated = () => 'existing';
  bus.handle('local-task:fixture-start', unrelated); bus.handle('unrelated:state', unrelated);
  assert.throws(() => registerFixtureUiIpc(bus, h.host), /ipc_registration_failed/);
  assert.equal(bus.handlers.get('local-task:fixture-start'), unrelated); assert.equal(bus.handlers.get('unrelated:state'), unrelated);
  assert.deepEqual(bus.removed, ['local-task:fixture-state']); assert.equal(h.counts.factories, 0);
});

test('C2-1 IPC failed registration disables callbacks even when rollback cannot remove one', async t => {
  const h = fixture(t), bus = ipc(), original = bus.removeHandler;
  bus.handle('local-task:fixture-cancel', () => 'pre-existing');
  bus.removeHandler = name => { if (name.endsWith('start')) throw new Error('PRIVATE'); original.call(bus, name); };
  assert.throws(() => registerFixtureUiIpc(bus, h.host), { message: 'ipc_registration_failed' });
  const state = h.host.state(h.event); assert.equal(state.phase, 'disabled');
  assert.equal(bus.invoke('local-task:fixture-start', h.event, {}).phase, 'disabled');
  assert.equal(h.counts.factories, 0); assert.equal(bus.invoke('local-task:fixture-cancel'), 'pre-existing');
});

test('C2-1 IPC unregister is idempotent, retires registration and waits for actual controller cleanup', async t => {
  const wait = deferred(), h = fixture(t, { wait }), bus = ipc(), unregister = registerFixtureUiIpc(bus, h.host);
  h.start(); await new Promise(resolve => setImmediate(resolve));
  const retainedCallback = bus.handlers.get('local-task:fixture-state');
  let finished = false; const closing = unregister(); assert.equal(unregister(), closing); closing.then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(finished, false); assert.equal(bus.handlers.size, 0);
  assert.equal(retainedCallback(h.event).phase, 'disabled'); wait.resolve(); await closing;
  assert.equal(h.host.diagnostics().retainedCallers, 0);
  assert.throws(() => registerFixtureUiIpc(bus, h.host), /ipc_registration_failed/);
});

test('C2-1 IPC unregister still disables the host if removing a channel fails, and reports cleanup failure', async t => {
  const h = fixture(t), bus = ipc(), original = bus.removeHandler;
  bus.removeHandler = name => { if (name.endsWith('start')) throw new Error('PRIVATE'); original.call(bus, name); };
  const unregister = registerFixtureUiIpc(bus, h.host);
  await assert.rejects(unregister(), { message: 'ipc_cleanup_failed' });
  assert.equal(h.host.state(h.event).phase, 'disabled'); assert.equal(bus.handlers.size, 1);
  assert.equal(bus.invoke('local-task:fixture-start', h.event, {}).phase, 'disabled');
});

test('C2-1 IPC independent response projection rejects raw receipts/errors and strips private extra fields', async t => {
  const h = fixture(t), bus = ipc(); let invoked = 0;
  const good = { ...h.host.state(h.event), output: 'PRIVATE' };
  Object.defineProperty(good, 'content', { get() { invoked++; throw new Error(); } });
  const host = { ...h.host, state: () => good, start: () => ({ ok: true, code: 'completed', output: 'PRIVATE' }),
    cancel: () => { throw new Error('PRIVATE C:\\secret'); } };
  const unregister = registerFixtureUiIpc(bus, host);
  assert.equal(JSON.stringify(bus.invoke('local-task:fixture-state', h.event)).includes('PRIVATE'), false);
  assert.equal(invoked, 0); assert.equal(bus.invoke('local-task:fixture-start', h.event, {}).reason, 'result_invalid');
  assert.equal(bus.invoke('local-task:fixture-cancel', h.event, {}).reason, 'result_invalid'); await unregister();
});
