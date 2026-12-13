'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events'), crypto = require('node:crypto');
const { createSourceGate } = require('./project-read-source-gate');
const parents = require('./project-read-local-parent'), wire = require('./local-code-channel');
const body = require('./project-read-body-contract'), contract = require('./project-read-copy-contract');
const maximum = () => ({ rootPath: 'R:\\SyntheticReview\\copy-001', relativeFiles: ['src/a.js', 'README.md'],
  candidateRevision: 'r3b-candidate', policyRevision: 'r3b-policy', recipientRevision: 'r3b-local' });
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const flush = () => new Promise(resolve => setImmediate(resolve));
function harness(t, over = {}) {
  const app = new EventEmitter(), powerMonitor = new EventEmitter(), backend = new EventEmitter();
  const window = new EventEmitter(), contents = new EventEmitter();
  const frame = { parent: null, detached: false, processId: 3, routingId: 7, url: 'file:///source-gate-synthetic.html' };
  contents.mainFrame = frame; contents.isDestroyed = () => false;
  window.webContents = contents; window.isDestroyed = () => false; window.isVisible = () => true;
  const recipient = { kind: 'local-only', revision: 'r3b-local' };
  const policy = { revision: 'r3b-policy', contractVersion: contract.VERSION, deniedRoots: ['R:\\Windows', 'R:\\Forbidden'], limits: {} };
  const current = { backend, recipient, policyRevision: policy.revision, enabled: true, locked: false, active: true };
  const revision = { candidateRevision: 'r3b-candidate', policyRevision: policy.revision, recipientRevision: recipient.revision, enabled: true };
  const timers = new Map(), audit = [], calls = { picker: 0, metadata: 0 };
  let wall = 1000, mono = 20, timer = 0, detail, gate;
  const clock = { wall: () => wall, mono: () => mono, set: (fn, ms) => { timers.set(++timer, { fn, ms }); return timer; }, clear: id => timers.delete(id) };
  const pickRoot = async d => { calls.picker++; detail = d; return over.pick ? over.pick(d) : { canceled: false, filePaths: ['r:\\syntheticreview\\COPY-001'] }; };
  gate = createSourceGate({ enabled: true, window, maximumScope: over.maximum || maximum(), deniedRoots: over.denied || policy.deniedRoots,
    currentRevision: over.currentRevision || revision, pickRoot });
  const parent = parents.createLocalCopyParent({ enabled: true, window, pageURL: frame.url, app, powerMonitor, backend, recipient, policy,
    bodyProfile: body.createBodyReadProfile({ enabled: true }), current: () => current, clock,
    chooseSource: d => gate.chooseSource(over.detail ? over.detail(d) : d),
    confirmMetadata: async d => { calls.metadata++; return { accepted: over.metadata !== false, contractVersion: d.contractVersion, scopeDigest: d.scopeDigest }; },
    confirmBody: async () => { throw Error('not part of R3-B'); },
    appendAudit: async r => { audit.push(r); return { version: 'local-copy-parent-ack-v1', runId: r.runId, sequence: r.sequence,
      digest: crypto.createHash('sha256').update(wire.encode(r)).digest('hex') }; } });
  t.after(async () => { gate.dispose(); parent.dispose(); await gate.settled(); await parent.settled(); });
  const event = { sender: contents, senderFrame: frame };
  const begin = async () => { const d = parent.descriptor(); return parent.begin(event, { intentVersion: d.intentVersion, operation: d.operation, documentRef: d.documentRef }); };
  return { gate, parent, event, begin, frame, contents, window, policy, current, revision, calls, timers, audit,
    detail: () => detail, advance: (w, m) => { wall += w; mono += m; }, bind: owner => gate.bind({ parent, owner, event }) };
}
test('R3-B default off never reads host getters; no FS/worker/model/start interface', () => {
  assert.equal(createSourceGate(), null);
  assert.equal(createSourceGate({ enabled: false, get window() { throw Error('touched'); } }), null);
  assert.throws(() => createSourceGate({ enabled: 'true' }), /source_configuration_invalid/);
});
test('R3-B original body parent + exact choice creates original metadata scope with unchanged budget', async t => {
  const h = harness(t), owner = await h.begin(); assert.equal(h.bind(owner), true);
  const scope = await h.parent.selectScope(owner, h.event), dto = h.parent.consumeMetadataScope(owner, scope);
  assert.equal(dto.rootPath, maximum().rootPath); assert.deepEqual(dto.relativeFiles, ['README.md', 'src/a.js']);
  assert.equal(dto.expiresAtMs, 61000); assert.deepEqual(dto.limits, contract.LIMITS); assert.equal(dto.modelSlots, 0); assert.equal(dto.readBodyAllowed, false);
  assert.equal(h.parent.state(owner).actionsUsed, 1); assert.equal(h.calls.picker, 1); assert.equal(h.calls.metadata, 1);
  assert.equal(h.detail().signal, h.parent.signal(owner)); assert.equal(h.detail().expiresAtMs, 61000);
  assert(!JSON.stringify(h.gate.status()).includes('copy-001')); assert(!JSON.stringify(h.audit).includes('src/a.js'));
  assert.throws(() => h.parent.consumeMetadataScope(owner, scope), /scope_invalid/);
});
test('R3-B scope input and deny arrays copied/frozen, mutation cannot retarget selection', async t => {
  const m = maximum(), denied = ['R:\\Windows', 'R:\\Forbidden'], h = harness(t, { maximum: m, denied });
  m.rootPath = 'R:\\Elsewhere'; m.relativeFiles.push('other.py'); denied.length = 0;
  const o = await h.begin(); h.bind(o); const s = await h.parent.selectScope(o, h.event);
  const dto = h.parent.consumeMetadataScope(o, s); assert.deepEqual(dto.relativeFiles, ['README.md', 'src/a.js']); assert.equal(dto.rootPath, maximum().rootPath);
});
const invalid = [
  ['five-files', m => { m.relativeFiles = ['a.md', 'b.md', 'c.md', 'd.md', 'e.md']; }],
  ['JSON', m => { m.relativeFiles = ['a.json']; }], ['config-js', m => { m.relativeFiles = ['config.js']; }],
  ['token-txt', m => { m.relativeFiles = ['token.txt']; }], ['empty', m => { m.relativeFiles = []; }],
  ['unicode-root', m => { m.rootPath = 'R:\\中文副本'; }], ['unicode-file', m => { m.relativeFiles = ['中文.md']; }],
  ['ADS', m => { m.relativeFiles = ['a.txt:stream']; }], ['up', m => { m.relativeFiles = ['../a.md']; }],
  ['case-alias', m => { m.relativeFiles = ['a.js', 'A.js']; }], ['file-dir-alias', m => { m.relativeFiles = ['a.js', 'a.js/b.md']; }],
  ['protected-child', m => { m.rootPath = 'r:\\WINDOWS\\copy'; }], ['protected-parent', m => { m.rootPath = 'R:\\SyntheticReview'; }],
  ['appdata', m => { m.rootPath = 'R:\\Users\\Person\\AppData\\copy'; }],
  ['UNC', m => { m.rootPath = '\\\\server\\share\\copy'; }], ['device', m => { m.rootPath = '\\\\?\\R:\\copy'; }],
  ['authority-field', m => { m.approved = true; }], ['missing-revision', m => { delete m.policyRevision; }],
  ['accessor', m => { Object.defineProperty(m, 'rootPath', { enumerable: true, get() { throw Error('getter must not run'); } }); }]
];
for (const [name, change] of invalid) test('R3-B freezes/rejects maximum before picker: ' + name, () => {
  const m = maximum(); change(m); let picks = 0;
  const denied = name === 'protected-parent' ? ['R:\\SyntheticReview\\copy-001\\child'] : ['R:\\Windows'];
  assert.throws(() => createSourceGate({ enabled: true, window: { webContents: { mainFrame: {} } }, maximumScope: m,
    deniedRoots: denied, currentRevision: { candidateRevision: 'c', policyRevision: 'p', recipientRevision: 'r', enabled: true }, pickRoot: () => { picks++; } })); assert.equal(picks, 0);
});
for (const name of ['missing', 'getter', 'empty', 'drive-root']) test('R3-B malformed host exclusions: ' + name, () => {
  const denied = name === 'missing' ? undefined : name === 'empty' ? [] : name === 'drive-root' ? ['R:\\'] : ['R:\\Windows'];
  if (name === 'getter') Object.defineProperty(denied, '0', { enumerable: true, get() { throw Error('do not run'); } });
  assert.throws(() => createSourceGate({ enabled: true, window: { webContents: { mainFrame: {} } }, maximumScope: maximum(),
    deniedRoots: denied, currentRevision: { candidateRevision: 'c', policyRevision: 'p', recipientRevision: 'r', enabled: true }, pickRoot: () => {} }), /source_configuration_invalid/);
});
for (const kind of ['fake-parent', 'copied-owner', 'foreign-event', 'foreign-parent']) test('R3-B no copied/foreign parent binding: ' + kind, async t => {
  const h = harness(t), o = await h.begin(); let request = { parent: h.parent, owner: o, event: h.event };
  if (kind === 'fake-parent') request.parent = { ...h.parent };
  if (kind === 'copied-owner') request.owner = {};
  if (kind === 'foreign-event') request.event = { sender: {}, senderFrame: h.frame };
  if (kind === 'foreign-parent') { const other = harness(t), oo = await other.begin(); request = { parent: other.parent, owner: oo, event: h.event }; }
  assert.throws(() => h.gate.bind(request), /selection_invalid/); assert.equal(h.calls.picker, 0);
  assert.throws(() => h.bind(o), /selection_invalid/);
});
for (const picked of [
  { canceled: false, filePaths: ['R:\\Other'] }, { canceled: false, filePaths: [maximum().rootPath, maximum().rootPath] },
  { canceled: false, filePaths: [] }, { canceled: true, filePaths: [maximum().rootPath] },
  { canceled: false, filePaths: [maximum().rootPath], approved: true }
]) test('R3-B invalid picker result cannot reach metadata: ' + JSON.stringify(picked), async t => {
  const h = harness(t, { pick: async () => picked }), o = await h.begin(); h.bind(o);
  await assert.rejects(h.parent.selectScope(o, h.event)); assert.equal(h.calls.metadata, 0); assert.equal(h.parent.state(o).io.readBytes, 0);
  assert.equal(h.gate.status().closed, true); await assert.rejects(h.gate.chooseSource(h.detail())); assert.equal(h.calls.picker, 1);
});
test('R3-B canceled root burns choice and retains original cancellation classification', async t => {
  const h = harness(t, { pick: async () => ({ canceled: true, filePaths: [] }) }), o = await h.begin(); h.bind(o);
  await assert.rejects(h.parent.selectScope(o, h.event), /selection_cancelled/);
  assert.equal(h.parent.state(o).reason, 'selection_cancelled'); assert.equal(h.gate.status().reason, 'selection_cancelled'); assert.equal(h.calls.metadata, 0);
});
test('R3-B metadata denial remains original zero-body terminal', async t => {
  const h = harness(t, { metadata: false }), o = await h.begin(); h.bind(o);
  await assert.rejects(h.parent.selectScope(o, h.event), /metadata_denied/); assert.equal(h.parent.state(o).io.readBytes, 0);
  assert.equal(h.parent.state(o).reason, 'metadata_denied'); assert.equal(h.calls.picker, 1);
});
for (const kind of ['candidate', 'policy', 'recipient', 'disabled', 'document', 'route', 'cancel', 'wall', 'mono', 'dispose']) {
  test('R3-B in-flight invalidation holds picker job until actual settle: ' + kind, async t => {
    const pending = deferred(), h = harness(t, { pick: () => pending.promise }), o = await h.begin(); h.bind(o);
    const action = h.parent.selectScope(o, h.event); const rejected = assert.rejects(action); await flush(); assert.equal(h.calls.picker, 1);
    if (kind === 'candidate') h.revision.candidateRevision = 'other';
    if (kind === 'policy') h.current.policyRevision = 'other';
    if (kind === 'recipient') h.current.recipient = { ...h.current.recipient };
    if (kind === 'disabled') h.revision.enabled = false;
    if (kind === 'document') h.frame.url += '#other';
    if (kind === 'route') h.frame.routingId++;
    if (kind === 'cancel') h.parent.cancel(o);
    if (kind === 'wall') h.advance(60000, 0);
    if (kind === 'mono') h.advance(0, 60000);
    if (kind === 'dispose') h.gate.dispose();
    assert.equal(h.gate.status().cleanup, 'pending');
    pending.resolve({ canceled: false, filePaths: [maximum().rootPath] }); await rejected; await h.gate.settled(); await h.parent.settled();
    assert.equal(h.gate.status().cleanup, 'complete'); assert.equal(h.calls.metadata, 0); assert.equal(h.parent.state(o).io.readBytes, 0);
    assert.equal(h.parent.state(o).actionsUsed, 1); assert.equal(h.parent.state(o).expiresAtMs, 61000);
  });
}
test('R3-B root selection cannot be invoked outside original select action or replayed', async t => {
  const h = harness(t), o = await h.begin(); h.bind(o);
  await assert.rejects(h.gate.chooseSource({ signal: h.parent.signal(o), expiresAtMs: 61000, maxFiles: 16 }));
  assert.equal(h.calls.picker, 0); await assert.rejects(h.parent.selectScope(o, h.event));
});
test('R3-B host exclusion set must cover original parent frozen exclusions', async t => {
  const h = harness(t, { denied: ['R:\\Windows'] }), o = await h.begin(); assert.throws(() => h.bind(o), /selection_invalid/);
  assert.equal(h.gate.status().reason, 'revision_changed'); assert.equal(h.calls.picker, 0);
});
test('R3-B revision is synchronous main data: async/function sources refused before invocation', () => {
  let calls = 0;
  for (const revision of [Promise.resolve({}), () => { calls++; return {}; }]) {
    assert.throws(() => createSourceGate({ enabled: true, window: { webContents: { mainFrame: {} } }, maximumScope: maximum(),
      deniedRoots: ['R:\\Windows'], currentRevision: revision, pickRoot: () => { calls++; } }), /source_configuration_invalid/);
  }
  assert.equal(calls, 0);
});
test('R3-B throwing picker is bounded, no raw error or root leaks into status/audit', async t => {
  const h = harness(t, { pick: async () => { throw Error('secret hypothetical path'); } }), o = await h.begin(); h.bind(o);
  await assert.rejects(h.parent.selectScope(o, h.event)); assert.equal(h.gate.status().reason, 'selection_failed');
  assert(!JSON.stringify([h.gate.status(), h.audit]).includes('secret')); assert.equal(h.calls.metadata, 0);
});
test('R3-B exact four-file maximum is accepted without lowering the original body caps', async t => {
  const m = maximum(); m.relativeFiles = ['a.md', 'b.txt', 'src/c.js', 'src/d.py'];
  const h = harness(t, { maximum: m }), o = await h.begin(); h.bind(o);
  const dto = h.parent.consumeMetadataScope(o, await h.parent.selectScope(o, h.event));
  assert.equal(dto.relativeFiles.length, 4); assert.equal(dto.limits.files, 16); assert.equal(h.parent.state(o).actionsUsed, 1);
});
for (const kind of ['signal', 'expiry', 'maxFiles', 'extra']) test('R3-B injected selection detail is not authority: ' + kind, async t => {
  const h = harness(t, { detail: d => kind === 'signal' ? { ...d, signal: new AbortController().signal }
    : kind === 'expiry' ? { ...d, expiresAtMs: d.expiresAtMs + 1 } : kind === 'maxFiles' ? { ...d, maxFiles: 4 } : { ...d, approved: true } }), o = await h.begin(); h.bind(o);
  await assert.rejects(h.parent.selectScope(o, h.event)); assert.equal(h.calls.picker, 0); assert.equal(h.calls.metadata, 0);
  assert.equal(h.gate.status().reason, 'detail_invalid');
});
test('R3-B picker path accessor never executes', async t => {
  let getters = 0; const paths = ['placeholder']; Object.defineProperty(paths, '0', { enumerable: true, get() { getters++; throw Error('do not run'); } });
  const h = harness(t, { pick: async () => ({ canceled: false, filePaths: paths }) }), o = await h.begin(); h.bind(o);
  await assert.rejects(h.parent.selectScope(o, h.event)); assert.equal(getters, 0); assert.equal(h.calls.metadata, 0);
});
test('R3-B main revision accessor introduced after bind is rejected without executing it', async t => {
  const h = harness(t), o = await h.begin(); h.bind(o); let getters = 0;
  Object.defineProperty(h.revision, 'candidateRevision', { enumerable: true, get() { getters++; throw Error('do not run'); } });
  await assert.rejects(h.parent.selectScope(o, h.event)); assert.equal(getters, 0); assert.equal(h.calls.picker, 0);
});
