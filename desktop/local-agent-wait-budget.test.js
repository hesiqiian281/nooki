'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const recipe = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const ROOT = path.resolve(__dirname, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function until(predicate, timeout = 1200) {
  const end = performance.now() + timeout;
  while (!predicate() && performance.now() < end) await sleep(10);
  assert(predicate(), 'owned operation did not reach its expected barrier');
}
async function harness(t) {
  const config = structuredClone(fixture.configuration), recipient = recipe.configuration(config), exit = deferred();
  let monoShift = 0, wallShift = 0;
  const context = { frame: {}, backend: {}, recipient: { kind: 'text-metadata', ...recipient }, policyRevision: config.policyRevision,
    networkRevision: config.networkRevision, locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const candidate = createLocalAgentCandidate({ enabled: true, host: { getContext: () => context,
    getDeployment: () => ({ packaged: false, appPath: ROOT, resourcesPath: ROOT }), subscribeSafety: () => () => {}, confirm: () => Promise.resolve({ response: 0 }),
    clock: { mono: () => performance.now() + monoShift, wall: () => Date.now() + wallShift, set: setTimeout, clear: clearTimeout } } });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  const peer = { executePosts: 0, stateQueries: 0, cancels: 0, settleAt: Infinity, cancelled: false, cancelDelay: 160,
    afterCancelCode: 'model_settled', closePending: false, hook: null };
  const trace = []; let callId;
  const executor = candidate.createBudgetExecutor(owner, { binding: { runId: 'a'.repeat(48), bootRef: 'b'.repeat(48), generation: 1 }, ownerExit: exit.promise,
    request: async raw => {
      const frame = JSON.parse(raw); trace.push({ operation: frame.operation, sequence: frame.sequence, at: performance.now() });
      let code, payload;
      if (frame.operation === 'execute') { peer.executePosts++; callId = frame.payload.callId; code = 'accepted'; payload = { callId }; }
      else if (frame.operation === 'state') {
        peer.stateQueries++; const settled = performance.now() >= peer.settleAt;
        code = 'state'; payload = { callId, stage: settled ? 'settled' : 'running', code: settled ? peer.cancelled ? peer.afterCancelCode : 'model_settled' : 'pending',
          usageState: settled ? 'valid' : 'unknown', busy: !settled, budgetRequest: peer.executePosts, deliveryUnknown: false };
      } else if (frame.operation === 'cancel') {
        peer.cancels++; peer.cancelled = true; peer.settleAt = performance.now() + peer.cancelDelay; code = 'pending'; payload = {};
      } else { code = peer.closePending ? 'pending' : 'closed'; payload = {}; }
      const reply = { ...frame, code, payload };
      return peer.hook ? await peer.hook(frame, reply) : recipe.canonical(reply);
    } });
  const session = candidate.createTextSession(owner, { configuration: () => config, execute: executor.execute });
  t.after(async () => { candidate.parents.close(); exit.resolve(); await sleep(10); });
  return { candidate, parents: candidate.parents, owner, executor, session, peer, trace, exit,
    expire: () => { monoShift += 30000; wallShift += 30000; }, rollback: () => { wallShift -= 1000; },
    leaveTime: ms => { monoShift += 30000 - ms; wallShift += 30000 - ms; },
    start: () => session.dispatch(session.prepare(recipe.message(recipient, 64, 'initial')).ticket),
    result: view => session.dispatch(session.prepare(recipe.message(recipient, 64, 'result', view)).ticket) };
}
test('a 3.2 second valid response stays within the original owner and can finish both phases', async t => {
  const h = await harness(t); h.peer.settleAt = performance.now() + 3200;
  const started = performance.now(), first = await h.start();
  assert.equal(first.code, 'model_settled'); assert(performance.now() - started >= 3000);
  assert.equal(h.executor.status().deliveryUnknown, false); assert.equal(h.parents.status().modelSlotsUsed, 1);
  assert(h.peer.stateQueries < 80); const view = h.session.read().view; assert.equal(view.byteCount, 439);
  assert.equal((await h.result(view)).code, 'model_settled');
  assert.equal(h.peer.executePosts, 2); assert.equal(h.parents.status().modelSlotsUsed, 2); assert.equal(h.parents.status().stepsUsed, 1);
  assert.equal(h.executor.status().waiters, 0); assert.equal(h.executor.status().pendingRequests, 0);
});
for (const reason of ['cancelled', 'expired', 'clock_invalid']) test('bounded cleanup collects actual late receipt after ' + reason + ' without continuing work', async t => {
  const h = await harness(t), running = h.start(); await until(() => h.peer.executePosts === 1);
  if (reason === 'cancelled') h.parents.cancel(h.owner);
  else if (reason === 'expired') h.expire();
  else h.rollback();
  assert.equal((await running).code, reason); assert.equal(h.parents.status().phase, 'cleanup_pending');
  await until(() => !h.executor.status().active);
  assert.equal(h.peer.cancels, 1); assert.equal(h.peer.executePosts, 1); assert.equal(h.parents.status().stepsUsed, 0);
  assert.equal(h.parents.status().modelSlotsUsed, 1); assert.equal(h.parents.status().pendingWork, 0);
  assert.equal(h.executor.status().deliveryUnknown, false); assert.equal(h.executor.status().waiters, 0);
  const last = h.trace.findIndex(x => x.operation === 'cancel'); assert(last >= 0);
  assert(h.trace.slice(last + 1).every(x => x.operation === 'state')); assert(h.executor.status().cleanupQueries <= 22);
});
test('two-second cleanup exhaustion stays pending and stops queries instead of freeing the parent', async t => {
  const h = await harness(t); h.peer.cancelDelay = Infinity;
  const running = h.start(); await until(() => h.peer.executePosts === 1); h.parents.cancel(h.owner);
  assert.equal((await running).code, 'cancelled'); await until(() => h.executor.status().deliveryUnknown, 2800);
  const queries = h.peer.stateQueries; await sleep(220); assert.equal(h.peer.stateQueries, queries);
  assert.equal(h.peer.cancels, 1); assert(h.executor.status().cleanupQueries <= 22); assert.equal(h.parents.status().pendingWork, 1);
  assert.equal((await h.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).code, 'parent_busy');
  assert.equal(h.executor.status().waiters, 0); h.exit.resolve(); await until(() => !h.executor.status().active);
  assert.equal(h.parents.status().pendingWork, 0); assert.equal(h.executor.status().deliveryUnknown, true);
});
for (const op of ['execute', 'state']) test('an expired hanging ' + op + ' keeps real request ownership even after the owned exit signal', async t => {
  const h = await harness(t), io = deferred(); let held = false;
  h.peer.cancelDelay = 0;
  h.peer.hook = async (frame, reply) => {
    if (!held && frame.operation === op) { held = true; return await io.promise; }
    return recipe.canonical(reply);
  };
  const running = h.start(); await until(() => held); h.expire(); assert.equal((await running).code, 'expired');
  await until(() => h.peer.cancels === 1); h.exit.resolve(); await sleep(100);
  assert.equal(h.executor.status().ownerExited, true); assert.equal(h.executor.status().pendingRequests, 1);
  assert.equal(h.executor.status().active, true); assert.equal(h.parents.status().pendingWork, 1);
  io.reject(Error('owned IO actually closed')); await until(() => !h.executor.status().active);
  assert.equal(h.executor.status().pendingRequests, 0); assert.equal(h.parents.status().pendingWork, 0); assert.equal(h.peer.executePosts, 1);
});
test('a late ACK can drain during cleanup without requiring owner death or granting another step', async t => {
  const h = await harness(t); h.peer.cancelDelay = 0;
  h.peer.hook = async (frame, reply) => { if (frame.operation === 'execute') await sleep(220); return recipe.canonical(reply); };
  const running = h.start(); await until(() => h.peer.executePosts === 1); h.parents.cancel(h.owner);
  assert.equal((await running).code, 'cancelled'); await until(() => !h.executor.status().active);
  assert.equal(h.executor.status().ownerExited, false); assert.equal(h.executor.status().deliveryUnknown, false);
  assert.equal(h.executor.status().pendingRequests, 0); assert.equal(h.parents.status().pendingWork, 0); assert.equal(h.parents.status().stepsUsed, 0);
});
test('original remaining time bounds a hanging ACK even without an explicit cancel call', async t => {
  const h = await harness(t), io = deferred(); let held = false;
  h.peer.cancelDelay = 0;
  h.peer.hook = async (frame, reply) => {
    if (frame.operation === 'execute') { held = true; return await io.promise; }
    return recipe.canonical(reply);
  };
  h.leaveTime(260);
  const started = performance.now(), running = h.start(); await until(() => held);
  assert.equal((await running).code, 'expired'); assert(performance.now() - started < 1100);
  await until(() => h.peer.cancels === 1); assert.equal(h.parents.status().stepsUsed, 0);
  assert.equal(h.parents.status().pendingWork, 1); io.reject(Error('owned original ACK closed'));
  await until(() => !h.executor.status().active); assert.equal(h.peer.executePosts, 1);
});
test('a hanging cancel is time bounded and is never sent twice', async t => {
  const h = await harness(t), io = deferred();
  h.peer.hook = async (frame, reply) => frame.operation === 'cancel' ? await io.promise : recipe.canonical(reply);
  const running = h.start(); await until(() => h.peer.executePosts === 1); h.parents.cancel(h.owner);
  assert.equal((await running).code, 'cancelled'); await until(() => h.executor.status().deliveryUnknown, 2800);
  assert.equal(h.peer.cancels, 1); assert.equal(h.parents.status().pendingWork, 1); assert.equal(h.executor.status().pendingRequests, 1);
  assert.equal(h.executor.status().waiters, 0); h.exit.resolve(); io.reject(Error('owned cancel IO closed'));
  await until(() => !h.executor.status().active); assert.equal(h.peer.executePosts, 1);
});
test('protocol frame exhaustion cannot reset sequence or spend another execute', async t => {
  const h = await harness(t); h.peer.closePending = true;
  for (let i = 0; i < 515; i++) assert.equal(await h.executor.close(), false);
  assert.equal(h.executor.status().sequence, 512); assert.equal(h.trace.length, 512);
  assert.equal((await h.start()).code, 'budget_exhausted'); assert.equal(h.peer.executePosts, 0);
  assert.equal(h.parents.status().modelSlotsUsed, 1); assert.equal(h.executor.status().waiters, 0);
});
test('a close response timeout retains IO and does not claim closure', async t => {
  const h = await harness(t), io = deferred();
  h.peer.hook = async (frame, reply) => frame.operation === 'close' ? await io.promise : recipe.canonical(reply);
  const started = performance.now(); assert.equal(await h.executor.close(), false);
  assert(performance.now() - started < 2700); assert.equal(h.executor.status().pendingRequests, 1); assert.equal(h.executor.status().closed, false);
  assert.equal((await h.start()).code, 'service_denied'); assert.equal(h.peer.executePosts, 0);
  h.exit.resolve(); assert.equal(await h.executor.close(), false);
  io.reject(Error('owned close IO closed')); await until(() => h.executor.status().pendingRequests === 0);
  assert.equal(await h.executor.close(), true); assert.equal(h.executor.status().deliveryUnknown, true);
});
