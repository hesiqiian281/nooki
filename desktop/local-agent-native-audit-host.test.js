'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createLocalAgentNativeAuditHost: create } = require('./local-agent-native-audit-host');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const schema = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const { inspectLocalAgentAudit } = require('./local-agent-audit-v2-readback');
const { createBackendLifecycle } = require('./backend-lifecycle');
const root = path.resolve(__dirname, '..');

async function harness(t, { real = false } = {}) {
  const config = structuredClone(fixture.configuration), recipient = schema.configuration(config), lease = {}, backend = {};
  const event = {}, callbacks = new Set(), state = { frame: lease, backend, recipient: { kind: 'text-metadata', ...recipient },
    policyRevision: config.policyRevision, networkRevision: config.networkRevision,
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const lifecycle = { documentLease: input => input === event ? state.frame : null,
    subscribeSafety: callback => { callbacks.add(callback); return () => callbacks.delete(callback); } };
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }),
    getContext: () => state, confirm: async () => ({ response: 0 }), subscribeSafety: lifecycle.subscribeSafety,
  } });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  let calls = 0, rootReads = 0, runtimeReads = 0, launches = 0;
  const session = candidate.createTextSession(owner, { configuration: () => config,
    execute: async () => { calls++; return { outcome: 'completed', usageState: 'valid' }; } });
  const owned = fs.mkdtempSync(path.join(root, '.runtime-cache/audit-host-owned-')), children = [];
  let host;
  const ports = { enabled: true, getDeployment: () => ({ packaged: false, appPath: root }),
    getLifecycle: () => lifecycle, getBackend: () => state.backend,
    getAuditRoot: () => { rootReads++; return owned; },
    resolvePython: () => { runtimeReads++; return { command: path.join(root, 'engine/.venv/Scripts/python.exe'), args: [], version: '3.13.0', launchMode: 'script' }; },
    spawn: (command, args, options) => {
      launches++;
      assert.equal(command, path.join(root, 'engine/.venv/Scripts/python.exe'));
      assert.equal(options.windowsHide, true);
      assert.deepEqual(Object.keys(options.env).sort(), ['PYTHONIOENCODING', 'PYTHONUTF8', 'SystemRoot']);
      assert.equal(args[2], owned); assert.match(args[3], /^[a-f0-9]{48}$/); assert.match(args[4], /^[a-f0-9]{48}$/);
      if (!real) throw Error('owned launch fixture');
      const child = spawn(command, args, options);
      const done = new Promise(resolve => child.once('close', resolve));
      children.push({ child, done }); return child;
    } };
  t.after(async () => {
    host?.dispose(); candidate.parents.close();
    for (const { child, done } of children) {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
      let timer;
      try { await Promise.race([done, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]); }
      finally { clearTimeout(timer); }
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await done;
    }
    assert.equal(path.dirname(path.resolve(owned)), path.join(root, '.runtime-cache'));
    assert.equal(fs.lstatSync(owned).isSymbolicLink(), false); fs.rmSync(owned, { recursive: true, force: true });
  });
  return { ports, candidate, owner, session, event, state, lifecycle, recipient, owned, children,
    mount: () => (host = create(ports)), calls: () => calls,
    counters: () => ({ rootReads, runtimeReads, launches }),
    fire: reason => { for (const callback of [...callbacks]) callback(reason); } };
}

test('default disabled host reads no constructor port', () => {
  assert.deepEqual(create({ get getDeployment() { throw Error('unexpected read'); } }), { enabled: false, code: 'disabled' });
});
test('unreviewed packaged deployment never accesses lifecycle, root or runtime', () => {
  const bomb = () => { throw Error('unverified packaged IO'); };
  assert.equal(create({ enabled: true, getDeployment: () => ({ packaged: true, appPath: root }),
    getLifecycle: bomb, getBackend: bomb, getAuditRoot: bomb, resolvePython: bomb, spawn: bomb }).code, 'audit_deployment_unverified');
});
test('copied session, wrong frame and caller-injected path are denied before root/runtime access', async t => {
  const h = await harness(t), host = h.mount(), base = { parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event };
  for (const request of [{ ...base, session: { ...h.session } }, { ...base, event: {} }, { ...base, path: h.owned }]) {
    assert.equal((await host.open(request)).ok, false);
  }
  assert.deepEqual(h.counters(), { rootReads: 0, runtimeReads: 0, launches: 0 });
  assert.equal(h.calls(), 0);
});
test('another backend object cannot inherit admission even if it represents the same PID', async t => {
  const h = await harness(t), host = h.mount(); h.state.backend = {};
  assert.equal((await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event })).code, 'audit_host_identity_denied');
  assert.deepEqual(h.counters(), { rootReads: 0, runtimeReads: 0, launches: 0 });
});
test('unbranded boot binding cannot select a native audit run or touch the root', async t => {
  const h = await harness(t), host = h.mount();
  const result = await host.open({ parents: h.candidate.parents, owner: h.owner, event: h.event, session: h.session,
    channel: { binding: { runId: 'a'.repeat(48), bootRef: 'b'.repeat(48), generation: 1 } } });
  assert.equal(result.code, 'audit_host_channel_denied');
  assert.deepEqual(h.counters(), { rootReads: 0, runtimeReads: 0, launches: 0 });
  assert.equal(h.calls(), 0);
});
test('used original session cannot be retroactively presented as audited or reset its slot', async t => {
  const h = await harness(t), host = h.mount();
  assert.equal(h.session.prepare(schema.message(h.recipient, 64, 'initial')).ok, true);
  assert.equal((await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event })).code, 'audit_host_session_used');
  assert.deepEqual(h.counters(), { rootReads: 0, runtimeReads: 0, launches: 0 });
  assert.equal(h.candidate.parents.status().modelSlotsUsed, 1);
});
test('lifecycle change during trusted root selection prevents launch', async t => {
  const h = await harness(t);
  h.ports.getAuditRoot = () => { h.fire('migrating'); return h.owned; };
  const host = h.mount();
  assert.equal((await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event })).code, 'audit_host_identity_denied');
  assert.equal(h.counters().launches, 0); assert.equal(h.counters().runtimeReads, 0);
});
test('unconfirmed launch failure stays busy rather than forgetting a possible owner', async t => {
  const h = await harness(t), host = h.mount();
  assert.equal((await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event })).code, 'audit_host_unavailable');
  assert.equal(host.status().busy, true); assert.equal(host.status().failed, true);
  assert.equal((await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event })).code, 'audit_host_busy');
  assert.equal(h.calls(), 0);
});
test('source host chooses its own root/nonce and executes only the fixed owned audit candidate', async t => {
  const h = await harness(t, { real: true }), host = h.mount();
  const opened = await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event });
  assert.equal(opened.code, 'native_audit_candidate');
  assert.equal(host.status().ownedChildren, 1);
  const first = await opened.session.prepare(schema.message(h.recipient, 64, 'initial'));
  assert.equal((await opened.session.dispatch(first.ticket)).code, 'model_settled');
  const read = await opened.session.read();
  const second = await opened.session.prepare(schema.message(h.recipient, 64, 'result', read.view));
  assert.equal((await opened.session.dispatch(second.ticket)).code, 'model_settled');
  h.candidate.parents.finish(h.owner);
  assert.equal(host.status().ownedChildren, 0); assert.equal(host.status().busy, false); assert.equal(h.calls(), 2);
  const files = fs.readdirSync(h.owned); assert.equal(files.length, 1); assert.match(files[0], /^[a-f0-9]{48}\.jsonl$/);
  assert.equal(inspectLocalAgentAudit(fs.readFileSync(path.join(h.owned, files[0]), 'utf8'), files[0].slice(0, 48)).result, 'sequence_settled');
});

test('cleanup wait has one fixed deadline and cannot call an owner gone until actual close', async t => {
  const h = await harness(t);
  h.ports.spawn = (_command, args) => {
    const program = `const protocol='local-agent-audit-io-v1',nonce=${JSON.stringify(args[4])};
let bytes=0; const emit=(sequence,code)=>process.stdout.write(JSON.stringify({protocol,nonce,sequence,ok:true,code,committedBytes:bytes})+'\\n');
emit(0,'ready'); require('readline').createInterface({input:process.stdin}).on('line',line=>{
const f=JSON.parse(line);bytes+=Buffer.byteLength(f.row+'\\n');emit(f.sequence,'committed');});setInterval(()=>{},1000);`;
    const child = spawn(process.execPath, ['-e', program], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const done = new Promise(resolve => child.once('close', resolve)); h.children.push({ child, done }); return child;
  };
  const host = h.mount(), opened = await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event });
  assert.equal(opened.ok, true);
  host.dispose();
  const initialStop = opened.session.status().io.stopStartedAt;
  assert.equal((await host.waitForCleanup()).code, 'cleanup_pending');
  assert.equal(host.status().ownedChildren, 1);
  assert.equal(h.candidate.parents.status().phase, 'cleanup_pending');
  let repeatedFinished = false;
  const repeated = host.waitForCleanup().then(value => { repeatedFinished = true; return value; });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(repeatedFinished, true); assert.equal((await repeated).code, 'cleanup_pending');
  assert.equal(opened.session.status().io.stopStartedAt, initialStop);
  const { child, done } = h.children[0]; child.kill(); await done; await Promise.resolve();
  assert.equal(host.status().ownedChildren, 0);
  assert.equal((await host.waitForCleanup()).code, 'closed');
  assert.equal(h.candidate.parents.status().phase, 'cleanup_failed');
  assert.equal(h.calls(), 0);
});

test('backend stop still clears its token but cannot report migration-safe success while audit is pending', async () => {
  let settleAudit, returned = false;
  const audit = new Promise(resolve => { settleAudit = resolve; }), events = [];
  const deps = { localAgentLifecycle: { backendStopping() { events.push('revoke'); } },
    localAgentAuditHost: { dispose() { events.push('dispose'); }, waitForCleanup: () => audit },
    computerOwnedDraftHost: { invalidate() {} }, clearBackendRecovery() {}, cancelActiveDesktopToolRequest() {},
    activeComputerAssist: false, backend: { exitCode: 0 }, hasExited: () => true, appToken: 'owned-token',
    log: message => events.push(message) };
  const stopping = createBackendLifecycle(deps).stopManagedBackend().then(value => { returned = true; return value; });
  await Promise.resolve();
  assert.equal(deps.appToken, ''); assert.equal(returned, false);
  assert.deepEqual(events.slice(0, 2), ['revoke', 'dispose']);
  settleAudit({ ok: false, code: 'cleanup_pending' });
  assert.equal(await stopping, false);
  assert.equal(events.some(value => value.includes('migration must not continue')), true);
});

test('a source embedded bootstrap preserves fixed worker arguments without touching real configuration', async t => {
  const h = await harness(t, { real: true }), original = h.ports.resolvePython;
  h.ports.resolvePython = () => ({ ...original(), launchMode: 'embedded' });
  const launch = h.ports.spawn;
  h.ports.spawn = (command, args, options) => {
    assert.equal(args[0], '-c'); assert(args[1].includes('runpy.run_path'));
    // The normal harness's script-mode argument assertions are deliberately
    // replaced by exact embedded-mode assertions; it is still the same owned exe.
    assert.equal(args[2], '--owned-audit-worker'); assert.equal(args[3], h.owned);
    assert.equal(options.windowsHide, true);
    assert.deepEqual(Object.keys(options.env).sort(), ['PYTHONIOENCODING', 'PYTHONUTF8', 'SystemRoot']);
    const child = spawn(command, args, options), done = new Promise(resolve => child.once('close', resolve));
    h.children.push({ child, done }); return child;
  };
  assert.equal(typeof launch, 'function');
  const host = h.mount(), opened = await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event });
  assert.equal(opened.ok, true);
  host.dispose(); await opened.session.ownerExit;
  assert.equal((await host.waitForCleanup()).code, 'closed');
  assert.equal(h.calls(), 0);
});

test('a recovered frame requires a fresh explicit parent and cannot revive the stopped old one', async t => {
  const h = await harness(t, { real: true }), host = h.mount();
  const original = await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event });
  assert.equal(original.ok, true);
  h.fire('hidden'); await original.session.ownerExit;
  assert.equal(h.candidate.parents.status().code, 'hidden');
  assert.equal((await host.open({ parents: h.candidate.parents, owner: h.owner, session: h.session, event: h.event })).ok, false);
  h.state.frame = {};
  const fresh = await h.candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' });
  assert.equal(fresh.code, 'authorized'); assert.notEqual(fresh.owner, h.owner);
  const config = structuredClone(fixture.configuration);
  const session = h.candidate.createTextSession(fresh.owner, { configuration: () => config, execute: async () => ({ outcome: 'completed', usageState: 'valid' }) });
  const opened = await host.open({ parents: h.candidate.parents, owner: fresh.owner, session, event: h.event });
  assert.equal(opened.ok, true);
  opened.session.stop(); await opened.session.ownerExit;
  assert.equal(h.candidate.parents.status().modelSlotsUsed, 0);
});
