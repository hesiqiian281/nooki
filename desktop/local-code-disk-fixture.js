'use strict';

// CA5-1: cooperating, internally generated disk fixtures ONLY. No user-root API.
// lstat/realpath/seed hashes detect changes; they do NOT close hostile Windows races.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const memory = require('./local-code-snapshot');
const FIXTURES = new WeakMap(), RECEIPTS = new WeakMap();
const BASE = path.resolve(__dirname, '..', '.runtime-cache');
const LIMITS = Object.freeze({ files: 128, nodes: 256, depth: 8, fileBytes: 65536,
  seedBytes: 262144, readBytes: 524288, chunkBytes: 16384, openAttempts: 128 });
const FAULTS = new Set(['none', 'create_after_open', 'acquire_stat_failed', 'open_denied', 'short_read', 'read_after_chunk', 'read_count_unknown',
  'replace_file', 'stable_metadata_content', 'grow_after_chunk', 'truncate_after_chunk',
  'hardlink', 'late_hardlink', 'parent_junction', 'root_replaced', 'parent_replaced',
  'close_before', 'close_ack_lost', 'hold_read_ack', 'cancel_after_chunk', 'after_capture']);
const CODES = new Set(['arguments_invalid', 'fixture_invalid', 'path_denied', 'ambiguous_name',
  'limit_exhausted', 'source_unavailable', 'identity_changed', 'link_denied', 'baseline_conflict',
  'encoding_denied', 'content_withheld', 'read_failed', 'short_read', 'cleanup_pending',
  'close_ack_lost', 'cancelled', 'expired', 'clock_invalid', 'closed', 'request_replayed']);
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const token = () => crypto.randomBytes(24).toString('hex');
const clone = v => JSON.parse(JSON.stringify(v));
function fail(code) { const e = new Error(CODES.has(code) ? code : 'source_unavailable'); e.code = e.message; throw e; }
function own(handle) { const row = FIXTURES.get(handle); if (!row) fail('fixture_invalid'); return row; }
function exactOptions(v, keys) {
  return memory.dataObject(v) && Object.keys(v).every(k => keys.includes(k));
}
function seedCatalog(name) {
  const item = (p, b) => ({ path: p, bytes: Buffer.isBuffer(b) ? Buffer.from(b) : Buffer.from(b, 'utf8') });
  switch (name) {
    case 'workflow': return [item('a.txt', 'old\n'), item('b.txt', 'before')];
    case 'small': return [item('src/a.txt', Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from('alpha\r\n鲸鱼娘🙂\r\n')])),
      item('src/b.txt', 'x'.repeat(16382) + '🙂e\u0301\r\nend\n'), item('docs/info.md', '# synthetic only\n')];
    case 'empty': return [item('src/empty.txt', '')];
    case 'file-max': return [item('src/a.txt', Buffer.alloc(65536, 65))];
    case 'file-over': return [item('src/a.txt', Buffer.alloc(65537, 65))];
    case 'total-max': return Array.from({ length: 4 }, (_, i) => item('src/a' + i + '.txt', Buffer.alloc(65536, 65 + i)));
    case 'total-over': return [...seedCatalog('total-max'), item('src/extra.txt', 'x')];
    case 'files-max': return Array.from({ length: 128 }, (_, i) => item('src/a' + i + '.txt', 'x'));
    case 'files-over': return Array.from({ length: 129 }, (_, i) => item('src/a' + i + '.txt', 'x'));
    case 'nodes-max': return [...Array.from({ length: 127 }, (_, i) => item('d' + i + '/a.txt', 'x')), item('a.txt', 'x')];
    case 'nodes-over': return Array.from({ length: 128 }, (_, i) => item('d' + i + '/a.txt', 'x'));
    case 'depth-max': return [item('a/b/c/d/e/f/g/a.txt', 'depth\n')];
    case 'depth-over': return [item('a/b/c/d/e/f/g/h/a.txt', 'depth\n')];
    case 'bad-utf8': return [item('src/a.txt', Buffer.from([195, 40]))];
    case 'nul': return [item('src/a.txt', Buffer.from([65, 0, 66]))];
    case 'secret-marker': return [item('src/a.txt', 'FIXTURE_SECRET:synthetic-not-a-credential\n')];
    case 'denied-path': return [item('.env.local', 'synthetic only')];
    case 'bad-type': return [item('src/a.bin', 'synthetic only')];
    case 'case-alias': return [item('src/a.txt', 'a'), item('src/A.txt', 'b')];
    case 'nfc-alias': return [item('src/é.txt', 'a'), item('src/e\u0301.txt', 'b')];
    case 'duplicate': return [item('src/a.txt', 'a'), item('src/a.txt', 'b')];
    default: fail('arguments_invalid');
  }
}
function identity(stat) {
  if (typeof stat.dev !== 'bigint' || typeof stat.ino !== 'bigint' || stat.ino <= 0n) fail('source_unavailable');
  return { dev: stat.dev.toString(), ino: stat.ino.toString(), size: stat.size.toString(),
    mtimeNs: stat.mtimeNs.toString(), ctimeNs: stat.ctimeNs.toString() };
}
function sameObject(a, b) { return a.dev === b.dev && a.ino === b.ino; }
function sameFile(a, b) { return sameObject(a, b) && ['size', 'mtimeNs', 'ctimeNs'].every(k => a[k] === b[k]); }
function statPath(target) { return fs.lstatSync(target, { bigint: true }); }
function statFd(fd) { return fs.fstatSync(fd, { bigint: true }); }
function code(error) { return CODES.has(error?.code) ? error.code : 'source_unavailable'; }
function nativeFailure(row, error) {
  if (['EPERM', 'EACCES', 'ENOENT', 'EIO', 'EBADF', 'ENOSPC', 'EMFILE'].includes(error?.code)) row.nativeFailureCode = error.code;
}
function guard(row) {
  if (row.cancelled || row.signal.aborted) fail('cancelled');
  if (row.closing || row.closed) fail('closed');
  const a = row.clock(), b = row.wall();
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < row.mono || b < row.epoch) fail('clock_invalid');
  row.mono = a; row.epoch = b;
  if (a >= row.deadline || b * 1000 >= row.expiresAtMs) fail('expired');
  if (row.parentGuard && row.parentGuard() !== true) fail('source_unavailable');
  const c = row.clock(), d = row.wall();
  if (!Number.isFinite(c) || !Number.isFinite(d) || c < a || d < b) fail('clock_invalid');
  row.mono = c; row.epoch = d;
  if (row.cancelled || row.signal.aborted) fail('cancelled');
  if (c >= row.deadline || d * 1000 >= row.expiresAtMs) fail('expired');
}
function regular(stat, directory = false) {
  if (stat.isSymbolicLink()) fail('link_denied');
  if (!(directory ? stat.isDirectory() : stat.isFile())) fail('source_unavailable');
  if (!directory && stat.nlink !== 1n) fail('link_denied');
}
function checkChain(row, entry) {
  guard(row);
  // Known single-owner objects only. No recursive enumeration or caller paths.
  for (const relative of ['', ...entry.parents]) {
    const target = relative ? path.join(row.root, ...relative.split('/')) : row.root;
    const now = statPath(target); regular(now, true);
    if (!sameObject(identity(now), row.dirs.get(relative))) fail('identity_changed');
    if (fs.realpathSync(target) !== target) fail('link_denied');
  }
  const target = path.join(row.root, ...entry.path.split('/'));
  const now = statPath(target); regular(now);
  const observed = identity(now);
  if (row.fault === 'stable_metadata_content' && row.faultUsed && entry === row.entries[0]) {
    // Explicit metadata-observation fault ONLY. Real bytes are changed on disk;
    // this is not a claim that Windows restored identical nanosecond timestamps.
    observed.mtimeNs = entry.identity.mtimeNs; observed.ctimeNs = entry.identity.ctimeNs;
  }
  if (!sameFile(observed, entry.identity)) fail('identity_changed');
  return target;
}
function acquire(row, target, mode) {
  const lease = { fd: null, identity: null, state: 'reserved', nativeClosed: false, reading: mode === 'r', attempted: false };
  row.leases.push(lease); // ownership reserved before acquiring a native resource
  lease.fd = fs.openSync(target, mode);
  lease.state = 'open';
  row.peakHandles = Math.max(row.peakHandles, row.leases.filter(l => l.fd !== null && l.state !== 'closed').length);
  try {
    if (mode === 'r' && row.fault === 'acquire_stat_failed') fail('source_unavailable');
    const stat = statFd(lease.fd); regular(stat); lease.identity = identity(stat);
  } catch (error) {
    // This fresh fd has never left this synchronous acquisition or been closed.
    // A failed initial observation must not lose its reserved cleanup ownership.
    lease.attempted = true;
    try {
      row.nativeCloseCalls++; fs.closeSync(lease.fd); lease.nativeClosed = true; lease.state = 'closed';
    } catch { lease.state = 'unknown'; }
    throw error;
  }
  return lease;
}
function closeLease(row, lease, inject = true) {
  if (lease.fd === null || lease.state === 'closed') return;
  if (lease.state === 'unknown') return; // do not close a possibly reused numeric fd
  if (inject && lease.reading && !row.closeFaultUsed && row.fault === 'close_before') {
    row.closeFaultUsed = true; fail('cleanup_pending'); // known failure BEFORE native close
  }
  // For a known, not-yet-attempted close, verify the exact object again.
  if (lease.attempted || !lease.identity || !sameObject(identity(statFd(lease.fd)), lease.identity)) {
    lease.state = 'unknown'; fail('cleanup_pending');
  }
  lease.attempted = true;
  try {
    row.nativeCloseCalls++;
    fs.closeSync(lease.fd); lease.nativeClosed = true;
    if (inject && lease.reading && !row.closeFaultUsed && row.fault === 'close_ack_lost') {
      row.closeFaultUsed = true; lease.state = 'unknown'; fail('close_ack_lost');
    }
    lease.state = 'closed';
  } catch (error) { nativeFailure(row, error); lease.state = 'unknown'; throw error; }
}
function cleanup(row, inject = false) {
  if (row.busy) return;
  for (const lease of row.leases) if (lease.fd !== null && lease.state !== 'closed') {
    // Private observed native success can reconcile a lost higher-level ACK.
    if (!inject && lease.nativeClosed) { lease.state = 'closed'; continue; }
    try { closeLease(row, lease, inject); } catch { /* retain ownership / uncertainty */ }
  }
}
function mutateFixture(row) {
  const first = row.entries[0], target = path.join(row.root, ...first.path.split('/'));
  switch (row.fault) {
    case 'hardlink': fs.linkSync(target, path.join(row.root, 'owned-alias.txt')); break;
    case 'parent_junction': {
      const original = path.join(row.root, 'src'), held = path.join(row.root, 'held-src');
      fs.renameSync(original, held); fs.symlinkSync(held, original, 'junction'); break;
    }
    case 'root_replaced': {
      const held = row.root + '-held';
      if (path.dirname(held) !== BASE || !row.root.startsWith(BASE + path.sep + 'ca5-owned-')) fail('fixture_invalid');
      fs.renameSync(row.root, held); fs.mkdirSync(row.root); break;
    }
    case 'parent_replaced': {
      const original = path.join(row.root, 'src');
      fs.renameSync(original, path.join(row.root, 'held-src')); fs.mkdirSync(original); break;
    }
  }
}
function createOwnedCodeDiskFixtureForTest(options = {}) {
  if (!exactOptions(options, ['enabled', 'variant', 'fault', 'limits', 'deadline', 'expiresAtMs', 'clock', 'wall', 'signal', 'parentGuard'])) fail('arguments_invalid');
  const { enabled = false, variant = 'small', fault = 'none', limits = {}, deadline, expiresAtMs,
    clock = () => performance.now() / 1000, wall = () => Date.now() / 1000, signal = new AbortController().signal,
    parentGuard = null } = options;
  if (typeof enabled !== 'boolean') fail('arguments_invalid');
  if (!enabled) return null;
  if (!FAULTS.has(fault) || !exactOptions(limits, Object.keys(LIMITS)) || typeof clock !== 'function'
      || typeof wall !== 'function' || !(signal instanceof AbortSignal) || !Number.isFinite(deadline)
      || !Number.isSafeInteger(expiresAtMs) || expiresAtMs < 1 || parentGuard !== null && typeof parentGuard !== 'function') fail('arguments_invalid');
  const budget = Object.freeze({ ...LIMITS, ...limits });
  if (Object.entries(budget).some(([k, v]) => !Number.isSafeInteger(v) || v < 1 || v > LIMITS[k])) fail('arguments_invalid');
  const entries = seedCatalog(variant);
  // Validate names/collisions with CA2 BEFORE creating or reading any file.
  try { memory.createSyntheticSnapshotForTest({ enabled: true,
    entries: entries.map(e => ({ path: e.path, kind: 'file', bytes: Buffer.alloc(0) })) }); }
  catch (error) { fail(error.code === 'snapshot_invalid' ? 'ambiguous_name' : error.code); }
  const dirs = new Map([['', null]]);
  let bytes = 0;
  for (const entry of entries) {
    const parts = entry.path.split('/');
    if (parts.length > budget.depth || entry.bytes.length > budget.fileBytes) fail('limit_exhausted');
    entry.parents = Array.from({ length: parts.length - 1 }, (_, i) => parts.slice(0, i + 1).join('/'));
    for (const relative of entry.parents) dirs.set(relative, null);
    entry.sha256 = hash(entry.bytes); bytes += entry.bytes.length;
  }
  if (entries.length > budget.files || entries.length + dirs.size > budget.nodes || bytes > budget.seedBytes) fail('limit_exhausted');
  const mono = clock(), epoch = wall();
  if (!Number.isFinite(mono) || !Number.isFinite(epoch)) fail('clock_invalid');
  const row = { entries, dirs, budget, fault, variant, signal, clock, wall, mono, epoch, parentGuard,
    deadline: Math.min(deadline, mono + 120), expiresAtMs, cancelled: false, closing: false, closed: false,
    root: null, leases: [], phase: 'creating', reason: null, attempted: false, busy: false, pendingIO: 0,
    hold: null, release: null, releaseRequested: false, nativeFailureCode: null,
    faultUsed: false, closeFaultUsed: false, readBytes: 0, requestedBytes: 0,
    readBytesUnknown: false, unobservedReadUpperBound: 0,
    readCalls: 0, openAttempts: 0, nativeCloseCalls: 0, peakHandles: 0, createdFiles: 0, receipt: null,
    captureId: token(), manifestId: hash(Buffer.from(JSON.stringify(entries.map(e => [e.path, e.sha256, e.bytes.length])))) };
  const handle = Object.freeze({ source: 'owned-disk-fixture-v1' }); FIXTURES.set(handle, row);
  try {
    guard(row);
    const base = statPath(BASE); regular(base, true);
    if (fs.realpathSync(BASE) !== path.join(fs.realpathSync(path.dirname(BASE)), '.runtime-cache')) fail('link_denied');
    row.root = fs.mkdtempSync(path.join(BASE, 'ca5-owned-'));
    for (const relative of dirs.keys()) if (relative) {
      guard(row); fs.mkdirSync(path.join(row.root, ...relative.split('/')));
    }
    for (const entry of entries) {
      guard(row);
      const target = path.join(row.root, ...entry.path.split('/'));
      const lease = acquire(row, target, 'wx');
      try {
        if (fault === 'create_after_open') fail('source_unavailable');
        for (let offset = 0; offset < entry.bytes.length; offset += budget.chunkBytes) {
          guard(row);
          const length = Math.min(budget.chunkBytes, entry.bytes.length - offset);
          if (fs.writeSync(lease.fd, entry.bytes, offset, length, offset) !== length) fail('source_unavailable');
        }
        row.createdFiles++;
      } finally { closeLease(row, lease, false); }
      const stat = statPath(target); regular(stat); entry.identity = identity(stat);
    }
    // Unknown inventory is deliberately not enumerated or imported.
    guard(row);
    const unlistedBytes = Buffer.from('{"scripts":{"test":"do not execute"}}\n');
    const unlistedLease = acquire(row, path.join(row.root, 'unlisted-package.json'), 'wx');
    try {
      if (fs.writeSync(unlistedLease.fd, unlistedBytes, 0, unlistedBytes.length, 0) !== unlistedBytes.length) fail('source_unavailable');
      row.createdFiles++;
    } finally { closeLease(row, unlistedLease, false); }
    for (const relative of dirs.keys()) {
      const stat = statPath(relative ? path.join(row.root, ...relative.split('/')) : row.root);
      regular(stat, true); dirs.set(relative, identity(stat));
    }
    mutateFixture(row); guard(row); row.phase = 'ready';
  } catch (error) { nativeFailure(row, error); row.phase = 'failed'; row.reason = code(error); cleanup(row); }
  return handle; // even partial setup retains an inspectable cleanup owner
}
function readChunk(row, lease, buffer, offset, length, position) {
  guard(row);
  if (row.readBytes + length > row.budget.readBytes) fail('limit_exhausted');
  row.readCalls++; row.requestedBytes += length; row.pendingIO++;
  return new Promise((resolve, reject) => {
    let finished = false;
    const callback = (error, count) => {
      const finish = () => {
        if (finished) return;
        finished = true; row.pendingIO--;
        if (error) { nativeFailure(row, error); reject(new Error('read_failed')); } else resolve(count);
      };
      if (!row.faultUsed && row.fault === 'read_count_unknown') {
        row.faultUsed = true; count = undefined;
      }
      if (Number.isSafeInteger(count) && count >= 0 && count <= length) row.readBytes += count;
      else {
        row.readBytesUnknown = true; row.unobservedReadUpperBound += length;
        error = new Error('read_failed'); count = 0;
      }
      if (!row.faultUsed && !row.releaseRequested && row.fault === 'hold_read_ack') {
        row.faultUsed = true; row.hold = true; row.release = () => { row.hold = false; row.release = null; finish(); };
      } else finish();
    };
    try { fs.read(lease.fd, buffer, offset, length, position, callback); }
    catch (error) { callback(error, 0); }
  });
}
async function importOwnedCodeDiskFixtureForTest(handle) {
  if (arguments.length !== 1) fail('arguments_invalid');
  const row = own(handle);
  if (row.attempted) return { ok: false, code: 'request_replayed', snapshot: null, receipt: null };
  row.attempted = true;
  if (row.phase === 'failed') return { ok: false, code: row.reason, snapshot: null, receipt: null };
  row.busy = true; row.phase = 'importing';
  const captured = [];
  try {
    guard(row);
    for (const entry of row.entries) {
      const target = checkChain(row, entry);
      if (row.openAttempts >= row.budget.openAttempts) fail('limit_exhausted');
      row.openAttempts++;
      if (row.fault === 'open_denied') fail('read_failed');
      if (!row.faultUsed && row.fault === 'replace_file') {
        row.faultUsed = true; fs.renameSync(target, path.join(row.root, 'held-file.txt'));
        fs.writeFileSync(target, entry.bytes, { flag: 'wx' });
      }
      if (!row.faultUsed && row.fault === 'stable_metadata_content') {
        row.faultUsed = true;
        const bytes = Buffer.from(entry.bytes); if (bytes.length) bytes[bytes.length - 1] ^= 1;
        fs.writeFileSync(target, bytes);
      }
      const lease = acquire(row, target, 'r');
      try {
        const opened = statFd(lease.fd); regular(opened);
        if (!sameObject(identity(opened), entry.identity) || opened.size !== BigInt(entry.bytes.length)) fail('identity_changed');
        const baseline = identity(opened);
        for (let pass = 0; pass < 2; pass++) {
          const buffer = Buffer.alloc(entry.bytes.length);
          for (let offset = 0; offset < buffer.length;) {
            checkChain(row, entry);
            const length = Math.min(row.budget.chunkBytes, buffer.length - offset);
            let count;
            if (!row.faultUsed && row.fault === 'short_read') { row.faultUsed = true; count = await readChunk(row, lease, buffer, offset, 1, offset); fail('short_read'); }
            else count = await readChunk(row, lease, buffer, offset, length, offset);
            guard(row);
            if (count !== length) fail('short_read');
            offset += count;
            if (!row.faultUsed) {
              if (row.fault === 'read_after_chunk') { row.faultUsed = true; fail('read_failed'); }
              if (row.fault === 'cancel_after_chunk') { row.faultUsed = true; row.cancelled = true; guard(row); }
              if (row.fault === 'late_hardlink') { row.faultUsed = true; fs.linkSync(target, path.join(row.root, 'owned-alias.txt')); }
              if (row.fault === 'grow_after_chunk') { row.faultUsed = true; fs.appendFileSync(target, 'changed'); }
              if (row.fault === 'truncate_after_chunk') { row.faultUsed = true; fs.truncateSync(target, 0); }
            }
            const after = statFd(lease.fd); regular(after);
            if (!sameFile(identity(after), baseline)) fail('identity_changed');
          }
          if (hash(buffer) !== entry.sha256 || !buffer.equals(entry.bytes)) fail('baseline_conflict');
          if (pass === 0) captured.push({ path: entry.path, kind: 'file', bytes: buffer });
        }
        checkChain(row, entry); guard(row);
      } finally { closeLease(row, lease); }
    }
    guard(row);
    const snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries: captured });
    if (row.fault === 'after_capture') fail('source_unavailable');
    guard(row);
    const receipt = Object.freeze({ version: 'owned-disk-capture-v1', captureId: row.captureId,
      manifestId: row.manifestId, source: 'historical-owned-fixture', inventoryComplete: false,
      snapshotRef: memory.snapshotInfo(snapshot).snapshotRef, files: row.entries.length,
      capturedBytes: row.entries.reduce((sum, e) => sum + e.bytes.length, 0), physicalReadBytes: row.readBytes,
      readCalls: row.readCalls, openAttempts: row.openAttempts, productionReady: false,
      userRootAuthorized: false, windowsIsolationProven: false, appliedVerified: false, testsExecuted: false });
    row.receipt = receipt; row.phase = 'captured'; RECEIPTS.set(receipt, row);
    return { ok: true, code: 'owned_capture_verified', snapshot, receipt };
  } catch (error) {
    nativeFailure(row, error);
    row.reason = error?.message === 'read_failed' ? 'read_failed' : code(error); row.phase = 'failed';
    return { ok: false, code: row.reason, snapshot: null, receipt: null };
  } finally {
    row.busy = false;
    // Do not silently reconcile a failed close inside import; explicit close owns recovery.
    if (!row.leases.some(l => l.fd !== null && l.state !== 'closed')) cleanup(row);
  }
}
function ownedCodeDiskFixtureStatus(handle) {
  const row = own(handle), active = row.leases.filter(l => l.fd !== null && l.state !== 'closed');
  return { phase: row.phase, code: row.reason, attempted: row.attempted, closing: row.closing, closed: row.closed,
    readBytes: row.readBytes, readBytesUnknown: row.readBytesUnknown,
    physicalReadUpperBound: row.readBytes + row.unobservedReadUpperBound,
    requestedBytes: row.requestedBytes, readCalls: row.readCalls,
    openAttempts: row.openAttempts, createdFiles: row.createdFiles, nativeCloseCalls: row.nativeCloseCalls,
    peakHandles: row.peakHandles, pendingIO: row.pendingIO, heldReadAck: Boolean(row.hold),
    nativeFailureCode: row.nativeFailureCode, activeJobs: row.busy ? 1 : 0,
    openHandles: active.filter(l => l.state !== 'unknown').length, unknownHandles: active.filter(l => l.state === 'unknown').length,
    cleanup: row.busy || row.pendingIO || active.length ? 'pending' : 'complete',
    source: 'historical-owned-fixture', inventoryComplete: false, productionReady: false,
    physicalUserFilesystemReaderImplemented: false, mainAuthorizationBound: false, windowsAttributesVerified: false };
}
function closeOwnedCodeDiskFixtureForTest(handle) {
  const row = own(handle); row.closing = true;
  cleanup(row);
  const status = ownedCodeDiskFixtureStatus(handle);
  if (status.cleanup === 'complete') row.closed = true;
  return ownedCodeDiskFixtureStatus(handle);
}
function cancelOwnedCodeDiskFixtureForTest(handle) { own(handle).cancelled = true; return ownedCodeDiskFixtureStatus(handle); }
function releaseOwnedCodeDiskReadForTest(handle) {
  const row = own(handle);
  if (row.release) row.release(); else if (row.pendingIO) row.releaseRequested = true;
}
function inspectOwnedCodeDiskFixtureForTest(handle) {
  const row = own(handle);
  // Trusted test diagnostics, never a model tool. Exact self-created paths, no caller path.
  return { root: row.root, captureId: row.captureId, manifestId: row.manifestId,
    entries: row.entries.map(e => ({ relativePath: e.path, byteCount: e.bytes.length, sha256: e.sha256,
      identity: e.identity ? clone(e.identity) : null })), limits: clone(row.budget), deadline: row.deadline,
    expiresAtMs: row.expiresAtMs, fault: row.fault,
    metadataObservationInjected: row.fault === 'stable_metadata_content' };
}
function verifyOwnedCodeDiskReceiptForTest(handle, receipt) {
  const row = own(handle);
  if (row.reason) return false;
  try { guard(row); } catch (error) { row.reason = code(error); return false; }
  return RECEIPTS.get(receipt) === row && row.receipt === receipt && row.phase === 'captured'
    && !row.closed && !row.closing && !row.cancelled && !row.signal.aborted
    && ownedCodeDiskFixtureStatus(handle).cleanup === 'complete';
}
module.exports = Object.freeze({ createOwnedCodeDiskFixtureForTest, importOwnedCodeDiskFixtureForTest,
  ownedCodeDiskFixtureStatus, closeOwnedCodeDiskFixtureForTest, cancelOwnedCodeDiskFixtureForTest,
  releaseOwnedCodeDiskReadForTest, inspectOwnedCodeDiskFixtureForTest, verifyOwnedCodeDiskReceiptForTest, LIMITS });
