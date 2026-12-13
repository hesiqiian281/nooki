'use strict';
// Offline trusted assembly only. There is deliberately no production parent producer.
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { createAgentAudit } = require('./local-task-agent-audit.contract');
const { exact, integer, portOptions, CODES, fault, errorCode } = require('./local-task-agent-policy.contract');
const PARENTS = new WeakMap(), READS = new WeakMap(), SNAPSHOTS = new WeakMap(), MODELS = new WeakMap(), VIEWS = new WeakMap();
const KEYS = ['owner', 'runId', 'generation', 'backendRevision', 'policyRevision', 'recipientRevision', 'expiresAtMs',
  'remainingSteps', 'remainingModelRequests', 'usageValid', 'localReadAllowed', 'modelMetadataAllowed'];
const REVISIONS = ['runId', 'generation', 'backendRevision', 'policyRevision', 'recipientRevision', 'expiresAtMs'];
const DEFAULTS = { now: () => performance.now(), wallNow: Date.now, createAudit: createAgentAudit };
const id = () => crypto.randomBytes(16).toString('hex');
function state(value) {
  return exact(value, KEYS) && value.owner && typeof value.owner === 'object'
    && typeof value.runId === 'string' && /^[a-f0-9]{48}$/.test(value.runId) && integer(value.generation, 1000000)
    && ['backendRevision', 'policyRevision', 'recipientRevision'].every(k => typeof value[k] === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value[k]))
    && Number.isSafeInteger(value.expiresAtMs) && value.expiresAtMs > 0
    && integer(value.remainingSteps, 40) && integer(value.remainingModelRequests, 50)
    && ['usageValid', 'localReadAllowed', 'modelMetadataAllowed'].every(k => typeof value[k] === 'boolean');
}
function rowOf(binding) { const row = PARENTS.get(binding); if (!row) throw fault('parent_invalid'); return row; }
function stop(row, reason) {
  if (row.stopped) return;
  row.stopped = reason;
  if (reason !== 'closed' && row.audit && !row.auditFailed) record(row, 'withheld', row.auditId, reason);
  const model = row.modelTicket && MODELS.get(row.modelTicket);
  // A reserved but untaken ticket cannot have started work. A taken ticket stays busy until its actual promise settles.
  if (model && !model.taken && !model.settled) {
    model.settled = true; row.modelBusy = false; record(row, 'transport_settled', model.requestId, 'cancelled');
  }
  for (const listener of [...row.listeners]) { try { listener(); } catch { row.cleanupFailed = true; } }
}
function record(row, event, requestId, code) {
  if (!row.audit || row.auditFailed || row.closed) return false;
  try {
    row.audit.append(event, { parentId: row.auditId, requestId, code, localSteps: row.steps,
      modelReservations: row.models, atMs: row.ports.wallNow() }); return true;
  } catch { row.auditFailed = true; stop(row, 'audit_failed'); return false; }
}
function check(row) {
  if (row.stopped) return row.stopped;
  try {
    const mono = row.ports.now(), wall = row.ports.wallNow();
    if (!Number.isFinite(mono) || mono < row.lastMono || !Number.isSafeInteger(wall) || wall < row.lastWall) throw fault('clock_invalid');
    row.lastMono = mono; row.lastWall = wall;
    if (mono >= row.deadline || wall >= row.initial.expiresAtMs) throw fault('expired');
    const current = row.parent.snapshot();
    if (!state(current) || current.owner !== row.initial.owner || row.parent.live() !== true) throw fault('parent_invalid');
    if (REVISIONS.some(k => current[k] !== row.initial[k])) throw fault('config_changed');
    if (current.remainingSteps > row.lastSteps || current.remainingModelRequests > row.lastModels) throw fault('parent_invalid');
    row.lastSteps = current.remainingSteps; row.lastModels = current.remainingModelRequests;
    if (!current.localReadAllowed) throw fault('parent_denied');
    if (!current.modelMetadataAllowed) throw fault('recipient_denied');
    if (!current.usageValid) throw fault('budget_exhausted');
    if (row.parent.signal.aborted) throw fault('cancelled');
    return null;
  } catch (error) { stop(row, errorCode(error, 'parent_invalid')); return row.stopped; }
}
function activate(row) {
  if (!row.listening) { row.parent.signal.addEventListener('abort', row.abort, { once: true }); row.listening = true; }
}
function live(row) { const code = check(row); if (code) throw fault(code); }
function audit(row) {
  if (row.audit) { if (row.auditFailed) throw fault('audit_failed'); return; }
  try {
    row.audit = row.ports.createAudit();
    if (!record(row, 'parent_bound', row.auditId, 'reserved')) throw fault('audit_failed');
  } catch { row.auditFailed = true; stop(row, 'audit_failed'); throw fault('audit_failed'); }
}
function createLocalParentBindingForTest(parent, ports = {}) {
  if (!exact(parent, ['snapshot', 'consumeStep', 'reserveModel', 'live', 'signal'])
      || !['snapshot', 'consumeStep', 'reserveModel', 'live'].every(k => typeof parent[k] === 'function')
      || !(parent.signal instanceof AbortSignal) || !portOptions(ports, Object.keys(DEFAULTS))) throw fault('parent_invalid');
  const actual = { ...DEFAULTS, ...ports };
  const initial = parent.snapshot(), mono = actual.now(), wall = actual.wallNow();
  if (!state(initial) || !Number.isFinite(mono) || mono < 0 || !Number.isSafeInteger(wall) || wall < 1
      || initial.expiresAtMs <= wall || initial.expiresAtMs - wall > 600000) throw fault('parent_invalid');
  const binding = Object.freeze({ kind: 'offline-local-parent' });
  const row = { parent, ports: actual, initial: Object.freeze({ ...initial }), deadline: mono + initial.expiresAtMs - wall,
    lastMono: mono, lastWall: wall, lastSteps: initial.remainingSteps, lastModels: initial.remainingModelRequests,
    stopped: null, audit: null, auditId: id(), auditFailed: false, cleanupFailed: false, closed: false, closing: false,
    steps: 0, models: 0, readUsed: false, readBusy: false, modelBusy: false, reserving: false,
    listeners: new Set(), listening: false, view: null };
  row.abort = () => stop(row, 'cancelled'); PARENTS.set(binding, row);
  return binding;
}
function parentStatus(binding) {
  const r = rowOf(binding); check(r);
  return Object.freeze({ stopped: r.stopped, localSteps: r.steps, modelReservations: r.models,
    readInFlight: r.readBusy, modelInFlight: r.modelBusy, listeners: r.listeners.size, signalListener: r.listening,
    audit: r.auditFailed ? 'failed' : r.audit ? 'recorded' : 'not_started', auditClosed: r.closed,
    cleanup: r.readBusy || r.modelBusy ? 'pending' : r.cleanupFailed || r.auditFailed ? 'failed' : 'complete' });
}
function parentRemaining(binding) {
  const r = rowOf(binding); live(r); return Math.max(0, Math.min(r.deadline - r.lastMono, r.initial.expiresAtMs - r.lastWall));
}
function subscribeParent(binding, fn) {
  const r = rowOf(binding); if (typeof fn !== 'function') throw fault('parent_invalid'); activate(r);
  r.listeners.add(fn); if (check(r)) fn(); return () => r.listeners.delete(fn);
}
function reserveLocalRead(binding) {
  const r = rowOf(binding);
  if (r.reserving || r.readBusy || r.modelBusy) throw fault('busy');
  r.reserving = true;
  try {
    live(r);
    if (r.readUsed) throw fault('already_used');
    if (!r.lastSteps || !r.lastModels) throw fault('budget_exhausted');
    activate(r);
    audit(r); live(r); r.readUsed = true;
    const before = r.lastSteps;
    if (r.parent.consumeStep() !== true) { stop(r, 'budget_exhausted'); throw fault('budget_exhausted'); }
    r.steps = 1; live(r);
    if (r.lastSteps !== before - 1) { stop(r, 'parent_invalid'); throw fault('parent_invalid'); }
    const ticket = Object.freeze({ kind: 'local-read-ticket' });
    const item = { binding, requestId: id(), used: false, settled: false, verified: false };
    READS.set(ticket, item);
    if (!record(r, 'tool_reserved', item.requestId, 'reserved')) throw fault('audit_failed');
    live(r); r.readBusy = true; return ticket;
  } finally { r.reserving = false; }
}
function claimLocalRead(binding, ticket) {
  const r = rowOf(binding), item = READS.get(ticket); live(r);
  if (!item || item.binding !== binding || item.used || item.settled || !r.readBusy) throw fault('parent_invalid');
  item.used = true; return Object.freeze({ requestId: item.requestId,
    now: () => { live(r); return r.lastMono; }, expiresAtMs: r.lastMono + Math.min(30000, parentRemaining(binding)) });
}
function modelBalanceForRead(r) {
  live(r);
  if (!r.lastModels) { stop(r, 'budget_exhausted'); throw fault('budget_exhausted'); }
}
function guardLocalRead(binding, ticket) {
  const r = rowOf(binding), item = READS.get(ticket); modelBalanceForRead(r);
  if (!item || item.binding !== binding || !item.used || item.settled || !r.readBusy) throw fault('parent_invalid');
}
function recordReadResult(binding, ticket, code) {
  const r = rowOf(binding), item = READS.get(ticket);
  if (!item || item.binding !== binding || !item.used || item.settled || item.terminal || !CODES.includes(code)) throw fault('parent_invalid');
  if (!record(r, 'host_terminal', item.requestId, code)) throw fault('audit_failed');
  item.terminal = true;
  item.verified = code === 'completed';
}
function finishLocalRead(binding, ticket, cleanupComplete) {
  const r = rowOf(binding), item = READS.get(ticket);
  if (!item || item.binding !== binding || item.settled) return false;
  item.settled = true; r.readBusy = false;
  if (cleanupComplete !== true) { r.cleanupFailed = true; stop(r, 'cleanup_failed'); }
  finishClose(r); return true;
}
function publishReadMetadata(binding, ticket, byteCount) {
  const r = rowOf(binding), item = READS.get(ticket); modelBalanceForRead(r);
  if (!item || item.binding !== binding || !item.settled || !item.verified || r.cleanupFailed || !integer(byteCount, 8192) || r.view) throw fault('result_invalid');
  if (!record(r, 'projection_ready', item.requestId, 'completed')) throw fault('audit_failed');
  modelBalanceForRead(r); const view = Object.freeze({ status: 'read_verified', byteCount, truncated: false });
  const projection = Object.freeze({ kind: 'local-read-projection' }); VIEWS.set(projection, { binding, view }); r.view = projection;
  return Object.freeze({ projection, view });
}
function makeModelSnapshot(binding, projection) {
  const r = rowOf(binding); live(r); let payload;
  if (projection === undefined) {
    if (r.models || r.readUsed) throw fault('parent_invalid');
    payload = '检查固定合成夹具，只返回读取字节数、核验及清理状态。';
  } else {
    const item = VIEWS.get(projection);
    if (!item || item.binding !== binding || r.view !== projection) throw fault('result_invalid');
    payload = JSON.stringify(item.view);
  }
  const snapshot = Object.freeze({ kind: 'local-model-snapshot' }); SNAPSHOTS.set(snapshot, { binding, payload, projection, used: false }); return snapshot;
}
function reserveModelTicket(binding, snapshot) {
  const r = rowOf(binding), packet = SNAPSHOTS.get(snapshot);
  if (r.reserving || r.modelBusy || r.readBusy) throw fault('busy');
  r.reserving = true;
  try {
    live(r);
    if (!packet || packet.binding !== binding || packet.used
        || (packet.projection === undefined ? r.readUsed || r.models !== 0 : r.view !== packet.projection)) throw fault('recipient_denied');
    if (r.models >= 2 || !r.lastModels) throw fault('budget_exhausted');
    activate(r);
    audit(r); live(r); packet.used = true; const before = r.lastModels;
    if (r.parent.reserveModel() !== true) { stop(r, 'budget_exhausted'); throw fault('budget_exhausted'); }
    r.models++; live(r);
    if (r.lastModels !== before - 1) { stop(r, 'parent_invalid'); throw fault('parent_invalid'); }
    const ticket = Object.freeze({ kind: 'local-model-ticket' });
    const item = { binding, snapshot, requestId: id(), taken: false, tracked: false, settled: false };
    MODELS.set(ticket, item);
    if (!record(r, 'model_reserved', item.requestId, 'reserved')) throw fault('audit_failed');
    r.modelTicket = ticket; r.modelBusy = true; live(r); return ticket;
  } finally { r.reserving = false; }
}
function takeModelTicket(binding, ticket, snapshot) {
  const r = rowOf(binding), item = MODELS.get(ticket); live(r);
  if (!item || item.binding !== binding || item.snapshot !== snapshot || item.taken || item.settled) throw fault('recipient_denied');
  item.taken = true;
  return Object.freeze({ content: SNAPSHOTS.get(snapshot).payload });
}
function trackModelSettlement(binding, ticket, promise) {
  const r = rowOf(binding), item = MODELS.get(ticket);
  if (!item || item.binding !== binding || !item.taken || item.tracked || !(promise instanceof Promise)) throw fault('parent_invalid');
  item.tracked = true;
  const settle = code => {
    item.settled = true; r.modelBusy = false;
    record(r, 'transport_settled', item.requestId, code);
    if (code === 'model_failed') stop(r, 'model_failed');
    finishClose(r);
  };
  return promise.then(() => settle('completed'), () => settle('model_failed'));
}
function revokeParent(binding, reason = 'cancelled') {
  if (!['cancelled', 'expired', 'config_changed', 'cleanup_failed'].includes(reason)) throw fault('parent_invalid');
  stop(rowOf(binding), reason);
}
function finishClose(r) {
  if (!r.closing || r.closed || r.modelBusy || r.readBusy) return;
  if (r.audit && !r.auditFailed) record(r, 'cleanup_terminal', r.auditId, r.cleanupFailed ? 'cleanup_failed' : 'closed');
  try { r.audit?.close(); } catch { r.auditFailed = true; r.cleanupFailed = true; }
  if (r.listening) r.parent.signal.removeEventListener('abort', r.abort);
  r.listening = false; r.listeners.clear(); r.closed = true;
}
function closeParent(binding) {
  const r = rowOf(binding); r.closing = true; stop(r, 'closed'); finishClose(r); return parentStatus(binding);
}
function parentAuditDirectory(binding) { return rowOf(binding).audit?.location() || null; }
module.exports = { createLocalParentBindingForTest, parentStatus, parentRemaining, subscribeParent,
  reserveLocalRead, claimLocalRead, guardLocalRead, recordReadResult, finishLocalRead, publishReadMetadata,
  makeModelSnapshot, reserveModelTicket, takeModelTicket, trackModelSettlement, revokeParent, closeParent, parentAuditDirectory };
