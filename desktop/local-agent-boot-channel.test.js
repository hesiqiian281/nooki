'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path'), fs = require('node:fs');
const { createLocalAgentBootChannel: create, privateBootBinding } = require('./local-agent-boot-channel');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const schema = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..');

async function harness(t, scenario = 'normal') {
  const child = spawn(path.join(root, 'engine/.venv/Scripts/python.exe'),
    [path.join(root, 'scripts/local-agent-private-boot-fixture.py'), scenario], {
      cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8' },
    });
  let output = '', error = '', channel;
  child.stdout.on('data', x => { output += x; if (output.length > 32768) child.kill(); });
  child.stderr.on('data', x => { error += x; if (error.length > 32768) child.kill(); });
  const exit = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const watchdog = setTimeout(() => child.kill(), 15000);
  const config = structuredClone(fixture.configuration), listeners = new Set(), event = {};
  const state = { frame: {}, backend: child, recipient: { kind: 'text-metadata', ...schema.configuration(config) },
    policyRevision: config.policyRevision, networkRevision: config.networkRevision,
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const lifecycle = { documentLease: e => e === event ? state.frame : null,
    subscribeSafety: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }), getContext: () => state,
    confirm: async () => ({ response: 0 }), subscribeSafety: lifecycle.subscribeSafety,
  } });
  t.after(async () => { channel?.close(); candidate.parents.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit; clearTimeout(watchdog);
  });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  channel = await create({ enabled: true, child, isCurrent: c => state.backend === c, parents: candidate.parents, owner, event, lifecycle });
  async function done() {
    channel.close(); const result = await exit; await channel.ownerExit;
    assert.deepEqual(result, { code: 0, signal: null }, error);
    assert.equal(error, '');
    const summary = JSON.parse(output.trim());
    assert.equal(summary.providerImported, false);
    assert.equal(summary.lockHeld, false);
    assert.equal(summary.registry.receiver.busy, false);
    assert.equal(channel.status().openSockets, 0);
    assert.equal(channel.status().listening, false);
    assert.equal(channel.status().ownerClosed, true);
    assert.equal(/parentProof|"mac"|"key"|"nonce"/.test(output), false);
    return summary;
  }
  return { channel, child, exit, candidate, owner, state, config, done,
    safety: () => { for (const fn of [...listeners]) fn('migrating'); } };
}

test('private boot is default off and rejects JSON child impostor', async () => {
  assert.deepEqual(await create({ get child() { throw Error(); } }), { enabled: false, code: 'disabled' });
  await assert.rejects(create({ enabled: true, child: { pid: 123 } }), /private_child_invalid/);
});
test('cancel before model dispatch retains original parent until actual backend close', async t => {
  const h = await harness(t); await h.channel.ready; await h.channel.admit();
  h.candidate.parents.cancel(h.owner);
  assert.equal(h.channel.status().ownerClosed, false);
  assert.equal(h.candidate.parents.status().phase, 'cleanup_pending');
  assert.equal(h.candidate.parents.status().backendOwnerPending, true);
  assert.equal((await h.candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).code, 'parent_busy');
  assert.equal((await h.done()).calls, 0);
  assert.equal(h.candidate.parents.status().backendOwnerPending, false);
  assert.equal(h.candidate.parents.status().phase, 'closed');
});
test('private backend cannot be copied, retained twice or closed as settled before work', async t => {
  const h = await harness(t); await h.channel.ready;
  const parents = h.candidate.parents;
  assert.equal(parents.retainBackendOwner(h.owner, { pid: h.child.pid }).code, 'backend_owner_denied');
  assert.equal(parents.retainBackendOwner({}, h.child).code, 'backend_owner_denied');
  assert.equal(parents.retainBackendOwner(h.owner, h.child).code, 'backend_owner_denied');
  assert.equal(h.channel.closeAfterSettlement(), false);
  assert.equal(h.channel.status().stopped, false);
  assert.equal(parents.status().modelSlotsUsed, 0);
  assert.equal(privateBootBinding({ ...h.channel }, parents, h.owner), null);
  assert.equal(privateBootBinding(h.channel, { ...parents }, h.owner), null);
  assert.equal(privateBootBinding(h.channel, parents, {}), null);
  assert.equal(privateBootBinding(h.channel, parents, h.owner), h.channel.binding);
  assert.equal((await h.done()).calls, 0);
});
for (const scenario of ['normal', 'preused']) test('owned authenticated boot preserves original parent: ' + scenario, async t => {
  const h = await harness(t, scenario), ready = await h.channel.ready;
  assert.match(ready.parentRef, /^[a-f0-9]{48}$/);
  assert.deepEqual(await h.channel.admit(), { code: 'admitted' });
  assert.deepEqual(await h.channel.admit(), { error: 'private_operation_denied' });
  const executor = h.candidate.createBudgetExecutor(h.owner, { binding: h.channel.binding,
    request: async raw => (await h.channel.request('rpc', { parentRef: ready.parentRef, raw })).raw,
    ownerExit: h.channel.ownerExit });
  const session = h.candidate.createTextSession(h.owner, { configuration: () => h.config, execute: executor.execute });
  const initial = await session.prepare(schema.message(schema.configuration(h.config), 64, 'initial'));
  assert.equal((await session.dispatch(initial.ticket)).ok, true);
  const read = await session.read(); assert.equal(read.ok, true);
  const second = await session.prepare(schema.message(schema.configuration(h.config), 64, 'result', read.view));
  assert.equal((await session.dispatch(second.ticket)).ok, true);
  assert.equal(await executor.close(), true);
  assert.equal(h.channel.closeAfterSettlement(), true);
  assert.equal(h.channel.closeAfterSettlement(), false);
  const summary = await h.done();
  assert.equal(h.candidate.parents.status().code, 'authorized');
  assert.equal(h.candidate.parents.status().backendOwnerPending, false);
  h.candidate.parents.finish(h.owner);
  assert.equal(h.candidate.parents.status().code, 'closed');
  assert.equal(summary.calls, 2);
  assert.equal(summary.budget.modelRequestsReserved, scenario === 'preused' ? 3 : 2);
  assert.equal(summary.budget.modelCallsOutstanding, 0);
});
for (const invalid of ['bad_mac', 'bad_utf8']) test(invalid + ' never admits or dispatches', async t => {
  const h = await harness(t, invalid);
  await assert.rejects(h.channel.ready, /private_frame_denied/);
  assert.equal((await h.done()).calls, 0);
});
test('cancel-resistant sender keeps original lock until actual late settlement', async t => {
  const h = await harness(t, 'late_cancel'), ready = await h.channel.ready;
  await h.channel.admit();
  const authority = h.candidate.parents.authority(h.owner), recipient = schema.configuration(h.config);
  const raw = schema.canonical({ portVersion: 'local-agent-budget-port-v1', ...h.channel.binding, sequence: 1,
    operation: 'execute', payload: { callId: '1'.repeat(48), phase: 'initial', messageVersion: 'local-fixed-chat-v1',
      recipient, body: schema.message(recipient, 64, 'initial'), expiresAtMs: authority.expiresAtMs, remainingMs: authority.remainingMs } });
  const result = await h.channel.request('rpc', { parentRef: ready.parentRef, raw });
  assert.equal(JSON.parse(result.raw).code, 'accepted');
  h.channel.close();
  assert.equal(h.channel.status().ownerClosed, false);
  const summary = await h.done();
  assert.equal(summary.calls, 1);
  assert.deepEqual(summary.beforeCleanup, { lockHeld: true, outstanding: 1 });
  assert.equal(summary.budget.modelCallsOutstanding, 0);
});
test('actual owned child exit revokes channel without recreating owner', async t => {
  const h = await harness(t); await h.channel.ready; await h.channel.admit();
  h.child.kill(); await h.exit; await h.channel.ownerExit;
  assert.equal(h.channel.status().ownerClosed, true);
  assert.equal(h.channel.status().stopped, true);
  assert.equal(h.candidate.parents.status().phase, 'cleanup_failed');
  assert.equal(h.candidate.parents.status().backendOwnerPending, false);
  await assert.rejects(h.channel.admit(), /private_request_denied/);
});
test('lost admission reply stops channel without retry or budget refill', async t => {
  const h = await harness(t, 'drop'); await h.channel.ready;
  await assert.rejects(h.channel.admit(), /private_reply_lost/);
  await assert.rejects(h.channel.admit(), /private_request_denied/);
  const summary = await h.done(); assert.equal(summary.calls, 0);
  assert.equal(h.channel.status().sent, 1);
});
test('revoke arriving before admission tombstones exact parent', async t => {
  const h = await harness(t), ready = await h.channel.ready;
  assert.equal((await h.channel.request('revoke', { parentRef: ready.parentRef })).code, 'revoked');
  assert.deepEqual(await h.channel.admit(), { error: 'private_operation_denied' });
  assert.equal((await h.done()).calls, 0);
});
for (const reason of ['parent', 'safety', 'backend']) test('private boot fails closed after ' + reason + ' changes', async t => {
  const h = await harness(t); await h.channel.ready; await h.channel.admit();
  if (reason === 'parent') h.candidate.parents.cancel(h.owner);
  if (reason === 'safety') h.safety();
  if (reason === 'backend') h.state.backend = {};
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(h.channel.status().stopped, true);
  assert.equal((await h.done()).calls, 0);
});
test('private boot has no normal app/preload/HTTP assembly', () => {
  for (const file of ['desktop/main.js', 'desktop/preload.js', 'desktop/backend-bridge.js', 'engine/bot.py', 'engine/plugins/desktop_app.py']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.equal(/local-agent-boot-channel|local_agent_parent_registry|local_agent_boot_wire/.test(source), false, file);
  }
});
