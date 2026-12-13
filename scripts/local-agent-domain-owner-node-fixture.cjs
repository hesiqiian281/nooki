'use strict';
// Explicit synthetic owner only. Same label in two processes is NOT authority.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path'), readline = require('node:readline');
const { createDomainHostPublication, createDomainHostChannel } = require('../desktop/local-agent-domain-host');
const { createLocalAgentCandidate } = require('../desktop/local-agent-candidate');
const schema = require('../desktop/local-agent-runtime/messages.contract');
const fixture = require('./fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..');

async function main() {
  assert.deepEqual(process.argv.slice(2), ['--owned-node-owner']);
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const commands = lines[Symbol.asyncIterator]();
  const child = spawn(path.join(root, 'engine/.venv/Scripts/python.exe'),
    [path.join(root, 'scripts/local-agent-domain-bound-host-fixture.py'), '--owned-bound-case', 'normal'],
    { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8' } });
  let output = '', errors = '', watchdogKills = 0, channel, candidate;
  child.stdout.on('data', b => { output += b; if (output.length > 32768) { watchdogKills++; child.kill(); } });
  child.stderr.on('data', b => { errors += b; if (errors.length > 32768) { watchdogKills++; child.kill(); } });
  const exit = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const timer = setTimeout(() => { watchdogKills++; child.kill(); }, 12000);
  try {
    const config = structuredClone(fixture.configuration); config.dailyLimit = 90;
    const event = {}, frame = {}, listeners = new Set();
    const subscribeSafety = fn => { listeners.add(fn); return () => listeners.delete(fn); };
    const state = { frame, backend: child, recipient: { kind: 'text-metadata', ...schema.configuration(config) },
      policyRevision: config.policyRevision, networkRevision: config.networkRevision,
      locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
    candidate = createLocalAgentCandidate({ enabled: true, host: {
      getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }),
      getContext: () => state, confirm: async () => ({ response: 0 }), subscribeSafety } });
    const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
    const proof = {}, mapping = { account: {}, pool: {} };
    const publication = createDomainHostPublication({ enabled: true, keyLookup: p => p === proof ? mapping : null });
    channel = await createDomainHostChannel({ enabled: true, child, parents: candidate.parents, owner, event,
      lifecycle: { documentLease: e => e === event ? frame : null, subscribeSafety },
      isCurrent: c => c === child, publication, domainProof: proof });
    await channel.ready;
    process.stdout.write(JSON.stringify({ event: 'ready', domainLabel: 'owned-synthetic-account/pool' }) + '\n');
    assert.equal((await commands.next()).value, 'go');
    const a = await channel.admit(), r = await channel.request('reserve', a.requests[0]);
    assert.equal(r.code, 'reserved');
    assert.equal((await channel.request('dispatch', r.ticketRef)).code, 'dispatched');
    process.stdout.write(JSON.stringify({ event: 'intent', hold: 60,
      originalSlots: candidate.parents.authority(owner).modelSlotsUsed }) + '\n');
    assert.equal((await commands.next()).value, 'close');
    channel.close();
    assert.deepEqual(await exit, { code: 0, signal: null });
    await channel.ownerExit;
    assert.equal(errors, ''); assert.equal(watchdogKills, 0);
    assert.equal(/parentProof|"mac"|"key"|"nonce"/.test(output), false);
    const summary = JSON.parse(output);
    assert.equal(summary.providerImported, false); assert.equal(summary.fakeSenderCalls, 0);
    assert.equal(summary.closed, true); assert.equal(summary.lockHeld, false);
    assert.equal(summary.journal.reservedTokens, 60); assert.equal(summary.journal.usageUnknown, true);
    process.stdout.write(JSON.stringify({ event: 'closed', ownedDirectory: summary.ownedDirectory,
      hold: summary.journal.reservedTokens, usageUnknown: summary.journal.usageUnknown,
      providerImported: summary.providerImported, providerCalls: 0,
      actualOwnerClosed: channel.status().transport.ownerClosed, watchdogKills,
      globalHardLimitGuaranteed: false, productionDiscoveryImplemented: false }) + '\n');
  } finally {
    channel?.close(); candidate?.parents.close();
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
    await exit; clearTimeout(timer); lines.close();
    assert.equal(watchdogKills, 0, 'owned watchdog is failure');
  }
}
main().catch(() => { process.stderr.write('owned_node_owner_failed\n'); process.exitCode = 1; });
