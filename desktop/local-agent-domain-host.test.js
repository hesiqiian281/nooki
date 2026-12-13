'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
const { createDomainHostPublication, createDomainHostChannel: create } = require('./local-agent-domain-host');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const schema = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..');

async function harness(t, scenario = 'normal', shared = {}) {
  const bound = scenario.startsWith('registry_');
  const child = spawn(path.join(root, 'engine/.venv/Scripts/python.exe'),
    bound ? [path.join(root, 'scripts/local-agent-domain-bound-host-fixture.py'), '--owned-bound-case', scenario.slice(9)]
      : [path.join(root, 'scripts/local-agent-domain-host-fixture.py'), '--owned-host-fixture', scenario], {
      cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8' },
    });
  let output = '', errors = '', watchdogKills = 0, channel;
  child.stdout.on('data', b => { output += b; if (output.length > 32768) { watchdogKills++; child.kill(); } });
  child.stderr.on('data', b => { errors += b; if (errors.length > 32768) { watchdogKills++; child.kill(); } });
  const exit = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const timer = setTimeout(() => { watchdogKills++; child.kill(); }, 12000);
  const config = structuredClone(fixture.configuration), listeners = new Set(), event = {};
  if (bound) config.dailyLimit = 90;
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
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
    await exit; clearTimeout(timer);
    assert.equal(watchdogKills, 0, 'watchdog cleanup is not a passing probe');
  });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  const mapping = shared.mapping || { account: {}, pool: {} }, domainProof = shared.proof || {};
  const publication = shared.publication || createDomainHostPublication({ enabled: true, keyLookup: p => p === domainProof ? mapping : null });
  const options = { enabled: true, child, parents: candidate.parents, owner, event, lifecycle,
    isCurrent: c => c === state.backend, publication, domainProof };
  if (!shared.defer) channel = await create(options);
  async function done(expectedExit = 0) {
    channel?.close();
    const observed = await exit; clearTimeout(timer);
    assert.deepEqual(observed, { code: expectedExit, signal: null }, errors);
    assert.equal(errors, ''); assert.equal(watchdogKills, 0);
    if (channel) { await channel.ownerExit; assert.equal(channel.status().transport.ownerClosed, true); }
    assert.equal(/parentProof|"mac"|"key"|"nonce"/.test(output), false);
    const summary = output.trim() ? JSON.parse(output) : null;
    if (summary) { assert.equal(summary.providerImported, false); assert.equal(summary.fakeSenderCalls, 0); }
    return summary;
  }
  return { child, exit, owner, parents: candidate.parents, channel, state, mapping, publication, domainProof,
    options, done, listeners, event };
}

test('domain host is default off and rejects JSON parent/child/publication', async () => {
  assert.deepEqual(await create({ get child() { throw Error(); } }), { enabled: false });
  assert.deepEqual(createDomainHostPublication({}), { enabled: false });
  await assert.rejects(create({ enabled: true, child: { pid: 42 } }), /domain_host_ports_invalid/);
});

test('actual standalone Python host uses exact Node parent, one original slot and retained intent', async t => {
  const h = await harness(t); await h.channel.ready;
  const admission = await h.channel.admit();
  const reserved = await h.channel.request('reserve', admission.requests[0]);
  assert.equal(reserved.code, 'reserved');
  assert.deepEqual(await h.channel.request('dispatch', reserved.ticketRef), { code: 'dispatched' });
  assert.equal(h.parents.authority(h.owner).modelSlotsUsed, 1);
  const result = await h.done();
  assert.equal(result.journal.reservedTokens, 60); assert.equal(result.journal.usageUnknown, true);
  assert.equal(result.host.dispatchIntents, 1); assert.equal(result.host.cleanupPending, false);
  assert.equal(h.channel.status().transport.openSockets, 0);
  assert.equal(h.parents.status().backendOwnerPending, false);
});

test('duplicate request or dispatch is refused without replenishing original counters', async t => {
  const h = await harness(t); await h.channel.ready;
  const a = await h.channel.admit(), r = await h.channel.request('reserve', a.requests[0]);
  await assert.rejects(h.channel.request('reserve', a.requests[0]), /request_denied/);
  await h.channel.request('dispatch', r.ticketRef);
  await assert.rejects(h.channel.request('dispatch', r.ticketRef), /request_denied/);
  assert.equal(h.parents.authority(h.owner).modelSlotsUsed, 1);
  assert.equal((await h.done()).host.requestsUsed, 1);
});

test('explicit cancel before dispatch releases reserved hold without using a model slot', async t => {
  const h = await harness(t); await h.channel.ready;
  const a = await h.channel.admit(), r = await h.channel.request('reserve', a.requests[0]);
  assert.deepEqual(await h.channel.request('cancel', r.ticketRef), { code: 'cancelled' });
  assert.equal(h.parents.authority(h.owner).modelSlotsUsed, 0);
  assert.equal((await h.done()).journal.reservedTokens, 0);
});

for (const scenario of ['drop_admit', 'drop_dispatch', 'bad_mac', 'python_config_change']) {
  test('owned host fails closed without retry: ' + scenario, async t => {
    const h = await harness(t, scenario);
    if (scenario === 'bad_mac') await assert.rejects(h.channel.ready);
    else if (scenario === 'drop_admit') await assert.rejects(h.channel.admit());
    else {
      await h.channel.ready; const a = await h.channel.admit(), r = await h.channel.request('reserve', a.requests[0]);
      await assert.rejects(h.channel.request('dispatch', r.ticketRef));
    }
    const result = await h.done();
    if (['drop_dispatch', 'python_config_change'].includes(scenario)) {
      assert.equal(result.journal.reservedTokens, 60); assert.equal(result.journal.usageUnknown, true);
    }
    await assert.rejects(h.channel.admit());
  });
}

test('parent cancellation during delayed ACK retains actual child ownership until close', async t => {
  const h = await harness(t, 'delay_dispatch'); await h.channel.ready;
  const a = await h.channel.admit(), r = await h.channel.request('reserve', a.requests[0]);
  const dispatched = h.channel.request('dispatch', r.ticketRef);
  const rejected = assert.rejects(dispatched);
  await new Promise(resolve => setTimeout(resolve, 50));
  h.parents.cancel(h.owner);
  assert.equal(h.parents.status().backendOwnerPending, true);
  assert.equal((await h.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).code, 'parent_busy');
  await rejected;
  assert.equal((await h.done()).journal.usageUnknown, true);
});

test('canonical account/pool publication change permanently revokes old channel', async t => {
  const h = await harness(t); await h.channel.ready;
  const a = await h.channel.admit(), oldPool = h.mapping.pool;
  h.mapping.pool = {};
  await assert.rejects(h.channel.request('reserve', a.requests[0]), /authority_lost/);
  h.mapping.pool = oldPool;
  await assert.rejects(h.channel.request('reserve', a.requests[0]), /authority_lost/);
  assert.equal((await h.done()).journal.attempts, 0);
});

test('second host for same canonical domain cannot publish or fallback to a new store', async t => {
  const first = await harness(t); await first.channel.ready;
  const second = await harness(t, 'normal', { defer: true });
  second.options.publication = first.publication; second.options.domainProof = first.domainProof;
  await assert.rejects(create(second.options), /already_claimed/);
  second.child.stdin.end();
  assert.equal(await second.done(), null, 'duplicate has no bootstrap, DB, budget or fallback');
  assert.equal((await first.done()).journal.attempts, 0);
});

test('same actual child cannot bootstrap twice even for a different domain', async t => {
  const h = await harness(t); await h.channel.ready;
  const p = createDomainHostPublication({ enabled: true, keyLookup: () => ({ account: {}, pool: {} }) });
  await assert.rejects(create({ ...h.options, publication: p, domainProof: {} }), /already_claimed/);
  await h.done();
});

test('ordinary host context change without a notification denies next action', async t => {
  const h = await harness(t); await h.channel.ready; const a = await h.channel.admit();
  h.state.policyRevision = 'changed-policy';
  await assert.rejects(h.channel.request('reserve', a.requests[0]), /authority_lost/);
  assert.equal((await h.done()).journal.attempts, 0);
});

test('cleanup-pending standalone host exits nonzero and original parent reports failed cleanup', async t => {
  const h = await harness(t, 'cleanup_fail'); await h.channel.ready;
  const a = await h.channel.admit(), r = await h.channel.request('reserve', a.requests[0]);
  await h.channel.request('dispatch', r.ticketRef);
  const result = await h.done(2);
  assert.equal(result.host.cleanupPending, true); assert.equal(result.closed, false);
  assert.equal(result.journal.reservedTokens, 60); assert.equal(h.parents.status().phase, 'cleanup_failed');
});

test('new host adapters remain absent from normal main/preload/bot routes', () => {
  for (const file of ['desktop/main.js', 'desktop/preload.js', 'engine/bot.py', 'engine/plugins/desktop_app.py']) {
    const s = fs.readFileSync(path.join(root, file), 'utf8');
    assert.equal(/local-agent-domain-host|local_agent_domain_host/.test(s), false, file);
  }
});

test('unknown publication handle cannot bootstrap an actual owned child', async t => {
  const h = await harness(t, 'normal', { defer: true });
  await assert.rejects(create({ ...h.options, publication: {} }), /publication_denied/);
  h.child.stdin.end(); assert.equal(await h.done(), null);
});

test('actual old host exit does not free canonical domain for replacement or a new DB', async t => {
  const h = await harness(t); await h.channel.ready; await h.done();
  const replacement = await harness(t, 'normal', { defer: true });
  await assert.rejects(create({ ...replacement.options, publication: h.publication, domainProof: h.domainProof }), /already_claimed/);
  replacement.child.stdin.end(); assert.equal(await replacement.done(), null);
});

test('stdio identity change stops channel and cannot revive after restoration', async t => {
  const h = await harness(t); await h.channel.ready; const a = await h.channel.admit();
  const stdout = h.child.stdout; h.child.stdout = {};
  await assert.rejects(h.channel.request('reserve', a.requests[0]), /authority_lost/);
  h.child.stdout = stdout;
  await assert.rejects(h.channel.request('reserve', a.requests[0]), /authority_lost/);
  assert.equal((await h.done()).journal.attempts, 0);
});

test('late ACK after unannounced original context change is refused', async t => {
  const h = await harness(t, 'delay_dispatch'); await h.channel.ready;
  const a = await h.channel.admit(), r = await h.channel.request('reserve', a.requests[0]);
  const pending = assert.rejects(h.channel.request('dispatch', r.ticketRef));
  await new Promise(resolve => setTimeout(resolve, 50));
  h.state.networkRevision = 'changed-network';
  await pending;
  const result = await h.done();
  assert.equal(result.journal.usageUnknown, true); assert.equal(result.journal.reservedTokens, 60);
});

test('exhausted ORIGINAL model slots stop dispatch without new budget or intent', async t => {
  const h = await harness(t); await h.channel.ready;
  const a = await h.channel.admit(), r = await h.channel.request('reserve', a.requests[0]);
  assert.equal(h.parents.consumeModelSlot(h.owner).ok, true);
  assert.equal(h.parents.consumeModelSlot(h.owner).ok, true);
  await assert.rejects(h.channel.request('dispatch', r.ticketRef), /result_unknown/);
  const result = await h.done();
  assert.equal(result.host.dispatchIntents, 0); assert.equal(result.journal.reservedTokens, 60);
  assert.equal(h.parents.status().modelSlotsUsed, 2);
});

test('failed handshake immediately marks wrapper stopped without another call', async t => {
  const h = await harness(t, 'bad_mac'); await assert.rejects(h.channel.ready);
  assert.equal(h.channel.status().stopped, true);
  assert.notEqual(h.channel.status().code, 'starting');
  await h.done();
});

test('actual unexpected owned host exit immediately marks wrapper stopped', async t => {
  const h = await harness(t); await h.channel.ready;
  h.child.kill(); await h.exit; await h.channel.ownerExit;
  assert.equal(h.channel.status().stopped, true);
  assert.equal(h.channel.status().transport.ownerClosed, true);
  assert.equal(h.parents.status().phase, 'cleanup_failed');
});

test('actual owned occupied listener port fails boot, closes child, and never falls back', async t => {
  const net = require('node:net'), originalCreate = net.createServer;
  const blocker = originalCreate();
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => blocker.close(resolve)));
  const h = await harness(t, 'normal', { defer: true });
  net.createServer = (...args) => {
    const server = originalCreate(...args), listen = server.listen;
    server.listen = (_port, host, cb) => listen.call(server, blocker.address().port, host, cb);
    return server;
  };
  try { await assert.rejects(create(h.options), /boot_denied/); }
  finally { net.createServer = originalCreate; }
  assert.equal(await h.done(), null, 'no bootstrap => no fixture DB or fallback');
  assert.equal(h.parents.status().backendOwnerPending, false);
  const next = await harness(t, 'normal', { defer: true });
  await assert.rejects(create({ ...next.options, publication: h.publication, domainProof: h.domainProof }), /already_claimed/);
  next.child.stdin.end(); assert.equal(await next.done(), null);
});

test('closed channel counter stays with original owner after next parent begins', async t => {
  const h = await harness(t); await h.channel.ready;
  const a = await h.channel.admit(), r = await h.channel.request('reserve', a.requests[0]);
  await h.channel.request('dispatch', r.ticketRef);
  await h.done();
  h.state.backend = {};
  const newer = await h.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' });
  assert.equal(newer.ok, true);
  assert.equal(h.parents.consumeModelSlot(newer.owner).ok, true);
  assert.equal(h.parents.consumeModelSlot(newer.owner).ok, true);
  assert.equal(h.parents.status().modelSlotsUsed, 2);
  assert.equal(h.channel.status().originalModelSlots, 1);
  await assert.rejects(h.channel.request('dispatch', r.ticketRef));
  assert.equal(h.parents.authority(newer.owner).modelSlotsUsed, 2);
});

for (const scenario of ['normal', 'preused', 'drop_dispatch', 'day_change']) {
  test('actual Node/Python ORIGINAL registry/D1 binding: ' + scenario, async t => {
    const h = await harness(t, 'registry_' + scenario); await h.channel.ready;
    const a = await h.channel.admit(), r = await h.channel.request('reserve', a.requests[0]);
    if (['drop_dispatch', 'day_change'].includes(scenario)) await assert.rejects(h.channel.request('dispatch', r.ticketRef));
    else assert.deepEqual(await h.channel.request('dispatch', r.ticketRef), { code: 'dispatched' });
    const result = await h.done();
    assert.equal(result.budgetCreatedBeforeBootstrap, true);
    assert.equal(result.host.originalBudgetIdentityPreserved, true);
    assert.equal(result.host.cleanupPending, false); assert.equal(result.lockHeld, false);
    assert.equal(result.originalBudget.modelRequestsReserved, scenario === 'preused' ? 1 : 0);
    assert.equal(result.originalBudget.usageReceiptsReceived, result.before.usageReceiptsReceived);
    assert.equal(result.originalBudget.reportedTotalTokenLimit, 90);
    assert.equal(result.journal.reservedTokens, 60);
    assert.equal(result.journal.usageUnknown, scenario !== 'day_change');
  });
}
