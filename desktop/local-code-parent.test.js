'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const api = require('./local-code-parent');
const journalModule = require('./local-code-journal');
const memory = require('./local-code-snapshot');
const wire = require('./local-code-channel');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function fixture(t, { unattached = false, ...opts } = {}) {
  const h = { mono: 10, wall: 1000, controller: new AbortController(), sourceCalls: 0 };
  h.binding = { runId: 'a'.repeat(48), parentRef: 'b'.repeat(48), rootRef: 'c'.repeat(48),
    rootVersion: 'synthetic-v1', recipientVersion: 'local-only', generation: 1 };
  h.snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [
    { path: 'a.txt', kind: 'file', bytes: Buffer.from('old\n') }, { path: 'b.txt', kind: 'file', bytes: Buffer.from('before') },
  ] });
  h.originalSnapshot = h.snapshot;
  h.parent = api.createSyntheticCodeParentForTest({ enabled: true,
    intent: { version: 'synthetic-code-intent-v1', operation: 'read-and-export-synthetic' },
    snapshot: h.snapshot, binding: h.binding, current: () => {
      h.sourceCalls++; return h.current ? h.current() : { snapshot: h.snapshot, binding: h.binding };
    }, signal: h.controller.signal, deadline: 25, expiresAtMs: 1010000,
    clock: () => h.mono, wall: () => h.wall, ...opts });
  t.after(() => { api.closeSyntheticCodeParent(h.parent); api.closeSyntheticCodeParent(h.parent); });
  h.host = unattached ? null : api.attachSyntheticCodeHostForTest(h.parent);
  let sequence = 0;
  const bound = { ...h.binding };
  h.send = (operation, args = {}) => {
    sequence++;
    const r = { version: wire.VERSION, binding: bound, requestId: sequence.toString(16).padStart(48, '0'), sequence, operation, arguments: args };
    return wire.reply(wire.decode(h.host.execute(wire.encode(r))), r);
  };
  h.prefix = () => {
    h.info = h.send('describe').result;
    h.entries = h.send('list', { dirRef: h.info.rootDirRef, pageSize: 64, cursor: null }).result.entries;
    const read = h.send('read', { fileRef: h.entries[0].ref, offset: 0, maxBytes: 16 });
    assert.equal(read.result.text, 'old\n');
  };
  h.proposal = (text = 'new\n') => ({ version: 'local-code-patch-v1', baseSnapshotRef: h.info.snapshotRef,
    files: h.entries.map((r, i) => ({ operation: 'modify', relativePath: r.relativePath,
      base: { identityRef: r.identityRef, sha256: r.sha256 }, afterText: i ? 'after' : text })) });
  h.finish = proposal => {
    const proposed = h.send('propose', { proposal });
    if (!proposed.ok) return proposed;
    const candidateRef = proposed.result.candidateRef;
    const preview = h.send('preview', { candidateRef });
    if (!preview.ok) return preview;
    const prepared = h.send('prepare', { candidateRef });
    if (!prepared.ok) return prepared;
    return h.send('export', { preparedRef: prepared.result.preparedRef });
  };
  return h;
}
function checkedJournal(parent) {
  const observed = api.inspectSyntheticCodeJournalForTest(parent);
  assert.ok(observed.path.startsWith(path.resolve(__dirname, '..', '.runtime-cache') + path.sep));
  const lines = observed.bytes.toString('utf8').trimEnd().split('\n');
  let previous = '0'.repeat(64), used = 0;
  const rows = lines.filter(Boolean).map((line, i) => {
    const r = JSON.parse(line);
    assert.equal(r.index, i + 1); assert.equal(r.previousHash, previous); assert.ok(r.actionsUsed >= used);
    previous = hash(Buffer.from(line+'\n')); used = r.actionsUsed;
    assert.deepEqual(Object.keys(r).sort(), ['actionsUsed', 'auditVersion', 'code', 'index', 'operation', 'previousHash', 'requestId', 'sequence', 'stage']);
    return r;
  });
  return { ...observed, rows };
}
test('independent synthetic intent is default off; copied JSON and legacy parents cannot attach', () => {
  assert.equal(api.createSyntheticCodeParentForTest(), null);
  for (const fake of [{}, { source: 'synthetic-code-parent-v1' }, { approved: true }, { operation: 'run-fixed-fixture' }]) {
    assert.throws(() => api.attachSyntheticCodeHostForTest(fake), /parent_denied/);
  }
});
test('one branded parent owns all operations, immutable deadline and one attachment', t => {
  const h = fixture(t); h.prefix(); const r = h.finish(h.proposal());
  assert.equal(r.result.code, 'patch_export_verified');
  assert.equal(api.syntheticCodeParentStatus(h.parent).used, 7);
  assert.equal(api.syntheticCodeParentStatus(h.parent).deadline, 25);
  assert.throws(() => api.attachSyntheticCodeHostForTest(h.parent), /parent_denied/);
  assert.throws(() => api.attachSyntheticCodeHostForTest(JSON.parse(JSON.stringify(h.parent))), /parent_denied/);
  const done = api.closeSyntheticCodeParent(h.parent);
  assert.equal(done.cleanup, 'complete'); assert.equal(done.used, 7);
  assert.equal(done.applicationParentLedgerBound, false); assert.equal(done.runtimeAuthorizationIssued, false);
  const journal = checkedJournal(h.parent);
  assert.equal(journal.rows.length, 15); assert.equal(journal.rows.at(-1).stage, 'closing');
  assert.equal(journal.rows.at(-1).actionsUsed, 7);
  assert.doesNotMatch(journal.bytes.toString(), /a\.txt|b\.txt|old|before|base64|rootRef|parentRef/);
  t.diagnostic(JSON.stringify({ audit: path.relative(path.resolve(__dirname, '..'), journal.path).replaceAll('\\', '/'),
    sha256: hash(journal.bytes), bytes: journal.bytes.length, entries: journal.rows.length, actions: done.used, cleanup: done.cleanup }));
});
test('failed arguments consume the same parent budget and exhaustion never refunds', t => {
  const h = fixture(t, { maxActions: 2 });
  assert.equal(h.send('describe', { extra: true }).code, 'arguments_invalid');
  assert.equal(h.send('describe').ok, true);
  assert.equal(h.send('describe').ok, false);
  assert.equal(api.syntheticCodeParentStatus(h.parent).used, 2);
  assert.equal(h.send('describe').ok, false);
  assert.equal(api.closeSyntheticCodeParent(h.parent).cleanup, 'complete');
});
test('live source cannot resurrect a witnessed changed root or its authorization', t => {
  const h = fixture(t); h.prefix();
  const original = h.snapshot;
  h.snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [] });
  assert.equal(h.send('describe').ok, false);
  h.snapshot = original;
  assert.equal(h.send('describe').ok, false);
  assert.equal(api.syntheticCodeParentStatus(h.parent).used, 3);
});
test('parent cancellation inside the trusted source stops before a new debit', t => {
  const h = fixture(t);
  h.current = () => { h.controller.abort(); return { snapshot: h.snapshot, binding: h.binding }; };
  assert.equal(h.send('describe').ok, false); assert.equal(api.syntheticCodeParentStatus(h.parent).used, 0);
  assert.equal(api.closeSyntheticCodeParent(h.parent).cleanup, 'complete');
});
test('unexpected async source remains pending through close until actual settlement', async t => {
  const h = fixture(t); let release;
  const promise = new Promise(resolve => { release = resolve; }); h.current = () => promise;
  try {
    assert.equal(h.send('describe').ok, false);
    assert.equal(api.closeSyntheticCodeParent(h.parent).cleanup, 'pending');
    assert.equal(api.syntheticCodeParentStatus(h.parent).journal.closed, false);
  } finally { release(); await promise; await Promise.resolve(); }
  assert.equal(api.closeSyntheticCodeParent(h.parent).cleanup, 'complete');
});
test('a journal native close fault retains the handle; exact close later cannot repeat work', t => {
  const h = fixture(t, { journalFault: 'close_once' }); h.send('describe');
  const first = api.closeSyntheticCodeParent(h.parent);
  assert.equal(first.cleanup, 'pending'); assert.equal(first.journal.pendingHandles, 1);
  const after = api.closeSyntheticCodeParent(h.parent);
  assert.equal(after.cleanup, 'complete'); assert.equal(after.used, 1);
  assert.equal(checkedJournal(h.parent).rows.length, 3);
});
test('owned journal receipt cannot be forged, moved to another journal, or reused for a later append', t => {
  const a = journalModule.createOwnedCodeJournalForTest({ enabled: true }), b = journalModule.createOwnedCodeJournalForTest({ enabled: true });
  t.after(() => { a.close(); b.close(); });
  const raw = { requestId: 'd'.repeat(48), sequence: 1, operation: 'describe', stage: 'reserved', code: 'started', actionsUsed: 0 };
  const ack = a.append(raw);
  assert.equal(journalModule.verifyCodeJournalAck(a, ack, raw), true);
  assert.equal(journalModule.verifyCodeJournalAck(a, JSON.parse(JSON.stringify(ack)), raw), false);
  assert.equal(journalModule.verifyCodeJournalAck(b, ack, raw), false);
  assert.equal(journalModule.verifyCodeJournalAck(a, ack, { ...raw, operation: 'read' }), false);
  const settled = { ...raw, stage: 'settled', code: 'synthetic_result', actionsUsed: 1 };
  const last = a.append(settled);
  assert.equal(journalModule.verifyCodeJournalAck(a, ack, raw), false);
  a.close();
  assert.equal(journalModule.verifyCodeJournalAck(a, last, settled), false);
});
test('same-size tampering of an earlier line is detected before a second action', t => {
  const h = fixture(t); h.send('describe');
  const actual = api.inspectSyntheticCodeJournalForTest(h.parent);
  const changed = Buffer.from(actual.bytes); changed[0] ^= 1;
  fs.writeFileSync(actual.path, changed, { flag: 'r+' }); // exact self-owned journal, never a caller path
  assert.equal(h.send('describe').code, 'audit_failed');
  assert.equal(api.syntheticCodeParentStatus(h.parent).used, 1);
  assert.equal(api.closeSyntheticCodeParent(h.parent).cleanup, 'complete');
});

test('attachment options cannot inject a replacement take or audit implementation', t => {
  const h = fixture(t, { unattached: true });
  assert.throws(() => api.attachSyntheticCodeHostForTest(h.parent, { take: () => true, audit: () => true }), /parent_denied/);
  h.host = api.attachSyntheticCodeHostForTest(h.parent);
  assert.equal(h.send('describe').ok, true);
  assert.equal(api.syntheticCodeParentStatus(h.parent).used, 1);
});

test('source starts only after a recoverable parent exists; pending attachment cannot lose its cleanup owner', async t => {
  let calls = 0, release;
  const pending = new Promise(resolve => { release = resolve; });
  const snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [] });
  const binding = { runId: 'a'.repeat(48), parentRef: 'b'.repeat(48), rootRef: 'c'.repeat(48),
    rootVersion: 'v1', recipientVersion: 'local-only', generation: 1 };
  const parent = api.createSyntheticCodeParentForTest({ enabled: true, snapshot, binding,
    current: () => { calls++; return pending; }, signal: new AbortController().signal,
    intent: { version: 'synthetic-code-intent-v1', operation: 'read-and-export-synthetic' },
    deadline: 20, expiresAtMs: 1010000, clock: () => 1, wall: () => 1000 });
  t.after(() => api.closeSyntheticCodeParent(parent));
  assert.equal(calls, 0);
  try {
    assert.throws(() => api.attachSyntheticCodeHostForTest(parent), /source_unavailable/);
    assert.equal(api.closeSyntheticCodeParent(parent).cleanup, 'pending');
    assert.equal(api.syntheticCodeParentStatus(parent).pendingSourceJobs, 1);
  } finally { release(); await pending; await Promise.resolve(); }
  assert.equal(api.closeSyntheticCodeParent(parent).cleanup, 'complete');
});

test('failure after native journal open preserves an observable cleanup owner and never attaches a host', t => {
  const h = fixture(t, { unattached: true, journalFault: 'after_open' });
  const before = api.syntheticCodeParentStatus(h.parent);
  assert.equal(before.reason, 'audit_failed'); assert.equal(before.journal.failed, true);
  assert.equal(before.journal.pendingHandles, 1);
  assert.throws(() => api.attachSyntheticCodeHostForTest(h.parent), /audit_failed/);
  const after = api.closeSyntheticCodeParent(h.parent);
  assert.equal(after.cleanup, 'complete'); assert.equal(after.used, 0); assert.equal(after.attached, false);
});

const CASES = [
  'normal', 'unicode', 'crlf', 'bom', 'new_file', 'no_final_lf',
  'bad_second_base', 'duplicate_file', 'escape_path', 'secret_marker', 'unsupported_delete', 'wrong_parent',
  'stale_file_ref', 'cancel_before_proposal', 'expiry_before_proposal', 'generation_before_proposal',
  'scope_before_proposal', 'clock_before_proposal', 'budget_before_proposal', 'audit_reserved_short',
  'audit_reserved_readback', 'audit_settled_ack_lost', 'journal_close_pending', 'caller_drops_export_reply',
];
for (const [i, kind] of CASES.entries()) test(`CP-${String(i + 1).padStart(2, '0')} bounded synthetic parent/host task: ${kind}`, t => {
  const options = kind === 'budget_before_proposal' ? { maxActions: 3 }
    : kind === 'audit_reserved_short' ? { journalFault: 'short_write', journalFailAt: 7 }
      : kind === 'audit_reserved_readback' ? { journalFault: 'readback', journalFailAt: 7 }
        : kind === 'audit_settled_ack_lost' ? { journalFault: 'before_ack', journalFailAt: 14 }
          : kind === 'journal_close_pending' ? { journalFault: 'close_once' } : {};
  const h = fixture(t, options); h.prefix();
  let proposal = h.proposal({ unicode: '鲸鱼😀\n', crlf: 'new\r\n', bom: '\ufeffnew\n', no_final_lf: 'new' }[kind] || 'new\n');
  if (kind === 'new_file') proposal.files.push({ operation: 'create', relativePath: 'helper.py',
    base: { expectedAbsent: true, parentRef: h.info.rootDirRef }, afterText: 'print(1)\n' });
  if (kind === 'bad_second_base') proposal.files[1].base.sha256 = '0'.repeat(64);
  if (kind === 'duplicate_file') proposal.files.push(proposal.files[0]);
  if (kind === 'escape_path') proposal.files[0].relativePath = '../outside.txt';
  if (kind === 'secret_marker') proposal.files[0].afterText = 'FIXTURE_SECRET: synthetic';
  if (kind === 'unsupported_delete') proposal.files[0].operation = 'delete';
  if (kind === 'wrong_parent') proposal.files.push({ operation: 'create', relativePath: 'helper.py',
    base: { expectedAbsent: true, parentRef: 'f'.repeat(48) }, afterText: 'x' });
  if (kind === 'cancel_before_proposal') api.cancelSyntheticCodeParent(h.parent);
  if (kind === 'expiry_before_proposal') h.mono = 25;
  if (kind === 'generation_before_proposal') h.binding.generation++;
  if (kind === 'scope_before_proposal') h.snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [] });
  if (kind === 'clock_before_proposal') h.mono = 0;
  const result = kind === 'stale_file_ref' ? h.send('read', { fileRef: 'f'.repeat(48), offset: 0, maxBytes: 16 }) : h.finish(proposal);
  const positive = ['normal', 'unicode', 'crlf', 'bom', 'new_file', 'no_final_lf', 'journal_close_pending', 'caller_drops_export_reply'].includes(kind);
  assert.equal(result.ok, positive);
  if (positive) assert.equal(result.result.code, 'patch_export_verified');
  if (kind === 'audit_settled_ack_lost') {
    assert.equal(result.code, 'audit_failed');
    const state = api.syntheticCodeParentStatus(h.parent);
    assert.equal(state.host.outcomes.at(-1).state, 'artifact_unknown');
    assert.equal(state.host.outcomes.at(-1).bytesVerifiedAtStore, true);
  }
  if (kind === 'caller_drops_export_reply') {
    assert.equal(h.send('query', { requestId: result.requestId }).result.outcome.state, 'reply_prepared');
  }
  const first = api.closeSyntheticCodeParent(h.parent);
  if (kind === 'journal_close_pending') assert.equal(first.cleanup, 'pending');
  const final = api.closeSyntheticCodeParent(h.parent);
  assert.equal(final.cleanup, 'complete');
  assert.equal(final.runtimeAuthorizationIssued, false); assert.equal(result.goalVerified, false);
  const original = memory.snapshotInfo(h.originalSnapshot);
  const originalFiles = memory.entriesFor(h.originalSnapshot, original.rootDirRef);
  assert.equal(memory.readSlice(h.originalSnapshot, originalFiles[0].ref, 0, 16).text, 'old\n');
  assert.equal(memory.readSlice(h.originalSnapshot, originalFiles[1].ref, 0, 16).text, 'before');
  t.diagnostic(JSON.stringify({ id: `CP-${String(i + 1).padStart(2, '0')}`, kind, code: result.code,
    used: final.used, entries: final.journal.entries, auditFailed: final.journal.failed, cleanup: final.cleanup,
    patchExportVerified: positive, applicationParentLedgerBound: false, modelLoopVerified: false }));
});
