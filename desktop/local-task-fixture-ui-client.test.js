'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { createLocalFixtureDiagnostic } = require('../ui/local-task-fixture-diagnostic');
const { projectFixtureUiView } = require('../scripts/lib/local-task-fixture-ui-host.contract');
const ROOT = path.resolve(__dirname, '..');
const id = n => n.toString(16).padStart(32, '0');
const view = (phase = 'ready', seq = 1) => ({ schema: 'local-fixture-view-v1', enabled: true, documentRef: id(1),
  runId: phase === 'ready' ? null : id(2), viewSeq: seq, phase, reason: 'none', business: 'not_dispatched',
  audit: 'pending', cleanup: 'pending', delivery: 'withheld', ...(phase === 'succeeded'
    ? { business: 'read_verified', audit: 'complete', cleanup: 'complete', delivery: 'local_ready', byteCount: 439, fixtureLabel: 'fixed-synthetic-fixture' } : {}) });
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
const turn = () => new Promise(r => setImmediate(r));
function setup(api = {}) {
  let now = 0, active = true, counter = 0;
  const timers = new Map(), calls = [], renders = [];
  const ports = Object.fromEntries(['state', 'start', 'cancel', 'clear'].map(name => [name, async (...args) => {
    calls.push({ name, args, at: now }); return api[name] ? api[name](...args) : view(name === 'state' ? 'ready' : 'running', 2);
  }]));
  const client = createLocalFixtureDiagnostic({ api: ports, isActive: () => active, now: () => now,
    makeIntent: () => id(3), onView: (v, notice) => renders.push({ v, notice }),
    setTimer(fn, ms) { const key = ++counter; timers.set(key, { fn, at: now + ms }); return key; }, clearTimer(key) { timers.delete(key); } });
  async function advance(ms) {
    now += ms;
    for (const [key, row] of [...timers]) if (row.at <= now) { timers.delete(key); row.fn(); }
    await turn();
  }
  return { client, calls, renders, timers, advance, setNow: n => { now = n; }, hide: () => { active = false; client.stop(); } };
}
function preload(response) {
  let api; const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'desktop/local-task-fixture-preload.js'), 'utf8'), {
    require(name) { assert.equal(name, 'electron'); return { contextBridge: { exposeInMainWorld(key, value) { assert.equal(key, 'localFixture'); api = value; } },
      ipcRenderer: { async invoke(...args) { calls.push(args); return typeof response === 'function' ? response() : response; } } }; },
  });
  return { api, calls };
}
test('C2-2 preload exposes only four frozen methods and exact channels', async () => {
  const h = preload(view()); assert(Object.isFrozen(h.api)); assert.deepEqual(Object.keys(h.api), ['state', 'start', 'cancel', 'clear']);
  await h.api.state(); await h.api.start({ documentRef: id(1), intentId: id(3) });
  await h.api.cancel({ documentRef: id(1), runId: id(2) }); await h.api.clear({ documentRef: id(1), runId: id(2) });
  assert.deepEqual(h.calls.map(c => c[0]), ['local-task:fixture-state', 'local-task:fixture-start', 'local-task:fixture-cancel', 'local-task:fixture-clear']);
});
test('C2-2 preload rejects extra keys/arity/accessors and sends no IPC', async () => {
  const h = preload(view()); let getters = 0;
  const getter = { documentRef: id(1), get intentId() { getters++; return id(3); } };
  for (const args of [[], [{}], [{ documentRef: id(1), intentId: id(3), path: 'PRIVATE' }], [getter], [{ documentRef: id(1), intentId: 3 }], [{ documentRef: id(1), intentId: id(3) }, {}]]) {
    assert.equal((await h.api.start(...args)).reason, 'result_invalid');
  }
  await h.api.state({}); assert.equal(h.calls.length, 0); assert.equal(getters, 0);
});
test('C2-2 preload projection matches host and never leaks private keys/getters/errors', async () => {
  let accessed = 0;
  const good = { ...view('succeeded', 3), content: 'PRIVATE', path: 'PRIVATE', requestId: 'PRIVATE' };
  Object.defineProperty(good, 'secret', { get() { accessed++; throw new Error('PRIVATE'); } });
  for (const raw of [good, null, {}, ...['phase', 'documentRef', 'runId', 'business', 'audit', 'cleanup', 'delivery', 'byteCount', 'fixtureLabel', 'viewSeq'].map(key => ({ ...good, [key]: 'PRIVATE' })),
    { ...good, enabled: false }, { ...view(), delivery: 'local_ready' }]) {
    const result = await preload(raw).api.state();
    assert.deepEqual(JSON.parse(JSON.stringify(result)), projectFixtureUiView(raw)); assert(!JSON.stringify(result).includes('PRIVATE'));
  }
  assert.equal(accessed, 0);
  await assert.rejects(preload(() => { throw new Error('PRIVATE'); }).api.state(), /^Error: fixture_response_unavailable$/);
});
test('C2-2 refresh never starts and local start is once even when acceptance response is lost', async () => {
  const h = setup({ state: () => view(), start: () => { throw new Error('lost'); } });
  await h.client.refresh(); assert.deepEqual(h.calls.map(c => c.name), ['state']);
  await h.client.start(); await h.client.start(); await h.advance(1000);
  assert.deepEqual(h.calls.map(c => c.name), ['state', 'start', 'state']);
  assert(h.renders.some(r => r.notice === 'response_unconfirmed')); h.client.dispose(); assert.equal(h.timers.size, 0);
});
test('C2-2 state polling is single-flight at most once a second and terminal releases timers', async () => {
  const wait = deferred(); let states = 0;
  const h = setup({ state: () => ++states === 1 ? view() : wait.promise });
  await h.client.refresh(); await h.client.start(); await h.advance(999); assert.equal(states, 1);
  await h.advance(1); assert.equal(states, 2); await h.advance(5000); await h.client.refresh(); assert.equal(states, 2);
  wait.resolve(view('succeeded', 3)); await turn(); assert.equal(h.client.snapshot().phase, 'succeeded');
  assert.equal(h.timers.size, 0); assert.equal(h.client.diagnostics().flights, 0);
});
test('C2-2 old same-document state cannot overwrite cancellation/clear terminal', async () => {
  const wait = deferred(); let states = 0;
  const h = setup({ state: () => ++states === 1 ? view() : wait.promise,
    cancel: () => view('stopped', 4), clear: () => ({ ...view('cleared', 5), reason: 'cleared' }) });
  await h.client.refresh(); await h.client.start(); await h.advance(1000);
  await h.client.cancel(); await h.client.clear(); wait.resolve(view('running', 2)); await turn();
  assert.equal(h.client.snapshot().phase, 'cleared'); assert.equal(h.timers.size, 0);
  await h.client.start(); assert.equal(h.calls.filter(c => c.name === 'start').length, 1);
});
test('C2-2 foreign document response is discarded and cannot enable a fresh start', async () => {
  const h = setup({ state: () => view(), start: () => ({ ...view('succeeded', 9), documentRef: id(99) }) });
  await h.client.refresh(); await h.client.start(); assert.equal(h.client.snapshot().phase, 'ready');
  assert(h.client.diagnostics().spent); h.client.dispose(); assert.equal(h.timers.size, 0);
});
test('C2-2 hide/unload revokes local updates including already in-flight IPC', async () => {
  for (const dispose of [false, true]) {
    const wait = deferred(), h = setup({ start: () => wait.promise });
    await h.client.refresh(); const pending = h.client.start(); const before = h.renders.length;
    if (dispose) h.client.dispose(); else h.hide();
    wait.resolve(view('succeeded', 5)); await pending;
    assert.equal(h.renders.length, before); assert.equal(h.timers.size, 0); assert.equal(h.client.diagnostics().flights, 0);
    assert.notEqual(h.client.snapshot()?.phase, 'succeeded');
  }
});
test('C2-2 lost responses do not renew original client cutoff or reissue start', async () => {
  let stateCalls = 0;
  const h = setup({ state: () => ++stateCalls === 1 ? view() : Promise.reject(new Error('lost')) });
  await h.client.refresh(); await h.client.start();
  for (let i = 0; i < 30; i++) await h.advance(1000);
  assert(h.client.diagnostics().blocked); assert.equal(h.timers.size, 0);
  assert.equal(h.calls.filter(c => c.name === 'start').length, 1); assert(h.renders.some(r => r.notice === 'deadline'));
});
test('C2-2 backwards clock stops polling without extending the task', async () => {
  const h = setup(); await h.client.refresh(); h.setNow(100); await h.client.start(); h.setNow(-1);
  await h.client.refresh(); assert(h.client.diagnostics().blocked); assert.equal(h.timers.size, 0);
});
test('C2-3B initial source/loading unavailability permits only a fresh state query before any start', async () => {
  let count = 0;
  const temporary = { ...view(), documentRef: null, phase: 'unavailable', reason: 'source_invalid' };
  const h = setup({ state: () => ++count === 1 ? temporary : view() });
  await h.client.refresh(); assert.equal(h.client.diagnostics().blocked, false); assert.equal(h.timers.size, 0);
  await h.client.start(); assert.equal(h.calls.filter(c => c.name === 'start').length, 0);
  await h.client.refresh(); await h.client.start(); assert.equal(h.calls.filter(c => c.name === 'start').length, 1);
  h.client.dispose();
});
test('C2-3B source loss after acceptance still blocks, clears timers and never resends start', async () => {
  let count = 0;
  const h = setup({ state: () => ++count === 1 ? view() : { ...view(), documentRef: null, phase: 'unavailable', reason: 'source_invalid' } });
  await h.client.refresh(); await h.client.start(); await h.advance(1000);
  assert.equal(h.client.diagnostics().blocked, true); assert.equal(h.timers.size, 0);
  await h.client.start(); assert.equal(h.calls.filter(c => c.name === 'start').length, 1);
});
test('C2-2 production entry still has no fixture page/client/preload dependency', () => {
  for (const file of ['desktop/main.js', 'desktop/preload.js', 'desktop/app-windows.js', 'ui/index.html', 'ui/app.js']) {
    assert(!fs.readFileSync(path.join(ROOT, file), 'utf8').includes('local-task-fixture'), file);
  }
});
