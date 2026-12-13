'use strict';

// CA4-2 cooperating-test journal only. No arbitrary pathname or production secure-store claim.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const wire = require('./local-code-channel');
const BASE = path.resolve(__dirname, '..', '.runtime-cache');
const JOURNALS = new WeakSet(), ACKS = new WeakMap();
const ID = /^[a-f0-9]{48}$/, MAX_RECORDS = 92, MAX_BYTES = 94208;
const FAULTS = new Set(['none', 'short_write', 'readback', 'before_ack', 'close_once', 'after_open']);
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
function fail() { const e = new Error('audit_failed'); e.code = 'audit_failed'; throw e; }
function validCopyEvent(e) {
  return wire.exact(e, ['contractVersion', 'selectionRef', 'manifestDigest', 'stage', 'expiresAtMs', 'localOnly'])
    && e.contractVersion === 'cooperative-local-copy-v1' && typeof e.selectionRef === 'string' && ID.test(e.selectionRef)
    && (e.manifestDigest === null || typeof e.manifestDigest === 'string' && /^[a-f0-9]{64}$/.test(e.manifestDigest))
    && ['selection_started', 'metadata_ready', 'approved', 'plan_consumed'].includes(e.stage)
    && (e.stage === 'selection_started' ? e.manifestDigest === null : e.manifestDigest !== null)
    && Number.isSafeInteger(e.expiresAtMs) && e.expiresAtMs > 0 && e.localOnly === true;
}
function validEvent(r) {
  if (r?.operation === 'cooperative_copy') return wire.exact(r, ['requestId', 'sequence', 'operation', 'stage', 'code', 'actionsUsed', 'copyEvent'])
    && typeof r.requestId === 'string' && ID.test(r.requestId) && Number.isInteger(r.sequence) && r.sequence >= 1 && r.sequence <= 30
    && Number.isInteger(r.actionsUsed) && r.actionsUsed >= 1 && r.actionsUsed <= 30
    && r.stage === 'recorded' && r.code === 'synthetic_result' && validCopyEvent(r.copyEvent);
  const native = r?.operation === 'native_source';
  const importing = r?.operation === 'import_source' || native;
  const keys = ['requestId', 'sequence', 'operation', 'stage', 'code', 'actionsUsed'];
  if (importing && r.stage !== 'reserved') keys.push('io');
  if (r?.stage === 'closing' && Object.hasOwn(r, 'nativeIO')) keys.push('nativeIO');
  if (!wire.exact(r, keys)
      || typeof r.requestId !== 'string' || !ID.test(r.requestId) || !Number.isInteger(r.sequence) || r.sequence < 0 || r.sequence > 30
      || !Number.isInteger(r.actionsUsed) || r.actionsUsed < 0 || r.actionsUsed > 30) return false;
  if (r.stage === 'closing') return r.operation === 'lifecycle' && r.code === 'closing'
    && (!Object.hasOwn(r, 'nativeIO') || validEvent({ requestId: r.requestId, sequence: 1, operation: 'native_source',
      stage: 'settled', code: 'synthetic_result', actionsUsed: r.actionsUsed, io: r.nativeIO }));
  if (importing && r.stage !== 'reserved') {
    if (!wire.exact(r.io, ['readBytes', 'readBytesUnknown', 'physicalReadUpperBound', 'readCalls', 'openAttempts', 'cleanupPending', 'captureId', 'manifestId'])
        || !['readBytes', 'physicalReadUpperBound'].every(k => Number.isSafeInteger(r.io[k]) && r.io[k] >= 0 && r.io[k] <= 524288)
        || !Number.isSafeInteger(r.io.readCalls) || r.io.readCalls < 0 || r.io.readCalls > 524288
        || !Number.isSafeInteger(r.io.openAttempts) || r.io.openAttempts < 0 || r.io.openAttempts > (native ? 512 : 128)
        || typeof r.io.readBytesUnknown !== 'boolean' || typeof r.io.cleanupPending !== 'boolean'
        || r.io.physicalReadUpperBound < r.io.readBytes
        || !(r.io.captureId === null || typeof r.io.captureId === 'string' && ID.test(r.io.captureId))
        || !(r.io.manifestId === null || typeof r.io.manifestId === 'string' && /^[a-f0-9]{64}$/.test(r.io.manifestId))) return false;
  }
  return (wire.OPS.includes(r.operation) || native || importing && r.sequence === 1) && r.sequence > 0
    && (r.stage === 'reserved' ? r.code === 'started' : r.stage === 'settled' ? r.code === 'synthetic_result'
      : r.stage === 'withheld' && wire.CODES.includes(r.code) && r.code !== 'synthetic_result');
}
function createOwnedCodeJournalForTest({ enabled = false, fault = 'none', failAt = 1 } = {}) {
  if (typeof enabled !== 'boolean') fail();
  if (!enabled) return null;
  if (!FAULTS.has(fault) || !Number.isInteger(failAt) || failAt < 1 || failAt > MAX_RECORDS) fail();
  let file = null, fd = null, identity = null, failed = false, closing = false;
  try {
    fs.mkdirSync(BASE, { recursive: true });
    if (fs.lstatSync(BASE).isSymbolicLink() || fs.realpathSync(BASE) !== path.join(fs.realpathSync(path.dirname(BASE)), '.runtime-cache')) fail();
    const directory = fs.mkdtempSync(path.join(BASE, 'ca4-journal-')); file = path.join(directory, 'audit.jsonl');
    fd = fs.openSync(file, 'wx+', 0o600); identity = fs.fstatSync(fd);
    if (!identity.isFile() || identity.nlink !== 1 || fault === 'after_open') fail();
  } catch { failed = true; } // return the failed owner so an acquired handle is never lost
  let all = Buffer.alloc(0), index = 0, previous = '0'.repeat(64), lastActions = 0, closeTried = false;
  const requests = new Map();
  const same = stat => identity && stat.dev === identity.dev && stat.ino === identity.ino && stat.isFile() && stat.nlink === 1;
  function nextState(raw) {
    if (!validEvent(raw) || raw.actionsUsed < lastActions || closing) fail();
    if (raw.operation === 'cooperative_copy') {
      if (raw.sequence !== requests.size || raw.actionsUsed !== requests.size) fail();
      return null; // metadata audit never creates/replaces an action or settles pending I/O
    }
    if (raw.stage === 'closing') {
      if (raw.sequence !== requests.size || [...requests.values()].some(r => r.stage === 'reserved')) fail();
      return null;
    }
    const prior = requests.get(raw.requestId);
    if (raw.stage === 'reserved') {
      if (prior || raw.sequence !== requests.size + 1 || raw.actionsUsed !== lastActions
          || [...requests.values()].some(r => r.stage === 'reserved')) fail();
      return { sequence: raw.sequence, operation: raw.operation, stage: raw.stage, baseActions: raw.actionsUsed };
    }
    if (!prior || prior.sequence !== raw.sequence || prior.operation !== raw.operation || prior.stage === 'withheld'
        || raw.actionsUsed < prior.baseActions || raw.actionsUsed > prior.baseActions + 1) fail();
    if (raw.stage === 'settled' && (prior.stage !== 'reserved' || raw.actionsUsed !== prior.baseActions + 1)) fail();
    return { ...prior, stage: raw.stage };
  }
  const journal = Object.freeze({
    append(raw) {
      if (fd === null || failed || index >= MAX_RECORDS) fail();
      const next = nextState(raw), at = index + 1;
      const bytes = Buffer.concat([wire.encode({ auditVersion: 'local-code-journal-v1', index: at, previousHash: previous, ...raw }), Buffer.from('\n')]);
      if (bytes.length > 1024 || all.length + bytes.length > MAX_BYTES) fail();
      const expected = Buffer.concat([all, bytes]);
      try {
        const before = fs.fstatSync(fd);
        if (!same(before) || before.size !== all.length) fail();
        const count = fault === 'short_write' && at === failAt ? bytes.length - 1 : bytes.length;
        if (fs.writeSync(fd, bytes, 0, count, all.length) !== bytes.length) fail();
        fs.fsyncSync(fd);
        const after = fs.fstatSync(fd), actual = Buffer.alloc(expected.length);
        if (!same(after) || after.size !== expected.length || fs.readSync(fd, actual, 0, actual.length, 0) !== actual.length) fail();
        if (fault === 'readback' && at === failAt) actual[0] ^= 1;
        const final = fs.fstatSync(fd);
        if (!same(final) || final.size !== expected.length || final.mtimeMs !== after.mtimeMs || !actual.equals(expected)) fail();
        all = expected; index = at; previous = hash(bytes); lastActions = raw.actionsUsed;
        if (raw.stage === 'closing') closing = true; else if (raw.operation !== 'cooperative_copy') requests.set(raw.requestId, next);
        if (fault === 'before_ack' && at === failAt) fail();
        const ack = Object.freeze({ source: 'owned-code-journal-ack' });
        ACKS.set(ack, { journal, index, sha256: hash(wire.encode(raw)) });
        return ack;
      } catch { failed = true; fail(); }
    },
    status() { return { entries: index, bytes: all.length, sha256: hash(all), failed, closing, closed: fd === null,
      pendingHandles: fd === null ? 0 : 1, cleanup: fd === null ? 'complete' : 'pending',
      productionSafeStorageVerified: false }; },
    close() {
      if (fd === null) return journal.status();
      if (fault === 'close_once' && !closeTried) { closeTried = true; return journal.status(); }
      try {
        if (!same(fs.fstatSync(fd))) { failed = true; return journal.status(); }
        fs.closeSync(fd); fd = null;
      } catch (error) { failed = true; if (error.code === 'EBADF') fd = null; }
      return journal.status();
    },
    inspectForTest() { return file ? { path: file, bytes: fs.readFileSync(file) } : null; },
  });
  JOURNALS.add(journal); return journal;
}
function verifyCodeJournalAck(journal, ack, raw) {
  const a = ACKS.get(ack);
  return Boolean(JOURNALS.has(journal) && a && a.journal === journal && !journal.status().failed && !journal.status().closed
    && a.index === journal.status().entries && a.sha256 === hash(wire.encode(raw)));
}
module.exports = Object.freeze({ createOwnedCodeJournalForTest, verifyCodeJournalAck });
