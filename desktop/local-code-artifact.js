'use strict';

// CA3 fixed-root test sink. Not a user-directory writer or production secure store.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const STORES = new WeakSet(), RECEIPTS = new WeakMap();
const ID = /^[a-f0-9]{48}$/, MAX_BYTES = 2097152;
const BASE = path.resolve(__dirname, '..', '.runtime-cache');
const FAULTS = new Set(['none', 'before_create', 'short_write', 'bad_readback', 'close_before', 'before_receipt']);
const CODES = new Set(['store_invalid', 'store_closed', 'export_replayed', 'artifact_limit', 'artifact_failed',
  'artifact_unknown', 'cleanup_pending']);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
class ArtifactError extends Error {
  constructor(code) {
    const safe = CODES.has(code) ? code : 'artifact_failed';
    super(safe); Object.defineProperty(this, 'code', { value: safe, enumerable: true });
  }
}
function fail(code) { throw new ArtifactError(code); }
function createOwnedArtifactStoreForTest({ enabled = false, fault = 'none', afterWriteForTest = null } = {}) {
  if (typeof enabled !== 'boolean') fail('store_invalid');
  if (!enabled) return null;
  if (!FAULTS.has(fault) || afterWriteForTest !== null && typeof afterWriteForTest !== 'function') fail('store_invalid');
  fs.mkdirSync(BASE, { recursive: true });
  const base = fs.lstatSync(BASE);
  const expected = path.join(fs.realpathSync(path.resolve(__dirname, '..')), '.runtime-cache');
  if (base.isSymbolicLink() || fs.realpathSync(BASE) !== expected) fail('store_invalid');
  const dir = fs.mkdtempSync(path.join(BASE, 'ca3-artifacts-'));
  const rows = new Map(), pending = new Map(), hooks = new Set();
  let closed = false;
  const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
  const view = row => ({ requestId: row.id, artifactRef: row.ref, sha256: row.sha256,
    byteCount: row.byteCount, state: row.state, bytesVerified: row.bytesVerified,
    cleanupPending: pending.size > 0 || hooks.size > 0 });
  const store = Object.freeze({
    writeOnce(id, bytes, guard) {
      if (closed) fail('store_closed');
      if (pending.size || hooks.size) fail('cleanup_pending');
      if (typeof id !== 'string' || !ID.test(id) || !Buffer.isBuffer(bytes) || typeof guard !== 'function') fail('store_invalid');
      if (rows.has(id)) fail('export_replayed');
      if (rows.size >= 16 || bytes.length > MAX_BYTES) fail('artifact_limit');
      const frozen = Buffer.from(bytes);
      const row = { id, ref: crypto.randomBytes(24).toString('hex'), sha256: hash(frozen),
        byteCount: frozen.length, state: 'started', bytesVerified: false, file: null };
      rows.set(id, row); // reserve once before any create; failure does not enable a retry
      let fd = null, identity = null;
      try {
        guard();
        if (fault === 'before_create') fail('artifact_failed');
        row.file = path.join(dir, row.ref + '.json');
        fd = fs.openSync(row.file, 'wx+', 0o600);
        identity = fs.fstatSync(fd);
        if (!identity.isFile() || identity.nlink !== 1) fail('artifact_failed');
        const count = fault === 'short_write' ? Math.max(0, frozen.length - 1) : frozen.length;
        if (fs.writeSync(fd, frozen, 0, count, 0) !== frozen.length) fail('artifact_unknown');
        fs.fsyncSync(fd);
        const before = fs.fstatSync(fd);
        if (!same(before, identity) || before.nlink !== 1 || before.size !== frozen.length) fail('artifact_unknown');
        const readback = Buffer.alloc(frozen.length);
        if (fs.readSync(fd, readback, 0, readback.length, 0) !== readback.length) fail('artifact_unknown');
        if (fault === 'bad_readback' && readback.length) readback[0] ^= 1;
        const after = fs.fstatSync(fd);
        if (!same(before, after) || before.size !== after.size || before.mtimeMs !== after.mtimeMs
            || after.nlink !== 1 || hash(readback) !== row.sha256) fail('artifact_unknown');
        row.bytesVerified = true;
        const hook = afterWriteForTest?.(); // trusted fault hook, never model-supplied
        if (hook && typeof hook.then === 'function') {
          const job = Promise.resolve(hook); hooks.add(job);
          job.then(() => hooks.delete(job), () => hooks.delete(job));
          fail('artifact_unknown'); // an unexpected async port is NOT a verified synchronous export
        }
        guard();
        const last = fs.fstatSync(fd), finalBytes = Buffer.alloc(frozen.length);
        if (!same(last, identity) || last.nlink !== 1 || last.size !== frozen.length
            || fs.readSync(fd, finalBytes, 0, finalBytes.length, 0) !== finalBytes.length
            || hash(finalBytes) !== row.sha256) {
          row.bytesVerified = false; fail('artifact_unknown');
        }
      } catch (error) {
        row.state = error instanceof ArtifactError ? error.code : 'artifact_unknown';
        throw new ArtifactError(row.state);
      } finally {
        if (fd !== null) {
          try {
            if (fault === 'close_before') fail('cleanup_pending');
            fs.closeSync(fd);
          } catch { pending.set(fd, identity); row.state = 'cleanup_pending'; }
        }
      }
      if (pending.size) fail('cleanup_pending');
      try {
        guard();
        if (fault === 'before_receipt') fail('artifact_unknown');
      } catch { row.state = 'artifact_unknown'; fail('artifact_unknown'); }
      row.state = 'artifact_write_verified';
      const receipt = Object.freeze(view(row));
      RECEIPTS.set(receipt, { store, row });
      return receipt;
    },
    lookup(id) { const row = rows.get(id); return row ? Object.freeze(view(row)) : null; },
    inspectForTest(ref) {
      const row = [...rows.values()].find(r => r.ref === ref);
      if (!row || !row.file) return null;
      // Only the exact file this store created, never an input pathname.
      return Object.freeze({ path: row.file, bytes: fs.readFileSync(row.file) });
    },
    status() { return { attempts: rows.size, pendingHandles: pending.size, pendingHooks: hooks.size,
      cleanup: pending.size || hooks.size ? 'pending' : 'complete',
      closed, physicalFilesystemSafetyVerified: false, productionReady: false }; },
    close() {
      closed = true;
      for (const [fd, identity] of pending) {
        try {
          const now = fs.fstatSync(fd);
          if (!identity || !same(now, identity)) continue; // never close a differently identified descriptor
          fs.closeSync(fd); pending.delete(fd);
        } catch (error) { if (error.code === 'EBADF') pending.delete(fd); }
      }
      return store.status(); // no file retry, rewrite, removal or source rollback
    },
  });
  STORES.add(store);
  return store;
}
function isOwnedStore(value) { return STORES.has(value); }
function verifyReceipt(store, receipt, expected) {
  const item = RECEIPTS.get(receipt);
  return Boolean(item && item.store === store && item.row.state === 'artifact_write_verified'
    && item.row.bytesVerified && item.row.id === expected.requestId
    && item.row.sha256 === expected.sha256 && item.row.byteCount === expected.byteCount
    && store.status().cleanup === 'complete');
}
module.exports = Object.freeze({ createOwnedArtifactStoreForTest, isOwnedStore, verifyReceipt, ArtifactError });
