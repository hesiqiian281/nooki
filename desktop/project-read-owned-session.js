'use strict';
// Independent source-only joint candidate. No main/QQ/Agent import or arbitrary source input.
const crypto = require('node:crypto');
const parentAPI = require('./local-code-parent');
const { createProjectReadAuthorityForTest } = require('./project-read-authority');
const { createOwnedProjectNativePortForTest } = require('./project-read-native-port');
const memory = require('./local-code-snapshot');
const scopes = require('./local-code-scope');
const wire = require('./local-code-channel');
const id = () => crypto.randomBytes(24).toString('hex');
function createOwnedProjectReadSessionForTest({ enabled = false, parent, binding, authBinding, currentAuth,
  python, signal, confirmLocalRead, fault = 'none', onNativeSpawn = () => {} } = {}) {
  if (typeof enabled !== 'boolean') throw Error('enablement_invalid');
  if (!enabled) return null;
  const limits = parentAPI.ownedNativeParentLimitsForTest(parent); // rejects JSON/copied/wrong-mode parent
  if (!wire.binding(binding) || typeof currentAuth !== 'function' || typeof confirmLocalRead !== 'function' || !(signal instanceof AbortSignal)) throw Error('scope_invalid');
  parentAPI.claimOwnedNativeSessionForTest(parent, 'owned-pr3-v1');
  const recipient = {}, native = createOwnedProjectNativePortForTest({ enabled: true, python, expiresAtMs: limits.expiresAtMs,
    readBytes: limits.readBytes, fault, signal, onSpawn: onNativeSpawn });
  let step = null, identity = null, scope = null, snapshot = null, captureAttempted = false, phase = 'idle', reason = 'none';
  let bodyDispatched = false, captureReplyObserved = false, closing = null, busy = false, authority;
  const captureId = id();
  let totals = { readBytes: 0, readBytesUnknown: false, physicalReadUpperBound: 0, readCalls: 0,
    openAttempts: 0, cleanupPending: false, captureId, manifestId: null };
  const current = () => {
    parentAPI.checkOwnedNativeParentForTest(parent);
    const observed = currentAuth();
    return { active: true, locked: false, metadataOnlyAllowed: true, ...observed, task: parent, budget: parent, recipient, policyRevision: 'owned-pr3-v1',
      expiresAtMs: limits.expiresAtMs };
  };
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
    totals.cleanupPending = state.cleanup !== 'complete';
    totals.manifestId = identity?.generation || null;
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
    catch (e) { if (e.code === 'audit_failed' || e.message === 'audit_failed') reason = 'audit_failed'; throw e; }
  }
  async function portCall(fn) {
    try { const result = await fn(); settle(result?.ok !== false); return result; }
    catch (e) { if (step) { try { settle(false); } catch { reason = 'audit_failed'; } } throw e; }
  }
  authority = createProjectReadAuthorityForTest({ enabled: true, task: parent, budget: parent, recipient, binding: authBinding,
    current, signal, expiresAtMs: limits.expiresAtMs, policy: { revision: 'owned-pr3-v1', deniedRoots: ['C:\\Users'] }, reserveAction: reserve,
    ports: {
      pick: () => portCall(async () => { const value = await native.seed(); if (!value.ok) throw Error('seed_failed'); return { cancelled: false, path: value.result.rootPath }; }),
      inspectRoot: () => portCall(async () => {
        const value = await native.prepare(); if (!value.ok) throw Error('metadata_failed'); identity = value.result;
        return { resource: native, identity };
      }),
      verifyRoot: () => portCall(async () => { const value = await native.verify(); return value.ok &&
        Object.keys(identity).every(k => identity[k] === value.result?.[k]); }),
      confirmLocalRead: detail => portCall(async () => confirmLocalRead(detail)),
      closeRoot: async resource => { if (resource !== native) throw Error('resource_invalid'); await native.close(); return { closed: native.state().cleanup === 'complete' }; },
    } });
  function state() {
    if (scope) {
      try { parentAPI.checkOwnedNativeParentForTest(parent); }
      catch (e) { reason = e.code || 'parent_stopped'; phase = 'stopped'; scope.close(); scope = null; snapshot = null; }
    }
    const owner = parentAPI.syntheticCodeParentStatus(parent), process = native.state();
    return { phase, reason, authority: authority.state(), actionsUsed: owner.used, remainingActions: owner.remainingActions,
      expiresAtMs: limits.expiresAtMs, io: io(), native: process, audit: owner.journal,
      root: scope ? scope.describe() : null, bodyRead: totals.readBytes > 0 || totals.readBytesUnknown,
      source: 'fixed-owned-native-fixture', applicationParentLedgerBound: false, productionReady: false };
  }
  async function close() {
    if (closing) return closing;
    phase = phase === 'failed' ? phase : reason === 'cancelled' ? 'stopped' : 'closed';
    closing = (async () => {
      authority.revoke('released'); native.cancel(); await native.close(); await authority.settled();
      if (step) { try { settle(false); } catch { reason = 'audit_failed'; } }
      try { parentAPI.finalizeOwnedNativeIOForTest(parent, io()); } catch { reason = 'audit_failed'; }
      const end = parentAPI.closeSyntheticCodeParent(parent);
      if (end.cleanup !== 'complete') reason = 'cleanup_pending';
      scope?.close(); scope = null; snapshot = null;
      return state();
    })(); return closing;
  }
  async function select(event) {
    if (busy || phase !== 'idle') return state(); busy = true;
    try {
      phase = 'selecting'; const result = await authority.select(event, { documentRef: authority.state().documentRef, intentId: id() });
      if (result.phase !== 'awaiting_local_approval') throw Error(result.reason);
      phase = 'awaiting_confirmation'; return state();
    } catch { reason = reason === 'audit_failed' ? reason : authority.state().reason; await close(); return state(); }
    finally { busy = false; }
  }
  async function approve(event) {
    if (busy || phase !== 'awaiting_confirmation' || captureAttempted) return state(); busy = true; captureAttempted = true;
    try {
      const a = authority.state(); const lease = await authority.confirm(event, { documentRef: a.documentRef, selectionRef: a.selectionRef });
      if (!lease || !await authority.takeLocalLeaseForTest(lease, { task: parent, budget: parent, recipient, rootRef: a.rootRef })) throw Error('approval_denied');
      phase = 'reading'; reserve(); bodyDispatched = true;
      const result = await native.capture();
      captureReplyObserved = true;
      await native.close(); // actual exit before audit settlement or result publication
      if (!result.ok || result.state.cleanup !== 'complete' || native.state().error || native.state().exitCode !== 0) { settle(false); throw Error(result.ok ? 'native_exit' : result.code); }
      const files = result.result;
      if (!Array.isArray(files) || files.length !== 3) throw Error('native_receipt_invalid');
      const entries = files.map(f => {
        if (!wire.exact(f, ['relative', 'data', 'sha256']) || typeof f.data !== 'string') throw Error('native_receipt_invalid');
        const bytes = Buffer.from(f.data, 'base64');
        if (bytes.toString('base64') !== f.data || crypto.createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw Error('native_receipt_invalid');
        return { path: f.relative, kind: 'file', bytes };
      });
      snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries });
      settle(); parentAPI.checkOwnedNativeParentForTest(parent);
      scope = scopes.createSyntheticScopeForTest({ enabled: true, snapshot, binding, deadline: limits.deadline, expiresAtMs: limits.expiresAtMs,
        current: () => { parentAPI.checkOwnedNativeParentForTest(parent); return { snapshot, binding }; } });
      authority.revoke('released'); await authority.settled(); phase = 'ready'; reason = 'owned_read_verified';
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
    } catch { if (step) { try { settle(false); } catch { /* withheld */ } } return { ok: false, code: 'source_unavailable' }; }
  }
  return Object.freeze({ select, approve, readOnly, state, close, cancel: () => { reason = 'cancelled'; authority.revoke('cancelled'); native.cancel(); return close(); },
    inspectAuditForTest: () => parentAPI.inspectSyntheticCodeJournalForTest(parent) });
}
module.exports = Object.freeze({ createOwnedProjectReadSessionForTest });
