'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const api = require('./local-code-parent');
const wire = require('./local-code-channel');
const memory = require('./local-code-snapshot');
const journal = require('./local-code-journal');
const cache = fs.mkdtempSync(path.resolve(__dirname, '..', '.runtime-cache', 'ca5-2-parent-evidence-'));
const evidence = [];
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
function make(t, options = {}) {
  const h = { mono: 10, epoch: 1000, controller: new AbortController() };
  h.binding = { runId: 'a'.repeat(48), parentRef: 'b'.repeat(48), rootRef: 'c'.repeat(48),
    rootVersion: 'owned-v1', recipientVersion: 'local-only', generation: 1 };
  h.parent = api.createOwnedDiskCodeParentForTest({ enabled: true,
    intent: { version: 'synthetic-code-intent-v1', operation: 'read-and-export-owned-disk' },
    binding: { ...h.binding }, current: () => h.current ? h.current() : { binding: h.binding },
    signal: h.controller.signal, deadline: 20, expiresAtMs: 1010000, clock: () => h.mono, wall: () => h.epoch, ...options });
  h.import = (overrides = {}) => h.job = api.importOwnedDiskCodeSourceForTest(h.parent,
    { requestId: 'd'.repeat(48), sequence: 1 }, { variant: 'workflow', fault: 'none', readBytes: 524288, ...overrides });
  t.after(async () => {
    api.releaseOwnedDiskCodeReadForTest(h.parent);
    if (h.job) await h.job;
    api.closeSyntheticCodeParent(h.parent);
    const state = api.closeSyntheticCodeParent(h.parent);
    assert.equal(state.cleanup, 'complete'); assert.equal(state.closed, true);
    const observed = api.inspectSyntheticCodeJournalForTest(h.parent);
    const audit = observed.bytes.toString('utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s));
    const source = api.inspectOwnedDiskCodeSourceForTest(h.parent);
    const files = source?.root ? source.entries.map(e => {
      const target = path.join(source.root, ...e.relativePath.split('/')), bytes = fs.readFileSync(target);
      return { path: path.relative(path.resolve(__dirname, '..'), target).replaceAll('\\', '/'),
        sha256: hash(bytes), seedSha256: e.sha256, byteCount: bytes.length };
    }) : [];
    evidence.push({ test: t.name, result: h.result || null, state, audit, files,
      journal: { path: path.relative(path.resolve(__dirname, '..'), observed.path).replaceAll('\\', '/'), sha256: hash(observed.bytes) } });
  });
  return h;
}
async function held(h) {
  const end = performance.now() + 1500;
  while (!api.syntheticCodeParentStatus(h.parent).sourceImport.disk?.heldReadAck) {
    if (performance.now() > end) throw Error('read_ack_not_held');
    await new Promise(r => setImmediate(r));
  }
}
function events(h) {
  return api.inspectSyntheticCodeJournalForTest(h.parent).bytes.toString('utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s));
}
after(() => {
  fs.writeFileSync(path.join(cache, 'cases.json'), JSON.stringify(evidence, null, 2)+'\n', { flag: 'wx' });
  process.stdout.write('CA52_PARENT_EVIDENCE='+path.relative(path.resolve(__dirname, '..'), cache).replaceAll('\\', '/')+'/cases.json\n');
});
test('disk parent default off; old memory intent cannot authorize disk import', () => {
  assert.equal(api.createOwnedDiskCodeParentForTest(), null);
  assert.throws(() => api.createSyntheticCodeParentForTest({ diskMode: true }), /parent_denied/);
  assert.throws(() => api.createOwnedDiskCodeParentForTest({ snapshot: {} }), /parent_denied/);
});
test('CD25 parent exists before import, consumes exactly one action, audits actual bytes before host attach', async t => {
  const h = make(t); assert.equal(api.inspectOwnedDiskCodeSourceForTest(h.parent), null);
  assert.throws(() => api.attachSyntheticCodeHostForTest(h.parent), /source_unavailable/);
  h.result = await h.import(); assert.equal(h.result.ok, true);
  let state = api.syntheticCodeParentStatus(h.parent);
  assert.equal(state.used, 1); assert.equal(state.sourceImport.io.readBytes, 20);
  assert.equal(state.deadline, 20); assert.equal(state.expiresAtMs, 1010000);
  const rows = events(h); assert.equal(rows.length, 2);
  assert.equal(rows[0].operation, 'import_source'); assert.equal(rows[0].actionsUsed, 0);
  assert.equal(rows[1].actionsUsed, 1); assert.equal(rows[1].io.readBytes, 20);
  assert.equal(rows[1].io.captureId, h.result.receipt.captureId);
  const host = api.attachSyntheticCodeHostForTest(h.parent);
  const request = { version: wire.VERSION, binding: h.binding, requestId: 'e'.repeat(48), sequence: 2, operation: 'describe', arguments: {} };
  assert.equal(wire.reply(wire.decode(host.execute(wire.encode(request))), request).ok, true);
  state = api.syntheticCodeParentStatus(h.parent); assert.equal(state.used, 2);
  assert.throws(() => h.import(), /request_replayed/);
});
for (const reason of ['cancel', 'expire', 'binding', 'closed']) {
  test('CD25 no fixture or reads when original parent rejects before import: '+reason, async t => {
    const h = make(t);
    if (reason === 'cancel') api.cancelSyntheticCodeParent(h.parent);
    if (reason === 'expire') h.mono = 20;
    if (reason === 'binding') h.binding.generation++;
    if (reason === 'closed') api.closeSyntheticCodeParent(h.parent);
    h.result = await h.import(); assert.equal(h.result.ok, false);
    assert.equal(api.inspectOwnedDiskCodeSourceForTest(h.parent), null);
    assert.equal(api.syntheticCodeParentStatus(h.parent).used, 0);
  });
}
test('CD25 bootstrap import does not grant a free describe above parent action limit', async t => {
  const h = make(t, { maxActions: 1 }); h.result = await h.import(); assert.equal(h.result.ok, true);
  const host = api.attachSyntheticCodeHostForTest(h.parent);
  const request = { version: wire.VERSION, binding: h.binding, requestId: 'e'.repeat(48), sequence: 2, operation: 'describe', arguments: {} };
  const result = wire.reply(wire.decode(host.execute(wire.encode(request))), request);
  assert.equal(result.ok, false); assert.equal(result.code, 'limit_exhausted');
  assert.equal(api.syntheticCodeParentStatus(h.parent).used, 1);
});
for (const [at, read] of [[1, 0], [2, 20]]) {
  test('CD26 original journal ACK failure at '+at+' preserves actual read facts and withholds snapshot', async t => {
    const h = make(t, { journalFault: 'before_ack', journalFailAt: at }); h.result = await h.import();
    assert.equal(h.result.code, 'audit_failed'); assert.equal(h.result.receipt, null);
    assert.equal(api.syntheticCodeParentStatus(h.parent).sourceImport.io.readBytes, read);
    assert.throws(() => api.attachSyntheticCodeHostForTest(h.parent), /audit_failed/);
    if (at === 2) assert.equal(events(h)[1].io.readBytes, 20);
  });
}
for (const fault of ['read_after_chunk', 'read_count_unknown', 'close_before', 'close_ack_lost']) {
  test('CD26/28 import failure '+fault+' stays withheld in audit and original cleanup owner', async t => {
    const h = make(t); h.result = await h.import({ fault });
    assert.equal(h.result.ok, false); assert.equal(h.result.receipt, null);
    const rows = events(h); assert.equal(rows.at(-1).stage, 'withheld');
    if (fault === 'read_count_unknown') assert.equal(rows.at(-1).io.readBytesUnknown, true);
    if (fault.startsWith('close_')) assert.equal(rows.at(-1).io.cleanupPending, true);
    assert.throws(() => api.attachSyntheticCodeHostForTest(h.parent), /source_unavailable/);
  });
}
for (const mode of ['cancel', 'expire', 'binding', 'close']) {
  test('CD28 parent '+mode+' during held read prevents publication and waits actual job settlement', async t => {
    const h = make(t); const job = h.import({ fault: 'hold_read_ack' }); await held(h);
    assert.equal(api.syntheticCodeParentStatus(h.parent).pendingSourceJobs, 1);
    if (mode === 'cancel') api.cancelSyntheticCodeParent(h.parent);
    if (mode === 'expire') h.mono = 20;
    if (mode === 'binding') h.binding.generation++;
    if (mode === 'close') assert.equal(api.closeSyntheticCodeParent(h.parent).cleanup, 'pending');
    api.releaseOwnedDiskCodeReadForTest(h.parent);
    h.result = await job; assert.equal(h.result.ok, false); assert.equal(h.result.receipt, null);
    const rows = events(h); assert.equal(rows.at(-1).stage, 'withheld');
    assert.ok(rows.at(-1).io.readBytes > 0);
    assert.equal(api.closeSyntheticCodeParent(h.parent).cleanup, 'complete');
  });
}
test('CD25 parent revalidates binding between source read chunks, without a fresh deadline', async t => {
  const h = make(t); const job = h.import({ fault: 'hold_read_ack' }); await held(h);
  h.current = () => ({ binding: { ...h.binding, recipientVersion: 'changed' } });
  api.releaseOwnedDiskCodeReadForTest(h.parent); h.result = await job;
  assert.equal(h.result.code, 'scope_changed');
  assert.equal(api.syntheticCodeParentStatus(h.parent).sourceImport.disk.readCalls, 1);
});
test('revocation during fixture setup retains a null-root owner without a cleanup diagnostic read', async t => {
  const h = make(t); let calls = 0;
  h.current = () => {
    if (++calls === 3) h.mono = 20;
    return { binding: h.binding };
  };
  h.result = await h.import(); assert.equal(h.result.code, 'expired');
  const source = api.inspectOwnedDiskCodeSourceForTest(h.parent);
  assert.equal(source.root, null);
  assert.equal(api.syntheticCodeParentStatus(h.parent).sourceImport.io.readBytes, 0);
  assert.equal(api.closeSyntheticCodeParent(h.parent).cleanup, 'complete');
});
test('import operation is audit-only, not a model channel operation or fabricated source declaration', () => {
  assert.equal(wire.OPS.includes('import_source'), false);
  assert.throws(() => wire.request({ version: wire.VERSION, binding: {}, sequence: 1,
    requestId: 'a'.repeat(48), operation: 'import_source', arguments: {} }));
  assert.equal(memory.createSyntheticSnapshotForTest(), null);
  const j = journal.createOwnedCodeJournalForTest({ enabled: true });
  try {
    assert.throws(() => j.append({ requestId: 'a'.repeat(48), sequence: 1, operation: 'import_source',
      stage: 'settled', code: 'synthetic_result', actionsUsed: 1, io: { readBytes: -1 } }), /audit_failed/);
  } finally { assert.equal(j.close().cleanup, 'complete'); }
});
