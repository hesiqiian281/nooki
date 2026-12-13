'use strict';
// T2-C fixed own copy only; original parent/journal, no production main issuer.
const crypto = require('node:crypto');
const parentAPI = require('./local-code-parent');
const contract = require('./project-read-copy-contract');
const { createCooperativeCopyAuthorityCandidate } = require('./project-read-copy-authority');
const { createOwnedCopyNativePortForTest, createOwnedCopySelectionPortForTest } = require('./project-read-native-port');
const memory = require('./local-code-snapshot'), scopes = require('./local-code-scope'), wire = require('./local-code-channel');
const id = () => crypto.randomBytes(24).toString('hex');
function createOwnedCopyReadSessionForTest({ enabled = false, parent, binding, authBinding, currentAuth,
  python, signal, confirmLocalRead, fault = 'none', variant = 'normal', onNativeSpawn = () => {}, selectOwnedFiles } = {}) {
  if (typeof enabled !== 'boolean') throw Error('enablement_invalid');
  if (!enabled) return null;
  const limits = parentAPI.ownedNativeParentLimitsForTest(parent);
  if (!wire.binding(binding) || typeof currentAuth !== 'function' || typeof confirmLocalRead !== 'function' || !(signal instanceof AbortSignal)) throw Error('scope_invalid');
  parentAPI.claimOwnedNativeSessionForTest(parent, contract.VERSION);
  if (selectOwnedFiles !== undefined && typeof selectOwnedFiles !== 'function') throw Error('scope_invalid');
  const recipient = {}, native = (selectOwnedFiles ? createOwnedCopySelectionPortForTest : createOwnedCopyNativePortForTest)({ enabled: true, python, expiresAtMs: limits.expiresAtMs,
    readBytes: limits.readBytes, fault, variant, signal, onSpawn: onNativeSpawn });
  let step = null, frozen = null, scope = null, snapshot = null, busy = false, captureAttempted = false, closing = null;
  let phase = 'idle', reason = 'none', bodyDispatched = false, captureReplyObserved = false;
  const totals = { readBytes: 0, readBytesUnknown: false, physicalReadUpperBound: 0, readCalls: 0,
    openAttempts: 0, cleanupPending: false, captureId: id(), manifestId: null };
  function io() {
    const state = native.state(), raw = state.lastState;
    if (raw) {
      for (const k of ['readBytes', 'physicalReadUpperBound', 'readCalls', 'openAttempts']) {
        if (!Number.isSafeInteger(raw[k]) || raw[k] < 0) throw Error('native_receipt_invalid');
        totals[k] = Math.max(totals[k], raw[k]);
      }
      totals.readBytesUnknown ||= raw.readBytesUnknown === true;
    }
    if (bodyDispatched && !captureReplyObserved && state.cleanup === 'complete') {
      totals.readBytesUnknown = true; totals.physicalReadUpperBound = limits.readBytes;
    }
    totals.cleanupPending = state.cleanup !== 'complete'; totals.manifestId = frozen?.digest || null;
    return { ...totals };
  }
  function reserve() {
    if (step) throw Error('busy');
    try { step = parentAPI.reserveOwnedNativeStepForTest(parent); return true; }
    catch (e) { if (e.code === 'audit_failed' || e.message === 'audit_failed') reason = 'audit_failed'; throw e; }
  }
  function settle(success = true) {
    if (!step) throw Error('missing_step');
    const saved = step; step = null;
    try { return parentAPI.settleOwnedNativeStepForTest(parent, saved, io(), success); }
    catch { reason = 'audit_failed'; throw Error(reason); }
  }
  async function call(fn) {
    try { const value = await fn(); settle(value?.ok !== false); return value; }
    catch (e) { if (step) { try { settle(false); } catch { reason = 'audit_failed'; } } throw e; }
  }
  const current = () => {
    parentAPI.checkOwnedNativeParentForTest(parent);
    return { active: true, locked: false, metadataOnlyAllowed: true, ...currentAuth(), task: parent, budget: parent, recipient, policyRevision: 'owned-t2c-v1',
      contractVersion: contract.VERSION, deadline: limits.deadline, expiresAtMs: limits.expiresAtMs,
    };
  };
  const authority = createCooperativeCopyAuthorityCandidate({ enabled: true, task: parent, budget: parent, recipient,
    binding: authBinding, current, signal, deadline: limits.deadline, expiresAtMs: limits.expiresAtMs,
    policy: { revision: 'owned-t2c-v1', contractVersion: contract.VERSION, deniedRoots: ['C:\\Users'], limits: { physicalBytes: limits.readBytes } },
    reserveAction: reserve,
    audit: ({ task, budget, event }) => {
      if (task !== parent || budget !== parent) throw Error('parent_denied');
      try { return parentAPI.recordOwnedNativeCopyEventForTest(parent, event); }
      catch { reason = 'audit_failed'; throw Error(reason); }
    },
    ports: {
      pickCopy: () => call(async () => {
        const value = await native.seed(); if (!value.ok) throw Error(value.code);
        if (selectOwnedFiles) {
          const selected = await selectOwnedFiles(Object.freeze({ rootPath: value.result.rootPath,
            relativeFiles: Object.freeze([...value.result.relativeFiles]), expiresAtMs: limits.expiresAtMs }));
          if (wire.exact(selected, ['cancelled']) && selected.cancelled === true) return selected;
          if (!wire.exact(selected, ['cancelled', 'relativeFiles']) || selected.cancelled !== false) throw Error('selection_invalid');
          const bound = await native.selectFiles(selected.relativeFiles);
          if (!bound.ok) throw Error(bound.code);
          return { cancelled: false, rootPath: value.result.rootPath, relativeFiles: bound.result.relativeFiles };
        }
        return { cancelled: false, rootPath: value.result.rootPath, relativeFiles: value.result.relativeFiles };
      }),
      inspectSelection: () => call(async () => {
        const value = await native.prepare();
        if (!value.ok) { reason = value.code; return { resource: native, metadata: null }; }
        frozen = contract.freezeManifest(value.result, contract.freezeFiles(value.result.files.map(f => f.relative)),
          contract.freezeLimits({ physicalBytes: limits.readBytes }));
        if (native.state().lastState.metadataDigest !== frozen.digest) throw Error('metadata_mismatch');
        return { resource: native, metadata: value.result };
      }),
      verifySelection: () => call(async () => { const value = await native.verify(); if (!value.ok) throw Error(value.code); return value.result; }),
      confirmLocalRead: detail => call(async () => confirmLocalRead(detail)),
      closeSelection: async resource => { if (resource !== native) throw Error('resource_invalid'); await native.close(); return { closed: native.state().cleanup === 'complete' }; },
    } });
  function state() {
    if (scope) {
      try { parentAPI.checkOwnedNativeParentForTest(parent); }
      catch (e) { reason = e.code || 'parent_stopped'; phase = 'stopped'; scope.close(); scope = null; snapshot = null; }
    }
    const owner = parentAPI.syntheticCodeParentStatus(parent);
    const authorityState = { ...authority.state() };
    delete authorityState.deadline; // internal monotonic fractional clock is never canonical wire data
    return { phase, reason, authority: authorityState, actionsUsed: owner.used, remainingActions: owner.remainingActions,
      expiresAtMs: limits.expiresAtMs, io: io(), native: native.state(), audit: owner.journal, root: scope?.describe() || null,
      confirmation: phase === 'awaiting_confirmation' && frozen ? { contractVersion: contract.VERSION, metadataDigest: frozen.digest,
        files: frozen.manifest.files.map(f => ({ relative: f.relative, byteCount: f.byteCount })) } : null,
      source: 'fixed-owned-cooperative-copy', contractVersion: contract.VERSION, bodyRead: totals.readBytes > 0 || totals.readBytesUnknown,
      localOnly: true, applicationParentLedgerBound: false, productionReady: false };
  }
  async function close() {
    if (closing) return closing;
    closing = (async () => {
      authority.revoke('released'); native.cancel(); await native.close(); await authority.settled();
      if (step) { try { settle(false); } catch { reason = 'audit_failed'; } }
      try { parentAPI.finalizeOwnedNativeIOForTest(parent, io()); } catch { reason = 'audit_failed'; }
      const end = parentAPI.closeSyntheticCodeParent(parent);
      if (end.cleanup !== 'complete') reason = 'cleanup_pending';
      scope?.close(); scope = null; snapshot = null;
      if (!['failed', 'stopped'].includes(phase)) phase = 'closed';
      return state();
    })(); return closing;
  }
  async function select(event) {
    if (busy || phase !== 'idle') return state(); busy = true;
    try {
      phase = 'selecting'; const a = authority.state();
      const result = await authority.select(event, { documentRef: a.documentRef, intentId: id() });
      if (result.phase !== 'awaiting_local_approval') throw Error(result.reason);
      phase = 'awaiting_confirmation'; return state();
    } catch (e) { reason = reason === 'none' ? /^[a-z_]{1,48}$/.test(e.message) ? e.message : 'source_unavailable' : reason; phase = 'failed'; await close(); return state(); }
    finally { busy = false; }
  }
  async function approve(event) {
    if (busy || phase !== 'awaiting_confirmation' || captureAttempted) return state();
    busy = true; captureAttempted = true;
    try {
      const a = authority.state();
      const lease = await authority.confirm(event, { documentRef: a.documentRef, selectionRef: a.selectionRef });
      if (!lease) throw Error(authority.state().reason);
      const plan = await authority.consumeLocalPlan(lease, { task: parent, budget: parent, recipient, metadataDigest: frozen.digest });
      const detail = authority.describeLocalPlan(plan);
      if (!detail || detail.metadataDigest !== frozen.digest) throw Error('approval_denied');
      reserve(); const authorized = await call(() => native.authorize(detail.metadataDigest));
      if (!authorized.ok) throw Error(authorized.code);
      reserve(); phase = 'reading'; bodyDispatched = true;
      const result = await native.capture(); captureReplyObserved = true;
      await native.close();
      if (!result.ok || result.state.cleanup !== 'complete' || native.state().error || native.state().exitCode !== 0) {
        settle(false); throw Error(result.ok ? 'native_exit' : result.code);
      }
      if (!Array.isArray(result.result) || result.result.length !== frozen.manifest.files.length) throw Error('native_receipt_invalid');
      const seen = new Set();
      const entries = result.result.map(f => {
        const expected = frozen.manifest.files.find(row => row.relative === f.relative);
        if (!wire.exact(f, ['relative', 'data', 'sha256']) || !expected || seen.has(f.relative) || typeof f.data !== 'string') throw Error('native_receipt_invalid');
        seen.add(f.relative); const bytes = Buffer.from(f.data, 'base64');
        if (bytes.length !== expected.byteCount || bytes.toString('base64') !== f.data
            || crypto.createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw Error('native_receipt_invalid');
        return { path: f.relative, kind: 'file', bytes };
      });
      settle(); parentAPI.checkOwnedNativeParentForTest(parent); // actual audit ACK before snapshot publication
      snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries });
      scope = scopes.createSyntheticScopeForTest({ enabled: true, snapshot, binding, deadline: limits.deadline, expiresAtMs: limits.expiresAtMs,
        current: () => { parentAPI.checkOwnedNativeParentForTest(parent); return { snapshot, binding }; } });
      authority.revoke('released'); await authority.settled(); phase = 'ready'; reason = 'owned_copy_read_verified';
      return state();
    } catch (e) {
      reason = reason === 'audit_failed' ? reason : /^[a-z_]{1,48}$/.test(e.message) ? e.message : 'source_unavailable';
      snapshot = null; scope?.close(); scope = null; phase = 'failed'; await close(); return state();
    } finally { busy = false; }
  }
  function readOnly(operation, args) {
    if (!scope || busy || !['list', 'read', 'search'].includes(operation)) return { ok: false, code: 'scope_invalid' };
    try {
      reserve(); const reply = scope.execute({ version: scopes.VERSION, binding, requestId: id(), operation, arguments: args });
      settle(reply.ok); parentAPI.checkOwnedNativeParentForTest(parent); return reply;
    } catch (e) {
      if (step) { try { settle(false); } catch { reason = 'audit_failed'; } }
      reason = reason === 'audit_failed' ? reason : /^[a-z_]{1,48}$/.test(e.code || e.message) ? e.code || e.message : 'source_unavailable';
      phase = 'failed'; scope?.close(); scope = null; snapshot = null; void close();
      return { ok: false, code: reason };
    }
  }
  return Object.freeze({ select, approve, readOnly, state, close,
    cancel: () => { reason = 'cancelled'; phase = 'stopped'; authority.revoke('cancelled'); native.cancel(); return close(); },
    inspectAuditForTest: () => parentAPI.inspectSyntheticCodeJournalForTest(parent) });
}
module.exports = Object.freeze({ createOwnedCopyReadSessionForTest });
