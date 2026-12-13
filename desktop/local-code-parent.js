'use strict';

// A new synthetic-code parent authority, NOT a new interpretation of the old L0 permit.
const crypto = require('node:crypto');
const wire = require('./local-code-channel');
const memory = require('./local-code-snapshot');
const disk = require('./local-code-disk-fixture');
const { createOwnedCodeJournalForTest, verifyCodeJournalAck } = require('./local-code-journal');
const { createOwnedArtifactStoreForTest } = require('./local-code-artifact');
const { createSyntheticCodeHostForTest } = require('./local-code-host');
const PARENTS = new WeakMap();
function fail(code = 'parent_denied') { const e = new Error(code); e.code = code; throw e; }
function own(parent) { const row = PARENTS.get(parent); if (!row) fail(); return row; }
function check(row, source = true) {
  if (row.closed || row.closing || row.reason) fail(row.reason || 'closed');
  if (row.checking) { row.reason = 'parent_denied'; fail(); }
  row.checking = true;
  try {
    const a = row.clock(), b = row.wall();
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < row.mono || b < row.epoch) fail('clock_invalid');
    row.mono = a; row.epoch = b;
    if (a >= row.deadline || b * 1000 >= row.expiresAtMs) fail('expired');
    if (row.signal.aborted) fail('cancelled');
    if (source) {
    const current = row.current();
    if (current && typeof current.then === 'function') {
      const promise = Promise.resolve(current); row.pending.add(promise);
      promise.then(() => row.pending.delete(promise), () => row.pending.delete(promise));
      fail('source_unavailable');
    }
    if (!wire.exact(current, row.diskMode ? ['binding'] : ['snapshot', 'binding']) || !row.diskMode && current.snapshot !== row.snapshot
        || !wire.binding(current.binding) || Object.keys(row.binding).some(k => current.binding[k] !== row.binding[k])) fail('scope_changed');
    }
    const c = row.clock(), d = row.wall();
    if (!Number.isFinite(c) || !Number.isFinite(d) || c < row.mono || d < row.epoch) fail('clock_invalid');
    row.mono = c; row.epoch = d;
    if (c >= row.deadline || d * 1000 >= row.expiresAtMs) fail('expired');
    if (row.signal.aborted || row.reason || row.closing) fail(row.reason || 'cancelled');
  } catch (e) { row.reason ||= wire.CODES.includes(e.code) ? e.code : 'source_unavailable'; fail(row.reason); }
  finally { row.checking = false; }
}
function createParent({ enabled = false, intent, snapshot, binding, current, signal, diskMode = false, nativeMode = false,
  maxActions = 30, deadline, expiresAtMs, clock = () => performance.now() / 1000, wall = () => Date.now() / 1000,
  journalFault = 'none', journalFailAt = 1, nativeReadBytes = 524288 } = {}) {
  if (typeof enabled !== 'boolean') fail();
  if (!enabled) return null;
  if (!wire.exact(intent, ['version', 'operation']) || intent.version !== 'synthetic-code-intent-v1'
      || intent.operation !== (nativeMode ? 'read-owned-native' : diskMode ? 'read-and-export-owned-disk' : 'read-and-export-synthetic') || !wire.binding(binding)
      || ![current, clock, wall].every(v => typeof v === 'function') || !(signal instanceof AbortSignal)
      || !Number.isInteger(maxActions) || maxActions < 1 || maxActions > 30
      || !Number.isFinite(deadline) || !Number.isSafeInteger(expiresAtMs) || expiresAtMs < 1
      || !Number.isInteger(nativeReadBytes) || nativeReadBytes < 1 || nativeReadBytes > 524288) fail();
  if (!diskMode) memory.snapshotInfo(snapshot);
  const mono = clock(), epoch = wall();
  if (!Number.isFinite(mono) || !Number.isFinite(epoch)) fail('clock_invalid');
  const row = { snapshot, binding: wire.decode(wire.encode(binding)), current, signal, clock, wall, mono, epoch,
    deadline: Math.min(deadline, mono + 120), expiresAtMs, maxActions, used: 0, reason: null, closing: false,
    closed: false, checking: false, attached: false, host: null, journal: null, lastSequence: 0, writing: false,
    lifecycleWritten: false, closingId: crypto.randomBytes(24).toString('hex'), pending: new Set(),
    diskMode, nativeMode, nativeReadBytes, nativePending: null, nativeIO: { readBytes: 0, readBytesUnknown: false, physicalReadUpperBound: 0,
      readCalls: 0, openAttempts: 0, cleanupPending: false, captureId: null, manifestId: null },
    diskFixture: null, importAttempted: false, importState: 'not_started', importReceipt: null };
  // A source callback may start unexpected asynchronous work. Do not invoke it
  // until the caller has the branded parent handle needed to observe cleanup.
  check(row, false);
  row.journal = createOwnedCodeJournalForTest({ enabled: true, fault: journalFault, failAt: journalFailAt });
  if (row.journal.status().failed) row.reason = 'audit_failed';
  const parent = Object.freeze({ source: 'synthetic-code-parent-v1' });
  PARENTS.set(parent, row); return parent;
}
function createSyntheticCodeParentForTest(options = {}) {
  if (Object.hasOwn(options, 'diskMode') || Object.hasOwn(options, 'nativeMode')) fail();
  return createParent(options);
}
function createOwnedDiskCodeParentForTest(options = {}) {
  if (Object.hasOwn(options, 'snapshot') || Object.hasOwn(options, 'diskMode') || Object.hasOwn(options, 'nativeMode')) fail();
  return createParent({ ...options, diskMode: true });
}
function createOwnedNativeCodeParentForTest(options = {}) {
  if (['snapshot', 'diskMode', 'nativeMode'].some(k => Object.hasOwn(options, k))) fail();
  return createParent({ ...options, diskMode: true, nativeMode: true });
}
function reserveOwnedNativeStepForTest(parent) {
  const r = own(parent); check(r);
  if (!r.nativeMode || r.nativePending || r.used >= r.maxActions) fail('limit_exhausted');
  const step = Object.freeze({ requestId: crypto.randomBytes(24).toString('hex'), sequence: r.lastSequence + 1 });
  const event = { ...step, operation: 'native_source', stage: 'reserved', code: 'started', actionsUsed: r.used };
  const ack = r.journal.append(event);
  if (!verifyCodeJournalAck(r.journal, ack, event)) fail('audit_failed');
  r.lastSequence++; r.used++; r.nativePending = step;
  return step;
}
function settleOwnedNativeStepForTest(parent, step, io, success = true) {
  const r = own(parent);
  if (!r.nativeMode || r.nativePending !== step || typeof success !== 'boolean') fail();
  checkNativeIO(r, io);
  // Exact same original row and journal, including facts received after stop.
  const record = { ...step, operation: 'native_source', stage: success && !r.reason && !r.signal.aborted ? 'settled' : 'withheld',
    code: success && !r.reason && !r.signal.aborted ? 'synthetic_result' : 'source_unavailable', actionsUsed: r.used, io };
  try {
    const ack = r.journal.append(record);
    if (!verifyCodeJournalAck(r.journal, ack, record)) fail('audit_failed');
  } catch {
    r.reason ||= 'audit_failed'; throw Error('audit_failed');
  } finally {
    // Physical settlement is retained even if durable ACK fails. No result or
    // new action authority follows; releasing this pending marker permits the
    // same owner to close its journal instead of orphaning it until process exit.
    r.nativeIO = { ...io }; r.nativeLastStep = step; r.nativePending = null;
  }
  return true;
}
function finalizeOwnedNativeIOForTest(parent, io) {
  const r = own(parent);
  if (!r.nativeMode || r.nativePending || io.cleanupPending !== false) fail();
  checkNativeIO(r, io); // final facts are persisted in the lifecycle record, never replay a settled action
  r.nativeIO = { ...io };
}
function checkNativeIO(r, io) {
  if (!wire.exact(io, Object.keys(r.nativeIO)) || typeof io.readBytesUnknown !== 'boolean' || typeof io.cleanupPending !== 'boolean'
      || ['readBytes', 'physicalReadUpperBound', 'readCalls', 'openAttempts'].some(k => !Number.isSafeInteger(io[k]) || io[k] < r.nativeIO[k])
      || io.readBytes > io.physicalReadUpperBound || io.physicalReadUpperBound > r.nativeReadBytes
      || io.readCalls > 524288 || io.openAttempts > 512 || r.nativeIO.readBytesUnknown && !io.readBytesUnknown
      || r.nativeIO.captureId && r.nativeIO.captureId !== io.captureId || r.nativeIO.manifestId && r.nativeIO.manifestId !== io.manifestId) fail('source_unavailable');
}
function checkOwnedNativeParentForTest(parent) { const r = own(parent); if (!r.nativeMode) fail(); check(r); return true; }
function ownedNativeParentLimitsForTest(parent) { const r = own(parent); if (!r.nativeMode) fail(); return Object.freeze({
  deadline: r.deadline, expiresAtMs: r.expiresAtMs, readBytes: r.nativeReadBytes, maxActions: r.maxActions }); }
function claimOwnedNativeSessionForTest(parent, profile) {
  const r = own(parent); check(r);
  if (!r.nativeMode || r.nativeSession || !['owned-pr3-v1', 'cooperative-local-copy-v1'].includes(profile)) fail();
  r.nativeSession = profile; // one original parent, across both contracts; no release/rebind
  return true;
}
function recordOwnedNativeCopyEventForTest(parent, event) {
  const r = own(parent); check(r);
  if (!r.nativeMode || r.nativeSession !== 'cooperative-local-copy-v1') fail();
  const raw = { requestId: crypto.randomBytes(24).toString('hex'), sequence: r.lastSequence,
    operation: 'cooperative_copy', stage: 'recorded', code: 'synthetic_result', actionsUsed: r.used, copyEvent: event };
  try {
    const stages = ['selection_started', 'metadata_ready', 'approved', 'plan_consumed'];
    const prior = r.copyAudit || { count: 0, selectionRef: null, digest: null };
    if (event?.stage !== stages[prior.count] || event.expiresAtMs !== r.expiresAtMs
        || prior.selectionRef && prior.selectionRef !== event.selectionRef
        || prior.digest && prior.digest !== event.manifestDigest) fail('audit_failed');
    const ack = r.journal.append(raw);
    if (!verifyCodeJournalAck(r.journal, ack, raw)) fail('audit_failed');
    r.copyAudit = { count: prior.count+1, selectionRef: event.selectionRef, digest: event.manifestDigest };
    check(r); return true;
  } catch { r.reason ||= 'audit_failed'; fail('audit_failed'); }
}
function importIO(row) {
  const state = row.diskFixture ? disk.ownedCodeDiskFixtureStatus(row.diskFixture) : null;
  const info = row.diskFixture ? disk.inspectOwnedCodeDiskFixtureForTest(row.diskFixture) : null;
  return { readBytes: state?.readBytes || 0, readBytesUnknown: state?.readBytesUnknown || false,
    physicalReadUpperBound: state?.physicalReadUpperBound || 0, readCalls: state?.readCalls || 0,
    openAttempts: state?.openAttempts || 0, cleanupPending: state?.cleanup === 'pending',
    captureId: info?.captureId || null, manifestId: info?.manifestId || null };
}
function appendImport(row, request, stage, code) {
  const event = { requestId: request.requestId, sequence: 1, operation: 'import_source', stage, code, actionsUsed: row.used };
  if (stage !== 'reserved') event.io = importIO(row);
  const ack = row.journal.append(event);
  if (!verifyCodeJournalAck(row.journal, ack, event)) fail('audit_failed');
}
function importOwnedDiskCodeSourceForTest(parent, request, options = {}) {
  const row = own(parent);
  if (!row.diskMode || row.nativeMode || !wire.exact(request, ['requestId', 'sequence']) || request.sequence !== 1
      || typeof request.requestId !== 'string' || !/^[a-f0-9]{48}$/.test(request.requestId)
      || !wire.exact(options, ['variant', 'fault', 'readBytes'])) fail();
  if (row.importAttempted) fail('request_replayed');
  row.importAttempted = true;
  const job = Promise.resolve().then(async () => {
    let reserved = false;
    try {
      check(row);
      if (row.used >= row.maxActions) fail('limit_exhausted');
      appendImport(row, request, 'reserved', 'started'); reserved = true; row.lastSequence = 1;
      check(row); row.used++; // same parent action, before fixture creation or physical reads
      row.importState = 'importing';
      row.diskFixture = disk.createOwnedCodeDiskFixtureForTest({ enabled: true, variant: options.variant, fault: options.fault,
        limits: { readBytes: options.readBytes }, deadline: row.deadline, expiresAtMs: row.expiresAtMs,
        clock: row.clock, wall: row.wall, signal: row.signal, parentGuard: () => { check(row); return true; } });
      const result = await disk.importOwnedCodeDiskFixtureForTest(row.diskFixture);
      check(row);
      if (!result.ok || !disk.verifyOwnedCodeDiskReceiptForTest(row.diskFixture, result.receipt)) fail('source_unavailable');
      appendImport(row, request, 'settled', 'synthetic_result'); check(row);
      row.snapshot = result.snapshot; row.importReceipt = result.receipt; row.importState = 'captured';
      return { ok: true, code: 'synthetic_result', receipt: result.receipt };
    } catch (error) {
      row.reason ||= wire.CODES.includes(error.code) ? error.code : 'source_unavailable';
      if (reserved && !row.journal.status().failed) {
        try { appendImport(row, request, 'withheld', row.reason); } catch { row.reason = 'audit_failed'; }
      }
      if (row.journal.status().failed) row.reason = 'audit_failed';
      row.importState = 'withheld'; return { ok: false, code: row.reason, receipt: null };
    }
  });
  row.pending.add(job);
  job.then(() => row.pending.delete(job), () => row.pending.delete(job));
  return job;
}
function attachSyntheticCodeHostForTest(parent, options = {}) {
  if (!wire.exact(options, []) && !wire.exact(options, ['artifactFault'])) fail();
  const artifactFault = options.artifactFault ?? 'none';
  const row = own(parent); check(row);
  if (row.nativeMode) fail();
  if (row.diskMode && row.importState !== 'captured') fail('source_unavailable');
  if (row.attached) fail();
  row.attached = true; // attachment cannot be renewed, including construction failure
  const store = createOwnedArtifactStoreForTest({ enabled: true, fault: artifactFault });
  row.store = store;
  row.host = createSyntheticCodeHostForTest({ enabled: true, snapshot: row.snapshot, binding: row.binding, store,
    deadline: row.deadline, expiresAtMs: row.expiresAtMs, clock: row.clock, wall: row.wall, initialSequence: row.diskMode ? 1 : 0,
    current: () => { check(row); return { snapshot: row.snapshot, binding: row.binding }; },
    take: request => {
      check(row);
      if (row.used >= row.maxActions || request.sequence !== row.lastSequence) { row.reason = 'limit_exhausted'; fail('limit_exhausted'); }
      row.used++; return true;
    },
    audit: event => {
      if (row.writing) { row.reason = 'audit_failed'; fail('audit_failed'); }
      row.writing = true;
      try {
        if (event.stage === 'reserved') { check(row); row.lastSequence = event.sequence; }
        const record = { ...event, actionsUsed: row.used };
        const ack = row.journal.append(record);
        if (!verifyCodeJournalAck(row.journal, ack, record)) fail('audit_failed');
        return true;
      } catch { row.reason ||= 'audit_failed'; fail('audit_failed'); }
      finally { row.writing = false; }
    } });
  return row.host;
}
function syntheticCodeParentStatus(parent) {
  const r = own(parent), journal = r.journal.status(), host = r.host?.status();
  return { used: r.used, maxActions: r.maxActions, remainingActions: r.maxActions - r.used,
    deadline: r.deadline, expiresAtMs: r.expiresAtMs, attached: r.attached, reason: r.reason, closing: r.closing, closed: r.closed,
    pendingSourceJobs: r.pending.size, sourceMode: r.nativeMode ? 'owned-native-fixture' : r.diskMode ? 'owned-disk-fixture' : 'synthetic-memory',
    sourceImport: r.diskMode ? { state: r.importState, io: r.nativeMode ? { ...r.nativeIO } : importIO(r), disk: r.diskFixture ? disk.ownedCodeDiskFixtureStatus(r.diskFixture) : null } : null,
    cleanup: !r.nativePending && !r.nativeIO.cleanupPending && !r.pending.size && journal.cleanup === 'complete' && (!host || host.cleanup === 'complete')
      && (!r.diskFixture || disk.ownedCodeDiskFixtureStatus(r.diskFixture).cleanup === 'complete') ? 'complete' : 'pending',
    journal, host: host || null, syntheticParentLedgerBound: true, applicationParentLedgerBound: false,
    runtimeAuthorizationIssued: false, productionReady: false };
}
function cancelSyntheticCodeParent(parent) {
  const r = own(parent); r.reason ||= 'cancelled'; r.host?.cancel();
  if (r.diskFixture) disk.cancelOwnedCodeDiskFixtureForTest(r.diskFixture);
  return syntheticCodeParentStatus(parent);
}
function closeSyntheticCodeParent(parent) {
  const r = own(parent); r.closing = true;
  r.host?.close();
  if (r.diskFixture) disk.closeOwnedCodeDiskFixtureForTest(r.diskFixture);
  if (r.nativePending || r.nativeIO.cleanupPending || r.pending.size || r.host?.status().cleanup === 'pending') return syntheticCodeParentStatus(parent);
  if (r.diskFixture && disk.ownedCodeDiskFixtureStatus(r.diskFixture).cleanup !== 'complete') return syntheticCodeParentStatus(parent);
  if (!r.lifecycleWritten && !r.journal.status().failed) {
    try {
      const record = { requestId: r.closingId, sequence: r.lastSequence, operation: 'lifecycle', stage: 'closing', code: 'closing', actionsUsed: r.used };
      if (r.nativeMode) record.nativeIO = { ...r.nativeIO };
      const ack = r.journal.append(record);
      if (!verifyCodeJournalAck(r.journal, ack, record)) fail('audit_failed');
      r.lifecycleWritten = true;
    } catch { r.reason ||= 'audit_failed'; }
  }
  r.journal.close();
  r.closed = r.journal.status().closed === true;
  return syntheticCodeParentStatus(parent);
}
function inspectSyntheticCodeJournalForTest(parent) { return own(parent).journal.inspectForTest(); }
function inspectSyntheticCodeArtifactForTest(parent, ref) { return own(parent).store?.inspectForTest(ref) || null; }
function inspectOwnedDiskCodeSourceForTest(parent) {
  const r = own(parent); return r.diskFixture ? disk.inspectOwnedCodeDiskFixtureForTest(r.diskFixture) : null;
}
function releaseOwnedDiskCodeReadForTest(parent) {
  const r = own(parent); if (r.diskFixture) disk.releaseOwnedCodeDiskReadForTest(r.diskFixture);
}
module.exports = Object.freeze({ createSyntheticCodeParentForTest, attachSyntheticCodeHostForTest,
  syntheticCodeParentStatus, cancelSyntheticCodeParent, closeSyntheticCodeParent, inspectSyntheticCodeJournalForTest,
  inspectSyntheticCodeArtifactForTest, createOwnedDiskCodeParentForTest, importOwnedDiskCodeSourceForTest,
  inspectOwnedDiskCodeSourceForTest, releaseOwnedDiskCodeReadForTest, createOwnedNativeCodeParentForTest,
  reserveOwnedNativeStepForTest, settleOwnedNativeStepForTest, checkOwnedNativeParentForTest, finalizeOwnedNativeIOForTest,
  ownedNativeParentLimitsForTest, claimOwnedNativeSessionForTest, recordOwnedNativeCopyEventForTest });
