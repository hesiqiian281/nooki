'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { createPrivateAdmission: create } = require('./local-agent-private-admission');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const schema = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..');

async function harness(t) {
  const config = structuredClone(fixture.configuration), event = {}, listeners = new Set();
  const state = { frame: {}, backend: {}, recipient: { kind: 'text-metadata', ...schema.configuration(config) },
    policyRevision: config.policyRevision, networkRevision: config.networkRevision,
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  let removeFails = false;
  const lifecycle = { documentLease: e => e === event ? state.frame : null,
    subscribeSafety: fn => { listeners.add(fn); return () => {
      if (removeFails) throw Error('private subscription detail'); listeners.delete(fn);
    }; } };
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }), getContext: () => state,
    confirm: async () => ({ response: 0 }), subscribeSafety: lifecycle.subscribeSafety,
  } });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  const ports = { enabled: true, parents: candidate.parents, lifecycle, backend: state.backend,
    getBackend: () => state.backend, bootRef: crypto.randomBytes(24).toString('hex'), key: Buffer.alloc(32, 113) };
  const issuers = [];
  t.after(() => { removeFails = false; for (const p of issuers) p.close(); candidate.parents.close(); });
  return { state, event, owner, ports, candidate, mount: () => { const p = create(ports); issuers.push(p); return p; },
    fire: () => { for (const fn of [...listeners]) fn('migrating'); }, failRemove: () => { removeFails = true; } };
}

test('private admission is default-off without reading ports', () => {
  assert.deepEqual(create({ get parents() { throw Error('port touched'); } }), { enabled: false, code: 'disabled' });
});

test('registered backend binding clamps original proof without creating model or local slots', async t => {
  const h=await harness(t), issuer=h.mount(), binding={bootRef:h.ports.bootRef,runId:'a'.repeat(48),generation:7};
  const expiresAtMs=Date.now()+5000;
  const proof=JSON.parse(issuer.issue(h.owner,h.event,{binding,expiresAtMs})).payload;
  assert.equal(proof.runId,binding.runId);assert.equal(proof.generation,7);
  assert.equal(proof.expiresAtMs,expiresAtMs);assert(proof.remainingMs>0 && proof.remainingMs<=5000);
  assert.equal(h.candidate.parents.status().modelSlotsUsed,0);assert.equal(h.candidate.parents.status().stepsUsed,0);
  assert.throws(()=>issuer.issue(h.owner,h.event),/admission_denied/);
});

test('registered proof rejects wrong boot, budget/path extras, invalid time and accessors',async t=>{
  const h=await harness(t),issuer=h.mount(), binding={bootRef:h.ports.bootRef,runId:'a'.repeat(48),generation:1};
  for(const registration of [
    {binding:{...binding,bootRef:'e'.repeat(48)},expiresAtMs:Date.now()+1000},
    {binding,expiresAtMs:Date.now()+1000,budget:{}}, {binding,expiresAtMs:Date.now()+1000,path:'owned'},
    {binding:{...binding,generation:true},expiresAtMs:Date.now()+1000}, {binding,expiresAtMs:true},
    {binding,expiresAtMs:Date.now()-1},
    {get binding(){throw Error('must not read accessor');},expiresAtMs:Date.now()+1000},
  ])assert.throws(()=>issuer.issue(h.owner,h.event,registration),/admission_registration_denied/);
  assert.equal(issuer.status().issued,0);
  assert.equal(h.candidate.parents.status().modelSlotsUsed,0);
});

test('same registered backend parent cannot bind to two successive original Node owners',async t=>{
  const h=await harness(t),issuer=h.mount(),registration={binding:{bootRef:h.ports.bootRef,runId:'a'.repeat(48),generation:1},expiresAtMs:Date.now()+10000};
  issuer.issue(h.owner,h.event,registration);h.candidate.parents.finish(h.owner);
  const b=(await h.candidate.parents.begin({intentVersion:'local-fixture-intent-v1',operation:'run-fixed-fixture'})).owner;
  assert.throws(()=>issuer.issue(b,h.event,registration),/admission_registration_denied/);
  assert.equal(issuer.status().issued,1);
});
test('signed admission binds exact approved parent and fixed scope without exposing key', async t => {
  const h = await harness(t), issuer = h.mount(), raw = issuer.issue(h.owner, h.event), value = JSON.parse(raw);
  assert.equal(schema.canonical(value), raw);
  assert.equal(value.mac, crypto.createHmac('sha256', h.ports.key).update('local-agent-admission-v1\n' + schema.canonical(value.payload)).digest('hex'));
  assert.equal(value.payload.recipientRevision, h.state.recipient.revision);
  assert.equal(value.payload.bootRef, h.ports.bootRef);
  assert.equal(value.payload.localSteps, 1); assert.equal(value.payload.modelSlots, 2);
  assert(value.payload.remainingMs > 0 && value.payload.remainingMs <= 30000);
  assert.equal(raw.includes(h.ports.key.toString('hex')), false);
  assert.equal(h.candidate.parents.status().modelSlotsUsed, 0);
  assert.throws(() => issuer.issue(h.owner, h.event), /admission_denied/);
  assert.throws(() => h.mount().issue(h.owner, h.event), /admission_denied/);
});
for (const mode of ['copied-owner', 'wrong-frame', 'wrong-backend', 'cancelled', 'used-step', 'used-model', 'policy', 'recipient', 'lifecycle']) {
  test('admission rejects ' + mode + ' with zero new counters', async t => {
    const h = await harness(t), issuer = h.mount();
    let owner = h.owner, event = h.event;
    if (mode === 'copied-owner') owner = { ...owner };
    if (mode === 'wrong-frame') event = {};
    if (mode === 'wrong-backend') h.state.backend = {};
    if (mode === 'cancelled') h.candidate.parents.cancel(owner);
    if (mode === 'used-step') h.candidate.parents.consumeStep(owner);
    if (mode === 'used-model') h.candidate.parents.consumeModelSlot(owner);
    if (mode === 'policy') h.state.policyRevision = 'new-policy';
    if (mode === 'recipient') h.state.recipient = { ...h.state.recipient, revision: 'f'.repeat(64) };
    if (mode === 'lifecycle') h.fire();
    assert.throws(() => issuer.issue(owner, event), /admission_denied/);
    assert.equal(issuer.status().issued, 0);
  });
}
test('copied parent factory and coerced boot identity cannot mint authority', async t => {
  const h = await harness(t);
  assert.throws(() => create({ ...h.ports, parents: { ...h.ports.parents } }), /admission_ports_invalid/);
  assert.throws(() => create({ ...h.ports, bootRef: { toString: () => h.ports.bootRef } }), /admission_ports_invalid/);
});
test('failed subscription removal is sticky and cannot reopen or leak raw error', async t => {
  const h = await harness(t), issuer = h.mount(); h.failRemove();
  assert.doesNotThrow(() => issuer.close()); assert.doesNotThrow(() => issuer.close());
  assert.equal(issuer.status().cleanupFailed, true);
  assert.throws(() => issuer.issue(h.owner, h.event), /^Error: admission_denied$/);
});
test('private admission is absent from production renderer and main routes', () => {
  for (const file of ['desktop/main.js', 'desktop/preload.js', 'ui/app.js', 'engine/bot.py']) {
    assert.equal(fs.readFileSync(path.join(root, file), 'utf8').includes('local-agent-private-admission'), false, file);
  }
  const source = fs.readFileSync(path.join(root, 'engine/plugins/desktop_app.py'), 'utf8');
  assert.equal((source.match(/_create_local_agent_acceptance\(/g) || []).length, 1);
  assert.match(source, /create_acceptance\(enabled=True, shared_lock=_SCREEN_ANALYSIS_LOCK/);
});
