'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createLocalAgentAuditProcessPort: create } = require('./local-agent-audit-process-port');
const { createLocalAgentAudit } = require('./local-agent-audit-v2.contract');
const { inspectLocalAgentAudit } = require('./local-agent-audit-v2-readback');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const { createLocalAgentNativeAuditedSession } = require('./local-agent-native-audited-session');
const schema = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const repo = path.resolve(__dirname, '..'), runId = 'a'.repeat(48), nonce = 'b'.repeat(48);

function attach(t, child, afterClose) {
  const port = create({ enabled: true, child, runId, nonce });
  t.after(async () => {
    if (!port.status().ownerClosed) {
      port.revoke();
      let timer;
      try {
        await Promise.race([port.ownerExit, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
      } finally { clearTimeout(timer); }
      if (!port.status().ownerClosed) { child.kill(); await port.ownerExit; } // only this test's captured owned child
    }
    assert.equal(port.status().listeners, 0);
    afterClose?.();
  });
  return port;
}
function ownedPython(t) {
  const parent = fs.realpathSync(path.join(repo, '.runtime-cache'));
  const dir = fs.mkdtempSync(path.join(parent, 'audit-process-owned-'));
  const cleanup = () => {
    assert.equal(path.dirname(path.resolve(dir)), parent); assert.match(path.basename(dir), /^audit-process-owned-/);
    assert.equal(fs.lstatSync(dir).isSymbolicLink(), false); fs.rmSync(dir, { recursive: true, force: true });
  };
  const python = path.join(repo, 'engine', '.venv', 'Scripts', 'python.exe');
  const child = spawn(python, [path.join(repo, 'scripts', 'local-agent-audit-worker.py'), '--owned-audit-worker', dir, runId, nonce], {
    cwd: repo, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8' },
  });
  const stderr = [], stdout = [];
  child.stderr.on('data', chunk => { stderr.push(chunk.toString()); }); // self-owned fixture diagnostics only
  child.stdout.on('data', chunk => { stdout.push(chunk.toString()); });
  return { port: attach(t, child, cleanup), child, dir, diagnostic: () => JSON.stringify({ stderr: stderr.join(''), stdout: stdout.join('') }) };
}
function helper(t, body) {
  const boot = `const nonce=${JSON.stringify(nonce)}; const protocol='local-agent-audit-io-v1';
const emit=(sequence,code,committedBytes=0,ok=true)=>process.stdout.write(JSON.stringify({protocol,nonce,sequence,ok,code,committedBytes})+'\\n');
emit(0,'ready');`;
  const child = spawn(process.execPath, ['-e', boot + body], { cwd: repo, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const diagnostic = [];
  child.stderr.on('data', chunk => { diagnostic.push(chunk.toString()); });
  return { child, port: attach(t, child), diagnostic: () => diagnostic.join('') };
}
function auditRows() {
  return createLocalAgentAudit({ enabled: true, runId, commit: () => true });
}
async function parent(t, configuration, clock) {
  const state = { frame: {}, backend: {}, recipient: configuration ? { kind: 'text-metadata', ...schema.configuration(configuration) }
    : { kind: 'text-metadata', origin: 'https://model.invalid',
    model: 'synthetic', revision: 'a'.repeat(64) }, policyRevision: 'p1', networkRevision: 'n1',
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  if (configuration) { state.policyRevision = configuration.policyRevision; state.networkRevision = configuration.networkRevision; }
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: repo, resourcesPath: repo }), getContext: () => state,
    confirm: async () => ({ response: 0 }), subscribeSafety: () => () => {},
    ...(clock ? { clock } : {}),
  } });
  t.after(() => candidate.parents.close());
  const started = await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' });
  assert.equal(started.code, 'authorized');
  return { candidate, parents: candidate.parents, owner: started.owner };
}
async function nativeSession(t, failAt = null, execute, clock) {
  const config = structuredClone(fixture.configuration), p = await parent(t, config, clock);
  const process = failAt === null ? ownedPython(t) : helper(t, `let bytes=0;
require('readline').createInterface({input:process.stdin}).on('line',line=>{ const frame=JSON.parse(line);
if(frame.sequence===${failAt}) emit(frame.sequence,'audit_unavailable',bytes,false);
else if(frame.operation==='close'){emit(frame.sequence,'closed',bytes);process.stdin.destroy();}
else {bytes+=Buffer.byteLength(frame.row+'\\n');emit(frame.sequence,'committed',bytes);} });`);
  let calls = 0;
  const session = p.candidate.createTextSession(p.owner, { configuration: () => config, execute: () => {
    calls++; assert.equal(process.port.status().sequence, calls === 1 ? 4 : 8);
    if (execute) return execute();
    return Promise.resolve({ outcome: 'completed', usageState: 'valid' });
  } });
  const guarded = await createLocalAgentNativeAuditedSession({ enabled: true, ...p, session, port: process.port, runId });
  return { ...p, ...process, guarded, session, config, recipient: schema.configuration(config), calls: () => calls };
}

test('disabled process port reads no child or nonce', () => {
  assert.deepEqual(create({ get child() { throw Error('unexpected'); } }), { enabled: false, code: 'disabled' });
});

test('actual owned Python worker persists a complete audit and closes before releasing owner', async t => {
  const { port, dir, diagnostic } = ownedPython(t);
  assert.equal(await port.startup, true, diagnostic());
  const audit = auditRows();
  for (const [event, fields] of [['accepted'], ['config_pinned'], ['model_prepared'], ['dispatch_intent'],
    ['model_settled', { outcome: 'valid' }], ['host_read'], ['model_prepared'], ['dispatch_intent'],
    ['model_settled', { outcome: 'valid' }], ['terminal']]) {
    assert.equal(await port.commit(audit.append(event, fields)), true);
  }
  assert.equal((await port.close()).code, 'closed');
  assert.equal(port.status().ownerClosed, true); assert.equal(port.status().listeners, 0);
  const text = fs.readFileSync(path.join(dir, runId + '.jsonl'), 'utf8');
  assert.deepEqual(inspectLocalAgentAudit(text, runId), { state: 'terminal_recorded', result: 'sequence_settled', resumable: false });
  assert.equal(port.status().committedBytes, Buffer.byteLength(text));
});

test('copied records cannot cross the private process port', async t => {
  const { port, dir, diagnostic } = ownedPython(t);
  assert.equal(await port.startup, true, diagnostic());
  const row = auditRows().append('accepted');
  assert.equal(await port.commit({ ...row }), false);
  assert.equal((await port.close()).code, 'cleanup_uncertain');
  assert.equal(port.status().ownerClosed, true);
  assert.equal(fs.readFileSync(path.join(dir, runId + '.jsonl'), 'utf8'), '');
});

test('acknowledgement bytes must match the exact durable row', async t => {
  const { port } = helper(t, `require('readline').createInterface({input:process.stdin}).on('line',line=>{
const f=JSON.parse(line); emit(f.sequence,'committed',999); });`);
  assert.equal(await port.startup, true);
  assert.equal(await port.commit(auditRows().append('accepted')), false);
  assert.equal((await port.close()).code, 'cleanup_uncertain');
  assert.equal(port.status().committedBytes, 0);
});

test('a pending actual commit prevents a second transport request and close waits for its acknowledgement', async t => {
  const { port } = helper(t, `let bytes=0; require('readline').createInterface({input:process.stdin}).on('line',line=>{
const f=JSON.parse(line); if(f.operation==='append'){ bytes+=Buffer.byteLength(f.row+'\\n'); setTimeout(()=>emit(f.sequence,'committed',bytes),80); }
else { emit(f.sequence,'closed',bytes); process.exitCode=0; process.stdin.destroy(); } });`);
  assert.equal(await port.startup, true);
  const audit = auditRows(), first = port.commit(audit.append('accepted'));
  assert.equal(port.status().pending, true);
  assert.equal(await port.commit(audit.append('config_pinned')), false);
  const closing = port.close();
  assert.equal(port.status().ownerClosed, false);
  assert.equal(await first, true);
  assert.equal((await closing).code, 'closed');
});

test('actual child exit does not settle owner while its final stdout acknowledgement remains paused', async t => {
  const { child, port, diagnostic } = helper(t, `require('readline').createInterface({input:process.stdin}).on('line',line=>{
const frame=JSON.parse(line); emit(frame.sequence,'closed'); process.exit(0); });`);
  assert.equal(await port.startup, true);
  child.stdout.pause();
  const closing = port.close();
  if (!port.status().exitObserved) await once(child, 'exit');
  assert.equal(port.status().ownerClosed, false, diagnostic());
  let settled = false; port.ownerExit.then(() => { settled = true; });
  await Promise.resolve(); assert.equal(settled, false);
  child.stdout.resume();
  assert.equal((await closing).code, 'closed');
  assert.equal(port.status().ownerClosed, true);
});

test('oversized stdout is rejected without acknowledging a record', async t => {
  const { port } = helper(t, `process.stdout.write('x'.repeat(9000)); process.stdin.resume();`);
  await port.startup;
  await port.close();
  assert.equal(port.status().failed, true); assert.equal(port.status().committedBytes, 0);
  assert.equal(port.status().ownerClosed, true);
});

test('actual audit worker is retained by its original parent until controlled close finishes', async t => {
  const { parents, owner } = await parent(t), { port } = ownedPython(t);
  assert.equal(await port.startup, true);
  const proof = port.bindOwner(owner, parents.authority(owner).signal);
  assert.equal(parents.retainAuditOwner(owner, proof).code, 'audit_owner_tracked');
  assert.equal(await port.commit(auditRows().append('accepted')), true);
  const closing = port.close();
  parents.finish(owner);
  assert.equal(parents.status().phase, 'cleanup_pending');
  assert.equal((await closing).code, 'closed');
  await Promise.resolve();
  assert.equal(parents.status().phase, 'closed');
  assert.equal(parents.status().auditOwnerPending, false);
  assert.equal(parents.status().modelSlotsUsed, 0);
});

test('cancel while actual worker acknowledgement is paused keeps parent pending until real close', async t => {
  const { parents, owner } = await parent(t), { port, child } = ownedPython(t);
  assert.equal(await port.startup, true);
  parents.retainAuditOwner(owner, port.bindOwner(owner, parents.authority(owner).signal));
  child.stdout.pause();
  const writing = port.commit(auditRows().append('accepted'));
  parents.cancel(owner);
  assert.equal(await writing, false);
  assert.equal(parents.status().phase, 'cleanup_pending');
  if (!port.status().exitObserved) await once(child, 'exit');
  assert.equal(parents.status().phase, 'cleanup_pending');
  assert.equal(port.status().ownerClosed, false);
  child.stdout.resume();
  await port.ownerExit; await Promise.resolve();
  assert.equal(parents.status().phase, 'closed');
  assert.equal(parents.status().code, 'cancelled');
  assert.equal(parents.status().modelSlotsUsed, 0);
});

test('native candidate adapter is disabled before reading any host port', async () => {
  assert.deepEqual(await createLocalAgentNativeAuditedSession({ get session() { throw Error('disabled read'); } }), { enabled: false, code: 'disabled' });
});

test('actual native audit acknowledgement gates two fake sender calls using the same original parent', async t => {
  const h = await nativeSession(t);
  const first = await h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  assert(first.ok); assert.equal((await h.guarded.dispatch(first.ticket)).code, 'model_settled');
  const read = await h.guarded.read(); assert(read.ok);
  const last = await h.guarded.prepare(schema.message(h.recipient, 64, 'result', read.view));
  assert(last.ok); assert.equal((await h.guarded.dispatch(last.ticket)).code, 'model_settled');
  assert.equal(h.calls(), 2);
  assert.equal(h.parents.status().stepsUsed, 1); assert.equal(h.parents.status().modelSlotsUsed, 2);
  assert.equal(h.parents.status().phase, 'active'); // other host/service cleanup still belongs to its caller
  h.parents.finish(h.owner);
  assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.parents.status().auditOwnerPending, false);
  assert.equal(h.guarded.status().phase, 'complete'); assert.equal(h.guarded.status().io.ownerClosed, true);
  const text = fs.readFileSync(path.join(h.dir, runId + '.jsonl'), 'utf8');
  assert.equal(inspectLocalAgentAudit(text, runId).result, 'sequence_settled');
  assert(!text.includes('owned-text-model'));
});

test('copied native ports or copied raw sessions cannot acquire an audited candidate', async t => {
  const config = structuredClone(fixture.configuration), p = await parent(t, config), { port } = ownedPython(t);
  const session = p.candidate.createTextSession(p.owner, { configuration: () => config, execute: async () => ({}) });
  for (const [raw, io] of [[{ ...session }, port], [session, { ...port }]]) {
    await assert.rejects(createLocalAgentNativeAuditedSession({ enabled: true, ...p, session: raw, port: io, runId }), /native_audit_session_invalid/);
  }
  assert.equal(p.parents.status().modelSlotsUsed, 0);
});

test('cancel during native prepare IO withholds its ticket and keeps actual cleanup pending', async t => {
  const h = await nativeSession(t);
  h.child.stdout.pause();
  const preparing = h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  assert.equal(h.guarded.status().busy, true);
  h.guarded.stop();
  assert.equal((await preparing).ok, false);
  assert.equal(h.calls(), 0); assert.equal(h.parents.status().modelSlotsUsed, 1);
  assert.equal(h.guarded.status().audit.seq, 2); // only acknowledged metadata is public
  if (!h.port.status().exitObserved) await once(h.child, 'exit');
  assert.equal(h.parents.status().phase, 'cleanup_pending');
  h.child.stdout.resume(); await h.port.ownerExit; await Promise.resolve();
  assert.equal(h.parents.status().phase, 'closed');
  assert.equal(h.parents.status().code, 'cancelled');
});

test('native audit rejection before dispatch yields zero fake calls without refunding the original slot', async t => {
  const h = await nativeSession(t, 4);
  const prepared = await h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  assert(prepared.ok);
  assert.equal((await h.guarded.dispatch(prepared.ticket)).code, 'audit_unavailable');
  assert.equal(h.calls(), 0); assert.equal(h.parents.status().modelSlotsUsed, 1);
  await h.port.ownerExit;
  assert.equal(h.parents.status().phase, 'cleanup_failed');
});

test('native audit failure after the host read withholds view and prevents a second sender', async t => {
  const h = await nativeSession(t, 6);
  const prepared = await h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  assert.equal((await h.guarded.dispatch(prepared.ticket)).code, 'model_settled');
  const read = await h.guarded.read();
  assert.equal(read.code, 'audit_unavailable'); assert.equal(read.view, undefined);
  assert.equal(h.calls(), 1); assert.equal(h.parents.status().stepsUsed, 1);
  await h.port.ownerExit;
});

test('configuration mutation after native prepare cannot dispatch a fake model', async t => {
  const h = await nativeSession(t);
  const prepared = await h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  h.config.epoch++;
  assert.equal((await h.guarded.dispatch(prepared.ticket)).ok, false);
  assert.equal(h.calls(), 0); assert.equal(h.parents.status().modelSlotsUsed, 1);
  await h.port.ownerExit;
  assert.equal(h.parents.status().code, 'configuration_changed');
});

test('native audit owner close never releases a still-pending actual fake sender', async t => {
  let finish;
  const actual = new Promise(resolve => { finish = resolve; });
  const h = await nativeSession(t, null, () => actual);
  const prepared = await h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  const running = h.guarded.dispatch(prepared.ticket);
  for (let i = 0; i < 200 && !h.calls(); i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(h.calls(), 1);
  h.guarded.stop();
  assert.equal((await running).ok, false);
  await h.port.ownerExit;
  assert.equal(h.parents.status().auditOwnerPending, false);
  assert.equal(h.parents.status().phase, 'cleanup_pending');
  assert.equal(h.parents.status().pendingWork, 1);
  finish({ outcome: 'completed', usageState: 'valid' });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(h.parents.status().phase, 'closed');
  assert.equal(h.parents.status().modelSlotsUsed, 1);
});

test('revocation during worker startup retains cleanup and cannot grant a model slot', async t => {
  const config = structuredClone(fixture.configuration), p = await parent(t, config), { port, child } = ownedPython(t);
  child.stdout.pause();
  const session = p.candidate.createTextSession(p.owner, { configuration: () => config, execute: async () => { throw Error('must not run'); } });
  const creating = createLocalAgentNativeAuditedSession({ enabled: true, ...p, session, port, runId });
  p.parents.cancel(p.owner);
  await assert.rejects(creating, /native_audit_unavailable/);
  assert.equal(p.parents.status().phase, 'cleanup_pending');
  assert.equal(p.parents.status().modelSlotsUsed, 0);
  if (!port.status().exitObserved) await once(child, 'exit');
  assert.equal(p.parents.status().phase, 'cleanup_pending');
  child.stdout.resume(); await port.ownerExit; await Promise.resolve();
  assert.equal(p.parents.status().auditOwnerPending, false);
  assert.equal(p.parents.status().phase, 'cleanup_failed'); // startup itself was never acknowledged
});

test('expiry during native dispatch audit keeps the original deadline and yields zero sender calls', async t => {
  let mono = 100, wall = Date.now(), expire;
  const clock = { mono: () => mono, wall: () => wall, set: callback => { expire = callback; return 1; }, clear: () => {} };
  const h = await nativeSession(t, null, null, clock);
  const prepared = await h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  h.child.stdout.pause();
  const running = h.guarded.dispatch(prepared.ticket);
  mono += 30000; wall += 30000; expire();
  assert.equal((await running).code, 'expired');
  assert.equal(h.calls(), 0); assert.equal(h.parents.status().modelSlotsUsed, 1);
  assert.equal(h.parents.status().phase, 'cleanup_pending');
  h.child.stdout.resume(); await h.port.ownerExit; await Promise.resolve();
  assert.equal(h.parents.status().code, 'expired');
});
