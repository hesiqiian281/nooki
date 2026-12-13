'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const memory = require('./local-code-snapshot');
const patch = require('./local-code-patch');
const sink = require('./local-code-artifact');
const file = (name, text) => ({ path: name, kind: 'file', bytes: Buffer.from(text) });
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const id = n => n.toString(16).padStart(48, '0');

function fixture(t, entries = [file('a.txt', 'old\n'), file('src/b.js', 'before')], options = {}) {
  const h = { mono: 1, wall: 1000 };
  h.project = memory.createSyntheticSnapshotForTest({ enabled: true, entries });
  h.info = memory.snapshotInfo(h.project);
  h.binding = { runId: 'a'.repeat(48), parentRef: 'b'.repeat(48), rootRef: 'c'.repeat(48),
    rootVersion: 'v1', recipientVersion: 'local-only', generation: 1 };
  h.store = sink.createOwnedArtifactStoreForTest({ enabled: true, ...options });
  t.after(() => h.store.close());
  h.session = patch.createSyntheticPatchSessionForTest({ enabled: true, snapshot: h.project, binding: h.binding,
    current: () => h.current ? h.current() : ({ snapshot: h.project, binding: { ...h.binding } }), store: h.store,
    deadline: 20, expiresAtMs: 1010000, clock: () => h.mono, wall: () => h.wall });
  h.meta = name => memory.entriesFor(h.project, h.info.rootDirRef, { recursiveFiles: true }).find(x => x.relativePath === name);
  h.modify = (name, text) => ({ operation: 'modify', relativePath: name,
    base: { identityRef: h.meta(name).identityRef, sha256: h.meta(name).sha256 }, afterText: text });
  h.create = (name, text) => ({ operation: 'create', relativePath: name, base: { expectedAbsent: true,
    parentRef: name.includes('/') ? memory.entriesFor(h.project, h.info.rootDirRef).find(x => x.relativePath === name.split('/').slice(0, -1).join('/'))?.ref : h.info.rootDirRef }, afterText: text });
  h.dto = files => ({ version: patch.VERSION, baseSnapshotRef: h.info.snapshotRef, files });
  h.candidate = () => h.session.propose(h.dto([h.modify(entries[0].path, 'new\n')]));
  return h;
}

test('default off has no store or candidate side effects and rejects fake brands', () => {
  assert.equal(sink.createOwnedArtifactStoreForTest(), null);
  assert.equal(patch.createSyntheticPatchSessionForTest(), null);
  assert.throws(() => sink.createOwnedArtifactStoreForTest({ enabled: 1 }), /store_invalid/);
  assert.equal(sink.isOwnedStore({ writeOnce() {} }), false);
});

test('complete multi-file artifact exports exact before/after bytes and never applies source', t => {
  const h = fixture(t);
  const dto = h.dto([h.modify('a.txt', 'new\n'), h.modify('src/b.js', 'after'), h.create('helper.py', 'print(1)\n')]);
  const candidate = h.session.propose(dto);
  dto.files[0].afterText = 'tampered';
  const preview = h.session.preview(candidate);
  assert.equal(preview.artifact.files.length, 3);
  assert.match(preview.artifact.diff, /--- \/dev\/null/);
  assert.match(preview.artifact.diff, /-old\n\+new\n/);
  const receipt = h.session.export(h.session.prepare(candidate), id(1));
  assert.equal(receipt.code, 'patch_export_verified');
  const actual = h.store.inspectForTest(receipt.artifactRef);
  assert.equal(hash(actual.bytes), receipt.sha256);
  assert.equal(actual.bytes.length, receipt.byteCount);
  const body = JSON.parse(actual.bytes);
  assert.equal(Buffer.from(body.files[0].before.base64, 'base64').toString(), 'old\n');
  assert.equal(Buffer.from(body.files[0].after.base64, 'base64').toString(), 'new\n');
  assert.equal(body.diffSha256, hash(Buffer.from(body.diff)));
  assert.equal(body.sourceModified, false);
  assert.equal(body.testsExecuted, false);
  assert.equal(h.meta('a.txt').sha256, hash(Buffer.from('old\n')));
  assert.ok(actual.path.startsWith(path.resolve(__dirname, '..', '.runtime-cache') + path.sep));
  assert.equal(h.store.status().pendingHandles, 0);
  assert.equal(receipt.appliedVerified, false);
  assert.equal(receipt.goalVerified, false);
  t.diagnostic(JSON.stringify({ artifact: path.relative(path.resolve(__dirname, '..'), actual.path).replaceAll('\\', '/'),
    sha256: receipt.sha256, byteCount: receipt.byteCount, cleanup: h.store.status().cleanup }));
});

test('CRLF, BOM and missing final LF survive the artifact and full diff', t => {
  const h = fixture(t, [file('a.txt', '\ufeffold\r\nlast')]);
  const candidate = h.session.propose(h.dto([h.modify('a.txt', '\ufeffnew\r\nend')]));
  const body = h.session.preview(candidate).artifact;
  assert.equal(Buffer.from(body.files[0].after.base64, 'base64').toString(), '\ufeffnew\r\nend');
  assert.ok(body.diff.includes('-\ufeffold\r\n'));
  assert.ok(body.diff.includes('+\ufeffnew\r\n'));
  assert.equal(body.diff.split('\\ No newline at end of file').length - 1, 2);
});

test('preview copies and copied JSON cannot become prepared or candidate capabilities', t => {
  const h = fixture(t), cap = h.candidate();
  const first = h.session.preview(cap); first.artifact.diff = 'changed';
  assert.notEqual(h.session.preview(cap).artifact.diff, 'changed');
  assert.throws(() => h.session.preview(JSON.parse(JSON.stringify(cap))), /candidate_invalid/);
  assert.throws(() => h.session.export({ source: 'synthetic-prepared-patch' }, id(1)), /candidate_invalid/);
});

test('one bad baseline rejects the complete proposal, without a partial candidate', t => {
  const h = fixture(t), bad = h.modify('src/b.js', 'after'); bad.base.sha256 = '0'.repeat(64);
  assert.throws(() => h.session.propose(h.dto([h.modify('a.txt', 'new'), bad])), /baseline_conflict/);
  assert.equal(h.session.status().candidates.length, 0);
  assert.equal(h.store.status().attempts, 0);
});

test('same content with different file/root identity is still a conflict', t => {
  const h = fixture(t), cap = h.candidate();
  const original = h.project;
  h.project = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [file('a.txt', 'old\n'), file('src/b.js', 'before')] });
  assert.throws(() => h.session.prepare(cap), /baseline_conflict/);
  h.project = original;
  assert.throws(() => h.session.preview(cap), /baseline_conflict/);
});

test('prepared candidate becomes unusable after baseline change; no file is created', t => {
  const h = fixture(t), ready = h.session.prepare(h.candidate());
  h.project = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [file('a.txt', 'parallel user edit')] });
  assert.throws(() => h.session.export(ready, id(1)), /baseline_conflict/);
  assert.equal(h.store.status().attempts, 0);
});

test('existing create target, wrong parent and case aliases are rejected', t => {
  for (const change of ['existing', 'parent', 'case']) {
    const h = fixture(t);
    const row = h.create(change === 'existing' ? 'a.txt' : change === 'case' ? 'A.txt' : 'new.txt', 'new');
    if (change === 'parent') row.base.parentRef = 'f'.repeat(48);
    assert.throws(() => h.session.propose(h.dto([row])), /baseline_conflict/);
  }
});

test('duplicates, unsupported effects, raw patch fields and secret paths are not silently filtered', t => {
  for (const kind of ['duplicate', 'delete', 'rename', 'patch', 'path', 'secret', 'surrogate']) {
    const h = fixture(t), item = h.modify('a.txt', 'new');
    const dto = h.dto([item]);
    if (kind === 'duplicate') dto.files.push({ ...item });
    if (kind === 'delete') item.operation = 'delete';
    if (kind === 'rename') item.to = 'else.txt';
    if (kind === 'patch') item.diff = '@@ attacker hunk';
    if (kind === 'path') item.relativePath = '../a.txt';
    if (kind === 'secret') item.afterText = 'FIXTURE_SECRET: fake';
    if (kind === 'surrogate') item.afterText = '\ud800';
    assert.throws(() => h.session.propose(dto), /patch_invalid/);
    assert.equal(h.session.status().candidates.length, 0);
  }
});

test('file, total-byte and file-count limits reject whole proposals', t => {
  let h = fixture(t);
  assert.throws(() => h.session.propose(h.dto([h.create('new.txt', 'x'.repeat(65537))])), /candidate_limit/);
  assert.throws(() => h.session.propose(h.dto([h.create('empty.txt', '')])), /candidate_limit/);
  h = fixture(t, [file('a.txt', 'a'.repeat(262144)), file('b.txt', 'b'.repeat(262144))]);
  assert.throws(() => h.session.propose(h.dto([h.modify('a.txt', 'c'.repeat(262144)), h.modify('b.txt', 'd')])), /candidate_limit/);
  h = fixture(t);
  assert.throws(() => h.session.propose(h.dto(Array.from({ length: 9 }, (_, i) => h.create(i+'.txt', 'x')))), /patch_invalid/);
});

test('model-shaped accessor arrays do not invoke user getters', t => {
  const h = fixture(t); let reads = 0;
  const rows = [h.modify('a.txt', 'new')];
  Object.defineProperty(rows, 0, { enumerable: true, get() { reads++; return h.modify('a.txt', 'new'); } });
  assert.throws(() => h.session.propose(h.dto(rows)), /patch_invalid/);
  assert.equal(reads, 0);
});

test('all proposal, preview and prepare actions share a finite session budget', t => {
  const h = fixture(t), cap = h.candidate();
  for (let i = 0; i < 29; i++) h.session.preview(cap);
  assert.throws(() => h.session.preview(cap), /limit_exhausted/);
});

test('prepare and export are one use; same request cannot write a second artifact', t => {
  const h = fixture(t), cap = h.candidate(), ready = h.session.prepare(cap);
  assert.throws(() => h.session.prepare(cap), /candidate_invalid/);
  h.session.export(ready, id(1));
  assert.throws(() => h.session.export(ready, id(2)), /candidate_invalid/);
  const second = h.session.prepare(h.candidate());
  assert.throws(() => h.session.export(second, id(1)), /request_replayed/);
  assert.equal(h.store.status().attempts, 1);
});

test('receipt JSON or another store cannot manufacture a verified receipt', t => {
  const h = fixture(t), bytes = Buffer.from('{"synthetic":true}');
  const receipt = h.store.writeOnce(id(1), bytes, () => {});
  const expected = { requestId: id(1), sha256: hash(bytes), byteCount: bytes.length };
  assert.equal(sink.verifyReceipt(h.store, receipt, expected), true);
  assert.equal(sink.verifyReceipt(h.store, JSON.parse(JSON.stringify(receipt)), expected), false);
  assert.equal(sink.verifyReceipt(h.store, receipt, { ...expected, sha256: '0'.repeat(64) }), false);
});

for (const fault of ['before_create', 'short_write', 'bad_readback', 'before_receipt']) {
  test('artifact fault '+fault+' stays unknown and never retries', t => {
    const h = fixture(t, undefined, { fault });
    const ready = h.session.prepare(h.candidate());
    assert.throws(() => h.session.export(ready, id(1)), /artifact_unknown/);
    assert.equal(h.session.status().candidates[0].state, 'artifact_unknown');
    assert.throws(() => h.session.export(ready, id(1)), /candidate_invalid/);
    assert.equal(h.store.status().attempts, 1);
    assert.equal(h.store.status().pendingHandles, 0);
    const row = h.store.lookup(id(1));
    assert.equal(row.bytesVerified, fault === 'before_receipt');
    if (fault === 'before_create') assert.equal(h.store.inspectForTest(row.artifactRef), null);
  });
}

test('failed close keeps cleanup pending until exact owned handle is closed, never re-exports', t => {
  const h = fixture(t, undefined, { fault: 'close_before' });
  assert.throws(() => h.session.export(h.session.prepare(h.candidate()), id(1)), /artifact_unknown/);
  assert.equal(h.session.status().cleanup, 'pending');
  assert.equal(h.store.status().pendingHandles, 1);
  assert.equal(h.store.close().cleanup, 'complete');
  assert.equal(h.session.status().candidates[0].state, 'artifact_unknown');
});

test('post-write cancellation withholds success but does not pretend no artifact was written', t => {
  let h;
  h = fixture(t, undefined, { afterWriteForTest: () => h.session.cancel() });
  assert.throws(() => h.session.export(h.session.prepare(h.candidate()), id(1)), /artifact_unknown/);
  const observed = h.store.lookup(id(1));
  assert.equal(observed.bytesVerified, true);
  assert.ok(h.store.inspectForTest(observed.artifactRef).bytes.length > 0);
  assert.equal(h.session.status().stopReason, 'cancelled');
});

test('post-write baseline failure stays revoked when the old snapshot is restored', t => {
  let h, original;
  h = fixture(t, undefined, { afterWriteForTest: () => { h.project = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [file('a.txt', 'changed')] }); } });
  original = h.project;
  const cap = h.candidate();
  assert.throws(() => h.session.export(h.session.prepare(cap), id(1)), /artifact_unknown/);
  h.project = original;
  assert.throws(() => h.session.preview(cap), /baseline_conflict/);
});

test('artifact changed by the final fault hook cannot obtain a stale verified receipt', t => {
  let h;
  h = fixture(t, undefined, { afterWriteForTest: () => {
    const row = h.store.lookup(id(1));
    const target = h.store.inspectForTest(row.artifactRef).path;
    assert.ok(target.startsWith(path.resolve(__dirname, '..', '.runtime-cache') + path.sep));
    fs.writeFileSync(target, Buffer.from('tampered'), { flag: 'r+' });
  } });
  assert.throws(() => h.session.export(h.session.prepare(h.candidate()), id(1)), /artifact_unknown/);
  assert.notEqual(h.store.lookup(id(1)).state, 'artifact_write_verified');
});

test('unexpected async hook is unknown and cleanup tracks the actual pending promise', async t => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const h = fixture(t, undefined, { afterWriteForTest: () => pending });
  try {
    assert.throws(() => h.session.export(h.session.prepare(h.candidate()), id(1)), /artifact_unknown/);
    assert.equal(h.store.status().cleanup, 'pending');
    assert.equal(h.store.lookup(id(1)).cleanupPending, true);
    assert.throws(() => h.store.writeOnce(id(2), Buffer.from('new'), () => {}), /cleanup_pending/);
    assert.equal(h.store.status().attempts, 1);
  } finally { release(); await pending; await Promise.resolve(); }
  assert.equal(h.store.status().cleanup, 'complete');
  assert.equal(h.session.status().candidates[0].state, 'artifact_unknown');
});

test('eight creates, exact 64KiB create and exact total byte boundary are accepted', t => {
  let h = fixture(t);
  const cap = h.session.propose(h.dto(Array.from({ length: 8 }, (_, i) => h.create(i+'.txt', 'x'.repeat(65536)))));
  assert.equal(h.session.preview(cap).artifact.files.length, 8);
  const result = h.session.export(h.session.prepare(cap), id(1));
  assert.equal(result.code, 'patch_export_verified');
  h = fixture(t, [file('a.txt', 'a'.repeat(262144))]);
  const exact = h.session.propose(h.dto([h.modify('a.txt', 'b'.repeat(262144))]));
  assert.equal(h.session.preview(exact).artifact.files[0].after.byteCount, 262144);
});

test('complete encoded artifact limit includes JSON escaping and diff bytes', t => {
  // U+0001/U+0002 expand to six-byte JSON escapes; TAB/CR only expand to two.
  const h = fixture(t, [file('a.txt', '\u0001'.repeat(262144))]);
  assert.throws(() => h.session.propose(h.dto([h.modify('a.txt', '\u0002'.repeat(262144))])), /candidate_limit/);
  assert.equal(h.session.status().candidates.length, 0);
  assert.equal(h.store.status().attempts, 0);
});

test('no-op edits and missing new parent reject whole multi-file proposals', t => {
  for (const invalid of ['noop', 'parent']) {
    const h = fixture(t);
    const bad = invalid === 'noop' ? h.modify('a.txt', 'old\n') : h.create('missing/new.txt', 'new');
    assert.throws(() => h.session.propose(h.dto([h.modify('src/b.js', 'after'), bad])), /patch_invalid|baseline_conflict/);
    assert.equal(h.session.status().candidates.length, 0);
  }
});

test('deadline, generation change and explicit close reject before artifact creation', t => {
  for (const change of ['deadline', 'generation', 'close']) {
    const h = fixture(t), ready = h.session.prepare(h.candidate());
    if (change === 'deadline') h.mono = 20;
    if (change === 'generation') h.binding.generation++;
    if (change === 'close') h.session.close();
    assert.throws(() => h.session.export(ready, id(1)), /expired|scope_changed|closed/);
    assert.equal(h.store.status().attempts, 0);
  }
});

test('revocation at final public export boundary downgrades internal success to unknown', t => {
  const h = fixture(t), ready = h.session.prepare(h.candidate());
  let checks = 0;
  h.current = () => {
    checks++;
    // Change only at the outer guarded publication check, after private receipt validation.
    if (checks === 6) h.binding.generation++;
    return { snapshot: h.project, binding: { ...h.binding } };
  };
  assert.throws(() => h.session.export(ready, id(1)), /scope_changed/);
  assert.equal(checks, 6);
  assert.equal(h.session.status().candidates[0].state, 'artifact_unknown');
  assert.equal(h.store.status().attempts, 1);
  assert.equal(h.store.lookup(id(1)).bytesVerified, true);
});

test('new code has no application, interpreter, network or source apply entry', () => {
  for (const name of ['local-code-patch.js', 'local-code-artifact.js']) {
    const text = fs.readFileSync(path.join(__dirname, name), 'utf8');
    assert.doesNotMatch(text, /require\(['"](?:electron|node:child_process|node:http|node:https|node:net)['"]\)/);
    assert.doesNotMatch(text, /\b(?:eval|exec|spawn)\s*\(/);
    assert.doesNotMatch(text, /require\(['"]\.\/main['"]\)/);
  }
});
