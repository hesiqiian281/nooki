'use strict';
const privateFactories = new WeakSet();
const { performance } = require('node:perf_hooks');
const { LIFETIME_MS, exact, intent, context, difference, contextReason } = require('./policy.contract');
const { auditOwnerExit } = require('./audit-owner.contract');
const { backendOwnerExit } = require('./backend-owner.contract');
const { sessionOwnerExit } = require('./session-owner.contract');
// Main-only constructor ports. No renderer JSON, old native/web permit or ForTest parent is accepted.
function createPrivateParentFactory(host, resources) {
  if (!host || !['getContext', 'confirm', 'subscribeSafety'].every(k => typeof host[k] === 'function')) throw new TypeError('host_ports_invalid');
  const clock = host.clock || { mono: () => performance.now(), wall: Date.now, set: setTimeout, clear: clearTimeout };
  if (!exact(clock, ['mono', 'wall', 'set', 'clear']) || !Object.values(clock).every(f => typeof f === 'function')) throw new TypeError('clock_ports_invalid');
  const owners = new WeakMap();
  let current = null, closed = false;
  const result = (ok, code, extra = {}) => Object.freeze({ ok, code, ...extra });
  function cleanup(row) {
    if (!row.reason) return;
    if (row.timer !== null) {
      try { clock.clear(row.timer); row.timer = null; } catch { row.cleanupFailed = true; }
    }
    if (row.unsubscribe) {
      try { row.unsubscribe(); row.unsubscribe = null; } catch { row.cleanupFailed = true; }
    }
  }
  function stop(row, reason) {
    if (!row.reason) { row.reason = reason; row.abort.abort(); row.release(); }
    cleanup(row);
  }
  function check(row) {
    if (row.reason) return row.reason;
    try {
      const mono = clock.mono(), wall = clock.wall();
      if (!Number.isFinite(mono) || !Number.isSafeInteger(wall) || mono < row.lastMono || wall < row.lastWall) { stop(row, 'clock_invalid'); return row.reason; }
      row.lastMono = mono; row.lastWall = wall;
      if (mono >= row.deadlineMono || wall >= row.deadlineWall) { stop(row, 'expired'); return row.reason; }
      const reason = difference(row.pin, context(host.getContext()));
      if (reason) { stop(row, reason); return row.reason; }
    } catch (error) { stop(row, contextReason(error)); return row.reason; }
    try { resources.check(row.proof); } catch { stop(row, 'resources_changed'); }
    return row.reason;
  }
  const pending = row => row.confirming || row.work.size > 0 || row.auditPending || row.backendPending || row.sessionPending;
  function view(row) {
    return Object.freeze({ phase: row.reason ? (pending(row) ? 'cleanup_pending' : (row.cleanupFailed ? 'cleanup_failed' : 'closed')) : row.approved ? 'active' : 'confirming',
      code: row.reason || (row.approved ? 'authorized' : 'confirmation_pending'), stepsUsed: row.steps,
      modelSlotsUsed: row.models, pendingWork: row.work.size, confirmationPending: row.confirming,
      timerPending: row.timer !== null, listenerPending: Boolean(row.unsubscribe), cleanupFailed: row.cleanupFailed,
      ...(row.auditTracked ? { auditOwnerPending: row.auditPending } : {}),
      ...(row.backendTracked ? { backendOwnerPending: row.backendPending } : {}),
      ...(row.sessionTracked ? { sessionOwnerPending: row.sessionPending } : {}) });
  }
  function owned(owner) {
    const row = owner && owners.get(owner);
    if (!row || row !== current) return null;
    check(row); return row;
  }
  async function begin(request) {
    if (!intent(request)) return result(false, 'intent_invalid');
    if (closed) return result(false, 'factory_closed');
    if (current && (!current.reason || pending(current) || current.cleanupFailed)) return result(false, 'parent_busy');
    let pin, proof, mono, wall;
    try {
      pin = context(host.getContext()); proof = resources.resolve(); mono = clock.mono(); wall = clock.wall();
      if (!Number.isFinite(mono) || !Number.isSafeInteger(wall)) return result(false, 'clock_invalid');
    } catch (error) { return result(false, error?.message?.startsWith('resource') || error?.code ? 'resources_unavailable' : contextReason(error)); }
    const owner = Object.freeze(Object.create(null));
    const row = { owner, pin, proof, lastMono: mono, lastWall: wall, deadlineMono: mono + LIFETIME_MS,
      deadlineWall: wall + LIFETIME_MS, reason: '', steps: 0, models: 0, work: new Set(), approved: false,
      confirming: false, cleanupFailed: false, abort: new AbortController(), timer: null, unsubscribe: null,
      readTracked: false, modelsTracked: 0, auditTracked: false, auditPending: false, auditClosing: false,
      backendTracked: false, backendPending: false, backendClosing: false,
      sessionTracked: false, sessionPending: false, sessionClosing: false };
    const interrupted = new Promise(resolve => { row.release = () => resolve({ interrupted: true }); });
    current = row; owners.set(owner, row);
    let attaching = true;
    try {
      row.unsubscribe = host.subscribeSafety(reason => {
        // Host lifecycle events latch even if getContext has already returned to its old value.
        if (['locked', 'hidden', 'frame_changed', 'backend_exited', 'backend_changed', 'recipient_changed',
          'policy_changed', 'network_changed', 'quitting', 'migrating'].includes(reason)) stop(row, reason);
        else if (reason !== undefined) stop(row, 'lifecycle_invalid');
        else check(row);
      });
      if (typeof row.unsubscribe !== 'function') { row.unsubscribe = null; throw new Error('subscription_invalid'); }
      attaching = false;
      if (row.reason) { cleanup(row); return result(false, row.reason); }
      if (check(row)) return result(false, row.reason);
      // Subscription / resource verification time belongs to this same original deadline.
      const remaining = Math.min(row.deadlineMono - row.lastMono, row.deadlineWall - row.lastWall);
      attaching = true;
      row.timer = clock.set(() => stop(row, 'expired'), remaining);
      if (row.timer === null || row.timer === undefined) throw new Error('timer_invalid');
      attaching = false;
      if (row.reason) { cleanup(row); return result(false, row.reason); }
    } catch {
      // A throwing registration port may have partially registered a native resource.
      if (attaching) row.cleanupFailed = true;
      stop(row, 'lifecycle_unavailable'); return result(false, row.reason);
    }
    if (check(row)) return result(false, row.reason);
    row.confirming = true;
    let confirmation;
    try {
      confirmation = host.confirm(Object.freeze({ intentVersion: request.intentVersion, operation: request.operation,
        lifetimeMs: LIFETIME_MS, localSteps: 1, modelSlots: 2,
        recipient: Object.freeze(Object.fromEntries(['kind', 'origin', 'model', 'revision'].map((key, index) => [key, JSON.parse(row.pin.recipient)[index]]))) }), Object.freeze({ signal: row.abort.signal }));
      if (!(confirmation instanceof Promise)) throw new Error('confirmation_invalid');
    } catch { row.confirming = false; stop(row, 'confirmation_failed'); return result(false, row.reason); }
    const settled = confirmation.then(value => { row.confirming = false; return { value }; }, () => { row.confirming = false; return { failed: true }; });
    const receipt = await Promise.race([settled, interrupted]);
    if (check(row)) return result(false, row.reason);
    if (receipt.failed || !exact(receipt.value, ['response']) || ![0, 1].includes(receipt.value.response)) { stop(row, 'confirmation_failed'); return result(false, row.reason); }
    if (receipt.value.response !== 0) { stop(row, 'declined'); return result(false, row.reason); }
    row.approved = true; return result(true, 'authorized', { owner });
  }
  function consume(owner, kind) {
    const row = owned(owner);
    if (!row) return result(false, 'owner_invalid');
    if (row.reason || !row.approved) return result(false, row.reason || 'not_authorized');
    if (row.work.size) return result(false, 'work_pending');
    if (kind === 'step') {
      if (row.steps >= 1) { stop(row, 'step_exhausted'); return result(false, row.reason); }
      row.steps++; return result(true, 'step_consumed');
    }
    if (row.models >= 2) { stop(row, 'model_slots_exhausted'); return result(false, row.reason); }
    row.models++; return result(true, 'model_slot_consumed');
  }
  function retain(owner, kind, promise) {
    const row = owned(owner);
    if (!row) return result(false, 'owner_invalid');
    if (row.reason || !row.approved) return result(false, row.reason || 'not_authorized');
    if (!['read', 'model'].includes(kind) || !(promise instanceof Promise)) return result(false, 'work_invalid');
    if (row.work.size) return result(false, 'work_pending');
    if (kind === 'read' ? row.steps !== 1 || row.readTracked : row.modelsTracked >= row.models) return result(false, 'reservation_required');
    if (kind === 'read') row.readTracked = true; else row.modelsTracked++;
    const token = {}; row.work.add(token);
    promise.then(() => { row.work.delete(token); cleanup(row); }, () => { row.work.delete(token); stop(row, 'work_failed'); });
    return result(true, 'work_tracked');
  }
  function cancel(owner) {
    const row = owner === undefined ? current : owned(owner);
    if (!row) return result(false, 'owner_invalid');
    stop(row, 'cancelled'); return result(true, row.reason);
  }
  function retainAuditOwner(owner, proof) {
    const row = owned(owner), actual = auditOwnerExit(proof, owner);
    if (!row || !actual) return result(false, 'audit_owner_invalid');
    // Already-created owned IO must remain visible even if revocation won the
    // race. Attaching it for cleanup never re-approves a stopped task.
    if (!row.approved || row.auditTracked) return result(false, 'audit_owner_denied');
    row.auditTracked = row.auditPending = true;
    actual.then(receipt => {
      row.auditPending = false;
      if (receipt?.clean !== true) row.cleanupFailed = true;
      // Even a clean but unexpected owner exit cannot authorize more work.
      if (!row.reason && (!row.auditClosing || receipt?.clean !== true)) stop(row, 'owner_exited_unknown');
      else cleanup(row);
    }, () => {
      row.cleanupFailed = true; // rejection is NOT actual owner-close evidence
      stop(row, 'owner_exited_unknown');
    });
    return result(true, 'audit_owner_tracked');
  }
  function expectAuditOwnerClose(owner) {
    const row = owned(owner);
    if (!row || row.reason || !row.auditTracked || row.auditClosing || row.steps !== 1 || row.models !== 2 || row.work.size) {
      return result(false, 'audit_close_denied');
    }
    row.auditClosing = true;
    return result(true, 'audit_close_expected');
  }
  function retainBackendOwner(owner, proof) {
    const row = owned(owner), actual = row && backendOwnerExit(proof, owner, row.pin.backend);
    // No process API in this pure contract. The private transport proof binds
    // the original backend identity to its actual close observer.
    if (!row || !row.approved || row.backendTracked || row.sessionTracked || !actual) return result(false, 'backend_owner_denied');
    row.backendTracked = row.backendPending = true;
    actual.then(receipt => {
      row.backendPending = false;
      const clean = receipt?.clean === true;
      if (!clean) row.cleanupFailed = true;
      if (!row.reason && (!row.backendClosing || !clean)) stop(row, 'owner_exited_unknown');
      else cleanup(row);
    }, () => {
      row.cleanupFailed = true; // unknown observation never releases ownership
      stop(row, 'owner_exited_unknown');
    });
    return result(true, 'backend_owner_tracked');
  }
  function expectBackendOwnerClose(owner) {
    const row = owned(owner);
    if (!row || row.reason || row.cleanupFailed || !row.backendTracked || !row.backendPending || row.backendClosing
        || row.steps !== 1 || row.models !== 2 || row.work.size
        || (row.auditTracked && (row.auditPending || !row.auditClosing))) return result(false, 'backend_close_denied');
    row.backendClosing = true;
    return result(true, 'backend_close_expected');
  }
  function retainSessionOwner(owner, proof) {
    const row = owned(owner), actual = row && sessionOwnerExit(proof, owner, row.pin.backend);
    if (!row || !row.approved || row.sessionTracked || row.backendTracked || !actual) return result(false, 'session_owner_denied');
    row.sessionTracked = row.sessionPending = true;
    actual.then(receipt => {
      row.sessionPending = false;
      const clean = receipt?.clean === true;
      if (!clean) row.cleanupFailed = true;
      if (!row.reason && (!row.sessionClosing || !clean)) stop(row, 'owner_exited_unknown');
      else cleanup(row);
    }, () => {
      row.cleanupFailed = true; // rejected observer is not actual settlement
      stop(row, 'owner_exited_unknown');
    });
    return result(true, 'session_owner_tracked');
  }
  function expectSessionOwnerClose(owner) {
    const row = owned(owner);
    if (!row || row.reason || row.cleanupFailed || !row.sessionTracked || !row.sessionPending || row.sessionClosing
        || row.steps !== 1 || row.models !== 2 || row.work.size
        || (row.auditTracked && (row.auditPending || !row.auditClosing))) return result(false, 'session_close_denied');
    row.sessionClosing = true;
    return result(true, 'session_close_expected');
  }
  function shortenWindow(owner, expiresAtMs, remainingMs) {
    const row = owned(owner);
    if (!row || row.reason || !row.approved || row.steps || row.models || row.sessionTracked || row.backendTracked
        || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= 0 || !Number.isSafeInteger(remainingMs)
        || remainingMs <= 0 || remainingMs > LIFETIME_MS) return result(false, 'window_denied');
    // This can ONLY reduce an existing original permit; never mint a new one.
    row.deadlineMono = Math.min(row.deadlineMono, row.lastMono + remainingMs);
    row.deadlineWall = Math.min(row.deadlineWall, expiresAtMs);
    try {
      clock.clear(row.timer); row.timer = null;
      if (check(row)) return result(false, row.reason);
      row.timer = clock.set(() => stop(row, 'expired'), Math.min(row.deadlineMono-row.lastMono, row.deadlineWall-row.lastWall));
      if (row.timer === null || row.timer === undefined) throw Error();
      if (row.reason) cleanup(row);
    } catch { row.cleanupFailed = true; stop(row, 'lifecycle_unavailable'); }
    return result(!row.reason, row.reason || 'window_shortened');
  }
  function finish(owner) {
    const row = owned(owner);
    if (!row) return result(false, 'owner_invalid');
    stop(row, 'closed'); return result(true, row.reason);
  }
  function revoke(owner, reason) {
    if (!['configuration_changed', 'configuration_unavailable', 'parent_counter_changed', 'execution_unknown',
      'receipt_denied', 'execution_failed', 'resources_changed', 'cancelled', 'service_denied',
      'budget_exhausted', 'owner_exited_unknown', 'service_busy', 'expired', 'clock_invalid'].includes(reason)) return result(false, 'reason_invalid');
    const row = owned(owner);
    if (!row) return result(false, 'owner_invalid');
    stop(row, reason); return result(true, row.reason);
  }
  function close() { closed = true; if (current) stop(current, 'factory_closed'); return status(); }
  function status() {
    if (!current) return Object.freeze({ phase: closed ? 'closed' : 'idle', code: closed ? 'factory_closed' : 'idle' });
    check(current); return view(current);
  }
  function authority(owner) {
    const row = owned(owner);
    if (!row) return result(false, 'owner_invalid');
    if (row.reason || !row.approved) return result(false, row.reason || 'not_authorized');
    return result(true, 'authorized', { recipient: Object.freeze(Object.fromEntries(['kind', 'origin', 'model', 'revision']
      .map((key, index) => [key, JSON.parse(row.pin.recipient)[index]]))), signal: row.abort.signal,
    remainingMs: Math.max(0, Math.floor(Math.min(row.deadlineMono - row.lastMono, row.deadlineWall - row.lastWall))), expiresAtMs: row.deadlineWall,
    policyRevision: row.pin.policyRevision, networkRevision: row.pin.networkRevision, stepsUsed: row.steps, modelSlotsUsed: row.models });
  }
  function matchesHostIdentity(owner, frame, backend) {
    const row = owned(owner);
    return Boolean(row && row.approved && !row.reason && row.pin.frame === frame && row.pin.backend === backend);
  }
  const factory = Object.freeze({ begin, consumeStep: owner => consume(owner, 'step'), consumeModelSlot: owner => consume(owner, 'model'), retain, retainAuditOwner, expectAuditOwnerClose, retainBackendOwner, expectBackendOwnerClose, retainSessionOwner, expectSessionOwnerClose, shortenWindow, matchesHostIdentity, cancel, finish, close, status, authority, revoke });
  privateFactories.add(factory);
  return factory;
}
module.exports = { createPrivateParentFactory, isPrivateParentFactory: value => privateFactories.has(value) };
