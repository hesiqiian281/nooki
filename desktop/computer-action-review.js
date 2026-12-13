'use strict';
const crypto = require('node:crypto');
const ref = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
// Host-produced evidence only. This digest is private, never a renderer grant.
// `submit` is additive: when it is absent the serialized field set is byte-identical
// to the C3b1 shape, so every existing caller keeps its exact key. When present it
// carries only the submit-evidence version and digest, so a change of read-back
// evidence (including readable -> unreadable) revokes a pending card.
function actionReviewKey(action, binding, target, transfer, submit = null) {
  const fields = { action, sourceId: binding.sourceId, title: binding.title, processId: binding.processId,
    handle: binding.handle, runtimeId: binding.runtimeId, dpi: binding.dpi, windowRect: binding.windowRect,
    clientRect: binding.clientRect, target,
    transfer: transfer ? { source: transfer.source.ref, destination: transfer.destination.ref,
      capturedAtMs: transfer.receipt.capturedAtMs, sourceBinding: { sourceId: transfer.receipt.binding.sourceId,
        title: transfer.receipt.binding.title, processId: transfer.receipt.binding.processId } } : null };
  if (submit) fields.submit = { version: submit.version, digest: submit.digest };
  return crypto.createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}
function normalizeReview(value) {
  const keys = ['action', 'windowTitle', 'controlLabel', 'proposedText', 'sourceLabel'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length
      || !keys.every(key => Object.hasOwn(value, key))) return null;
  const string = (text, max, empty = false) => typeof text === 'string' && text.length <= max
    && (empty || text.trim().length > 0) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text);
  if (!string(value.action, 300) || !string(value.windowTitle, 512) || !string(value.controlLabel, 180, true)
      || !string(value.sourceLabel, 512, true) || (value.proposedText !== null && !string(value.proposedText, 280))) return null;
  return Object.freeze({ ...value });
}
// A read-only preview binds the native dialog to host evidence. Its receipt is
// not permission: only the main process's affirmative native response grants it.
// Legacy review/ACK remains for older internal consumers, never for preview rows.
function createComputerActionReviews({ publish = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let pending = null;
  const current = row => {
    try { return pending === row && !row.scope.signal.aborted && now() < row.expiresAtMs && row.scope.current() === true; }
    catch { return false; }
  };
  function clear(row) {
    clearTimer(row.timer); row.scope.signal.removeEventListener('abort', row.abort);
    if (pending === row) pending = null;
    row.public = null; row.receipt = null; row.resolve(null); publish(null);
  }
  function cancel(sessionId) { if (pending && (!sessionId || pending.scope.sessionId === sessionId)) clear(pending); }
  function state() { if (pending && !current(pending)) clear(pending); return pending?.public || null; }
  function review(value, scope, previewOnly = false) {
    const detail = normalizeReview(value);
    if (!detail || !scope || !ref(scope.sessionId) || !ref(scope.requestId) || !ref(scope.observationToken)
        || !Number.isSafeInteger(scope.generation) || scope.generation < 0 || !/^[a-f0-9]{64}$/.test(scope.evidenceKey || '')
        || !scope.signal || scope.signal.aborted || typeof scope.signal.addEventListener !== 'function'
        || typeof scope.signal.removeEventListener !== 'function' || typeof scope.current !== 'function'
        || !Number.isFinite(scope.expiresAtMs) || scope.expiresAtMs <= now()) return Promise.resolve(null);
    if (pending) return Promise.resolve(null);
    // 90s: the user is usually looking at the TARGET window while this card waits in
    // the workspace - 30s expired before they could switch back and confirm (observed
    // in real runs 10-06/07). Still capped by the task deadline via scope.expiresAtMs.
    const row = { scope, previewOnly, expiresAtMs: Math.min(scope.expiresAtMs, now() + 90000) };
    row.public = Object.freeze({ ...detail, sessionId: scope.sessionId, ref: crypto.randomBytes(24).toString('hex'),
      expiresAtMs: row.expiresAtMs, evidence: 'proposed-action-only' });
    const promise = new Promise(resolve => { row.resolve = resolve; }); pending = row;
    row.abort = () => { if (pending === row) clear(row); };
    scope.signal.addEventListener('abort', row.abort, { once: true });
    row.timer = setTimer(row.abort, Math.max(1, row.expiresAtMs - now())); row.timer?.unref?.();
    if (!current(row)) clear(row); else {
      publish(row.public);
      if (previewOnly && current(row)) { row.receipt = Object.freeze({}); row.resolve(row.receipt); }
    }
    return promise;
  }
  function acknowledge(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3
        || !['sessionId', 'reviewRef', 'acknowledged'].every(key => Object.hasOwn(value, key))
        || !ref(value.sessionId) || !ref(value.reviewRef) || value.acknowledged !== true) return { ok: false };
    const row = pending;
    if (!row?.public || row.previewOnly || value.sessionId !== row.scope.sessionId || value.reviewRef !== row.public.ref) return { ok: false };
    if (!current(row)) { clear(row); return { ok: false }; }
    row.receipt = Object.freeze({}); // Identity, not copyable properties, is the proof.
    row.public = null; row.resolve(row.receipt); publish(null);
    return { ok: true }; // Native permission has NOT been given.
  }
  function isCurrent(receipt, evidenceKey) {
    const row = pending;
    return !!row && !!receipt && receipt === row.receipt && current(row) && evidenceKey === row.scope.evidenceKey;
  }
  function consume(receipt, evidenceKey) {
    const row = pending;
    if (!row || !receipt || receipt !== row.receipt) return false;
    const allowed = current(row) && evidenceKey === row.scope.evidenceKey;
    clear(row); return allowed;
  }
  return Object.freeze({ review, preview: (value, scope) => review(value, scope, true), acknowledge, isCurrent, consume, cancel, state });
}
module.exports = { actionReviewKey, normalizeReview, createComputerActionReviews };
