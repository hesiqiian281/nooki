'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { VERSION, LIMITS, selectedRootSyntax, createProjectReadAuthorityForTest } = require('./project-read-authority');

function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const turn = () => new Promise(resolve => setImmediate(resolve));
function harness(change = () => {}) {
  let time = 1000, remaining = 20;
  const controller = new AbortController(), task = {}, budget = {}, recipient = {}, document = {};
  const frame = { parent: null, detached: false, processId: 1, routingId: 2 };
  const contents = { mainFrame: frame }, window = { webContents: contents };
  const binding = { window, contents, frame, document, generation: 1, processId: 1, routingId: 2, recipientRevision: 'local-v1' };
  const context = { task, budget, recipient, ...binding, policyRevision: 'policy-v1', expiresAtMs: 9000,
    active: true, locked: false, metadataOnlyAllowed: true };
  const calls = [], resource = {}, nativeIdentity = { volumeId: 'ntfs-fixture', fileId: 'id-1', generation: 'version-1' };
  const ports = {
    pick: async req => { calls.push(['pick', req]); return { cancelled: false, path: 'D:\\fixture\\project' }; },
    inspectRoot: async req => { calls.push(['inspect', req]); return { resource, identity: nativeIdentity }; },
    verifyRoot: async req => { calls.push(['verify', req]); return Object.keys(nativeIdentity).every(k => nativeIdentity[k] === req.identity[k]); },
    confirmLocalRead: async req => { calls.push(['confirm', req]); return true; },
    closeRoot: async held => { calls.push(['close', held]); return { closed: true }; },
  };
  const options = { enabled: true, task, budget, recipient, binding, policy: { revision: 'policy-v1', deniedRoots: ['C:\\Users\\fixture'] },
    current: () => context, reserveAction: req => { calls.push(['reserve', req]); return remaining-- > 0; }, ports,
    signal: controller.signal, expiresAtMs: 9000, now: () => time };
  change({ options, context, calls, resource, nativeIdentity, ports, controller,
    tick: n => { time = n; }, remaining: n => { remaining = n; } });
  const auth = createProjectReadAuthorityForTest(options), event = { sender: contents, senderFrame: frame };
  const choose = () => auth.select(event, { documentRef: auth.state().documentRef, intentId: 'a'.repeat(48) });
  const fields = () => ({ documentRef: auth.state().documentRef, selectionRef: auth.state().selectionRef });
  const confirm = () => auth.confirm(event, fields());
  const target = () => ({ task, budget, recipient, rootRef: auth.state().rootRef });
  return { auth, options, event, context, calls, ports, resource, nativeIdentity, controller, choose, fields, confirm, target,
    tick: n => { time = n; }, remaining: n => { remaining = n; } };
}
async function authorized(h) {
  await h.choose();
  const lease = await h.confirm();
  assert.ok(lease);
  assert.equal(h.auth.state().phase, 'authorized_local_read');
  return lease;
}
async function closed(h, reason) {
  const state = await h.auth.settled();
  assert.equal(state.reason, reason);
  assert.equal(state.cleanup, 'complete');
  assert.equal(state.phase, 'closed');
  return state;
}
const count = (h, name) => h.calls.filter(c => c[0] === name).length;

test('PR1 default off does not touch clock/context/ports and rejects nonboolean enablement', () => {
  let invoked = 0;
  assert.equal(createProjectReadAuthorityForTest({ now: () => { invoked++; throw Error(); }, current: () => { invoked++; } }), null);
  assert.equal(invoked, 0);
  assert.throws(() => createProjectReadAuthorityForTest({ enabled: 1 }), /enablement_invalid/);
  assert.throws(() => createProjectReadAuthorityForTest({ enabled: true }), /configuration_invalid/);
});

test('PR1 successful contract selection is metadata-only until private native confirmation', async () => {
  const h = harness();
  try {
    const selected = await h.choose();
    assert.equal(selected.phase, 'awaiting_local_approval');
    assert.equal(selected.cleanup, 'held');
    assert.equal(h.auth.state().cleanup, 'held');
    assert.equal(count(h, 'confirm'), 0);
    assert.equal(count(h, 'inspect'), 1);
    assert.equal(selected.bodyRead, false);
    const lease = await h.confirm();
    const receipt = await h.auth.takeLocalLeaseForTest(lease, h.target());
    assert.equal(receipt.scope, 'bounded-local-read-only');
    assert.equal(receipt.contractOnly, true);
    assert.equal(receipt.expiresAtMs, 9000);
    assert.deepEqual(receipt.identity, h.nativeIdentity);
    assert.equal(h.auth.state().phase, 'lease_consumed');
    assert.equal(count(h, 'verify'), 3);
    assert.equal(count(h, 'confirm'), 1);
    const projection = JSON.stringify(h.auth.state());
    for (const denied of ['D:', 'ntfs-fixture', 'id-1', 'approved', 'PRIVATE']) assert.equal(projection.includes(denied), false);
    assert.equal(h.auth.state().productionReady, false);
    h.auth.revoke('released');
    await closed(h, 'released');
    assert.equal(count(h, 'close'), 1);
    assert.equal(h.calls.find(c => c[0] === 'close')[1], h.resource);
  } finally { h.auth.revoke(); await h.auth.settled(); }
});

test('PR1 original task/budget/recipient, expiry and frozen limits reach every port without a new ledger', async () => {
  const h = harness();
  try {
    const lease = await authorized(h);
    await h.auth.takeLocalLeaseForTest(lease, h.target());
    for (const [name, req] of h.calls) {
      if (name === 'close') continue;
      assert.equal(req.task, h.options.task); assert.equal(req.budget, h.options.budget); assert.equal(req.expiresAtMs, 9000);
      if (name !== 'reserve') { assert.equal(req.recipient, h.options.recipient); assert.equal(req.limits, LIMITS); }
      assert.ok(Object.isFrozen(req));
    }
    assert.throws(() => { LIMITS.physicalBytes++; }, TypeError);
    assert.throws(() => { lease.kind = 'production-approved'; }, TypeError);
    assert.equal(Object.isFrozen(h.auth), true);
  } finally { h.auth.revoke(); await h.auth.settled(); }
});

test('PR1 same task or budget cannot be rebound by reconstructing or closing the authority', async () => {
  const h = harness();
  assert.throws(() => createProjectReadAuthorityForTest(h.options), /parent_already_bound/);
  h.auth.revoke(); await h.auth.settled();
  assert.throws(() => createProjectReadAuthorityForTest({ ...h.options, task: {} }), /parent_already_bound/);
  assert.throws(() => createProjectReadAuthorityForTest({ ...h.options, budget: {} }), /parent_already_bound/);
});

for (const field of ['task', 'budget', 'recipient', 'document', 'frame', 'contents', 'window', 'generation', 'processId',
  'routingId', 'policyRevision', 'recipientRevision', 'expiresAtMs', 'active', 'locked', 'metadataOnlyAllowed']) {
  test(`PR1 current binding ${field} change retires the authority before another native action`, async () => {
    const h = harness();
    await h.choose();
    h.context[field] = typeof h.context[field] === 'object' ? {} : typeof h.context[field] === 'number' ? h.context[field] + 1
      : typeof h.context[field] === 'boolean' ? !h.context[field] : 'changed';
    assert.equal(await h.confirm(), null);
    const state = await h.auth.settled();
    assert.notEqual(state.reason, 'none'); assert.equal(state.cleanup, 'complete');
    assert.equal(count(h, 'confirm'), 0); assert.equal(count(h, 'close'), 1);
  });
}

for (const mode of ['iframe', 'detached', 'same-url-new-frame']) {
  test(`PR1 ${mode} cannot inherit a selected root`, async () => {
    const h = harness(); await h.choose();
    if (mode === 'iframe') h.context.frame.parent = {};
    if (mode === 'detached') h.context.frame.detached = true;
    if (mode === 'same-url-new-frame') h.context.contents.mainFrame = { ...h.context.frame, url: 'same-url' };
    assert.equal(await h.confirm(), null);
    await closed(h, 'document_changed'); assert.equal(count(h, 'confirm'), 0);
  });
}

test('PR1 wrong sender/frame, stale document, and renderer-supplied path/approved never call the picker', async () => {
  const h = harness(), doc = h.auth.state().documentRef;
  for (const [event, raw] of [
    [{ sender: {}, senderFrame: h.event.senderFrame }, { documentRef: doc, intentId: 'a'.repeat(48) }],
    [{ sender: h.event.sender, senderFrame: {} }, { documentRef: doc, intentId: 'a'.repeat(48) }],
    [h.event, { documentRef: 'b'.repeat(48), intentId: 'a'.repeat(48) }],
    [h.event, { documentRef: doc, intentId: 'a'.repeat(48), path: 'D:\\other' }],
    [h.event, { documentRef: doc, intentId: 'a'.repeat(48), approved: true }],
  ]) assert.equal((await h.auth.select(event, raw)).reason, 'request_invalid');
  assert.equal(count(h, 'pick'), 0);
  await h.choose(); assert.equal(count(h, 'pick'), 1);
  h.auth.revoke(); await h.auth.settled();
});

test('PR1 request data descriptors do not execute getters; symbol/hidden fields cannot smuggle an approval', async () => {
  const h = harness(); let gets = 0;
  const raw = { documentRef: h.auth.state().documentRef, get intentId() { gets++; return 'a'.repeat(48); } };
  await h.auth.select(h.event, raw);
  for (const key of [Symbol('path'), 'hidden']) {
    const fields = { documentRef: h.auth.state().documentRef, intentId: 'a'.repeat(48) };
    Object.defineProperty(fields, key, { value: true }); await h.auth.select(h.event, fields);
  }
  assert.equal(gets, 0); assert.equal(count(h, 'pick'), 0);
  h.auth.revoke(); await h.auth.settled();
});

test('PR1 root path lexical rejection happens before metadata and is not claimed as native safety', async () => {
  const denied = ['D:\\', 'relative', 'D:folder', 'D:/x', '\\\\server\\share', '\\\\?\\D:\\x', 'D:\\x:stream',
    'D:\\x\\..\\y', 'D:\\x\\.\\y', 'D:\\x\\\\y', 'D:\\nul', 'D:\\con.txt', 'D:\\COM¹',
    'D:\\bad.\\x', 'D:\\bad \\x', 'D:\\a\nx', 'D:\\a*', 'D:\\x\\.git', 'D:\\x\\.env.local',
    'D:\\x\\.ssh', 'D:\\x\\.aws', 'D:\\x\\.codex', 'D:\\x\\secrets', 'C:\\Users\\fixture',
    'c:\\USERS\\fixture\\project', 'C:\\Users'];
  for (const picked of denied) {
    const h = harness(({ ports }) => { ports.pick = async () => ({ cancelled: false, path: picked }); });
    await h.choose(); await closed(h, 'root_denied'); assert.equal(count(h, 'inspect'), 0, picked);
  }
  assert.equal(selectedRootSyntax('D:\\项目\\源码'), 'D:\\项目\\源码');
  assert.equal(selectedRootSyntax('D:\\x\\\ud800'), null);
});

test('PR1 parent metadata permission denied never starts picker or metadata', async () => {
  const h = harness(({ context }) => { context.metadataOnlyAllowed = false; });
  await h.choose(); await closed(h, 'parent_denied'); assert.equal(h.calls.length, 0);
});

test('PR1 picker cancellation is final; selection replay never reopens it', async () => {
  const h = harness(({ ports, calls }) => { ports.pick = async () => { calls.push(['pick']); return { cancelled: true }; }; });
  await h.choose(); await closed(h, 'cancelled'); await h.choose();
  assert.equal(count(h, 'pick'), 1); assert.equal(count(h, 'inspect'), 0); assert.equal(await h.confirm(), null);
});

test('PR1 picker failure is sanitized, not exposed or retried', async () => {
  const h = harness(({ ports }) => { ports.pick = async () => { throw Error('D:\\PRIVATE\\secret'); }; });
  await h.choose(); const state = await closed(h, 'port_failed'); assert.equal(JSON.stringify(state).includes('PRIVATE'), false);
});

for (const where of ['picker', 'metadata', 'confirm']) {
  test(`PR1 expiry while awaiting ${where} withholds late data/approval under the original expiry`, async () => {
    const gate = deferred();
    const h = harness(({ ports }) => {
      if (where === 'picker') ports.pick = () => gate.promise;
      if (where === 'metadata') ports.inspectRoot = () => gate.promise;
      if (where === 'confirm') ports.confirmLocalRead = () => gate.promise;
    });
    const selection = h.choose();
    await turn();
    const work = where === 'confirm' ? h.confirm() : selection;
    await turn(); h.tick(9000);
    assert.equal(h.auth.state().reason, 'expired'); assert.equal(h.auth.state().cleanup, 'pending');
    gate.resolve(where === 'picker' ? { cancelled: false, path: 'D:\\fixture\\project' }
      : where === 'metadata' ? { resource: h.resource, identity: h.nativeIdentity } : true);
    const result = await work; await selection;
    if (where === 'confirm') assert.equal(result, null);
    await closed(h, 'expired'); assert.equal(count(h, 'close'), where === 'picker' ? 0 : 1);
    if (where !== 'confirm') assert.equal(count(h, 'confirm'), 0);
  });
}

test('PR1 cancel during metadata leaves cleanup pending until the late owned handle is actually closed', async () => {
  const gate = deferred(), close = deferred();
  const h = harness(({ ports, calls }) => { ports.inspectRoot = () => gate.promise;
    ports.closeRoot = held => { calls.push(['close', held]); return close.promise; }; });
  const selection = h.choose(); await turn();
  h.auth.cancel(h.event, h.fields()); assert.equal(h.auth.state().cleanup, 'pending');
  gate.resolve({ resource: h.resource, identity: h.nativeIdentity }); await selection; await turn();
  assert.equal(h.auth.state().reason, 'cancelled'); assert.equal(h.auth.state().cleanup, 'pending');
  assert.equal(count(h, 'confirm'), 0); assert.equal(count(h, 'close'), 1);
  close.resolve({ closed: true }); await closed(h, 'cancelled');
});

test('PR1 concurrent selection and confirmation each invoke their port at most once', async () => {
  const gate = deferred(), approve = deferred();
  const h = harness(({ ports, calls }) => {
    ports.pick = () => { calls.push(['pick']); return gate.promise; };
    ports.confirmLocalRead = () => { calls.push(['confirm']); return approve.promise; };
  });
  const first = h.choose(); await turn(); await h.choose(); assert.equal(count(h, 'pick'), 1);
  gate.resolve({ cancelled: false, path: 'D:\\fixture\\project' }); await first;
  const a = h.confirm(); await turn(); assert.equal(await h.confirm(), null); assert.equal(count(h, 'confirm'), 1);
  approve.resolve(true); assert.ok(await a); assert.equal(await h.confirm(), null);
  h.auth.revoke(); await h.auth.settled();
});

for (const answer of [false, null, { approved: true }, 1]) {
  test(`PR1 strict host confirmation rejects ${JSON.stringify(answer)} and never reasks`, async () => {
    const h = harness(({ ports, calls }) => { ports.confirmLocalRead = async () => { calls.push(['confirm']); return answer; }; });
    await h.choose(); assert.equal(await h.confirm(), null); await closed(h, 'approval_denied');
    await h.confirm(); assert.equal(count(h, 'confirm'), 1);
  });
}

for (const cause of ['cancelled', 'document_changed', 'owner_gone', 'locked', 'policy_changed', 'recipient_changed',
  'task_changed', 'root_changed', 'disabled']) {
  test(`PR1 explicit ${cause} during native confirmation rejects a late true without resuming`, async () => {
    const gate = deferred(), h = harness(({ ports }) => { ports.confirmLocalRead = () => gate.promise; });
    await h.choose(); const confirm = h.confirm(); await turn(); h.auth.revoke(cause);
    assert.equal(h.auth.state().cleanup, 'pending');
    gate.resolve(true); assert.equal(await confirm, null); await closed(h, cause);
    assert.equal(await h.confirm(), null); assert.equal(count(h, 'close'), 1);
  });
}

test('PR1 original abort signal revokes even an idle or authorized authority', async () => {
  for (const stage of ['idle', 'authorized']) {
    const h = harness(); if (stage === 'authorized') await authorized(h);
    h.controller.abort(); await closed(h, 'cancelled');
  }
});

test('PR1 untrusted cancellation, copied selection and approved field do not dismiss or approve a valid candidate', async () => {
  const h = harness(); await h.choose();
  assert.equal(h.auth.cancel({ sender: {}, senderFrame: h.event.senderFrame }, h.fields()).reason, 'request_invalid');
  assert.equal(h.auth.cancel(h.event, { ...h.fields(), selectionRef: 'c'.repeat(48) }).reason, 'request_invalid');
  assert.equal(await h.auth.confirm(h.event, { ...h.fields(), approved: true }), null);
  assert.equal(h.auth.state().phase, 'awaiting_local_approval'); assert.equal(count(h, 'confirm'), 0);
  assert.ok(await h.confirm()); h.auth.revoke(); await h.auth.settled();
});

test('PR1 cross-authority selection/lease cannot inherit another root even with identical visible fields', async () => {
  const a = harness(), b = harness(); await a.choose(); await b.choose();
  assert.equal(await b.auth.confirm(b.event, a.fields()), null);
  const lease = await a.confirm(); assert.ok(await b.confirm());
  assert.equal(await b.auth.takeLocalLeaseForTest(lease, b.target()), null);
  await closed(b, 'lease_invalid');
  assert.ok(await a.auth.takeLocalLeaseForTest(lease, a.target()));
  a.auth.revoke(); await a.auth.settled();
});

test('PR1 context reentrancy cannot dispatch native work after revocation', async () => {
  let authority = null;
  const h = harness(({ options, context }) => { options.current = () => { authority?.revoke('owner_gone'); return context; }; });
  authority = h.auth; await h.choose(); await closed(h, 'owner_gone'); assert.equal(count(h, 'pick'), 0);
});

test('PR1 malformed picker reply is denied rather than choosing a different root or opening metadata', async () => {
  for (const reply of [null, { cancelled: false }, { cancelled: false, path: 'D:\\fixture\\project', approved: true },
    { cancelled: true, path: 'D:\\fixture\\project' }]) {
    const h = harness(({ ports }) => { ports.pick = async () => reply; });
    await h.choose(); await closed(h, 'root_denied'); assert.equal(count(h, 'inspect'), 0);
  }
});

test('PR1 verifier failure closes a held resource and never enters native confirmation', async () => {
  const h = harness(({ ports }) => { ports.verifyRoot = async () => { throw Error('PRIVATE'); }; });
  await h.choose(); assert.equal(await h.confirm(), null); await closed(h, 'port_failed');
  assert.equal(count(h, 'confirm'), 0); assert.equal(count(h, 'close'), 1);
});

test('PR1 authority has no implicit timer extension: expiry is rechecked on state and each awaited port completion', async () => {
  const h = harness(); const lease = await authorized(h); h.tick(9000);
  assert.equal(h.auth.state().reason, 'expired');
  assert.equal(await h.auth.takeLocalLeaseForTest(lease, h.target()), null); await closed(h, 'expired');
  assert.equal((await h.choose()).reason, 'expired'); assert.equal(h.auth.state().expiresAtMs, 9000);
});

for (const moment of ['before-confirm', 'after-confirm', 'before-take']) {
  test(`PR1 root identity change ${moment} rejects approval or consumption, no reinspection/retry`, async () => {
    const h = harness(({ ports, nativeIdentity, calls }) => {
      if (moment === 'after-confirm') ports.confirmLocalRead = async () => { calls.push(['confirm']); nativeIdentity.generation = 'changed'; return true; };
    });
    await h.choose(); if (moment === 'before-confirm') h.nativeIdentity.fileId = 'changed';
    const lease = await h.confirm();
    if (moment === 'before-take') { assert.ok(lease); h.nativeIdentity.fileId = 'changed'; assert.equal(await h.auth.takeLocalLeaseForTest(lease, h.target()), null); }
    else assert.equal(lease, null);
    await closed(h, 'root_changed'); assert.equal(count(h, 'inspect'), 1);
  });
}

for (const change of ['copied', 'task', 'budget', 'recipient', 'rootRef', 'extra']) {
  test(`PR1 lease ${change} forgery burns the approval without a read capability`, async () => {
    const h = harness(), lease = await authorized(h), target = h.target();
    if (['task', 'budget', 'recipient'].includes(change)) target[change] = {};
    if (change === 'rootRef') target.rootRef = 'b'.repeat(48);
    if (change === 'extra') target.approved = true;
    assert.equal(await h.auth.takeLocalLeaseForTest(change === 'copied' ? { ...lease } : lease, target), null);
    assert.equal(await h.auth.takeLocalLeaseForTest(lease, h.target()), null);
    await closed(h, 'lease_invalid'); assert.equal(count(h, 'verify'), 2);
  });
}

test('PR1 concurrent take cannot reuse the lease; invalid second use cancels a pending first verification', async () => {
  const gate = deferred();
  let take = false;
  const b = harness(({ ports }) => { const original = ports.verifyRoot; ports.verifyRoot = req => take ? gate.promise : original(req); });
  const secondLease = await authorized(b); take = true;
  const first = b.auth.takeLocalLeaseForTest(secondLease, b.target()); await turn();
  assert.equal(await b.auth.takeLocalLeaseForTest(secondLease, b.target()), null);
  gate.resolve(true); assert.equal(await first, null); await closed(b, 'lease_invalid');
});

for (const stage of ['pick_root', 'inspect_root_metadata', 'verify_root_metadata', 'confirm_local_read']) {
  test(`PR1 original action reservation denial at ${stage} does not create replacement budget`, async () => {
    const h = harness(({ options, calls }) => { options.reserveAction = req => { calls.push(['reserve', req]); return req.stage !== stage; }; });
    await h.choose(); await h.confirm(); await closed(h, 'budget_denied');
    if (stage === 'pick_root') assert.equal(count(h, 'pick'), 0);
    if (['pick_root', 'inspect_root_metadata'].includes(stage)) assert.equal(count(h, 'inspect'), 0);
    assert.equal(count(h, 'confirm'), 0);
  });
}

test('PR1 elapsed time inside reservation is charged to the old deadline before dispatch', async () => {
  const h = harness(({ options, tick }) => { options.reserveAction = () => { tick(9000); return true; }; });
  await h.choose(); await closed(h, 'expired'); assert.equal(count(h, 'pick'), 0);
});

test('PR1 clock rollback and invalid time cannot restore a lease or extend expiry', async () => {
  for (const time of [999, NaN, Infinity, 1.5]) {
    const h = harness(); await h.choose(); h.tick(time); assert.equal(h.auth.state().reason, 'clock_invalid');
    await closed(h, 'clock_invalid');
  }
});

for (const where of ['current', 'reserve']) {
  test(`PR1 unexpected asynchronous ${where} remains pending and cannot authorize work`, async () => {
    const gate = deferred(); let startAsync = false;
    const h = harness(({ options, context }) => {
      if (where === 'current') options.current = () => startAsync ? gate.promise : context;
      else options.reserveAction = () => gate.promise;
    });
    startAsync = true; const work = h.choose(); await turn();
    assert.equal(h.auth.state().cleanup, 'pending'); assert.equal(count(h, 'pick'), 0);
    gate.resolve(true); await work; const state = await h.auth.settled();
    assert.equal(state.cleanup, 'complete'); assert.equal(state.reason, where === 'current' ? 'context_invalid' : 'budget_denied');
  });
}

test('PR1 invalid metadata with a held handle closes the exact owned handle once', async () => {
  const h = harness(({ ports, resource }) => { ports.inspectRoot = async () => ({ resource, identity: { fileId: 'incomplete' } }); });
  await h.choose(); await closed(h, 'metadata_invalid'); assert.equal(count(h, 'close'), 1);
});

test('PR1 metadata without resource receipt is uncertain and never called a clean early exit', async () => {
  const h = harness(({ ports }) => { ports.inspectRoot = async () => null; });
  await h.choose(); const state = await h.auth.settled();
  assert.equal(state.reason, 'metadata_invalid'); assert.equal(state.cleanup, 'unknown'); assert.equal(state.phase, 'stopped');
});

test('PR1 metadata exception cannot prove that no resource was acquired', async () => {
  const h = harness(({ ports }) => { ports.inspectRoot = async () => { throw Error('failed after native open'); }; });
  await h.choose(); const state = await h.auth.settled();
  assert.equal(state.reason, 'port_failed'); assert.equal(state.cleanup, 'unknown');
});

for (const mode of ['false', 'throw', 'bad-shape']) {
  test(`PR1 native close ${mode} preserves cleanup failure and original cancellation without retry`, async () => {
    const h = harness(({ ports, calls }) => { ports.closeRoot = async held => { calls.push(['close', held]);
      if (mode === 'throw') throw Error('close failed'); return mode === 'false' ? { closed: false } : { closed: true, guessed: true }; }; });
    await h.choose(); h.auth.revoke('cancelled'); const state = await h.auth.settled();
    assert.equal(state.reason, 'cancelled'); assert.equal(state.cleanup, 'failed'); assert.equal(state.cleanupReason, 'cleanup_failed');
    h.auth.revoke('released'); await h.auth.settled(); assert.equal(count(h, 'close'), 1);
  });
}

test('PR1 copied port table and policy prevent post-construction callback/denylist swapping', async () => {
  const h = harness(); h.options.ports.pick = async () => { throw Error('swapped'); };
  h.options.policy.deniedRoots.length = 0; h.options.binding.generation = 999;
  await h.choose(); assert.equal(count(h, 'inspect'), 1); assert.ok(await h.confirm());
  h.auth.revoke(); await h.auth.settled();
  const blocked = harness(({ ports }) => { ports.pick = async () => ({ cancelled: false, path: 'C:\\Users\\fixture\\project' }); });
  blocked.options.policy.deniedRoots.length = 0;
  await blocked.choose(); await closed(blocked, 'root_denied'); assert.equal(count(blocked, 'inspect'), 0);
});

test('PR1 native confirmation throws: no approval, original handle cleaned, no raw error disclosure', async () => {
  const h = harness(({ ports }) => { ports.confirmLocalRead = async () => { throw Error('PRIVATE'); }; });
  await h.choose(); assert.equal(await h.confirm(), null); const state = await closed(h, 'port_failed');
  assert.equal(JSON.stringify(state).includes('PRIVATE'), false);
});

test('PR1 module has no filesystem/network/main/model dependencies; ordinary entry has no import', () => {
  const source = fs.readFileSync(require.resolve('./project-read-authority'), 'utf8');
  const imports = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1]);
  assert.deepEqual(imports, ['node:crypto', 'node:path']);
  for (const file of ['./main', './preload', './source-launch']) {
    assert.equal(fs.readFileSync(require.resolve(file), 'utf8').includes("require('./project-read-authority')"), false);
  }
  assert.equal(VERSION, 'project-read-authority-contract-v1');
});
