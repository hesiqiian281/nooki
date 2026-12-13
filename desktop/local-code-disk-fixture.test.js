'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const api = require('./local-code-disk-fixture');
const memory = require('./local-code-snapshot');
const scopes = require('./local-code-scope');
const BASE = path.resolve(__dirname, '..', '.runtime-cache');
const evidenceDirectory = fs.mkdtempSync(path.join(BASE, 'ca5-import-evidence-'));
const evidence = [];
const digest = b => crypto.createHash('sha256').update(b).digest('hex');
function fixture(t, options = {}) {
  const h = { mono: 10, epoch: 1000 };
  h.handle = api.createOwnedCodeDiskFixtureForTest({ enabled: true, deadline: 30, expiresAtMs: 1020000,
    clock: () => h.mono, wall: () => h.epoch, ...options });
  t.after(() => {
    api.releaseOwnedCodeDiskReadForTest(h.handle);
    const closed = api.closeOwnedCodeDiskFixtureForTest(h.handle);
    assert.equal(closed.cleanup, 'complete'); assert.equal(closed.pendingIO, 0);
    assert.equal(closed.activeJobs + closed.openHandles + closed.unknownHandles, 0);
    evidence.push({ note: 'fixture final cleanup', captureId: api.inspectOwnedCodeDiskFixtureForTest(h.handle).captureId,
      after: closed });
  });
  return h;
}
function record(h, result, note) {
  const info = api.inspectOwnedCodeDiskFixtureForTest(h.handle);
  const status = api.ownedCodeDiskFixtureStatus(h.handle);
  const files = [];
  if (info.root) for (const row of info.entries) {
    const target = path.join(info.root, ...row.relativePath.split('/'));
    // Never follow a fault-injected directory junction in the evidence collector.
    if (['parent_junction', 'root_replaced', 'parent_replaced'].includes(info.fault)) continue;
    if (!fs.existsSync(target)) continue;
    const bytes = fs.readFileSync(target);
    files.push({ path: path.relative(path.resolve(__dirname, '..'), target).replaceAll('\\', '/'),
      byteCount: bytes.length, sha256: digest(bytes), seedSha256: row.sha256,
      identity: row.identity, mutationExpected: info.fault !== 'none' });
  }
  evidence.push({ note, code: result.code, ok: result.ok, status, source: info, files,
    receipt: result.receipt ? JSON.parse(JSON.stringify(result.receipt)) : null });
}
async function rejected(h, expected) {
  const result = await api.importOwnedCodeDiskFixtureForTest(h.handle);
  record(h, result, expected);
  assert.equal(result.ok, false);
  assert.equal(result.code, expected, JSON.stringify(api.ownedCodeDiskFixtureStatus(h.handle)));
  assert.equal(result.snapshot, null); assert.equal(result.receipt, null);
  return result;
}
function memoryFiles(snapshot) {
  return memory.entriesFor(snapshot, memory.snapshotInfo(snapshot).rootDirRef, { recursiveFiles: true });
}
async function waitForPending(handle) {
  const end = performance.now() + 1500;
  while (!api.ownedCodeDiskFixtureStatus(handle).heldReadAck) {
    if (performance.now() > end) throw Error('owned_read_did_not_start');
    await new Promise(resolve => setImmediate(resolve));
  }
}
after(() => {
  fs.writeFileSync(path.join(evidenceDirectory, 'cases.json'), JSON.stringify({ version: 'ca5-1-owned-import-tests-v1',
    rows: evidence, productionReady: false, parentWorkflowIntegrated: false }, null, 2) + '\n', { flag: 'wx' });
  process.stdout.write('CA5_IMPORT_EVIDENCE=' + path.relative(path.resolve(__dirname, '..'), evidenceDirectory).replaceAll('\\', '/') + '/cases.json\n');
});

test('CD01 default is inert and rejects non-data accessors without touching filesystem', () => {
  const names = ['openSync', 'read', 'mkdirSync', 'mkdtempSync', 'writeFileSync', 'readdirSync'];
  const original = new Map(names.map(n => [n, fs[n]]));
  let calls = 0;
  try {
    for (const n of names) fs[n] = () => { calls++; throw Error('unexpected_fs'); };
    assert.equal(api.createOwnedCodeDiskFixtureForTest(), null);
    assert.equal(api.createOwnedCodeDiskFixtureForTest({ enabled: false }), null);
    assert.throws(() => api.createOwnedCodeDiskFixtureForTest({ get enabled() { throw Error('getter_called'); } }), /arguments_invalid/);
    assert.equal(calls, 0);
  } finally { for (const [name, value] of original) fs[name] = value; }
});
test('CD02 no root/path/entries/IO ports, arbitrary variants or weakened limits accepted', () => {
  for (const options of [{ root: 'C:/unknown' }, { path: '../x' }, { entries: [] }, { io: {} },
    { variant: 'C:/x' }, { enabled: 'true' }, { limits: { readBytes: 524289 } }, { limits: { chunkBytes: 0 } }]) {
    assert.throws(() => api.createOwnedCodeDiskFixtureForTest({ enabled: true, deadline: 10, expiresAtMs: 10000, ...options }), /arguments_invalid/);
  }
});
test('CD03 copied and foreign handles cannot create authority; receipt copying is invalid', async t => {
  const h = fixture(t), other = fixture(t, { variant: 'empty' });
  await assert.rejects(api.importOwnedCodeDiskFixtureForTest(JSON.parse(JSON.stringify(h.handle))), /fixture_invalid/);
  await assert.rejects(api.importOwnedCodeDiskFixtureForTest(h.handle, { path: 'src/a.txt' }), /arguments_invalid/);
  const result = await api.importOwnedCodeDiskFixtureForTest(h.handle); assert.equal(result.ok, true);
  assert.equal(api.verifyOwnedCodeDiskReceiptForTest(h.handle, result.receipt), true);
  assert.equal(api.verifyOwnedCodeDiskReceiptForTest(other.handle, result.receipt), false);
  assert.equal(api.verifyOwnedCodeDiskReceiptForTest(h.handle, JSON.parse(JSON.stringify(result.receipt))), false);
  record(h, result, 'private receipt');
});
test('CD04/05/13 actual multi-directory fixture imports twice-read byte-perfect historical memory only', async t => {
  const h = fixture(t); const result = await api.importOwnedCodeDiskFixtureForTest(h.handle);
  assert.equal(result.ok, true); const info = api.inspectOwnedCodeDiskFixtureForTest(h.handle);
  assert.equal(result.receipt.inventoryComplete, false);
  assert.equal(result.receipt.source, 'historical-owned-fixture');
  const rows = memoryFiles(result.snapshot); assert.equal(rows.length, info.entries.length);
  let total = 0;
  for (const row of rows) {
    const disk = fs.readFileSync(path.join(info.root, ...row.relativePath.split('/')));
    const pieces = [];
    for (let offset = 0; offset < disk.length;) {
      const part = memory.readSlice(result.snapshot, row.ref, offset, 16384);
      pieces.push(Buffer.from(part.text)); offset = part.endOffset;
    }
    assert.deepEqual(Buffer.concat(pieces), disk); assert.equal(row.sha256, digest(disk)); total += disk.length;
  }
  assert.equal(rows.some(r => r.relativePath === 'unlisted-package.json'), false);
  assert.equal(result.receipt.physicalReadBytes, total * 2);
  assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).peakHandles, 1);
  assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).cleanup, 'complete');
  assert.equal(rows.find(r => r.relativePath === 'src/a.txt').sha256, info.entries[0].sha256);
  record(h, result, 'byte-perfect BOM CRLF emoji and no unlisted read');
});
for (const [variant, expected] of [['denied-path', 'path_denied'], ['bad-type', 'path_denied'],
  ['case-alias', 'ambiguous_name'], ['nfc-alias', 'ambiguous_name'], ['duplicate', 'ambiguous_name'],
  ['file-over', 'limit_exhausted'], ['total-over', 'limit_exhausted'], ['files-over', 'limit_exhausted'],
  ['nodes-over', 'limit_exhausted'], ['depth-over', 'limit_exhausted']]) {
  test('CD06/15/16/18 preflight zero creates: ' + variant, () => {
    const original = fs.mkdtempSync; let creates = 0;
    fs.mkdtempSync = () => { creates++; throw Error('unexpected_create'); };
    try {
      assert.throws(() => api.createOwnedCodeDiskFixtureForTest({ enabled: true, variant,
        deadline: performance.now() / 1000 + 10, expiresAtMs: Date.now() + 10000 }), new RegExp(expected));
      assert.equal(creates, 0);
    } finally { fs.mkdtempSync = original; }
  });
}
for (const variant of ['empty', 'file-max', 'total-max', 'files-max', 'nodes-max', 'depth-max']) {
  test('CD15/16 exact supported boundary ' + variant, async t => {
    const h = fixture(t, { variant }), result = await api.importOwnedCodeDiskFixtureForTest(h.handle);
    assert.equal(result.ok, true); assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).cleanup, 'complete');
    const info = api.inspectOwnedCodeDiskFixtureForTest(h.handle);
    assert.equal(result.receipt.physicalReadBytes, info.entries.reduce((s, e) => s + 2 * e.byteCount, 0));
    if (variant === 'total-max') assert.equal(result.receipt.physicalReadBytes, 524288);
    if (variant === 'nodes-max') assert.equal(memory.snapshotInfo(result.snapshot).nodeCount, 256);
    record(h, result, variant);
  });
}
for (const [variant, expected] of [['bad-utf8', 'encoding_denied'], ['nul', 'encoding_denied'], ['secret-marker', 'content_withheld']]) {
  test('CD07/14 actual content read then withheld: ' + variant, async t => {
    const h = fixture(t, { variant }); await rejected(h, expected);
    assert.ok(api.ownedCodeDiskFixtureStatus(h.handle).readBytes > 0);
    assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).cleanup, 'complete');
  });
}
for (const [fault, expected] of [['replace_file', 'identity_changed'], ['stable_metadata_content', 'baseline_conflict'],
  ['grow_after_chunk', 'identity_changed'], ['truncate_after_chunk', 'identity_changed'], ['open_denied', 'read_failed'],
  ['short_read', 'short_read'], ['acquire_stat_failed', 'source_unavailable'],
  ['read_after_chunk', 'read_failed'], ['root_replaced', 'identity_changed'],
  ['parent_replaced', 'identity_changed'], ['after_capture', 'source_unavailable']]) {
  test('CD10/11/12/19 source/fault refusal retains no published snapshot: ' + fault, async t => {
    const h = fixture(t, { fault }); await rejected(h, expected);
    assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).cleanup, 'complete');
    const repeat = await api.importOwnedCodeDiskFixtureForTest(h.handle); assert.equal(repeat.code, 'request_replayed');
  });
}
test('CD19 partial setup after real open preserves cleanup owner', async t => {
  const h = fixture(t, { fault: 'create_after_open' });
  const status = api.ownedCodeDiskFixtureStatus(h.handle);
  assert.equal(status.phase, 'failed'); assert.equal(status.nativeCloseCalls, 1);
  assert.equal(status.cleanup, 'complete'); await rejected(h, 'source_unavailable');
});
test('CD15 physical budget rejects next read before overrun and charges actual bytes', async t => {
  const h = fixture(t, { variant: 'file-max', limits: { readBytes: 16384 } });
  await rejected(h, 'limit_exhausted');
  const status = api.ownedCodeDiskFixtureStatus(h.handle);
  assert.equal(status.readCalls, 1); assert.equal(status.readBytes, 16384); assert.equal(status.requestedBytes, 16384);
});
test('CD15 smaller chunk and open budget enforced without a hidden second attempt', async t => {
  const h = fixture(t, { limits: { chunkBytes: 7, openAttempts: 1 } });
  await rejected(h, 'limit_exhausted');
  const status = api.ownedCodeDiskFixtureStatus(h.handle);
  assert.equal(status.openAttempts, 1); assert.ok(status.readCalls > 2); assert.equal(status.cleanup, 'complete');
});
test('CD17 imported memory uses existing scoped one-use pagination and foreign cursor rejection', async t => {
  const h = fixture(t, { variant: 'files-max' }); const result = await api.importOwnedCodeDiskFixtureForTest(h.handle);
  assert.equal(result.ok, true);
  const binding = { runId: 'a'.repeat(48), parentRef: 'b'.repeat(48), rootRef: 'c'.repeat(48),
    rootVersion: 'owned-fixture-v1', recipientVersion: 'local-v1', generation: 1 };
  let sequence = 0;
  const scope = scopes.createSyntheticScopeForTest({ enabled: true, snapshot: result.snapshot, binding,
    current: () => ({ snapshot: result.snapshot, binding }), deadline: 30, expiresAtMs: 1020000, clock: () => 10, wall: () => 1000 });
  const list = (ref, cursor = null) => scope.execute({ version: scopes.VERSION, binding,
    requestId: (++sequence).toString(16).padStart(48, '0'), operation: 'list', arguments: { dirRef: ref, pageSize: 8, cursor } });
  const src = list(scope.describe().rootDirRef).result.entries[0].ref;
  const first = list(src); assert.equal(first.ok, true); assert.equal(first.result.entries.length, 8);
  const cursor = first.result.nextCursor;
  assert.ok(cursor); assert.equal(list(src, cursor).ok, true); assert.equal(list(src, cursor).code, 'cursor_invalid');
  const foreign = scopes.createSyntheticScopeForTest({ enabled: true, snapshot: result.snapshot, binding,
    current: () => ({ snapshot: result.snapshot, binding }), deadline: 30, expiresAtMs: 1020000, clock: () => 10, wall: () => 1000 });
  const foreignRoot = foreign.describe().rootDirRef;
  const fRequest = (ref, c) => ({ version: scopes.VERSION, binding, requestId: (++sequence).toString(16).padStart(48, '0'),
    operation: 'list', arguments: { dirRef: ref, pageSize: 8, cursor: c } });
  const foreignSrc = foreign.execute(fRequest(foreignRoot, null)).result.entries[0].ref;
  assert.equal(foreign.execute(fRequest(foreignSrc, first.result.nextCursor)).code, 'cursor_invalid');
  foreign.close();
  scope.close(); record(h, result, 'imported snapshot pagination');
});
test('CD24 repeated owned success/failure imports have actual settled IO and no open leases', async t => {
  for (let i = 0; i < 10; i++) {
    const h = fixture(t, { variant: 'small', fault: i % 2 ? 'read_after_chunk' : 'none' });
    const result = await api.importOwnedCodeDiskFixtureForTest(h.handle);
    assert.equal(result.ok, i % 2 === 0);
    const final = api.closeOwnedCodeDiskFixtureForTest(h.handle);
    assert.equal(final.cleanup, 'complete'); assert.equal(final.pendingIO, 0);
    assert.equal(final.activeJobs, 0); assert.equal(final.openHandles + final.unknownHandles, 0);
    assert.equal(final.nativeCloseCalls, final.createdFiles + final.openAttempts);
    record(h, result, 'bounded cycle ' + i);
  }
});
for (const fault of ['close_before', 'close_ack_lost']) {
  test('CD20 failed close withholding and exact owner reconciliation: ' + fault, async t => {
    const h = fixture(t, { fault }); await rejected(h, fault === 'close_before' ? 'cleanup_pending' : 'close_ack_lost');
    const pending = api.ownedCodeDiskFixtureStatus(h.handle); assert.equal(pending.cleanup, 'pending');
    assert.equal(pending.openHandles + pending.unknownHandles, 1);
    const closed = api.closeOwnedCodeDiskFixtureForTest(h.handle);
    assert.equal(closed.cleanup, 'complete'); assert.equal(closed.closed, true);
    assert.equal(closed.nativeCloseCalls - pending.nativeCloseCalls, fault === 'close_before' ? 1 : 0);
    assert.equal(api.closeOwnedCodeDiskFixtureForTest(h.handle).nativeCloseCalls, closed.nativeCloseCalls);
    evidence.push({ note: 'close reconciliation ' + fault, before: pending, after: closed });
  });
}
for (const event of ['cancel', 'close', 'expiry']) {
  test('CD21 cancel/close/expiry waits for actual read completion and held ACK: ' + event, async t => {
    const h = fixture(t, { fault: 'hold_read_ack' });
    const importing = api.importOwnedCodeDiskFixtureForTest(h.handle);
    await waitForPending(h.handle);
    const before = api.ownedCodeDiskFixtureStatus(h.handle);
    assert.equal(before.pendingIO, 1); assert.equal(before.cleanup, 'pending');
    if (event === 'cancel') api.cancelOwnedCodeDiskFixtureForTest(h.handle);
    if (event === 'close') api.closeOwnedCodeDiskFixtureForTest(h.handle);
    if (event === 'expiry') h.mono = 30;
    const during = api.ownedCodeDiskFixtureStatus(h.handle);
    assert.equal(during.cleanup, 'pending'); assert.equal(during.nativeCloseCalls, before.nativeCloseCalls);
    api.releaseOwnedCodeDiskReadForTest(h.handle);
    const result = await importing;
    assert.equal(result.ok, false); assert.equal(result.code, { cancel: 'cancelled', close: 'closed', expiry: 'expired' }[event]);
    assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).cleanup, 'complete');
    evidence.push({ note: 'inflight ' + event, before, during, after: api.ownedCodeDiskFixtureStatus(h.handle) });
    record(h, result, 'inflight ' + event);
  });
}
test('CD21 cancellation after the first delivered chunk has no further read/retry', async t => {
  const h = fixture(t, { fault: 'cancel_after_chunk' }); await rejected(h, 'cancelled');
  assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).readCalls, 1);
});
test('unknown delivered read count is withheld, not reported as zero physical reading', async t => {
  const h = fixture(t, { fault: 'read_count_unknown' }); await rejected(h, 'read_failed');
  const status = api.ownedCodeDiskFixtureStatus(h.handle);
  assert.equal(status.readBytesUnknown, true); assert.equal(status.readBytes, 0);
  assert.ok(status.physicalReadUpperBound > 0); assert.equal(status.readCalls, 1);
  assert.equal(status.physicalReadUpperBound, status.requestedBytes); assert.equal(status.cleanup, 'complete');
});
test('CD22 captured memory remains historical after exact owned disk changes', async t => {
  const h = fixture(t, { variant: 'empty' }); const result = await api.importOwnedCodeDiskFixtureForTest(h.handle);
  assert.equal(result.ok, true); const info = api.inspectOwnedCodeDiskFixtureForTest(h.handle);
  fs.writeFileSync(path.join(info.root, 'src/empty.txt'), 'new disk\n');
  assert.equal(memory.readSlice(result.snapshot, memoryFiles(result.snapshot)[0].ref, 0, 16).text, '');
  assert.equal(result.receipt.source, 'historical-owned-fixture'); assert.equal(result.receipt.userRootAuthorized, false);
  record(h, result, 'intentional post-capture fixture mutation');
});
test('CD23 same lease imports exactly once; close invalidates receipt, never recaptures', async t => {
  const h = fixture(t); const result = await api.importOwnedCodeDiskFixtureForTest(h.handle); assert.equal(result.ok, true);
  const reads = api.ownedCodeDiskFixtureStatus(h.handle).readCalls;
  assert.equal((await api.importOwnedCodeDiskFixtureForTest(h.handle)).code, 'request_replayed');
  api.closeOwnedCodeDiskFixtureForTest(h.handle);
  assert.equal(api.verifyOwnedCodeDiskReceiptForTest(h.handle, result.receipt), false);
  assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).readCalls, reads);
});
test('receipt cannot outlive frozen deadline or accept a clock rollback', async t => {
  const h = fixture(t); const result = await api.importOwnedCodeDiskFixtureForTest(h.handle); assert.equal(result.ok, true);
  h.mono = 30; assert.equal(api.verifyOwnedCodeDiskReceiptForTest(h.handle, result.receipt), false);
  h.mono = 9; assert.equal(api.verifyOwnedCodeDiskReceiptForTest(h.handle, result.receipt), false);
});
test('expiry/cancel/rollback before import do zero physical reads', async t => {
  for (const event of ['expire', 'cancel', 'rollback']) {
    const h = fixture(t);
    if (event === 'expire') h.epoch = 1020;
    if (event === 'cancel') api.cancelOwnedCodeDiskFixtureForTest(h.handle);
    if (event === 'rollback') h.mono = 9;
    await rejected(h, { expire: 'expired', cancel: 'cancelled', rollback: 'clock_invalid' }[event]);
    assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).readBytes, 0);
  }
});
test('closed fixture and already-aborted external signal cannot start reading', async t => {
  const h = fixture(t); api.closeOwnedCodeDiskFixtureForTest(h.handle); await rejected(h, 'closed');
  assert.equal(api.ownedCodeDiskFixtureStatus(h.handle).openAttempts, 0);
  const controller = new AbortController(); controller.abort();
  const aborted = fixture(t, { signal: controller.signal }); await rejected(aborted, 'cancelled');
  assert.equal(api.inspectOwnedCodeDiskFixtureForTest(aborted.handle).root, null);
  assert.equal(api.ownedCodeDiskFixtureStatus(aborted.handle).readCalls, 0);
});
test('default app entrypoints do not register or load the owned disk fixture capability', () => {
  for (const relative of ['desktop/main.js', 'desktop/preload.js', 'desktop/source-launch.js', 'engine/bot.py',
    'desktop/local-task-handlers.contract.js', 'engine/core/local_task_contract.json']) {
    assert.equal(fs.readFileSync(path.resolve(__dirname, '..', relative), 'utf8').includes('local-code-disk-fixture'), false, relative);
  }
});
for (const fault of ['hardlink', 'parent_junction', 'late_hardlink']) {
  test('CD08/09 actual owned Windows link refused, not a boolean declaration: ' + fault, async t => {
    const h = fixture(t, { fault }); await rejected(h, 'link_denied');
    const status = api.ownedCodeDiskFixtureStatus(h.handle);
    assert.equal(status.cleanup, 'complete'); assert.equal(status.phase, 'failed');
    if (fault !== 'late_hardlink') assert.equal(status.readBytes, 0);
    else assert.ok(status.readBytes > 0);
  });
}
