'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const recipe = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const { runBudgetProbe, SCENARIOS } = require('../scripts/probe-local-agent-budget.cjs');
const { settlementCode } = require('./local-agent-runtime/budget-executor.contract');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const ROOT = path.resolve(__dirname, '..');
async function clientHarness(t, transform) {
  const config = structuredClone(fixture.configuration), recipient = recipe.configuration(config);
  const context = { frame: {}, backend: {}, recipient: { kind: 'text-metadata', ...recipient }, policyRevision: config.policyRevision,
    networkRevision: config.networkRevision, locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const candidate = createLocalAgentCandidate({ enabled: true, host: { getContext: () => context,
    getDeployment: () => ({ packaged: false, appPath: ROOT, resourcesPath: ROOT }), subscribeSafety: () => () => {},
    confirm: () => Promise.resolve({ response: 0 }) } });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  let exitOwner, rejectOwner, callId; const operations = [];
  const ownerExit = new Promise((resolve, reject) => { exitOwner = resolve; rejectOwner = reject; });
  const binding = { runId: 'a'.repeat(48), bootRef: 'b'.repeat(48), generation: 1 };
  const executor = candidate.createBudgetExecutor(owner, { binding, ownerExit, request: async raw => {
    const frame = JSON.parse(raw); operations.push(frame.operation);
    if (frame.operation === 'execute') callId = frame.payload.callId;
    const payload = frame.operation === 'execute' ? { callId } : frame.operation === 'state' ? { callId, stage: 'settled', code: 'model_settled', usageState: 'valid',
      busy: false, budgetRequest: 1, deliveryUnknown: false } : {};
    const reply = { ...frame, code: frame.operation === 'execute' ? 'accepted' : frame.operation === 'state' ? 'state' : 'closed', payload };
    return recipe.canonical(transform ? transform(reply) : reply);
  } });
  const session = candidate.createTextSession(owner, { configuration: () => config, execute: executor.execute });
  t.after(() => { candidate.parents.close(); exitOwner(); });
  return { candidate, owner, executor, session, operations, exitOwner, rejectOwner,
    start: () => session.dispatch(session.prepare(recipe.message(recipient, 64, 'initial')).ticket) };
}
test('candidate Python configuration and fixed messages match the runtime JS bytes', () => {
  const rec = recipe.configuration(fixture.configuration);
  const payload = { recipient: rec, initial: recipe.message(rec, 64, 'initial'), result: recipe.message(rec, 64, 'result', fixture.view) };
  const script = 'import json,sys; from core.local_agent_runtime_contract import configuration,message,canonical; f=json.load(sys.stdin); r=configuration(f["configuration"]); print(canonical({"recipient":r,"initial":message(r,64,"initial"),"result":message(r,64,"result")}))';
  const child = spawnSync(path.join(ROOT, 'engine/.venv/Scripts/python.exe'), ['-c', script], { cwd: path.join(ROOT, 'engine'),
    windowsHide: true, input: JSON.stringify(fixture), encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr); assert.equal(child.stdout.trim(), recipe.canonical(payload));
});
test('raw model error cannot impersonate branded budget/service errors', () => {
  assert.equal(settlementCode(Object.assign(Error('budget_exhausted'), { code: 'budget_exhausted' })), 'execution_failed');
});
for (const mutation of ['old_boot', 'wrong_sequence', 'extra', 'wrong_call', 'null_request', 'boolean_request', 'busy_settled', 'unknown_usage']) {
  test('malformed / stale state never settles the parent from JSON alone: ' + mutation, async t => {
    const h = await clientHarness(t, reply => {
      if (reply.operation !== 'state') return reply;
      if (mutation === 'old_boot') reply.bootRef = 'c'.repeat(48);
      if (mutation === 'wrong_sequence') reply.sequence--;
      if (mutation === 'extra') reply.payload.approved = true;
      if (mutation === 'wrong_call') reply.payload.callId = 'e'.repeat(48);
      if (mutation === 'null_request') reply.payload.budgetRequest = null;
      if (mutation === 'boolean_request') reply.payload.budgetRequest = true;
      if (mutation === 'busy_settled') reply.payload.busy = true;
      if (mutation === 'unknown_usage') reply.payload.usageState = 'unknown';
      return reply;
    });
    const running = h.start();
    for (let i = 0; i < 15; i++) await Promise.resolve();
    if (mutation === 'unknown_usage') {
      assert.equal((await running).code, 'service_denied');
    } else {
      assert.equal(h.executor.status().deliveryUnknown, true); assert.equal(h.candidate.parents.status().pendingWork, 1);
      h.exitOwner(); assert.equal((await running).code, 'owner_exited_unknown');
    }
    assert.equal(h.operations.filter(x => x === 'execute').length, 1); assert.equal(h.session.status().steps, 0);
  });
}
test('bad accepted ACK is recovered only by state, never duplicate execute', async t => {
  const h = await clientHarness(t, reply => { if (reply.operation === 'execute') reply.payload.callId = 'c'.repeat(48); return reply; });
  assert.equal((await h.start()).code, 'model_settled'); assert.deepEqual(h.operations, ['execute', 'state']);
});
test('a nonempty denial is uncertain rather than evidence of no work', async t => {
  const h = await clientHarness(t, reply => { if (reply.operation === 'execute') { reply.code = 'denied'; reply.payload = { unexpected: true }; } return reply; });
  const running = h.start(); for (let i = 0; i < 15; i++) await Promise.resolve();
  assert.equal(h.executor.status().deliveryUnknown, true); assert.equal(h.candidate.parents.status().pendingWork, 1);
  h.exitOwner(); assert.equal((await running).code, 'owner_exited_unknown');
});
test('failed owner-exit observation is not evidence of actual process death', async t => {
  const h = await clientHarness(t, reply => { if (reply.operation === 'state') reply.payload.approved = true; return reply; });
  const running = h.start(); for (let i = 0; i < 15; i++) await Promise.resolve();
  h.rejectOwner(Error('owned monitor fault')); for (let i = 0; i < 15; i++) await Promise.resolve();
  assert.equal(h.executor.status().ownerExited, false); assert.equal(h.executor.status().ownerObservationFailed, true);
  assert.equal(h.candidate.parents.status().pendingWork, 1); assert.equal(h.executor.status().deliveryUnknown, true);
  h.candidate.parents.cancel(h.owner); assert.equal((await running).code, 'cancelled');
  assert.equal(h.candidate.parents.status().phase, 'cleanup_pending');
});
for (const scenario of SCENARIOS) test('actual private owner / original Python budget / owned HTTP: ' + scenario, async () => {
  const r = await runBudgetProbe(scenario);
  assert.equal(r.stderrEmpty, true); assert.equal(r.resources.childExited, true); assert.equal(r.resources.openSockets, 0);
  assert.equal(r.executor.active, false); assert.equal(r.executor.pendingRequests, 0); assert.equal(r.executor.closed, true);
  assert.equal(r.parent.pendingWork, 0); assert.equal(r.parent.listenerPending, false); assert.equal(r.parent.timerPending, false);
  if (scenario === 'state_loss') {
    assert.equal(r.beforeStop.pendingWork, 1); assert.equal(r.checkpoint.pending, true); assert.equal(r.checkpoint.locked, true);
    assert.equal(r.checkpoint.budget.modelCallsOutstanding, 1); assert.equal(r.executor.deliveryUnknown, true);
    assert.equal(r.first.code, 'owner_exited_unknown'); assert.equal(r.session.steps, 0);
    assert.notEqual(r.actualExit.code, 0); assert.equal(r.summary, null); return;
  }
  assert.equal(r.actualExit.code, 0); assert.equal(r.summary.serverClosed, true); assert.equal(r.summary.openWriters, 0);
  assert.equal(r.summary.lockHeld, false); assert.equal(r.summary.providerImported, false); assert.equal(r.summary.summary.pending, false);
  assert.equal(r.summary.summary.watcherPending, false);
  assert.equal(r.summary.summary.budget.modelCallsOutstanding, 0);
  const n = r.summary.summary.calls;
  if (['normal', 'preused', 'ack_loss', 'slow'].includes(scenario)) {
    assert.equal(r.first.code, 'model_settled'); assert.equal(r.second.code, 'model_settled'); assert.equal(n, 2); assert.equal(r.session.steps, 1);
    assert.equal(r.summary.summary.budget.modelRequestsReserved, scenario === 'preused' ? 3 : 2);
    assert.equal(r.summary.summary.budget.usageReceiptsReceived, scenario === 'preused' ? 3 : 2);
    assert.equal(r.operations.filter(op => op === 'execute').length, 2);
    if (scenario === 'ack_loss') assert.equal(r.summary.dropped, true);
    if (scenario === 'slow') { assert(r.summary.summary.budget.elapsedMs >= 3000); assert.equal(r.executor.deliveryUnknown, false); }
  } else if (scenario === 'exhausted') {
    assert.equal(r.first.code, 'model_settled'); assert.equal(r.second.code, 'budget_exhausted'); assert.equal(n, 1);
    assert.equal(r.summary.summary.budget.modelRequestsReserved, 1);
  } else {
    assert.equal(r.session.steps, 0); assert.equal(n, scenario === 'busy' ? 0 : 1);
    const code = { busy: 'service_busy', late_cancel: 'cancelled', bad_usage: 'budget_exhausted', epoch_restore: 'configuration_changed' }[scenario];
    assert.equal(r.first.code, code);
    if (scenario === 'late_cancel') assert.equal(r.beforeStop.phase, 'cleanup_pending');
  }
});
test('Python candidate imports are exact, never constructs a budget or loads providers / app routes', () => {
  const script = 'import ast,json,pathlib; files=["core/local_agent_budget_service.py","core/local_agent_runtime_contract.py","core/local_agent_daily_guard.py","core/local_agent_request_meter.py","core/local_agent_append_ledger.py","core/local_agent_domain_budget.py"]; result={}\nfor f in files:\n t=ast.parse(pathlib.Path(f).read_text(encoding="utf-8")); result[f]={"imports":[n.module for n in ast.walk(t) if isinstance(n,ast.ImportFrom)]+[a.name for n in ast.walk(t) if isinstance(n,ast.Import) for a in n.names],"newBudget":any(isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=="ComputerRunBudget" for n in ast.walk(t))}\nprint(json.dumps(result))';
  const child = spawnSync(path.join(ROOT, 'engine/.venv/Scripts/python.exe'), ['-c', script], { cwd: path.join(ROOT, 'engine'), windowsHide: true, encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr); const graph = JSON.parse(child.stdout);
  assert.deepEqual(graph['core/local_agent_budget_service.py'].imports.sort(), ['computer_run_budget', 'local_agent_daily_guard', 'local_agent_request_meter', null, 'asyncio', 'copy', 'math', 'time', 'weakref'].sort());
  assert.deepEqual(graph['core/local_agent_daily_guard.py'].imports.sort(), ['computer_run_budget', null, 'datetime', 'math', 'time', 'weakref'].sort());
  assert.deepEqual(graph['core/local_agent_runtime_contract.py'].imports.sort(), ['urllib.parse', 'copy', 'hashlib', 'json', 're'].sort());
  assert.deepEqual(graph['core/local_agent_request_meter.py'].imports.sort(), [null, 'computer_run_budget', 'local_agent_append_ledger', 'hashlib', 'json', 'threading', 'weakref'].sort());
  assert.deepEqual(graph['core/local_agent_append_ledger.py'].imports.sort(), ['contextlib', 'datetime', 'local_agent_domain_budget', 'hashlib', 'json', 're', 'struct', 'threading'].sort());
  assert.deepEqual(graph['core/local_agent_domain_budget.py'].imports.sort(), ['contextlib', 'datetime', 'math', 're', 'threading'].sort());
  assert(Object.values(graph).every(x => x.newBudget === false));
  for (const name of ['main.js', 'preload.js', 'source-launch.js']) assert(!fs.readFileSync(path.join(__dirname, name), 'utf8').includes('local-agent-runtime'));
  for (const name of ['desktop_app.py']) assert(!fs.readFileSync(path.join(ROOT, 'engine/plugins', name), 'utf8').includes('local_agent_budget_service'));
});
