'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const { issueAuditOwnerProof } = require('./local-agent-runtime/audit-owner.contract');
const { issueBackendOwnerProof } = require('./local-agent-runtime/backend-owner.contract');
const { issueSessionOwnerProof } = require('./local-agent-runtime/session-owner.contract');
const { createResourceResolver, ASSETS } = require('./local-agent-runtime/resources.contract');
const { scanImports } = require('../scripts/lib/local-task-fixture-import-audit.cjs');
const ROOT = path.resolve(__dirname, '..');
const REQUEST = Object.freeze({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' });
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
function harness(options = {}) {
  let mono = 100, wall = 100000, listener = null, nextId = 1;
  const timers = new Map(), confirmation = deferred();
  const state = { frame: {}, backend: { pid: 123 }, recipient: { kind: 'text-metadata', origin: 'https://model.invalid',
    model: 'synthetic-text', revision: 'a'.repeat(64) }, policyRevision: 'policy1', networkRevision: 'net1',
  locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const counters = { contextReads: 0, confirmations: 0, subscribed: 0, unsubscribed: 0 };
  let throwRead = false, unsubscribeFails = false, clearFails = false;
  const host = {
    getDeployment: () => ({ packaged: false, appPath: ROOT, resourcesPath: ROOT }),
    getContext: () => { counters.contextReads++; if (throwRead) throw new Error('private detail'); return state; },
    confirm: (proposal, { signal }) => {
      counters.confirmations++; assert.equal(proposal.localSteps, 1); assert.equal(proposal.modelSlots, 2);
      assert.equal(signal.aborted, false); return options.pendingConfirmation ? confirmation.promise : Promise.resolve({ response: options.decline ? 1 : 0 });
    },
    subscribeSafety: callback => {
      counters.subscribed++; listener = callback;
      return () => { if (unsubscribeFails) throw new Error('detach failed'); listener = null; counters.unsubscribed++; };
    },
    clock: { mono: () => mono, wall: () => wall, set: (callback, ms) => { const id = nextId++; timers.set(id, { callback, at: mono + ms }); return id; },
      clear: id => { if (clearFails) throw new Error('clear failed'); timers.delete(id); } }
  };
  const candidate = createLocalAgentCandidate({ enabled: true, host });
  assert.equal(candidate.enabled, true);
  return { candidate, parents: candidate.parents, host, state, counters, confirmation, timers,
    emit: reason => listener?.(reason), advance: (ms, run = false) => { mono += ms; wall += ms; if (run) for (const entry of [...timers.values()]) if (entry.at <= mono) entry.callback(); },
    badMono: value => { mono = value; }, badWall: value => { wall = value; }, failContext: () => { throwRead = true; },
    failUnsubscribe: () => { unsubscribeFails = true; }, failClear: () => { clearFails = true; } };
}
async function authorized(h) { const result = await h.parents.begin(REQUEST); assert.equal(result.code, 'authorized'); return result.owner; }
function ownedLayout(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-c3-4b1-'));
  const appPath = path.join(root, 'app'), resourcesPath = path.join(root, 'resources');
  const fixture = path.join(resourcesPath, 'local-agent/fixtures/local-task-capability.fixture.json');
  const resourceContract = path.join(resourcesPath, ASSETS[1].relative), appContract = path.join(appPath, ASSETS[1].relative);
  for (const [source, target] of [[ASSETS[0].relative, fixture], [ASSETS[1].relative, resourceContract], [ASSETS[1].relative, appContract]]) {
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(ROOT, source), target);
  }
  // The root is created above and never comes from a user directory or environment override.
  t.after(() => { assert(root.startsWith(path.join(os.tmpdir(), 'whale-c3-4b1-'))); fs.rmSync(root, { recursive: true, force: true }); });
  const deployment = { packaged: true, appPath, resourcesPath };
  const resolver = createResourceResolver(() => deployment);
  return { root, appPath, fixture, resourceContract, appContract, deployment, resolver };
}
test('default path does not load runtime dependencies or touch host / disk', () => {
  const output = execFileSync(process.execPath, ['-e', `
    const Module = require('node:module'); const old = Module._load;
    Module._load = function(name, ...args) { if (name.includes('local-agent-runtime')) throw new Error('runtime loaded'); return old.call(this,name,...args); };
    const api = require('./desktop/local-agent-candidate');
    for (const options of [undefined, {}, {enabled:false}]) {
      const value = api.createLocalAgentCandidate(options); if(value.enabled || value.capabilities.length) throw Error('not disabled');
    }
    process.stdout.write('disabled');
  `], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
  assert.equal(output, 'disabled');
});
for (const options of [null, [], true, { enabled: 'true' }, { enabled: false, host: {} }, { enabled: true }, { enabled: true, host: {}, path: '.' }]) {
  test('enablement rejects non-explicit or extra options: ' + JSON.stringify(options), () => assert.throws(() => createLocalAgentCandidate(options), /invalid/));
}
test('source resource proof is private, resolver-specific and files are closed', () => {
  const deployment = () => ({ packaged: false, appPath: ROOT, resourcesPath: ROOT });
  const r = createResourceResolver(deployment), other = createResourceResolver(deployment), proof = r.resolve();
  assert.equal(r.check(proof), true); assert.equal(r.status().openFiles, 0);
  assert.throws(() => r.check(JSON.parse(JSON.stringify(proof))), /proof_invalid/);
  assert.throws(() => other.check(proof), /proof_invalid/);
});
test('owned non-asar layout requires both JS-relative and external engine contracts', t => {
  const l = ownedLayout(t); assert.equal(l.resolver.check(l.resolver.resolve()), true);
  fs.unlinkSync(l.appContract); assert.throws(() => l.resolver.resolve(), /ENOENT/); assert.equal(l.resolver.status().openFiles, 0);
});
for (const mode of ['missing', 'oversize', 'changed', 'contract', 'asar', 'redirect', 'replacement', 'deployment']) {
  test('fixed resource admission / identity rejects ' + mode + ' without fallback', t => {
    const l = ownedLayout(t), proof = l.resolver.resolve();
    if (mode === 'missing') fs.unlinkSync(l.fixture);
    if (mode === 'oversize') fs.writeFileSync(l.fixture, Buffer.alloc(8193));
    if (mode === 'changed') fs.appendFileSync(l.fixture, ' ');
    if (mode === 'contract') fs.writeFileSync(l.resourceContract, '{}');
    if (mode === 'asar') l.deployment.appPath = path.join(l.root, 'app.asar');
    if (mode === 'redirect') {
      const old = path.dirname(l.fixture), moved = path.join(l.root, 'moved'); fs.renameSync(old, moved);
      fs.symlinkSync(moved, old, 'junction');
    }
    if (mode === 'replacement') { const bytes = fs.readFileSync(l.fixture); fs.renameSync(l.fixture, l.fixture + '.old'); fs.writeFileSync(l.fixture, bytes); }
    if (mode === 'deployment') l.deployment.resourcesPath = l.appPath;
    assert.throws(() => l.resolver.check(proof)); assert.equal(l.resolver.status().openFiles, 0);
  });
}
test('explicit enablement with absent assets remains disabled and never confirms', t => {
  const l = ownedLayout(t), h = harness(); fs.unlinkSync(l.fixture);
  h.host.getDeployment = () => l.deployment;
  const c = createLocalAgentCandidate({ enabled: true, host: h.host });
  assert.equal(c.enabled, false); assert.equal(c.code, 'resources_unavailable'); assert.equal(h.counters.confirmations, 0);
});
test('source-root override / unimplemented asar identity cannot be admitted', () => {
  for (const appPath of [path.dirname(ROOT), path.join(ROOT, 'app.asar')]) {
    assert.throws(() => createResourceResolver(() => ({ packaged: false, appPath, resourcesPath: ROOT })).resolve(), /invalid|unverified/);
  }
});
test('candidate advertises no tools and private owner cannot be cloned / transferred', async () => {
  const a = harness(), b = harness(), owner = await authorized(a); await authorized(b);
  assert.deepEqual(a.candidate.capabilities, []); assert.equal(Object.keys(owner).length, 0);
  assert.equal(a.parents.consumeStep({}).code, 'owner_invalid');
  assert.equal(a.parents.consumeStep(JSON.parse(JSON.stringify(owner))).code, 'owner_invalid');
  assert.equal(b.parents.consumeStep(owner).code, 'owner_invalid');
  assert.equal(a.parents.consumeStep(owner).code, 'step_consumed'); a.parents.close(); b.parents.close();
});
for (const extra of [{ approved: true }, { parent: {} }, { path: 'C:/Users' }, { remainingSteps: 999 }, { model: 'other' }, { lifetimeMs: 999999 }]) {
  test('caller intent cannot inject host authority: ' + Object.keys(extra)[0], async () => {
    const h = harness(), result = await h.parents.begin({ ...REQUEST, ...extra });
    assert.equal(result.code, 'intent_invalid'); assert.equal(h.counters.confirmations, 0); assert.equal(h.counters.contextReads, 0);
  });
}
test('decline disposes timer and listener with zero counter use', async () => {
  const h = harness({ decline: true }); assert.equal((await h.parents.begin(REQUEST)).code, 'declined');
  assert.deepEqual({ ...h.parents.status() }, { phase: 'closed', code: 'declined', stepsUsed: 0, modelSlotsUsed: 0, pendingWork: 0,
    confirmationPending: false, timerPending: false, listenerPending: false, cleanupFailed: false });
  assert.equal(h.timers.size, 0); assert.equal(h.counters.unsubscribed, 1);
});
test('cancel returns promptly but ignored native confirmation stays busy until actual settlement', async () => {
  const h = harness({ pendingConfirmation: true }), beginning = h.parents.begin(REQUEST);
  assert.equal(h.parents.cancel().code, 'cancelled'); assert.equal((await beginning).code, 'cancelled');
  assert.equal(h.parents.status().phase, 'cleanup_pending'); assert.equal((await h.parents.begin(REQUEST)).code, 'parent_busy');
  h.confirmation.resolve({ response: 0 }); await flush();
  assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.parents.status().code, 'cancelled'); assert.equal(h.counters.confirmations, 1);
});

test('backend proof rejects copies, foreign backend and unbranded promises', async () => {
  const h = harness(), owner = await authorized(h), actual = deferred();
  const proof = issueBackendOwnerProof(owner, h.state.backend, actual.promise);
  for (const fake of [{ ...proof }, JSON.parse(JSON.stringify(proof)), actual.promise,
    issueBackendOwnerProof({}, h.state.backend, actual.promise), issueBackendOwnerProof(owner, {}, actual.promise)]) {
    assert.equal(h.parents.retainBackendOwner(owner, fake).code, 'backend_owner_denied');
  }
  assert.equal(h.parents.retainBackendOwner(owner, proof).code, 'backend_owner_tracked');
  assert.equal(h.parents.retainBackendOwner(owner, proof).code, 'backend_owner_denied');
  const before = h.parents.authority(owner); h.advance(5000);
  assert.equal(h.parents.authority(owner).remainingMs, before.remainingMs - 5000);
  assert.equal(h.parents.status().modelSlotsUsed, 0); assert.equal(h.parents.status().stepsUsed, 0);
  h.parents.cancel(owner); assert.equal(h.parents.status().phase, 'cleanup_pending');
  assert.equal((await h.parents.begin(REQUEST)).code, 'parent_busy');
  actual.resolve({ clean: true }); await flush(); assert.equal(h.parents.status().phase, 'closed');
});
test('backend unknown observation remains pending and actual abnormal close remains failed', async () => {
  for (const outcome of ['rejected', 'abnormal', 'unexpected_clean']) {
    const h = harness(), owner = await authorized(h), actual = deferred();
    h.parents.retainBackendOwner(owner, issueBackendOwnerProof(owner, h.state.backend, actual.promise));
    if (outcome === 'rejected') actual.reject(Error('owned observation failure'));
    else actual.resolve({ clean: outcome === 'unexpected_clean' });
    await flush();
    assert.equal(h.parents.status().code, 'owner_exited_unknown');
    assert.equal(h.parents.status().phase, outcome === 'rejected' ? 'cleanup_pending' : outcome === 'abnormal' ? 'cleanup_failed' : 'closed');
    assert.equal(h.parents.status().backendOwnerPending, outcome === 'rejected');
    assert.equal(h.parents.consumeModelSlot(owner).ok, false); h.parents.close();
  }
});
test('expected backend close waits for original model work and actual audit close', async () => {
  const h = harness(), owner = await authorized(h), backend = deferred(), audit = deferred(), model = deferred();
  h.parents.retainBackendOwner(owner, issueBackendOwnerProof(owner, h.state.backend, backend.promise));
  h.parents.retainAuditOwner(owner, issueAuditOwnerProof(owner, audit.promise));
  assert.equal(h.parents.expectBackendOwnerClose(owner).ok, false);
  h.parents.consumeStep(owner); h.parents.consumeModelSlot(owner); h.parents.consumeModelSlot(owner);
  h.parents.retain(owner, 'model', model.promise);
  assert.equal(h.parents.expectBackendOwnerClose(owner).ok, false);
  model.resolve(); await flush();
  assert.equal(h.parents.expectBackendOwnerClose(owner).ok, false);
  assert.equal(h.parents.expectAuditOwnerClose(owner).ok, true);
  assert.equal(h.parents.expectBackendOwnerClose(owner).ok, false);
  audit.resolve({ clean: true }); await flush();
  assert.equal(h.parents.expectBackendOwnerClose(owner).ok, true);
  assert.equal(h.parents.expectBackendOwnerClose(owner).ok, false);
  backend.resolve({ clean: true }); await flush();
  assert.equal(h.parents.status().phase, 'active');
  h.parents.finish(owner); assert.equal(h.parents.status().code, 'closed');
});
test('late backend proof retains cleanup without restoring cancelled authority', async () => {
  const h = harness(), owner = await authorized(h), actual = deferred();
  h.parents.cancel(owner);
  assert.equal(h.parents.retainBackendOwner(owner, issueBackendOwnerProof(owner, h.state.backend, actual.promise)).ok, true);
  assert.equal(h.parents.status().phase, 'cleanup_pending');
  assert.equal(h.parents.authority(owner).ok, false);
  actual.resolve({ clean: true }); await flush(); assert.equal(h.parents.status().code, 'cancelled');
});
test('owned audit lifetime holds cleanup without consuming or extending the original model/step budget', async () => {
  const h = harness(), owner = await authorized(h), actual = deferred();
  const before = h.parents.authority(owner), proof = issueAuditOwnerProof(owner, actual.promise);
  assert.equal(h.parents.retainAuditOwner(owner, proof).code, 'audit_owner_tracked');
  h.advance(5000);
  assert.equal(h.parents.authority(owner).remainingMs, before.remainingMs - 5000);
  assert.equal(h.parents.status().stepsUsed, 0); assert.equal(h.parents.status().modelSlotsUsed, 0);
  assert.equal(h.parents.consumeModelSlot(owner).code, 'model_slot_consumed');
  assert.equal(h.parents.retainAuditOwner(owner, proof).code, 'audit_owner_denied');
  h.parents.finish(owner);
  assert.equal(h.parents.status().phase, 'cleanup_pending'); assert.equal(h.parents.status().auditOwnerPending, true);
  assert.equal((await h.parents.begin(REQUEST)).code, 'parent_busy');
  actual.resolve({ clean: true }); await flush();
  assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.parents.status().modelSlotsUsed, 1);
  assert.equal(h.parents.consumeModelSlot(owner).ok, false);
});

test('audit owner proof rejects copies, JSON, another owner and a bare resolved promise', async () => {
  const h = harness(), owner = await authorized(h), actual = deferred(), proof = issueAuditOwnerProof(owner, actual.promise);
  for (const fake of [{ ...proof }, JSON.parse(JSON.stringify(proof)), Promise.resolve({ clean: true }), issueAuditOwnerProof({}, actual.promise)]) {
    assert.equal(h.parents.retainAuditOwner(owner, fake).code, 'audit_owner_invalid');
  }
  assert.equal(h.parents.status().modelSlotsUsed, 0);
  h.parents.close(); actual.resolve({ clean: true });
});

test('unexpected audit owner exit revokes remaining work and rejection cannot fabricate close', async () => {
  for (const rejected of [false, true]) {
    const h = harness(), owner = await authorized(h), actual = deferred();
    h.parents.retainAuditOwner(owner, issueAuditOwnerProof(owner, actual.promise));
    if (rejected) actual.reject(Error('synthetic owner observation failure')); else actual.resolve({ clean: true });
    await flush();
    assert.equal(h.parents.status().code, 'owner_exited_unknown');
    assert.equal(h.parents.status().phase, rejected ? 'cleanup_pending' : 'closed');
    assert.equal(h.parents.status().auditOwnerPending, rejected);
    assert.equal(h.parents.consumeStep(owner).ok, false);
    h.parents.close();
  }
});

test('late attachment of already-owned audit IO only holds cleanup and never restores cancelled authority', async () => {
  const h = harness(), owner = await authorized(h), actual = deferred();
  h.parents.cancel(owner);
  assert.equal(h.parents.retainAuditOwner(owner, issueAuditOwnerProof(owner, actual.promise)).code, 'audit_owner_tracked');
  assert.equal(h.parents.status().phase, 'cleanup_pending');
  assert.equal(h.parents.consumeModelSlot(owner).code, 'cancelled');
  assert.equal(h.parents.status().modelSlotsUsed, 0);
  actual.resolve({ clean: true }); await flush();
  assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.parents.status().code, 'cancelled');
});

test('controlled audit close requires the completed fixed counters and never finishes other parent cleanup', async () => {
  const h = harness(), owner = await authorized(h), actual = deferred(), model = deferred();
  h.parents.retainAuditOwner(owner, issueAuditOwnerProof(owner, actual.promise));
  assert.equal(h.parents.expectAuditOwnerClose(owner).code, 'audit_close_denied');
  h.parents.consumeStep(owner); h.parents.consumeModelSlot(owner);
  assert.equal(h.parents.expectAuditOwnerClose(owner).code, 'audit_close_denied');
  h.parents.consumeModelSlot(owner); h.parents.retain(owner, 'model', model.promise);
  assert.equal(h.parents.expectAuditOwnerClose(owner).code, 'audit_close_denied');
  model.resolve(); await flush();
  assert.equal(h.parents.expectAuditOwnerClose(owner).code, 'audit_close_expected');
  assert.equal(h.parents.expectAuditOwnerClose(owner).code, 'audit_close_denied');
  actual.resolve({ clean: true }); await flush();
  assert.equal(h.parents.status().phase, 'active');
  assert.equal(h.parents.status().auditOwnerPending, false);
  assert.equal(h.parents.consumeModelSlot(owner).code, 'model_slots_exhausted');
  h.parents.close();
});
test('expiry during native confirmation does not allow late consent or extend original deadline', async () => {
  const h = harness({ pendingConfirmation: true }), beginning = h.parents.begin(REQUEST); h.advance(30000, true);
  assert.equal((await beginning).code, 'expired'); assert.equal(h.parents.status().phase, 'cleanup_pending');
  h.confirmation.resolve({ response: 0 }); await flush(); assert.equal(h.parents.status().code, 'expired'); assert.equal(h.parents.status().stepsUsed, 0);
});
test('synchronous safety event during subscription removes returned listener and does not open dialog', async () => {
  const h = harness(); let detached = 0;
  h.host.subscribeSafety = callback => { callback('locked'); return () => { detached++; }; };
  assert.equal((await h.parents.begin(REQUEST)).code, 'locked'); assert.equal(h.counters.confirmations, 0);
  assert.equal(detached, 1); assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.timers.size, 0);
});
for (const mode of ['subscribe_throw', 'subscribe_invalid', 'timer_throw', 'timer_invalid']) {
  test('partial lifecycle registration stays cleanup_failed: ' + mode, async () => {
    const h = harness();
    if (mode === 'subscribe_throw') h.host.subscribeSafety = () => { throw new Error('partially registered'); };
    if (mode === 'subscribe_invalid') h.host.subscribeSafety = () => undefined;
    if (mode === 'timer_throw') h.host.clock.set = () => { throw new Error('partially registered'); };
    if (mode === 'timer_invalid') h.host.clock.set = () => undefined;
    assert.equal((await h.parents.begin(REQUEST)).code, 'lifecycle_unavailable');
    assert.equal(h.parents.status().phase, 'cleanup_failed'); assert.equal((await h.parents.begin(REQUEST)).code, 'parent_busy');
    assert.equal(h.counters.confirmations, 0);
  });
}
test('synchronous timer stop during registration cannot leak the returned timer', async () => {
  const h = harness(); let cleared = 0;
  h.host.clock.set = callback => { callback(); return 77; }; h.host.clock.clear = id => { assert.equal(id, 77); cleared++; };
  assert.equal((await h.parents.begin(REQUEST)).code, 'expired'); assert.equal(cleared, 1); assert.equal(h.counters.confirmations, 0);
});
test('registration time cannot renew the original lifetime', async () => {
  const h = harness({ pendingConfirmation: true }), subscribe = h.host.subscribeSafety;
  h.host.subscribeSafety = callback => { const detach = subscribe(callback); h.advance(9000); return detach; };
  const beginning = h.parents.begin(REQUEST); h.advance(21000, true);
  assert.equal((await beginning).code, 'expired'); h.confirmation.resolve({ response: 0 }); await flush();
  assert.equal(h.parents.status().code, 'expired'); assert.equal(h.parents.status().phase, 'closed');
});
for (const response of [{ response: 0, approved: true }, { approved: true }, { response: '0' }, { response: 2 }]) {
  test('native receipt must have exact finite schema: ' + JSON.stringify(response), async () => {
    const h = harness(); h.host.confirm = () => Promise.resolve(response);
    assert.equal((await h.parents.begin(REQUEST)).code, 'confirmation_failed'); assert.equal(h.parents.status().stepsUsed, 0);
  });
}
test('native dialog exception / promise rejection has explicit terminal reason', async () => {
  for (const throws of [true, false]) {
    const h = harness(); h.host.confirm = () => { if (throws) throw Error('native failure'); return Promise.reject(Error('native failure')); };
    assert.equal((await h.parents.begin(REQUEST)).code, 'confirmation_failed'); assert.equal(h.parents.status().phase, 'closed');
  }
});
test('backend exit during pending confirmation returns before late native rejection', async () => {
  const h = harness({ pendingConfirmation: true }), beginning = h.parents.begin(REQUEST); h.emit('backend_exited');
  assert.equal((await beginning).code, 'backend_exited'); assert.equal(h.parents.status().phase, 'cleanup_pending');
  h.confirmation.reject(Error('native late result')); await flush(); assert.equal(h.parents.status().phase, 'closed');
  assert.equal(h.parents.status().code, 'backend_exited');
});
for (const [field, value, code] of [['locked', true, 'locked'], ['visible', false, 'hidden'], ['backendReady', false, 'backend_exited'],
  ['busy', true, 'host_busy'], ['quitting', true, 'quitting'], ['migrating', true, 'migrating'], ['frame', {}, 'frame_changed'],
  ['backend', { pid: 123 }, 'backend_changed'], ['policyRevision', 'policy2', 'policy_changed'], ['networkRevision', 'net2', 'network_changed']]) {
  test('live host identity / lifecycle change latches: ' + code, async () => {
    const h = harness(), owner = await authorized(h), old = h.state[field]; h.state[field] = value; h.emit();
    assert.equal(h.parents.consumeStep(owner).code, code); h.state[field] = old;
    assert.equal(h.parents.status().code, code); assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.timers.size, 0);
  });
}
test('recipient revision / config epoch change is sticky even restored', async () => {
  const h = harness(), owner = await authorized(h); h.state.recipient.revision = 'b'.repeat(64); h.emit();
  h.state.recipient.revision = 'a'.repeat(64); assert.equal(h.parents.consumeModelSlot(owner).code, 'recipient_changed');
});
for (const reason of ['locked', 'frame_changed', 'backend_exited', 'recipient_changed', 'network_changed', 'quitting']) {
  test('authoritative event survives context returning to old identity: ' + reason, async () => {
    const h = harness(), owner = await authorized(h); h.emit(reason); assert.equal(h.parents.consumeStep(owner).code, reason);
  });
}
test('unknown lifecycle event fails closed and context exceptions are sanitized', async () => {
  const a = harness(), b = harness(); const owner = await authorized(a); await authorized(b);
  a.emit('new-unhandled-event'); b.failContext();
  assert.equal(a.parents.consumeStep(owner).code, 'lifecycle_invalid'); assert.equal(b.parents.status().code, 'context_unavailable');
});
for (const mode of ['mono_back', 'wall_back', 'nan', 'wall_expired', 'mono_expired']) {
  test('dual original clocks reject ' + mode, async () => {
    const h = harness(), owner = await authorized(h);
    if (mode === 'mono_back') h.badMono(99);
    if (mode === 'wall_back') h.badWall(99999);
    if (mode === 'nan') h.badMono(NaN);
    if (mode === 'wall_expired') h.badWall(130000);
    if (mode === 'mono_expired') h.badMono(30100);
    assert.equal(h.parents.consumeStep(owner).code, mode.endsWith('expired') ? 'expired' : 'clock_invalid');
  });
}
test('one step / two model authorization slots are consumed once, never refunded', async () => {
  const h = harness(), owner = await authorized(h);
  assert.equal(h.parents.consumeModelSlot(owner).ok, true); assert.equal(h.parents.consumeStep(owner).ok, true);
  const read = deferred(); assert.equal(h.parents.retain(owner, 'read', read.promise).ok, true);
  assert.equal(h.parents.consumeModelSlot(owner).code, 'work_pending'); read.resolve(); await flush();
  assert.equal(h.parents.retain(owner, 'read', Promise.resolve()).code, 'reservation_required');
  assert.equal(h.parents.consumeModelSlot(owner).ok, true); assert.equal(h.parents.consumeModelSlot(owner).code, 'model_slots_exhausted');
  assert.equal(h.parents.status().stepsUsed, 1); assert.equal(h.parents.status().modelSlotsUsed, 2);
});
test('step exhaustion terminates instead of resetting the owner', async () => {
  const h = harness(), owner = await authorized(h); h.parents.consumeStep(owner);
  assert.equal(h.parents.consumeStep(owner).code, 'step_exhausted'); assert.equal(h.parents.consumeStep(owner).code, 'step_exhausted');
});
test('work needs a consumed reservation, cannot parallelize or fabricate its settlement', async () => {
  const h = harness(), owner = await authorized(h), work = deferred();
  assert.equal(h.parents.retain(owner, 'model', work.promise).code, 'reservation_required');
  assert.equal(h.parents.retain(owner, 'read', {}).code, 'work_invalid');
  h.parents.consumeModelSlot(owner); assert.equal(h.parents.retain(owner, 'model', work.promise).ok, true);
  assert.equal(h.parents.retain(owner, 'model', work.promise).code, 'work_pending'); h.parents.cancel(owner);
  assert.equal(h.parents.status().phase, 'cleanup_pending'); assert.equal((await h.parents.begin(REQUEST)).code, 'parent_busy');
  work.resolve(); await flush(); assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.parents.status().modelSlotsUsed, 1);
});
test('late work rejection is handled and does not erase prior stop reason', async () => {
  const h = harness(), owner = await authorized(h), work = deferred(); h.parents.consumeStep(owner); h.parents.retain(owner, 'read', work.promise);
  h.emit('locked'); work.reject(new Error('private error')); await flush();
  assert.equal(h.parents.status().code, 'locked'); assert.equal(h.parents.status().pendingWork, 0);
});
test('work failure without a prior stop is explicit; a fresh owner invalidates old owner', async () => {
  const h = harness(), owner = await authorized(h), work = deferred(); h.parents.consumeStep(owner); h.parents.retain(owner, 'read', work.promise);
  work.reject(new Error('failed')); await flush(); assert.equal(h.parents.status().code, 'work_failed');
  const next = await authorized(h); assert.notEqual(next, owner); assert.equal(h.parents.consumeStep(owner).code, 'owner_invalid');
  h.parents.finish(next); assert.equal(h.parents.status().code, 'closed');
});
test('factory shutdown revokes active authority but keeps actual pending work visible', async () => {
  const h = harness(), owner = await authorized(h), work = deferred(); h.parents.consumeModelSlot(owner); h.parents.retain(owner, 'model', work.promise);
  assert.equal(h.parents.close().phase, 'cleanup_pending'); assert.equal((await h.parents.begin(REQUEST)).code, 'factory_closed');
  work.resolve(); await flush(); assert.equal(h.parents.status().phase, 'closed'); assert.equal(h.parents.status().code, 'factory_closed');
});
for (const failure of ['failUnsubscribe', 'failClear']) {
  test('cleanup failure stays visible / prevents fresh authority: ' + failure, async () => {
    const h = harness(), owner = await authorized(h); h[failure](); h.parents.cancel(owner);
    assert.equal(h.parents.status().phase, 'cleanup_failed'); assert.equal((await h.parents.begin(REQUEST)).code, 'parent_busy');
  });
}
test('active owner loses authority when fixed resources change', async t => {
  const h = harness(), l = ownedLayout(t); h.host.getDeployment = () => l.deployment;
  const c = createLocalAgentCandidate({ enabled: true, host: h.host }); const owner = (await c.parents.begin(REQUEST)).owner;
  fs.appendFileSync(l.fixture, ' '); assert.equal(c.parents.consumeStep(owner).code, 'resources_changed'); assert.equal(c.resources().openFiles, 0);
});
test('runtime import closure is exact and cannot reach scripts / ForTest / network / actual app', () => {
  const graph = {
    'desktop/local-agent-candidate.js': ['./local-agent-runtime/index'],
    'desktop/local-agent-runtime/index.js': ['./policy.contract', './resources.contract', './parent.contract', './text-session.contract', './budget-executor.contract'],
    'desktop/local-agent-runtime/policy.contract.js': [],
    'desktop/local-agent-runtime/resources.contract.js': ['node:fs', 'node:path', 'node:crypto', './policy.contract'],
    'desktop/local-agent-runtime/parent.contract.js': ['node:perf_hooks', './policy.contract', './audit-owner.contract', './backend-owner.contract', './session-owner.contract'],
    'desktop/local-agent-runtime/audit-owner.contract.js': [],
    'desktop/local-agent-runtime/backend-owner.contract.js': [],
    'desktop/local-agent-runtime/session-owner.contract.js': [],
    'desktop/local-agent-runtime/messages.contract.js': ['node:crypto', './policy.contract'],
    'desktop/local-agent-runtime/text-session.contract.js': ['./policy.contract', './messages.contract', './budget-executor.contract'],
    'desktop/local-agent-runtime/budget-executor.contract.js': ['node:crypto', 'node:perf_hooks', './policy.contract', './messages.contract']
  };
  assert.deepEqual(fs.readdirSync(path.join(__dirname, 'local-agent-runtime')).sort(), ['audit-owner.contract.js', 'backend-owner.contract.js', 'budget-executor.contract.js', 'index.js', 'messages.contract.js', 'parent.contract.js', 'policy.contract.js', 'resources.contract.js', 'session-owner.contract.js', 'text-session.contract.js']);
  for (const [file, edges] of Object.entries(graph)) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8'), scan = scanImports(text);
    assert.deepEqual(scan.violations, []); assert.deepEqual(scan.imports.map(x => x.specifier).sort(), edges.slice().sort(), file);
    assert(!text.includes('process.env')); assert(!text.includes('require(\'electron\')'));
  }
  for (const file of ['desktop/main.js', 'desktop/preload.js', 'desktop/source-launch.js', 'engine/core/desktop_tool_broker.py', 'engine/plugins/desktop_app.py']) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert(!text.includes('local-agent-candidate')); assert(!text.includes('local-agent-runtime'));
  }
});

test('resident session proof is distinct from process exit, copied proofs and backend impostors', async () => {
  const h = harness(), owner = (await h.parents.begin(REQUEST)).owner, actual = deferred();
  try {
    const proof = issueSessionOwnerProof(owner, h.state.backend, actual.promise);
    assert.equal(h.parents.retainBackendOwner(owner, proof).ok, false);
    assert.equal(h.parents.retainSessionOwner(owner, { ...proof }).ok, false);
    assert.equal(h.parents.retainSessionOwner(owner, issueSessionOwnerProof(owner, {}, actual.promise)).ok, false);
    assert.equal(h.parents.retainSessionOwner(owner, proof).ok, true);
    assert.equal(h.parents.retainBackendOwner(owner, issueBackendOwnerProof(owner, h.state.backend, actual.promise)).ok, false);
    h.parents.finish(owner);
    assert.equal(h.parents.status().sessionOwnerPending, true);
    assert.equal((await h.parents.begin(REQUEST)).code, 'parent_busy');
    actual.resolve({ clean: true }); await flush();
    assert.equal(h.parents.status().sessionOwnerPending, false);
    assert.equal((await h.parents.begin(REQUEST)).ok, true);
  } finally { h.parents.close(); }
});

test('resident session normal close needs original counters and actual scoped settlement', async () => {
  const h = harness(), owner = (await h.parents.begin(REQUEST)).owner, actual = deferred();
  try {
    h.parents.retainSessionOwner(owner, issueSessionOwnerProof(owner, h.state.backend, actual.promise));
    assert.equal(h.parents.expectSessionOwnerClose(owner).ok, false);
    h.parents.consumeStep(owner); h.parents.consumeModelSlot(owner); h.parents.consumeModelSlot(owner);
    assert.equal(h.parents.expectSessionOwnerClose(owner).ok, true);
    assert.equal(h.parents.expectSessionOwnerClose(owner).ok, false);
    assert.equal(h.parents.status().sessionOwnerPending, true);
    actual.resolve({ clean: true }); await flush();
    assert.equal(h.parents.authority(owner).ok, true);
    h.parents.finish(owner); assert.equal(h.parents.status().phase, 'closed');
  } finally { h.parents.close(); }
});

for (const mode of ['rejected', 'unclean', 'unexpected']) test('resident session keeps uncertainty explicit: ' + mode, async () => {
  const h = harness(), owner = (await h.parents.begin(REQUEST)).owner, actual = deferred();
  try {
    h.parents.retainSessionOwner(owner, issueSessionOwnerProof(owner, h.state.backend, actual.promise));
    if (mode === 'rejected') actual.reject(Error('owned observation failure'));
    else actual.resolve({ clean: mode === 'unexpected' });
    await flush();
    assert.equal(h.parents.status().code, 'owner_exited_unknown');
    if (mode !== 'unexpected') {
      assert.equal(h.parents.status().cleanupFailed, true);
      assert.equal((await h.parents.begin(REQUEST)).code, 'parent_busy');
    }
    if (mode === 'rejected') assert.equal(h.parents.status().sessionOwnerPending, true);
  } finally { h.parents.close(); }
});

test('resident window restriction only shortens original timers and cannot refill counters', async () => {
  const h = harness(), owner = (await h.parents.begin(REQUEST)).owner;
  try {
    const before = h.parents.authority(owner);
    assert.equal(h.parents.shortenWindow({}, before.expiresAtMs, 1000).ok, false);
    assert.equal(h.parents.shortenWindow(owner, before.expiresAtMs, true).ok, false);
    assert.equal(h.parents.shortenWindow(owner, before.expiresAtMs+10000, 30000).ok, true);
    assert.equal(h.parents.authority(owner).expiresAtMs, before.expiresAtMs);
    assert.equal(h.parents.shortenWindow(owner, before.expiresAtMs-29000, 1000).ok, true);
    assert.equal(h.parents.authority(owner).remainingMs, 1000);
    assert.equal(h.timers.size, 1);
    h.parents.consumeStep(owner);
    assert.equal(h.parents.shortenWindow(owner, before.expiresAtMs, 30000).ok, false);
    h.advance(1001, true);
    assert.equal(h.parents.status().code, 'expired');
    assert.equal(h.parents.status().stepsUsed, 1);
  } finally { h.parents.close(); }
});
