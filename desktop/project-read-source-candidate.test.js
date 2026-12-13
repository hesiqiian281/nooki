'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createSourceCandidate, VERSION } = require('./project-read-source-candidate');
const parents = require('./project-read-local-parent'), body = require('./project-read-body-contract');
const contract = require('./project-read-copy-contract'), wire = require('./local-code-channel');
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function configuration(over = {}) {
  const window = new EventEmitter(), contents = new EventEmitter();
  contents.mainFrame = { parent: null, detached: false, processId: 3, routingId: 7, url: 'file:///r3d-own.html' };
  contents.isDestroyed = () => false; window.webContents = contents;
  window.isDestroyed = () => false; window.isVisible = () => true;
  const maximumScope = { rootPath: 'R:\\IndependentCopy\\sample', relativeFiles: ['a.js', 'README.md'],
    candidateRevision: VERSION, policyRevision: 'p', recipientRevision: 'r' };
  return { enabled: true, isPackaged: false, window, maximumScope, deniedRoots: ['R:\\Windows'],
    currentRevision: { candidateRevision: VERSION, policyRevision: 'p', recipientRevision: 'r', enabled: true },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [maximumScope.rootPath] }),
      showMessageBox: async () => ({ response: 1, checkboxChecked: false }) }, ...over };
}
function harness(t, config, parentOptions = {}) {
  const candidate = createSourceCandidate(config), app = new EventEmitter(), powerMonitor = new EventEmitter(), backend = new EventEmitter();
  const recipient = { kind: 'local-only', revision: 'r' }, policy = { revision: 'p', contractVersion: contract.VERSION, deniedRoots: config.deniedRoots, limits: {} };
  const current = { backend, recipient, policyRevision: 'p', enabled: true, locked: false, active: true };
  const parent = parents.createLocalCopyParent({ enabled: true, window: config.window, pageURL: config.window.webContents.mainFrame.url,
    app, powerMonitor, backend, recipient, policy, ...parentOptions, current: candidate.guardCurrent(() => current), bodyProfile: body.createBodyReadProfile({ enabled: true }),
    chooseSource: candidate.sourceGate.chooseSource, confirmMetadata: candidate.confirmMetadata, confirmBody: candidate.confirmBody,
    appendAudit: async r => ({ version: 'local-copy-parent-ack-v1', runId: r.runId, sequence: r.sequence,
      digest: crypto.createHash('sha256').update(wire.encode(r)).digest('hex') }) });
  t.after(async () => { parent.dispose(); candidate.sourceGate.dispose(); await candidate.sourceGate.settled(); await parent.settled(); });
  const event = { sender: config.window.webContents, senderFrame: config.window.webContents.mainFrame };
  return { candidate, parent, event, begin: async () => { const d = parent.descriptor();
    const owner = await parent.begin(event, { intentVersion: d.intentVersion, documentRef: d.documentRef, operation: d.operation });
    candidate.sourceGate.bind({ parent, owner, event }); return owner; } };
}
test('R3-D assembly default off is inert; packaged rejects before root getter', () => {
  assert.equal(createSourceCandidate(), null);
  assert.equal(createSourceCandidate({ enabled: false, get dialog() { throw Error('not accessed'); }, get maximumScope() { throw Error('not accessed'); } }), null);
  assert.throws(() => createSourceCandidate({ enabled: true, isPackaged: true, get maximumScope() { throw Error('root accessed'); } }), /source_candidate_invalid/);
});
test('R3-D construction never opens a dialog, reads source metadata or starts a parent', () => {
  let calls = 0; const c = configuration({ dialog: { showOpenDialog() { calls++; }, showMessageBox() { calls++; } } });
  const candidate = createSourceCandidate(c); assert.equal(calls, 0); assert.equal(candidate.sourceGate.status().bindAttempted, false);
  assert.equal(candidate.sourceGate.status().nativeSourceIssued, false); assert(Object.isFrozen(candidate));
  const d = candidate.describe(); assert(Object.isFrozen(d)); assert.equal(d.realRootAuthorized, false);
  assert.equal(d.modelSlots, 0); assert.equal(d.selectedFiles, 2); assert.match(d.scopeDigest, /^[a-f0-9]{64}$/);
  assert(!JSON.stringify(d).includes('IndependentCopy')); assert(!JSON.stringify(d).includes('README.md'));
  assert(!Object.hasOwn(candidate, 'chooseSource')); assert(!Object.hasOwn(candidate, 'permit'));
});
for (const kind of ['enable-string', 'packaged-unknown', 'extra-authority', 'source-callback', 'wrong-version', 'stale-policy', 'stale-recipient',
  'disabled-revision', 'revision-getter', 'scope-getter', 'files-five', 'files-json', 'sensitive-name', 'protected-root', 'short-name', 'no-open-dialog', 'no-message-dialog', 'destroyed']) {
  test('R3-D invalid host assembly rejected before native dialog: ' + kind, () => {
    let calls = 0; const c = configuration(); c.dialog = { showOpenDialog() { calls++; }, showMessageBox() { calls++; } };
    if (kind === 'enable-string') c.enabled = 'true'; if (kind === 'packaged-unknown') delete c.isPackaged;
    if (kind === 'extra-authority') c.approved = true; if (kind === 'source-callback') c.chooseSource = () => {};
    if (kind === 'wrong-version') c.maximumScope.candidateRevision = 'old'; if (kind === 'stale-policy') c.currentRevision.policyRevision = 'changed';
    if (kind === 'stale-recipient') c.currentRevision.recipientRevision = 'changed'; if (kind === 'disabled-revision') c.currentRevision.enabled = false;
    if (kind === 'revision-getter') Object.defineProperty(c.currentRevision, 'enabled', { enumerable: true, get() { throw Error('accessor executed'); } });
    if (kind === 'scope-getter') Object.defineProperty(c.maximumScope, 'rootPath', { enumerable: true, get() { throw Error('accessor executed'); } });
    if (kind === 'files-five') c.maximumScope.relativeFiles = ['a.js', 'b.md', 'c.txt', 'd.py', 'e.js'];
    if (kind === 'files-json') c.maximumScope.relativeFiles = ['a.json']; if (kind === 'sensitive-name') c.maximumScope.relativeFiles = ['tokens.txt'];
    if (kind === 'protected-root') c.maximumScope.rootPath = 'R:\\Windows\\copy'; if (kind === 'short-name') c.maximumScope.rootPath = 'R:\\INDEPE~1\\sample';
    if (kind === 'no-open-dialog') delete c.dialog.showOpenDialog; if (kind === 'no-message-dialog') delete c.dialog.showMessageBox;
    if (kind === 'destroyed') c.window.isDestroyed = () => true;
    assert.throws(() => createSourceCandidate(c), error => /source_(?:candidate|scope|configuration)_invalid/.test(error.message)); assert.equal(calls, 0);
  });
}
test('R3-D digest changes for exact files, root, policy and exclusions without granting authority', () => {
  const original = createSourceCandidate(configuration()).describe().scopeDigest;
  assert.equal(createSourceCandidate(configuration()).describe().scopeDigest, original);
  for (const kind of ['file', 'root', 'policy', 'denied']) {
    const c = configuration(); if (kind === 'file') c.maximumScope.relativeFiles = ['b.js'];
    if (kind === 'root') c.maximumScope.rootPath = 'R:\\IndependentCopy\\other';
    if (kind === 'policy') c.currentRevision.policyRevision = c.maximumScope.policyRevision = 'p2';
    if (kind === 'denied') c.deniedRoots.push('R:\\Private');
    assert.notEqual(createSourceCandidate(c).describe().scopeDigest, original);
  }
});
test('R3-D original parent confirms source before frozen picker then separate metadata dialog', async t => {
  const calls = [], c = configuration(); c.dialog.showOpenDialog = async (w, o) => { calls.push(['pick', w, o]); return { canceled: false, filePaths: ['r:\\independentcopy\\SAMPLE'] }; };
  c.dialog.showMessageBox = async (w, o) => { calls.push([o.title === '本次副本来源范围' ? 'source' : 'metadata', w, o]); return { response: 1, checkboxChecked: false }; };
  const h = harness(t, c), digest = h.candidate.describe().scopeDigest;
  c.maximumScope.rootPath = 'R:\\Retargeted'; c.maximumScope.relativeFiles.push('more.py'); c.deniedRoots.push('R:\\Other');
  c.dialog.showOpenDialog = () => { throw Error('replacement called'); };
  const owner = await h.begin(), originalExpiry = h.parent.state(owner).expiresAtMs;
  const scope = await h.parent.selectScope(owner, h.event), dto = h.parent.consumeMetadataScope(owner, scope);
  assert.equal(dto.rootPath, 'R:\\IndependentCopy\\sample'); assert.deepEqual(dto.relativeFiles, ['README.md', 'a.js']);
  assert.equal(h.parent.state(owner).expiresAtMs, originalExpiry); assert.equal(h.parent.state(owner).actionsUsed, 1);
  assert.equal(h.parent.state(owner).modelSlots, 0); assert.equal(h.parent.state(owner).io.readBytes, 0);
  assert.deepEqual(calls.map(v => v[0]), ['source', 'pick', 'metadata']); assert(calls.every(v => v[1] === c.window));
  assert.deepEqual(calls[1][2].properties, ['openDirectory', 'dontAddToRecent']); assert.equal(calls[1][2].defaultPath, dto.rootPath);
  assert(!Object.hasOwn(calls[1][2], 'signal'));
  for (const index of [0, 2]) {
    assert.equal(calls[index][2].defaultId, 0); assert.equal(calls[index][2].cancelId, 0);
    assert(calls[index][2].detail.includes(digest)); assert(calls[index][2].detail.includes('不保证并发链接/移动')); assert(calls[index][2].detail.includes('README.md'));
  }
  assert(calls[0][2].detail.includes('目录选择器可能展示或访问目录信息'));
  await assert.rejects(h.parent.selectScope(owner, h.event)); assert.equal(calls.length, 3);
});
for (const kind of ['cancel', 'mismatch', 'revision', 'native-error']) test('R3-D native picker result has bounded failure and never retries: ' + kind, async t => {
  let opens = 0, confirms = 0; const c = configuration();
  c.dialog.showMessageBox = async () => { confirms++; return { response: 1, checkboxChecked: false }; };
  c.dialog.showOpenDialog = async () => { opens++; if (kind === 'native-error') throw Error('private source detail');
    if (kind === 'revision') c.currentRevision.candidateRevision = 'changed';
    return { canceled: kind === 'cancel', filePaths: kind === 'cancel' ? [] : [kind === 'mismatch' ? 'R:\\OtherCopy' : c.maximumScope.rootPath] }; };
  const h = harness(t, c), owner = await h.begin(); await assert.rejects(h.parent.selectScope(owner, h.event));
  assert.equal(opens, 1); assert.equal(confirms, 1); assert.equal(h.parent.state(owner).io.readBytes, 0);
  assert.equal(h.parent.state(owner).reason, kind === 'cancel' ? 'selection_cancelled' : 'selection_invalid');
  assert(!JSON.stringify(h.candidate.sourceGate.status()).includes('private source detail'));
  await assert.rejects(h.parent.selectScope(owner, h.event)); assert.equal(opens, 1);
});
test('R3-D cancel cannot settle a pending native picker or accept its late result', async t => {
  const pending = deferred(), entered = deferred(), c = configuration(); let confirms = 0;
  c.dialog.showOpenDialog = () => { entered.resolve(); return pending.promise; };
  c.dialog.showMessageBox = async () => { confirms++; return { response: 1, checkboxChecked: false }; };
  const h = harness(t, c), owner = await h.begin(), expiry = h.parent.state(owner).expiresAtMs;
  const operation = h.parent.selectScope(owner, h.event), rejected = assert.rejects(operation); await entered.promise;
  h.parent.cancel(owner); h.candidate.sourceGate.dispose(); assert.equal(h.candidate.sourceGate.status().cleanup, 'pending');
  assert.equal(h.parent.state(owner).cleanup, 'pending'); pending.resolve({ canceled: false, filePaths: [c.maximumScope.rootPath] });
  await rejected; await h.candidate.sourceGate.settled(); await h.parent.settled();
  assert.equal(h.candidate.sourceGate.status().cleanup, 'complete'); assert.equal(confirms, 1);
  assert.equal(h.parent.state(owner).io.readBytes, 0); assert.equal(h.parent.state(owner).expiresAtMs, expiry);
});
test('R3-D original body confirmation stays default deny and late approval is rejected', async () => {
  const c = configuration(), abort = new AbortController(); let shown;
  c.dialog.showMessageBox = async (_w, o) => { shown = o; abort.abort(); return { response: 1, checkboxChecked: false }; };
  const candidate = createSourceCandidate(c), detail = { signal: abort.signal, expiresAtMs: Date.now() + 10000,
    rootPath: c.maximumScope.rootPath, manifest: { selectedBytes: 4, files: [{ relative: 'a.js', byteCount: 4 }] },
    version: 'body-version', metadataDigest: 'metadata', bodyDigest: 'body' };
  const reply = await candidate.confirmBody(detail); assert.equal(reply.accepted, false); assert.equal(reply.bodyDigest, 'body');
  assert.equal(shown.defaultId, 0); assert.equal(shown.cancelId, 0); assert.equal(shown.signal, abort.signal);
  assert(shown.detail.includes(candidate.describe().scopeDigest));
  candidate.sourceGate.dispose(); await candidate.sourceGate.settled();
});
for (const key of ['candidateRevision', 'policyRevision', 'recipientRevision', 'enabled']) test('R3-D candidate change after selection retires same parent on polling: ' + key, async t => {
  const c = configuration(), h = harness(t, c), owner = await h.begin();
  await h.parent.selectScope(owner, h.event); const expiry = h.parent.state(owner).expiresAtMs;
  c.currentRevision[key] = key === 'enabled' ? false : 'changed';
  const state = h.parent.state(owner); assert.equal(state.reason, 'disabled'); assert.equal(state.io.readBytes, 0);
  assert.equal(state.actionsUsed, 1); assert.equal(state.expiresAtMs, expiry); assert.equal(state.modelSlots, 0);
});
test('R3-D wrapper cannot turn malformed or asynchronous current state into a valid parent', () => {
  const c = configuration(), candidate = createSourceCandidate(c), asyncState = Promise.resolve({ enabled: true });
  assert.throws(() => candidate.guardCurrent({}), /source_candidate_invalid/);
  assert.equal(candidate.guardCurrent(() => asyncState)(), asyncState);
  assert.deepEqual(candidate.guardCurrent(() => ({ enabled: true, forged: true }))(), { enabled: true, forged: true });
  candidate.sourceGate.dispose();
});
for (const timing of ['before', 'during']) test('R3-D changed candidate cannot approve body: ' + timing, async () => {
  const c = configuration(); let calls = 0;
  c.dialog.showMessageBox = async () => { calls++; c.currentRevision.candidateRevision = 'changed'; return { response: 1, checkboxChecked: false }; };
  const candidate = createSourceCandidate(c); if (timing === 'before') c.currentRevision.candidateRevision = 'changed';
  const d = { signal: new AbortController().signal, expiresAtMs: Date.now() + 10000, rootPath: c.maximumScope.rootPath,
    manifest: { selectedBytes: 0, files: [] }, version: 'body-version', metadataDigest: 'metadata', bodyDigest: 'body' };
  assert.equal((await candidate.confirmBody(d)).accepted, false); assert.equal(calls, timing === 'before' ? 0 : 1);
  candidate.sourceGate.dispose();
});
for (const kind of ['deny', 'close', 'malformed', 'extra-approval', 'checkbox', 'native-error', 'revision', 'cancel', 'hidden', 'wall-expired', 'mono-expired']) {
  test('R3-D2 source acknowledgement blocks picker and all source work: ' + kind, async t => {
    const c = configuration(); let opens = 0, confirms = 0, owner, h, wall = Date.now(), mono = 10;
    const clock = { wall: () => wall, mono: () => mono, set: () => ({}), clear: () => {} };
    c.dialog.showOpenDialog = () => { opens++; throw Error('must not open'); };
    c.dialog.showMessageBox = async (_w, d) => {
      confirms++; assert.equal(d.defaultId, 0); assert.equal(d.cancelId, 0);
      assert.equal(h.candidate.sourceGate.status().phase, 'confirming_source');
      assert.equal(h.parent.state(owner).actionsUsed, 1);
      if (kind === 'native-error') throw Error('private-path-must-not-leak');
      if (kind === 'revision') c.currentRevision.policyRevision = 'changed';
      if (kind === 'cancel') h.parent.cancel(owner);
      if (kind === 'hidden') c.window.isVisible = () => false;
      if (kind === 'wall-expired') wall += 60000;
      if (kind === 'mono-expired') mono += 60000;
      if (kind === 'malformed') return { approved: true };
      return { response: kind === 'deny' ? 0 : kind === 'close' ? -1 : 1,
        checkboxChecked: kind === 'checkbox', ...(kind === 'extra-approval' ? { approved: true } : {}) };
    };
    h = harness(t, c, { clock }); owner = await h.begin();
    const expiry = h.parent.state(owner).expiresAtMs;
    await assert.rejects(h.parent.selectScope(owner, h.event));
    const state = h.parent.state(owner); assert.equal(confirms, 1); assert.equal(opens, 0);
    assert.equal(state.io.readBytes, 0); assert.equal(state.actionsUsed, 1); assert.equal(state.modelSlots, 0); assert.equal(state.expiresAtMs, expiry);
    const reason = h.candidate.sourceGate.status().reason;
    if (['deny', 'close', 'malformed', 'extra-approval', 'checkbox'].includes(kind)) assert.equal(reason, 'source_not_approved');
    if (kind === 'native-error') assert.equal(reason, 'source_confirmation_failed');
    if (kind === 'revision') assert.equal(reason, 'revision_changed');
    const { sourceResult } = require('./project-read-source-result');
    assert(sourceResult(h.candidate.sourceGate.status()));
    assert(!JSON.stringify(h.candidate.sourceGate.status()).includes('private-path'));
    await assert.rejects(h.parent.selectScope(owner, h.event)); assert.equal(confirms, 1); assert.equal(opens, 0);
  });
}
test('R3-D2 pending source confirmation retains original jobs until late yes settles, never opens picker', async t => {
  const pending = deferred(), entered = deferred(), c = configuration(); let opens = 0;
  c.dialog.showMessageBox = () => { entered.resolve(); return pending.promise; };
  c.dialog.showOpenDialog = () => { opens++; };
  const h = harness(t, c), owner = await h.begin(), expiry = h.parent.state(owner).expiresAtMs;
  const running = h.parent.selectScope(owner, h.event), rejected = assert.rejects(running); await entered.promise;
  h.parent.cancel(owner); h.candidate.sourceGate.dispose();
  assert.equal(h.candidate.sourceGate.status().cleanup, 'pending'); assert.equal(h.parent.state(owner).cleanup, 'pending');
  pending.resolve({ response: 1, checkboxChecked: false }); await rejected;
  await h.candidate.sourceGate.settled(); await h.parent.settled();
  assert.equal(opens, 0); assert.equal(h.candidate.sourceGate.status().cleanup, 'complete');
  assert.equal(h.parent.state(owner).expiresAtMs, expiry); assert.equal(h.parent.state(owner).io.readBytes, 0);
});
test('R3-D candidate module has a fixed pure import closure and is absent from shipped boot/preload', () => {
  const fs = require('node:fs'), path = require('node:path');
  const { scanImports } = require('../scripts/lib/local-task-fixture-import-audit.cjs');
  const file = fs.readFileSync(path.join(__dirname, 'project-read-source-candidate.js'), 'utf8'), scan = scanImports(file);
  assert.deepEqual(scan.violations, []); assert.deepEqual(scan.imports.map(v => v.specifier).sort(),
    ['./local-code-channel', './project-read-copy-contract', './project-read-native-consent', './project-read-source-gate', 'node:crypto']);
  assert(!/process\.|node:fs|node:child_process|require\('electron'\)/.test(file));
  for (const name of ['main.js', 'preload.js', 'source-launch.js', 'tool-dispatcher.js']) {
    assert(!fs.readFileSync(path.join(__dirname, name), 'utf8').includes('project-read-source-candidate'));
  }
});
