'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const wire = require('./local-code-channel');
const memory = require('./local-code-snapshot');
const { createOwnedArtifactStoreForTest } = require('./local-code-artifact');
const { createSyntheticCodeHostForTest } = require('./local-code-host');
const rid = n => n.toString(16).padStart(48, '0');
function fixture(t, fault = 'none', entries = [
  { path: 'a.txt', kind: 'file', bytes: Buffer.from('old\n') }, { path: 'b.txt', kind: 'file', bytes: Buffer.from('before') },
]) {
  const h = { mono: 1, wall: 1000, taken: 0, events: [], left: 30, live: null };
  h.binding = { runId: 'a'.repeat(48), parentRef: 'b'.repeat(48), rootRef: 'c'.repeat(48), rootVersion: 'v1',
    recipientVersion: 'local-only', generation: 1 };
  h.snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries });
  h.store = createOwnedArtifactStoreForTest({ enabled: true, fault });
  h.host = createSyntheticCodeHostForTest({ enabled: true, snapshot: h.snapshot, binding: h.binding, store: h.store,
    deadline: 20, expiresAtMs: 1010000, clock: () => h.mono, wall: () => h.wall,
    current: () => h.live ? h.live() : ({ snapshot: h.snapshot, binding: h.binding }),
    take: x => { h.taken++; return h.take ? h.take(x) : h.left-- > 0; },
    audit: x => { h.events.push(x); return h.audit ? h.audit(x) : true; } });
  t.after(() => h.host.close());
  let sequence = 0;
  h.raw = (operation, args = {}, n = ++sequence) => ({ version: wire.VERSION, binding: { ...h.binding }, requestId: rid(n), sequence: n,
    operation, arguments: args });
  h.send = (op, args) => { const r = h.raw(op, args); return wire.reply(wire.decode(h.host.execute(wire.encode(r))), r); };
  h.proposal = () => {
    const info = memory.snapshotInfo(h.snapshot), files = memory.entriesFor(h.snapshot, info.rootDirRef);
    return { version: 'local-code-patch-v1', baseSnapshotRef: info.snapshotRef, files: files.map((row, i) => ({
      operation: 'modify', relativePath: row.relativePath, base: { identityRef: row.identityRef, sha256: row.sha256 }, afterText: i ? 'after' : 'new\n',
    })) };
  };
  h.ready = () => {
    const ref = h.send('propose', { proposal: h.proposal() }).result.candidateRef;
    assert.equal(h.send('preview', { candidateRef: ref }).ok, true);
    return h.send('prepare', { candidateRef: ref }).result.preparedRef;
  };
  return h;
}
test('channel and host remain default off without touching arbitrary ports', () => {
  assert.equal(createSyntheticCodeHostForTest({ current: () => { throw Error(); } }), null);
  assert.throws(() => createSyntheticCodeHostForTest({ enabled: 1 }), /channel_invalid/);
});
test('joint list/read/literal search and full multi-file export preserve source and false goal flags', t => {
  const h = fixture(t), info = h.send('describe').result;
  const list = h.send('list', { dirRef: info.rootDirRef, pageSize: 64, cursor: null }).result;
  assert.equal(h.send('read', { fileRef: list.entries[0].ref, offset: 0, maxBytes: 16 }).result.text, 'old\n');
  assert.equal(h.send('search', { dirRef: info.rootDirRef, query: 'old', maxMatches: 1, cursor: null }).result.matches.length, 1);
  const r = h.send('export', { preparedRef: h.ready() });
  assert.equal(r.result.code, 'patch_export_verified'); assert.equal(r.goalVerified, false);
  assert.equal(r.appliedVerified, false); assert.equal(r.testsExecuted, false);
  assert.equal(h.taken, 8); assert.equal(h.events.length, 16);
  assert.equal(h.store.status().attempts, 1);
  assert.equal(memory.readSlice(h.snapshot, memory.entriesFor(h.snapshot, memory.snapshotInfo(h.snapshot).rootDirRef)[0].ref, 0, 16).text, 'old\n');
  assert.equal(h.send('query', { requestId: r.requestId }).result.outcome.state, 'reply_prepared');
});
for (const raw of ['{"x":1,"x":2}', '{ "x":1}', '{"x":1.0}', '{"x":-0}', '{"x":1e3}', '{"x":"\\u0061"}', '{"x":NaN}']) {
  test('noncanonical/duplicate transport is refused: '+raw, () => assert.throws(() => wire.decode(Buffer.from(raw)), /channel_invalid/));
}
test('bad UTF8, BOM, surrogates, oversized payload and data getters are rejected', () => {
  for (const bytes of [Buffer.from([0xff]), Buffer.from('\ufeff{}'), Buffer.from('{"x":"\\ud800"}'), Buffer.alloc(65537, 32)]) {
    assert.throws(() => wire.decode(bytes), /channel_invalid/);
  }
  let calls = 0;
  assert.throws(() => wire.encode({ get x() { calls++; return 1; } }), /channel_invalid/);
  assert.equal(calls, 0);
});
test('foreign scope refs cannot cross two hosts even with identical bytes and binding', t => {
  const a = fixture(t), b = fixture(t), desc = a.send('describe').result;
  assert.equal(b.send('list', { dirRef: desc.rootDirRef, pageSize: 2, cursor: null }).code, 'ref_invalid');
});
test('copied candidate and prepared references from another host are refused', t => {
  const a = fixture(t), b = fixture(t), ref = a.send('propose', { proposal: a.proposal() }).result.candidateRef;
  assert.equal(b.send('preview', { candidateRef: ref }).code, 'candidate_invalid');
  assert.equal(b.send('export', { preparedRef: a.ready() }).code, 'candidate_invalid');
});
test('preview is mandatory and full transport overflow cannot count as reviewed', t => {
  const h = fixture(t), p = h.proposal();
  p.files[0].afterText = '\u0001'.repeat(9000);
  const ref = h.send('propose', { proposal: p }).result.candidateRef;
  assert.equal(h.send('prepare', { candidateRef: ref }).code, 'candidate_invalid');
  assert.equal(h.send('preview', { candidateRef: ref }).code, 'payload_limit');
  assert.equal(h.send('prepare', { candidateRef: ref }).code, 'candidate_invalid');
});
test('bad base in second file refuses the whole joined proposal', t => {
  const h = fixture(t), p = h.proposal(); p.files[1].base.sha256 = '0'.repeat(64);
  assert.equal(h.send('propose', { proposal: p }).code, 'baseline_conflict');
  assert.equal(h.store.status().attempts, 0);
});
test('same request replay and out of order sequence never debit again', t => {
  const h = fixture(t), r = h.raw('describe');
  assert.equal(wire.decode(h.host.execute(wire.encode(r))).ok, true);
  assert.equal(wire.decode(h.host.execute(wire.encode(r))).code, 'request_replayed');
  r.requestId = rid(20); r.sequence = 20;
  assert.equal(wire.decode(h.host.execute(wire.encode(r))).code, 'sequence_invalid');
  assert.equal(h.taken, 1);
});
for (const change of ['cancel', 'expire', 'generation', 'snapshot', 'clock', 'closed']) {
  test('prepared export respects sticky original '+change, t => {
    const h = fixture(t), preparedRef = h.ready();
    if (change === 'cancel') h.host.cancel();
    if (change === 'expire') h.mono = 20;
    if (change === 'generation') h.binding.generation++;
    if (change === 'snapshot') h.snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [] });
    if (change === 'clock') h.mono = 0;
    if (change === 'closed') h.host.close();
    const r = h.send('export', { preparedRef });
    assert.equal(r.ok, false); assert.equal(h.store.status().attempts, 0); assert.equal(h.taken, 3);
  });
}
test('denied shared test debit cannot be replaced by resetting a component budget', t => {
  const h = fixture(t); h.left = 0;
  assert.equal(h.send('describe').code, 'parent_denied');
  h.left = 30;
  assert.equal(h.send('describe').code, 'parent_denied'); assert.equal(h.taken, 1);
});
test('reentrant take is busy and cannot start another action', t => {
  const h = fixture(t); let inner;
  h.take = () => { inner = wire.decode(h.host.execute(wire.encode(h.raw('describe', {}, 2)))); return true; };
  assert.equal(h.send('describe').ok, true); assert.equal(inner.code, 'busy'); assert.equal(h.taken, 1);
});
test('reserved audit refusal does not start a host action', t => {
  const h = fixture(t); h.audit = () => false;
  assert.equal(h.send('describe').code, 'audit_failed'); assert.equal(h.taken, 0);
});
test('post-export ACK loss withholds success and preserves unknown once-only evidence', t => {
  const h = fixture(t), preparedRef = h.ready();
  h.audit = r => !(r.operation === 'export' && r.stage === 'settled');
  const r = h.send('export', { preparedRef });
  assert.equal(r.code, 'audit_failed'); assert.equal(h.store.status().attempts, 1);
  assert.equal(h.host.status().outcomes.at(-1).state, 'artifact_unknown');
  assert.equal(h.host.status().outcomes.at(-1).bytesVerifiedAtStore, true);
  assert.match(h.host.status().outcomes.at(-1).artifactRef, /^[a-f0-9]{48}$/);
  assert.equal(h.send('export', { preparedRef }).ok, false); assert.equal(h.store.status().attempts, 1);
});
test('cancellation from final audit withholds exported result, never claims zero write', t => {
  const h = fixture(t), preparedRef = h.ready();
  h.audit = r => { if (r.operation === 'export' && r.stage === 'settled') h.host.cancel(); return true; };
  assert.equal(h.send('export', { preparedRef }).code, 'cancelled'); assert.equal(h.store.status().attempts, 1);
  assert.equal(h.host.status().outcomes.at(-1).state, 'artifact_unknown');
});
test('unexpected async debit retains actual pending until settlement', async t => {
  const h = fixture(t); let release;
  const pending = new Promise(resolve => { release = resolve; }); h.take = () => pending;
  try {
    assert.equal(h.send('describe').code, 'parent_denied');
    assert.equal(h.host.close().cleanup, 'pending'); assert.equal(h.host.status().pendingPorts, 1);
  } finally { release(true); await pending; await Promise.resolve(); }
  assert.equal(h.host.status().cleanup, 'complete'); assert.equal(h.taken, 1);
});
for (const fault of ['short_write', 'before_receipt', 'close_before']) {
  test('joined export '+fault+' is unknown and native pending cleanup is not green', t => {
    const h = fixture(t, fault);
    assert.equal(h.send('export', { preparedRef: h.ready() }).code, 'artifact_unknown');
    assert.equal(h.store.status().attempts, 1);
    if (fault === 'close_before') assert.equal(h.host.status().cleanup, 'pending');
    assert.equal(h.host.close().cleanup, 'complete');
    assert.equal(h.host.status().outcomes.at(-1).state, 'artifact_unknown');
  });
}
test('audit metadata contains no source, full path, binding or diff', t => {
  const h = fixture(t); h.send('export', { preparedRef: h.ready() });
  for (const row of h.events) assert.deepEqual(Object.keys(row).sort(), ['code', 'operation', 'requestId', 'sequence', 'stage']);
  assert.doesNotMatch(JSON.stringify(h.events), /old|before|after|base64|a\.txt|rootRef|parentRef/);
});

test('a dispatched invalid operation records withheld metadata rather than leaving an open audit row', t => {
  const h = fixture(t);
  assert.equal(h.send('describe', { extra: true }).code, 'arguments_invalid');
  assert.equal(h.events.at(-1).stage, 'withheld');
  assert.equal(h.events.at(-1).code, 'arguments_invalid');
});

test('throwing audit port reports finite audit failure without private exception text', t => {
  const h = fixture(t); h.audit = () => { throw Error('private/path secret'); };
  const r = h.send('describe');
  assert.equal(r.code, 'audit_failed'); assert.doesNotMatch(JSON.stringify(r), /private|secret/);
});

test('pending ACK is withheld until its real promise settles and does not refund the shared debit', async t => {
  const h = fixture(t); let release;
  const pending = new Promise(resolve => { release = resolve; });
  h.audit = r => r.stage === 'settled' ? pending : true;
  try {
    assert.equal(h.send('describe').code, 'audit_failed'); assert.equal(h.taken, 1);
    assert.equal(h.host.close().cleanup, 'pending');
  } finally { release(true); await pending; await Promise.resolve(); }
  assert.equal(h.host.status().cleanup, 'complete'); assert.equal(h.host.status().stopped, 'audit_failed');
});

test('discarded reply does not become proof of recipient delivery or permit another export', t => {
  const h = fixture(t), preparedRef = h.ready(), r = h.raw('export', { preparedRef });
  h.host.execute(wire.encode(r)); // simulate a dropped pipe reply after the host prepared it
  const query = h.send('query', { requestId: r.requestId });
  assert.equal(query.result.outcome.state, 'reply_prepared'); assert.equal(query.goalVerified, false);
  assert.equal(h.send('export', { preparedRef }).code, 'candidate_invalid'); assert.equal(h.store.status().attempts, 1);
});

test('same shared debit pays for describe, failed arguments, preview and export without refunds', t => {
  const h = fixture(t);
  const denied = h.send('describe', { bad: true }); assert.equal(denied.code, 'arguments_invalid');
  h.send('export', { preparedRef: h.ready() });
  assert.equal(h.taken, 5); assert.equal(h.left, 25); assert.equal(h.host.status().sequence, 5);
});

test('reply envelope rejects ok/error contradiction and retains synthetic non-instruction delivery', t => {
  const h = fixture(t), sent = h.raw('describe'), actual = wire.decode(h.host.execute(wire.encode(sent)));
  assert.equal(actual.dataIsNotInstruction, true);
  assert.equal(actual.delivery, 'synthetic-local-only');
  assert.throws(() => wire.reply({ ...actual, code: 'artifact_unknown' }, sent), /channel_invalid/);
  assert.throws(() => wire.reply({ ...actual, delivery: 'provider' }, sent), /channel_invalid/);
  assert.throws(() => wire.reply({ ...actual, dataIsNotInstruction: false }, sent), /channel_invalid/);
});

test('create proposal maps only this host public root ref to its private baseline parent', t => {
  const h = fixture(t), d = h.send('describe').result, p = h.proposal();
  p.files.push({ operation: 'create', relativePath: 'helper.py', base: { expectedAbsent: true, parentRef: d.rootDirRef }, afterText: 'print(1)\n' });
  const candidateRef = h.send('propose', { proposal: p }).result.candidateRef;
  assert.equal(h.send('preview', { candidateRef }).ok, true);
  const preparedRef = h.send('prepare', { candidateRef }).result.preparedRef;
  assert.equal(h.send('export', { preparedRef }).result.code, 'patch_export_verified');
});

test('raw internal and another host public parent references do not authorize create', t => {
  const a = fixture(t), foreign = a.send('describe').result.rootDirRef;
  for (const raw of [true, false]) {
    const h = fixture(t), d = h.send('describe').result;
    const parentRef = raw ? memory.snapshotInfo(h.snapshot).rootDirRef : foreign;
    assert.notEqual(parentRef, d.rootDirRef);
    const proposal = { version: 'local-code-patch-v1', baseSnapshotRef: d.snapshotRef, files: [
      { operation: 'create', relativePath: 'helper.py', base: { expectedAbsent: true, parentRef }, afterText: 'x' },
    ] };
    assert.equal(h.send('propose', { proposal }).code, 'baseline_conflict');
    assert.equal(h.store.status().attempts, 0);
  }
});

test('a listed public subdirectory ref also maps to the original private directory identity', t => {
  const h = fixture(t, 'none', [{ path: 'src/a.py', kind: 'file', bytes: Buffer.from('before') }]);
  const d = h.send('describe').result;
  const src = h.send('list', { dirRef: d.rootDirRef, pageSize: 64, cursor: null }).result.entries[0];
  const proposal = { version: 'local-code-patch-v1', baseSnapshotRef: d.snapshotRef, files: [
    { operation: 'create', relativePath: 'src/helper.py', base: { expectedAbsent: true, parentRef: src.ref }, afterText: 'x' },
  ] };
  assert.equal(h.send('propose', { proposal }).ok, true);
});
