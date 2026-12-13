'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
const { createLocalAgentBootChannel } = require('./local-agent-boot-channel');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const schema = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..'), python = path.join(root, 'engine/.venv/Scripts/python.exe');

// The ORIGINAL Node channel owns ONE parent/child lifetime. Serial multi-parent
// registry evidence is in Python; these tests do not claim a persistent Node boot.
async function harness(t, scenario) {
  const child = spawn(python, [path.join(root, 'scripts/local-agent-private-boot-fixture.py'), 'meter_' + scenario], {
    cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8' },
  });
  let output = '', error = '', channel;
  child.stdout.on('data', x => { output += x; if (output.length > 32768) child.kill(); });
  child.stderr.on('data', x => { error += x; if (error.length > 32768) child.kill(); });
  const exit = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const watchdog = setTimeout(() => child.kill(), 15000);
  const config = { ...structuredClone(fixture.configuration), model: 'owned-byte-model-v1', dailyLimit: 50000 };
  const listeners = new Set(), event = {};
  const state = { frame: {}, backend: child, recipient: { kind: 'text-metadata', ...schema.configuration(config) },
    policyRevision: config.policyRevision, networkRevision: config.networkRevision,
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const lifecycle = { documentLease: e => e === event ? state.frame : null,
    subscribeSafety: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }), getContext: () => state,
    confirm: async () => ({ response: 0 }), subscribeSafety: lifecycle.subscribeSafety,
  } });
  t.after(async () => {
    channel?.close(); candidate.parents.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit; clearTimeout(watchdog);
  });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  channel = await createLocalAgentBootChannel({ enabled: true, child, isCurrent: c => state.backend === c,
    parents: candidate.parents, owner, event, lifecycle });
  const ready = await channel.ready;
  assert.deepEqual(await channel.admit(), { code: 'admitted' });
  async function done() {
    channel.close(); assert.deepEqual(await exit, { code: 0, signal: null }, error); await channel.ownerExit;
    assert.equal(error, '');
    const summary = JSON.parse(output.trim());
    assert.equal(summary.providerImported, false); assert.equal(summary.openWriters, 0);
    assert.equal(summary.lockHeld, false); assert.equal(summary.registry.receiver.busy, false);
    assert.equal(summary.budget.modelCallsOutstanding, 0);
    assert.equal(summary.ledger.closed, true); assert.equal(summary.ledger.formatVersion, 2);
    assert.equal(channel.status().ownerClosed, true); assert.equal(channel.status().openSockets, 0);
    assert.equal(channel.status().listening, false);
    assert.equal(candidate.parents.status().backendOwnerPending, false);
    assert.equal(/parentProof|"key"|"nonce"|"messages"|"content"/.test(output), false);
    return summary;
  }
  function rawExecute() {
    const authority = candidate.parents.authority(owner), recipient = schema.configuration(config);
    return schema.canonical({ portVersion: 'local-agent-budget-port-v1', ...channel.binding, sequence: 1,
      operation: 'execute', payload: { callId: '1'.repeat(48), phase: 'initial', messageVersion: 'local-fixed-chat-v1',
        recipient, body: schema.message(recipient, 64, 'initial'), expiresAtMs: authority.expiresAtMs, remainingMs: authority.remainingMs } });
  }
  return { channel, candidate, owner, ready, config, done, rawExecute };
}

test('D4 original authenticated process and original Node/Python parents settle two v2 calls', async t => {
  const h = await harness(t, 'normal');
  const executor = h.candidate.createBudgetExecutor(h.owner, { binding: h.channel.binding,
    request: async raw => (await h.channel.request('rpc', { parentRef: h.ready.parentRef, raw })).raw,
    ownerExit: h.channel.ownerExit });
  const session = h.candidate.createTextSession(h.owner, { configuration: () => h.config, execute: executor.execute });
  const a = await session.prepare(schema.message(schema.configuration(h.config), 64, 'initial'));
  assert.equal((await session.dispatch(a.ticket)).ok, true);
  const read = await session.read(); assert.equal(read.ok, true);
  const b = await session.prepare(schema.message(schema.configuration(h.config), 64, 'result', read.view));
  assert.equal((await session.dispatch(b.ticket)).ok, true);
  assert.equal(await executor.close(), true); assert.equal(h.channel.closeAfterSettlement(), true);
  const s = await h.done(); assert.equal(s.calls, 2); assert.equal(s.ledger.settledAttempts, 2);
  assert.equal(s.ledger.committedTokens, s.daily.observedUsed); assert(s.ledger.committedTokens > 0);
  assert.equal(s.ledger.reservedTokens, 0); assert.equal(s.meter.settlementEnabled, true);
  assert.equal(h.candidate.parents.status().modelSlotsUsed, 2);
});

test('D4 lost execute ACK never resends and preserves actual confirmed v2 cost', async t => {
  const h = await harness(t, 'drop_execute');
  const payload = { parentRef: h.ready.parentRef, raw: h.rawExecute() };
  await assert.rejects(h.channel.request('rpc', payload), /private_reply_lost/);
  await assert.rejects(h.channel.request('rpc', payload), /private_request_denied/);
  const s = await h.done(); assert.equal(s.calls, 1); assert.equal(s.budget.modelRequestsReserved, 1);
  assert.equal(s.ledger.settledAttempts, 1); assert.equal(s.ledger.committedTokens, s.daily.observedUsed);
  assert.equal(s.ledger.reservedTokens, 0);
});

test('D4 cancellation retains backend ownership until real late sender/child close', async t => {
  const h = await harness(t, 'late_cancel');
  const result = await h.channel.request('rpc', { parentRef: h.ready.parentRef, raw: h.rawExecute() });
  assert.equal(JSON.parse(result.raw).code, 'accepted');
  h.candidate.parents.cancel(h.owner);
  assert.equal(h.channel.status().ownerClosed, false);
  assert.equal(h.candidate.parents.status().backendOwnerPending, true);
  const s = await h.done(); assert.equal(s.calls, 1);
  assert.deepEqual(s.beforeCleanup, { lockHeld: true, outstanding: 1 });
  assert.equal(s.ledger.usageUnknown, true); assert(s.ledger.reservedTokens > 64);
  assert.equal(s.ledger.committedTokens, 0);
});

test('D4 backend config reload denies dispatch and closes owned file/socket/child', async t => {
  const h = await harness(t, 'reload');
  const result = await h.channel.request('rpc', { parentRef: h.ready.parentRef, raw: h.rawExecute() });
  assert.notEqual(JSON.parse(result.raw).code, 'accepted');
  const s = await h.done(); assert.equal(s.calls, 0);
  assert.equal(s.budget.modelRequestsReserved, 0); assert.equal(s.ledger.reservedTokens, 0);
});

test('D4 registry meter edges are exact and never construct budgets or wire real app routes', () => {
  const script = 'import ast,json,pathlib; out={}\nfor f in ["local_agent_parent_registry.py","local_agent_acceptance.py"]:\n t=ast.parse(pathlib.Path("engine/core",f).read_text(encoding="utf-8")); out[f]={"imports":[n.module for n in ast.walk(t) if isinstance(n,ast.ImportFrom)]+[a.name for n in ast.walk(t) if isinstance(n,ast.Import) for a in n.names],"newBudget":any(isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=="ComputerRunBudget" for n in ast.walk(t))}\nprint(json.dumps(out))';
  const r = spawnSync(python, ['-c', script], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr); const graph = JSON.parse(r.stdout);
  assert.deepEqual(graph['local_agent_parent_registry.py'].imports.sort(), [null, 'computer_run_budget', 'local_agent_acceptance',
    'local_agent_daily_guard', 'local_agent_daily_guard', 'local_agent_daily_guard', 'local_agent_request_meter', 'local_agent_root_lock', 'time', 'secrets', 'weakref'].sort());
  assert.deepEqual(graph['local_agent_acceptance.py'].imports.sort(), [null, 'computer_run_budget', 'local_agent_budget_service',
    'local_agent_daily_guard', 'local_agent_daily_guard', 'local_agent_request_meter',
    'local_agent_root_lock', 'local_agent_root_lock', 'local_agent_root_lock',
    'asyncio', 'hashlib', 'hmac', 'json', 'math', 'threading', 'time', 'weakref'].sort());
  for (const row of Object.values(graph)) assert.equal(row.newBudget, false);
  for (const file of ['desktop/main.js', 'desktop/preload.js', 'desktop/backend-bridge.js', 'engine/bot.py']) {
    assert.equal(/local_agent_request_meter|local_agent_parent_registry|local-agent-registry-meter/.test(fs.readFileSync(path.join(root, file), 'utf8')), false, file);
  }
});

test('root producer alone constructs the budget; borrowed lock has exact non-IO dependencies and no public app route', () => {
  const script = `import ast,json,pathlib
out={}
for f in ["local_agent_root_tasks.py","local_agent_root_lock.py"]:
 t=ast.parse(pathlib.Path("engine/core",f).read_text(encoding="utf-8"))
 out[f]={"imports":[n.module for n in ast.walk(t) if isinstance(n,ast.ImportFrom)]+[a.name for n in ast.walk(t) if isinstance(n,ast.Import) for a in n.names],"budgets":sum(isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=="ComputerRunBudget" for n in ast.walk(t)),"unsafe":any(isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id in {"open","exec","eval","__import__"} for n in ast.walk(t))}
t=ast.parse(pathlib.Path("engine/plugins/desktop_app.py").read_text(encoding="utf-8"))
out["appCalls"]=sum(isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=="_create_local_text_root_tasks" for n in ast.walk(t))
print(json.dumps(out))`;
  const r = spawnSync(python, ['-c', script], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr); const graph = JSON.parse(r.stdout);
  assert.deepEqual(graph['local_agent_root_tasks.py'].imports.sort(), [null, 'computer_run_budget', 'local_agent_acceptance',
    'local_agent_parent_registry', 'local_agent_root_lock', 'asyncio', 'copy', 'hashlib', 'hmac', 'secrets', 'time'].sort());
  assert.deepEqual(graph['local_agent_root_lock.py'].imports.sort(), [null, 'computer_run_budget', 'asyncio', 'threading', 'weakref'].sort());
  assert.equal(graph['local_agent_root_tasks.py'].budgets, 1);
  assert.equal(graph['local_agent_root_lock.py'].budgets, 0);
  assert.equal(graph['local_agent_root_tasks.py'].unsafe, false);
  assert.equal(graph['local_agent_root_lock.py'].unsafe, false);
  assert.equal(graph.appCalls, 0);
});
