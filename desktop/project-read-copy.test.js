'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const c = require('./project-read-copy-contract');
const { createCooperativeCopyAuthorityCandidate: create } = require('./project-read-copy-authority');
const parentAPI = require('./local-code-parent');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function harness(t, change = () => {}) {
  let wall = 1000, mono = 1, left = 30;
  const task = {}, budget = {}, recipient = {}, document = {}, controller = new AbortController();
  const frame = { parent: null, detached: false, processId: 1, routingId: 2 }, contents = { mainFrame: frame }, window = { webContents: contents };
  const binding = { window, contents, frame, document, generation: 1, processId: 1, routingId: 2, recipientRevision: 'copy-local-v1' };
  const context = { task, budget, recipient, ...binding, policyRevision: 'copy-policy-v1', contractVersion: c.VERSION,
    deadline: 9, expiresAtMs: 9000, active: true, locked: false, metadataOnlyAllowed: true };
  const resource = {}, calls = [], events = [];
  const metadata = { rootIdentity: { volumeId: 'v1', fileId: 'root', generation: 'r1' }, selectionComplete: true,
    files: [{ relative: 'src/a.js', byteCount: 12, identity: { volumeId: 'v1', fileId: 'file-a', generation: 'r1' } },
      { relative: 'docs/info.md', byteCount: 6, identity: { volumeId: 'v1', fileId: 'file-b', generation: 'r1' } }] };
  const ports = {
    pickCopy: async req => { calls.push(['pick', req]); return { cancelled: false, rootPath: 'D:\\owned-test-copy\\project', relativeFiles: ['src/a.js', 'docs/info.md'] }; },
    inspectSelection: async req => { calls.push(['inspect', req]); return { resource, metadata }; },
    verifySelection: async req => { calls.push(['verify', req]); return metadata; },
    confirmLocalRead: async req => { calls.push(['confirm', req]); return { accepted: true, contractVersion: c.VERSION, metadataDigest: req.metadataDigest }; },
    closeSelection: async r => { calls.push(['close', r]); return { closed: true }; },
  };
  const options = { enabled: true, task, budget, recipient, binding, current: () => context, signal: controller.signal,
    policy: { revision: 'copy-policy-v1', contractVersion: c.VERSION, deniedRoots: ['C:\\Users', 'D:\\private'], limits: {} },
    deadline: 9, expiresAtMs: 9000, now: () => wall, clock: () => mono,
    reserveAction: req => { calls.push(['reserve', req]); return left-- > 0; },
    audit: req => { events.push(req); return true; }, ports };
  const h = { options, context, ports, calls, events, metadata, resource, controller, time: (w, m = mono) => { wall = w; mono = m; }, limit: n => { left = n; } };
  change(h); const auth = create(options), event = { sender: contents, senderFrame: frame };
  Object.assign(h, { auth, event,
    select: () => auth.select(event, { documentRef: auth.state().documentRef, intentId: 'a'.repeat(48) }),
    confirm: () => auth.confirm(event, { documentRef: auth.state().documentRef, selectionRef: auth.state().selectionRef }),
    target: () => ({ task: options.task, budget: options.budget, recipient: options.recipient, metadataDigest: auth.state().manifestDigest }) });
  t.after(async () => { auth.revoke('released'); await auth.settled(); });
  return h;
}
const count = (h, name) => h.calls.filter(x => x[0] === name).length;
async function prepared(h) { assert.equal((await h.select()).phase, 'awaiting_local_approval'); return h; }
async function authorized(h) { await prepared(h); const lease = await h.confirm(); assert(lease); return lease; }

test('T2-A default off touches no context, clock, picker or ledger', () => {
  let calls = 0;
  assert.equal(create({ current: () => calls++, now: () => calls++, ports: {} }), null);
  assert.equal(calls, 0); assert.throws(() => create({ enabled: 1 }));
  assert.throws(() => create({ enabled: true }), /configuration_invalid/);
});
test('T2-A profile explicitly weak and local-only; limits immutable and only shrink', () => {
  assert(Object.isFrozen(c.PROFILE)); assert(Object.isFrozen(c.LIMITS));
  assert.equal(c.PROFILE.globalZeroReadRaceGuarantee, false); assert.equal(c.PROFILE.cloudProvidersSupported, false);
  assert.equal(c.PROFILE.modelForwardingAllowed, false); assert.equal(c.PROFILE.sourceWriteAllowed, false); assert.equal(c.PROFILE.codeExecutionAllowed, false);
  assert.equal(c.freezeLimits({ files: 1 }).files, 1);
  assert.throws(() => c.freezeLimits({ arbitrary: 1 }));
});
test('T2-A malformed limit containers return a stable contract error, not an uncaught JS type error', () => {
  for (const limits of [null, false, 0, [], () => {}]) {
    assert.throws(() => c.freezeLimits(limits), e => e.code === 'limits_invalid');
  }
});
for (const key of Object.keys(c.LIMITS)) {
  test(`T2-A ${key} rejects expansion/zero/bool/fraction`, () => {
    for (const value of [c.LIMITS[key]+1, 0, true, .5]) assert.throws(() => c.freezeLimits({ [key]: value }));
  });
}
for (const name of ['../a.js', '/a.js', 'a\\b.js', 'a.js:ads', '.env', '.git/a.js', 'node_modules/a.js', 'profile/a.js',
  'a%2fb.js', 'a\0.js', 'con.js', 'COM0.txt', 'id_rsa.txt', 'private-key.json', 'a.txt.', 'x/ /a.js', 'a.py.exe', '鲸鱼.js', 'a//b.js']) {
  test('T2-A selected relative name rejected: '+JSON.stringify(name), () => assert.throws(() => c.freezeFiles([name])));
}
test('T2-A duplicate/case-alias/parent-file/sparse/getter file lists rejected without execution', () => {
  for (const names of [['a.js', 'A.js'], ['a.js', 'a.js/b.js'], Array(1), Array(17).fill('a.js')]) assert.throws(() => c.freezeFiles(names));
  let invoked = false; const names = [];
  Object.defineProperty(names, 0, { enumerable: true, get() { invoked = true; return 'a.js'; } });
  assert.throws(() => c.freezeFiles(names)); assert.equal(invoked, false);
});
test('T2-A metadata candidate, scoped consent, single private lease and plan have no body/path authority', async t => {
  const h = harness(t); const selected = await h.select();
  assert.equal(selected.phase, 'awaiting_local_approval'); assert.equal(selected.bodyRead, false); assert.equal(selected.cleanup, 'held');
  assert.equal(selected.selectedFiles, 2); assert.equal(selected.selectedBytes, 18);
  assert.equal(selected.nativeReadAuthorized, false); assert.equal(selected.applicationParentLedgerBound, false);
  assert(!JSON.stringify(selected).includes('D:\\')); assert(!JSON.stringify(selected).includes('src/a.js'));
  const lease = await h.confirm(); assert(lease);
  const plan = await h.auth.consumeLocalPlan(lease, h.target()); assert(plan);
  const detail = h.auth.describeLocalPlan(plan); assert(detail);
  assert.equal(detail.contractOnly, true); assert.equal(detail.nativeReadAuthorized, false); assert.equal(detail.manifest.inventoryComplete, false);
  assert.equal(detail.manifest.files[0].relative, 'docs/info.md'); assert.equal(detail.expiresAtMs, 9000); assert.equal(detail.deadline, 9);
  assert.equal(h.auth.describeLocalPlan({ ...plan }), null);
  assert.equal(count(h, 'reserve'), 6); assert.equal(count(h, 'verify'), 3); assert.equal(count(h, 'confirm'), 1);
  assert.deepEqual(h.events.map(x => x.event.stage), ['selection_started', 'metadata_ready', 'approved', 'plan_consumed']);
  for (const row of h.events) { assert.equal(row.task, h.options.task); assert.equal(row.budget, h.options.budget); assert(!JSON.stringify(row.event).includes('src/')); }
  h.auth.revoke('released'); await h.auth.settled(); assert.equal(h.auth.describeLocalPlan(plan), null); assert.equal(count(h, 'close'), 1);
});
for (const what of ['contract', 'digest', 'boolean', 'denial']) {
  test('T2-A wrong/unscoped confirmation cannot issue lease: '+what, async t => {
    const h = harness(t, h => { h.ports.confirmLocalRead = async req => what === 'boolean' ? true : {
      accepted: what !== 'denial', contractVersion: what === 'contract' ? 'project-read-authority-contract-v1' : c.VERSION,
      metadataDigest: what === 'digest' ? '0'.repeat(64) : req.metadataDigest }; });
    await prepared(h); assert.equal(await h.confirm(), null); assert.equal(h.auth.state().reason, 'approval_denied');
    assert.equal(count(h, 'inspect'), 1); await h.auth.settled(); assert.equal(count(h, 'close'), 1);
  });
}
test('T2-A renderer extra path/approved fields, stale tokens and foreign frames do nothing', async t => {
  const h = harness(t), raw = { documentRef: h.auth.state().documentRef, intentId: 'a'.repeat(48) };
  for (const [event, request] of [[{ ...h.event, sender: {} }, raw], [{ ...h.event, senderFrame: { ...h.event.senderFrame } }, raw],
    [h.event, { ...raw, rootPath: 'D:\\real-user' }], [h.event, { ...raw, documentRef: 'b'.repeat(48) }]]) {
    await h.auth.select(event, request);
  }
  assert.equal(count(h, 'pick'), 0);
  await prepared(h);
  assert.equal(await h.auth.confirm(h.event, { documentRef: raw.documentRef, selectionRef: h.auth.state().selectionRef, approved: true }), null);
  assert.equal(count(h, 'confirm'), 0);
});
for (const [key, value, expected] of [['task', {}, 'task_changed'], ['budget', {}, 'task_changed'], ['recipient', {}, 'recipient_changed'],
  ['recipientRevision', 'other', 'recipient_changed'], ['policyRevision', 'other', 'policy_changed'], ['contractVersion', 'strong-v1', 'policy_changed'],
  ['generation', 2, 'document_changed'], ['document', {}, 'document_changed'], ['frame', {}, 'document_changed'],
  ['processId', 9, 'document_changed'], ['routingId', 8, 'document_changed'], ['active', false, 'parent_denied'],
  ['metadataOnlyAllowed', false, 'parent_denied'], ['locked', true, 'locked'], ['deadline', 10, 'task_changed'], ['expiresAtMs', 10000, 'task_changed']]) {
  test('T2-A original context cannot be replaced/renewed: '+key, async t => {
    const h = harness(t); await prepared(h); h.context[key] = value;
    assert.equal(await h.confirm(), null); assert.equal(h.auth.state().reason, expected); await h.auth.settled(); assert.equal(count(h, 'close'), 1);
  });
}
for (const kind of ['expired-wall', 'expired-mono', 'rollback-wall', 'rollback-mono']) {
  test('T2-A original clocks fail closed: '+kind, async t => {
    const h = harness(t); await prepared(h);
    h.time(kind === 'expired-wall' ? 9000 : kind === 'rollback-wall' ? 999 : 1000, kind === 'expired-mono' ? 9 : kind === 'rollback-mono' ? .5 : 1);
    assert.equal(await h.confirm(), null);
    assert.equal(h.auth.state().reason, kind.startsWith('expired') ? 'expired' : 'clock_invalid');
  });
}
test('T2-A original budget denied before picker or final take never grants a free action', async t => {
  const before = harness(t); before.limit(0); await before.select(); assert.equal(count(before, 'pick'), 0);
  const after = harness(t); const lease = await authorized(after); after.limit(0);
  assert.equal(await after.auth.consumeLocalPlan(lease, after.target()), null); assert.equal(after.auth.state().reason, 'budget_denied');
});
test('T2-A copied/wrong-target/duplicate lease burns and cannot recover permission', async t => {
  const h = harness(t), lease = await authorized(h);
  assert.equal(await h.auth.consumeLocalPlan({ ...lease }, h.target()), null);
  assert.equal(await h.auth.consumeLocalPlan(lease, h.target()), null);
  const other = harness(t), l2 = await authorized(other);
  assert.equal(await other.auth.consumeLocalPlan(l2, { ...other.target(), budget: {} }), null);
  const last = harness(t), l3 = await authorized(last); assert(await last.auth.consumeLocalPlan(l3, last.target()));
  assert.equal(await last.auth.consumeLocalPlan(l3, last.target()), null);
});
test('T2-A original task and budget tombstones survive closure and reject second admission', async t => {
  const h = harness(t); h.auth.revoke('released'); await h.auth.settled();
  assert.throws(() => create(h.options), /parent_already_bound/);
  assert.throws(() => create({ ...h.options, task: {} }), /parent_already_bound/);
  assert.throws(() => create({ ...h.options, budget: {} }), /parent_already_bound/);
});
for (const fault of ['extra-file', 'missing-file', 'body-in-receipt', 'duplicate-id', 'different-volume', 'total-over', 'file-over']) {
  test('T2-A malformed metadata cannot be approved: '+fault, async t => {
    const h = harness(t, h => {
      if (fault === 'extra-file') h.metadata.files.push({ ...h.metadata.files[0], relative: 'other.js' });
      if (fault === 'missing-file') h.metadata.files.pop();
      if (fault === 'body-in-receipt') h.metadata.files[0].content = 'must not enter metadata';
      if (fault === 'duplicate-id') h.metadata.files[1].identity = { ...h.metadata.files[0].identity };
      if (fault === 'different-volume') h.metadata.files[1].identity.volumeId = 'other';
      if (fault === 'file-over') h.metadata.files[0].byteCount = 65537;
      if (fault === 'total-over') h.options.policy.limits = { captureBytes: 17 };
    });
    await h.select(); assert.notEqual(h.auth.state().phase, 'awaiting_local_approval'); assert.equal(await h.confirm(), null);
    await h.auth.settled(); assert.equal(count(h, 'close'), 1);
  });
}
test('T2-A object/version/selected size changes during confirmation are withheld', async t => {
  const h = harness(t, h => { h.ports.confirmLocalRead = async req => {
    h.metadata.files[0].identity.generation = 'r2';
    return { accepted: true, contractVersion: c.VERSION, metadataDigest: req.metadataDigest };
  }; });
  await prepared(h); assert.equal(await h.confirm(), null); assert.equal(h.auth.state().reason, 'root_changed');
});
test('T2-A pending picker cancellation rejects late path without inspecting it', async t => {
  const d = deferred(), h = harness(t, h => { h.ports.pickCopy = () => d.promise; });
  const choosing = h.select(); await tick(); h.controller.abort(); assert.equal(h.auth.state().cleanup, 'pending');
  d.resolve({ cancelled: false, rootPath: 'D:\\late', relativeFiles: ['a.js'] }); await choosing; await h.auth.settled();
  assert.equal(count(h, 'inspect'), 0); assert.equal(h.auth.state().reason, 'cancelled');
});
for (const rootPath of ['D:\\', 'C:\\Users\\anyone\\copy', 'D:\\private\\copy', 'D:\\copy\\.git', '\\\\server\\copy', 'D:\\copy\\..\\private', 'D:\\copy\\profile']) {
  test('T2-A forbidden picker path is rejected before metadata: '+rootPath, async t => {
    const h = harness(t, h => { h.ports.pickCopy = async () => ({ cancelled: false, rootPath, relativeFiles: ['a.js'] }); });
    await h.select(); assert.equal(h.auth.state().reason, 'selection_denied'); assert.equal(count(h, 'inspect'), 0);
  });
}
test('T2-A cross-owner lease and plan cannot be relabeled for a second candidate', async t => {
  const a = harness(t), b = harness(t), leaseA = await authorized(a), leaseB = await authorized(b);
  assert.equal(await a.auth.consumeLocalPlan(leaseB, a.target()), null);
  const planB = await b.auth.consumeLocalPlan(leaseB, b.target()); assert(planB);
  assert.equal(a.auth.describeLocalPlan(planB), null);
  assert.equal(await a.auth.consumeLocalPlan(leaseA, a.target()), null);
});
test('T2-A selected metadata is immutable; a late size change invalidates take', async t => {
  const h = harness(t), lease = await authorized(h); h.metadata.files[0].byteCount++;
  assert.equal(await h.auth.consumeLocalPlan(lease, h.target()), null); assert.equal(h.auth.state().reason, 'root_changed');
});
test('T2-A asynchronous parent lookup is rejected and awaited in cleanup', async t => {
  const d = deferred(), h = harness(t, h => { h.options.current = () => d.promise; });
  assert.equal(h.auth.state().reason, 'context_invalid'); assert.equal(h.auth.state().cleanup, 'pending');
  d.resolve(h.context); await h.auth.settled(); assert.equal(h.auth.state().cleanup, 'complete'); assert.equal(count(h, 'pick'), 0);
});
test('T2-A unknown or delayed close is not declared complete before its receipt', async t => {
  const d = deferred(), h = harness(t, h => { h.ports.closeSelection = () => { h.calls.push(['close']); return d.promise; }; });
  await prepared(h); h.auth.revoke('released'); await tick(); assert.equal(h.auth.state().cleanup, 'pending');
  d.resolve({ closed: true }); await h.auth.settled(); assert.equal(h.auth.state().cleanup, 'complete'); assert.equal(count(h, 'close'), 1);
});
test('T2-A metadata call cap is original and cannot create another verify attempt', async t => {
  const h = harness(t, h => { h.options.policy.limits.metadataCalls = 1; });
  await prepared(h); assert.equal(await h.confirm(), null); assert.equal(h.auth.state().reason, 'budget_denied'); assert.equal(count(h, 'verify'), 0);
});
test('T2-A original expiry independently retires held metadata without a UI poll', async t => {
  const controller = new AbortController(), resource = {};
  const frame = { parent: null, detached: false, processId: 1, routingId: 2 }, contents = { mainFrame: frame }, window = { webContents: contents };
  const task = {}, budget = {}, recipient = {}, binding = { window, contents, frame, document: {}, generation: 1, processId: 1, routingId: 2, recipientRevision: 'local-v1' };
  const expiresAtMs = Date.now()+100, deadline = performance.now()/1000+.1;
  const state = { ...binding, task, budget, recipient, contractVersion: c.VERSION, policyRevision: 'p1', active: true, locked: false, metadataOnlyAllowed: true, deadline, expiresAtMs };
  let closed = 0;
  const metadata = { selectionComplete: true, rootIdentity: { volumeId: 'v1', fileId: 'root', generation: 'g1' },
    files: [{ relative: 'a.js', byteCount: 1, identity: { volumeId: 'v1', fileId: 'file', generation: 'g1' } }] };
  const auth = create({ enabled: true, task, budget, recipient, binding, current: () => state, deadline, expiresAtMs, signal: controller.signal,
    policy: { revision: 'p1', contractVersion: c.VERSION, deniedRoots: ['C:\\Users'], limits: {} }, reserveAction: () => true, audit: () => true,
    ports: { pickCopy: async () => ({ cancelled: false, rootPath: 'D:\\owned-copy', relativeFiles: ['a.js'] }),
      inspectSelection: async () => ({ resource, metadata }), verifySelection: async () => metadata, confirmLocalRead: async () => false,
      closeSelection: async () => { closed++; return { closed: true }; } } });
  t.after(async () => { auth.revoke('released'); await auth.settled(); });
  await auth.select({ sender: contents, senderFrame: frame }, { documentRef: auth.state().documentRef, intentId: 'a'.repeat(48) });
  await new Promise(resolve => setTimeout(resolve, 140));
  assert.equal(closed, 1); assert.equal((await auth.settled()).reason, 'expired'); assert.equal(auth.state().cleanup, 'complete');
});
test('T2-A late metadata resource is owned/closed after cancellation, never discarded', async t => {
  const d = deferred(), h = harness(t, h => { h.ports.inspectSelection = () => d.promise; });
  const choosing = h.select(); await tick(); h.controller.abort();
  d.resolve({ resource: h.resource, metadata: h.metadata }); await choosing; await h.auth.settled();
  assert.equal(count(h, 'close'), 1); assert.equal(h.auth.state().cleanup, 'complete'); assert.equal(count(h, 'confirm'), 0);
});
test('T2-A late dialog agreement cannot survive cancellation or reopen confirmation', async t => {
  const d = deferred(), h = harness(t, h => { h.ports.confirmLocalRead = req => { h.calls.push(['confirm', req]); return d.promise; }; });
  await prepared(h); const confirming = h.confirm(); await tick(); h.auth.revoke('cancelled');
  assert.equal(h.auth.state().cleanup, 'pending');
  d.resolve({ accepted: true, contractVersion: c.VERSION, metadataDigest: h.auth.state().manifestDigest });
  assert.equal(await confirming, null); await h.auth.settled(); assert.equal(await h.confirm(), null); assert.equal(count(h, 'confirm'), 1);
});
for (const failure of ['false', 'throw', 'async']) {
  test('T2-A missing/invalid audit ACK prevents issuing a lease: '+failure, async t => {
    const h = harness(t, h => { h.options.audit = ({ event }) => event.stage !== 'approved' ? true : failure === 'throw' ? (() => { throw Error('private'); })() : failure === 'async' ? Promise.resolve(true) : false; });
    await prepared(h); assert.equal(await h.confirm(), null); await h.auth.settled(); assert.equal(h.auth.state().reason, 'audit_failed');
    assert.equal(count(h, 'close'), 1);
  });
}
for (const failure of ['false', 'throw', 'shape']) {
  test('T2-A close '+failure+' remains failed, not fake complete or retried', async t => {
    const h = harness(t, h => { h.ports.closeSelection = async () => { h.calls.push(['close']); if (failure === 'throw') throw Error('private'); return failure === 'false' ? { closed: false } : true; }; });
    await prepared(h); h.auth.revoke('cancelled'); const s = await h.auth.settled();
    assert.equal(s.cleanup, 'failed'); assert.equal(s.reason, 'cancelled'); assert.equal(count(h, 'close'), 1);
    h.auth.revoke('released'); await h.auth.settled(); assert.equal(count(h, 'close'), 1);
  });
}
test('T2-A missing acquisition receipt preserves resource unknown, never zero-body cleanup success', async t => {
  const h = harness(t, h => { h.ports.inspectSelection = async () => { throw Error('lost private resource receipt'); }; });
  await h.select(); const s = await h.auth.settled(); assert.equal(s.cleanup, 'unknown'); assert.equal(s.bodyRead, false);
});
test('T2-A frozen port table, limits and manifest cannot be swapped after selection', async t => {
  const h = harness(t); h.options.policy.limits.files = 1; h.ports.pickCopy = async () => { throw Error('swapped'); };
  await prepared(h); assert.equal(h.auth.state().limits.files, 16);
  const lease = await h.confirm(), plan = await h.auth.consumeLocalPlan(lease, h.target()), detail = h.auth.describeLocalPlan(plan);
  assert(Object.isFrozen(detail.manifest.files)); assert(Object.isFrozen(detail.manifest.files[0].identity));
  assert.throws(() => { detail.manifest.files[0].byteCount = 999; }, TypeError);
});
test('T2-A test adapter consumes same pre-existing Node ledger/journal; no replacement action budget', async t => {
  const b = { runId: '1'.repeat(48), parentRef: '2'.repeat(48), rootRef: '3'.repeat(48), rootVersion: 'v1', recipientVersion: 'v1', generation: 1 };
  const abort = new AbortController();
  const parent = parentAPI.createOwnedNativeCodeParentForTest({ enabled: true, intent: { version: 'synthetic-code-intent-v1', operation: 'read-owned-native' },
    binding: b, current: () => ({ binding: b }), signal: abort.signal, deadline: performance.now()/1000+20, expiresAtMs: Date.now()+20000 });
  const io = { readBytes: 0, readBytesUnknown: false, physicalReadUpperBound: 0, readCalls: 0, openAttempts: 0, cleanupPending: false, captureId: null, manifestId: null };
  const take = () => { const step = parentAPI.reserveOwnedNativeStepForTest(parent); parentAPI.settleOwnedNativeStepForTest(parent, step, io); return true; };
  take(); // one original action existed before this candidate; it cannot disappear
  const h = harness(t, h => { h.options.budget = parent; h.context.budget = parent; h.options.reserveAction = req => { assert.equal(req.budget, parent); return take(); }; });
  const lease = await authorized(h); assert(await h.auth.consumeLocalPlan(lease, h.target()));
  assert.equal(parentAPI.syntheticCodeParentStatus(parent).used, 7);
  h.auth.revoke('released'); await h.auth.settled(); assert.equal(parentAPI.closeSyntheticCodeParent(parent).cleanup, 'complete');
  const raw = parentAPI.inspectSyntheticCodeJournalForTest(parent).bytes.toString('utf8').trim().split('\n').map(JSON.parse);
  assert.equal(raw.at(-1).actionsUsed, 7); assert.equal(raw.length, 15);
});
test('T2-A ordinary main/preload/entry/worker do not load candidate, which has no FS/process/model imports', () => {
  const root = path.resolve(__dirname, '..');
  for (const relative of ['desktop/main.js', 'desktop/preload.js', 'desktop/source-launch.js', 'engine/bot.py', 'scripts/fixtures/project-read-native-worker.py']) {
    assert(!fs.readFileSync(path.join(root, relative), 'utf8').includes('project-read-copy'), relative);
  }
  for (const file of ['project-read-copy-contract.js', 'project-read-copy-authority.js']) {
    const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert(!/require\(['"](?:node:)?(?:fs|child_process|net|http|https|electron)['"]\)/.test(source));
    assert(!source.includes('createProjectReadAuthorityForTest'));
  }
});
