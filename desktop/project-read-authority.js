'use strict';

// PR1 contract ONLY. All ports are trusted synthetic dependencies; no main/IPC,
// filesystem, native reader, model, journal or production authority is installed.
const crypto = require('node:crypto');
const path = require('node:path');
const VERSION = 'project-read-authority-contract-v1';
const ID = /^[a-f0-9]{48}$/;
const REV = /^[A-Za-z0-9._:-]{1,80}$/;
const TASKS = new WeakSet(), BUDGETS = new WeakSet();
const LIMITS = Object.freeze({ files: 128, nodes: 256, depth: 8, fileBytes: 65536,
  captureBytes: 262144, physicalBytes: 524288, chunkBytes: 16384, metadataCalls: 32 });
const REASONS = new Set(['cancelled', 'document_changed', 'owner_gone', 'locked', 'policy_changed',
  'recipient_changed', 'task_changed', 'root_changed', 'disabled', 'released']);
const object = v => v !== null && typeof v === 'object';
const record = v => object(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v))
  && Reflect.ownKeys(v).every(k => typeof k === 'string' && Object.getOwnPropertyDescriptor(v, k)?.enumerable
    && Object.hasOwn(Object.getOwnPropertyDescriptor(v, k), 'value'));
const exact = (v, keys) => record(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const ref = () => crypto.randomBytes(24).toString('hex');
const revision = v => typeof v === 'string' && REV.test(v);
function fail(code) { const e = new Error(code); e.code = code; throw e; }

// Lexical rejection only; this NEVER proves native containment or object safety.
function selectedRootSyntax(raw) {
  if (typeof raw !== 'string' || !raw.isWellFormed() || raw.length > 2048 || !/^[A-Za-z]:\\/.test(raw)
      || /[\u0000-\u001f\u007f"<>|?*/]/.test(raw) || raw.slice(2).includes(':')) return null;
  const parts = raw.slice(3).split('\\');
  if (parts.some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p)
      || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(p))) return null;
  return path.win32.normalize(raw) === raw ? raw : null;
}
function rootAllowed(raw, denied) {
  const normalized = selectedRootSyntax(raw);
  if (!normalized || normalized.slice(3).split('\\').some(p =>
    /^(?:\.git|\.env(?:\..*)?|\.ssh|\.aws|\.codex|\.gnupg|credentials|secrets)$/i.test(p))) return false;
  const candidate = normalized.toLowerCase();
  return !denied.some(p => candidate === p || candidate.startsWith(p + '\\') || p.startsWith(candidate + '\\'));
}
function identity(v) {
  return exact(v, ['volumeId', 'fileId', 'generation'])
    && ['volumeId', 'fileId', 'generation'].every(k => revision(v[k]));
}
function createProjectReadAuthorityForTest({ enabled = false, task, budget, recipient, binding,
  policy, current, reserveAction, ports, signal, expiresAtMs, now = Date.now } = {}) {
  if (typeof enabled !== 'boolean') fail('enablement_invalid');
  if (!enabled) return null; // Do not even call current/clock/ports in the default path.
  if (![task, budget, recipient].every(object) || !exact(binding,
    ['window', 'contents', 'frame', 'document', 'generation', 'processId', 'routingId', 'recipientRevision'])
      || !['window', 'contents', 'frame', 'document'].every(k => object(binding[k]))
      || !['generation', 'processId', 'routingId'].every(k => Number.isSafeInteger(binding[k]) && binding[k] >= 0)
      || !revision(binding.recipientRevision) || !exact(policy, ['revision', 'deniedRoots']) || !revision(policy.revision)
      || !Array.isArray(policy.deniedRoots) || policy.deniedRoots.length < 1 || policy.deniedRoots.length > 32
      || policy.deniedRoots.some(p => !selectedRootSyntax(p))
      || ![current, reserveAction, now].every(f => typeof f === 'function')
      || !exact(ports, ['pick', 'inspectRoot', 'verifyRoot', 'confirmLocalRead', 'closeRoot'])
      || Object.values(ports).some(f => typeof f !== 'function') || !(signal instanceof AbortSignal)
      || !Number.isSafeInteger(expiresAtMs) || expiresAtMs < 1) fail('configuration_invalid');
  // Binding is a trusted host input, not a renderer-created task/approval.
  if (TASKS.has(task) || BUDGETS.has(budget)) fail('parent_already_bound');
  const bound = Object.freeze({ ...binding }), io = Object.freeze({ ...ports });
  const policyRevision = policy.revision, denied = Object.freeze(policy.deniedRoots.map(p => p.toLowerCase()));
  let phase = 'idle', reason = null, lastClock = -Infinity, checking = false;
  let used = false, confirming = false, confirmationUsed = false, takeUsed = false;
  let selectionRef = null, rootRef = null, selectedPath = null, resource = null, rootIdentity = null, lease = null;
  let closing = null, closeAttempted = false, cleanupFailure = null, unknownResource = false, metadataCalls = 0;
  const documentRef = ref(), pending = new Set(), stopSignal = new AbortController();
  function cleanup() {
    if (cleanupFailure) return 'failed';
    if (pending.size || closing) return 'pending';
    if (unknownResource) return 'unknown';
    if (resource) return 'held';
    return 'complete';
  }
  function view(code) {
    return Object.freeze({ version: VERSION, phase, reason: code || reason || 'none', documentRef,
      selectionRef, rootRef, cleanup: cleanup(), cleanupReason: cleanupFailure || (unknownResource ? 'resource_unknown' : 'none'),
      metadataCalls, expiresAtMs, bodyRead: false, productionReady: false, applicationParentLedgerBound: false,
      windowsAttributesVerified: false, delivery: 'contract-local-only' });
  }
  function finishClose() {
    if (!reason || pending.size || closing || closeAttempted) return;
    lease = null;
    if (!resource) { if (!unknownResource) phase = 'closed'; return; }
    closeAttempted = true;
    const held = resource;
    closing = Promise.resolve().then(() => io.closeRoot(held)).then(receipt => {
      if (!exact(receipt, ['closed']) || receipt.closed !== true) fail('cleanup_failed');
      resource = null; selectedPath = null; rootIdentity = null; phase = 'closed';
    }).catch(() => { cleanupFailure = 'cleanup_failed'; }).finally(() => { closing = null; });
  }
  function stop(code) {
    if (!reason) { reason = code; phase = 'stopped'; lease = null; stopSignal.abort(); signal.removeEventListener('abort', onAbort); }
    finishClose();
  }
  function onAbort() { stop('cancelled'); }
  function unexpectedPromise(value) {
    if (value && typeof value.then === 'function') {
      const promise = Promise.resolve(value).catch(() => {}).finally(() => { pending.delete(promise); finishClose(); });
      pending.add(promise); return true;
    }
    return false;
  }
  function clock() {
    const t = now();
    if (!Number.isSafeInteger(t) || t < 0 || t < lastClock) fail('clock_invalid');
    lastClock = t;
    if (t >= expiresAtMs) fail('expired');
  }
  function guard() {
    if (reason) return false;
    if (checking) { stop('context_invalid'); return false; }
    checking = true;
    try {
      clock();
      if (signal.aborted || stopSignal.signal.aborted) fail('cancelled');
      const c = current();
      if (unexpectedPromise(c) || !exact(c, ['task', 'budget', 'recipient', 'window', 'contents', 'frame', 'document',
        'generation', 'processId', 'routingId', 'policyRevision', 'recipientRevision', 'expiresAtMs', 'active', 'locked', 'metadataOnlyAllowed'])) fail('context_invalid');
      if (c.task !== task || c.budget !== budget || c.expiresAtMs !== expiresAtMs) fail('task_changed');
      if (c.recipient !== recipient || c.recipientRevision !== bound.recipientRevision) fail('recipient_changed');
      if (c.policyRevision !== policyRevision) fail('policy_changed');
      if (c.active !== true || c.metadataOnlyAllowed !== true) fail('parent_denied');
      if (c.locked !== false) fail('locked');
      if (['window', 'contents', 'frame', 'document', 'generation', 'processId', 'routingId'].some(k => c[k] !== bound[k])
          || bound.window.webContents !== bound.contents || bound.contents.mainFrame !== bound.frame
          || bound.frame.parent !== null || bound.frame.detached !== false
          || bound.frame.processId !== bound.processId || bound.frame.routingId !== bound.routingId) fail('document_changed');
      clock();
      if (reason || signal.aborted) fail('cancelled');
      return true;
    } catch (e) {
      const allowed = ['clock_invalid', 'expired', 'cancelled', 'task_changed', 'recipient_changed', 'policy_changed',
        'parent_denied', 'locked', 'document_changed'];
      stop(allowed.includes(e.code) ? e.code : 'context_invalid'); return false;
    } finally { checking = false; }
  }
  function request(event, raw, keys) {
    if (!guard()) return false;
    try {
      return exact(event, ['sender', 'senderFrame']) && event.sender === bound.contents && event.senderFrame === bound.frame
        && exact(raw, keys) && raw.documentRef === documentRef
        && keys.every(k => typeof raw[k] === 'string' && ID.test(raw[k]));
    } catch { return false; }
  }
  function reserve(stage) {
    if (!guard()) return false;
    try {
      const result = reserveAction(Object.freeze({ task, budget, stage, expiresAtMs }));
      if (unexpectedPromise(result) || result !== true) { stop('budget_denied'); return false; }
      return guard();
    } catch { stop('budget_denied'); return false; }
  }
  function start(job) {
    const token = {};
    pending.add(token);
    const promise = Promise.resolve().then(job).catch(() => { stop('port_failed'); return null; }).finally(() => {
      pending.delete(token); finishClose();
    });
    token.promise = promise;
    return promise;
  }
  function portRequest(extra = {}) {
    return Object.freeze({ task, budget, recipient, selectionRef, rootRef, expiresAtMs,
      limits: LIMITS, signal: stopSignal.signal, ...extra });
  }
  async function verify() {
    if (!guard()) return false;
    if (++metadataCalls > LIMITS.metadataCalls || !reserve('verify_root_metadata')) { stop('budget_denied'); return false; }
    const result = await io.verifyRoot(portRequest({ resource, identity: rootIdentity }));
    if (!guard()) return false;
    if (result !== true) { stop('root_changed'); return false; }
    return true;
  }
  function select(event, raw) {
    if (!request(event, raw, ['documentRef', 'intentId'])) return Promise.resolve(view(reason || 'request_invalid'));
    if (used) return Promise.resolve(view('selection_used'));
    used = true; selectionRef = ref(); phase = 'picking';
    return start(async () => {
      if (!reserve('pick_root')) return view();
      const picked = await io.pick(portRequest());
      if (!guard()) return view();
      if (exact(picked, ['cancelled']) && picked.cancelled === true) { stop('cancelled'); return view(); }
      if (!exact(picked, ['cancelled', 'path']) || picked.cancelled !== false || !rootAllowed(picked.path, denied)) {
        stop('root_denied'); return view();
      }
      selectedPath = picked.path; phase = 'selected_for_identity_check';
      if (++metadataCalls > LIMITS.metadataCalls || !reserve('inspect_root_metadata')) return view();
      unknownResource = true; // A thrown/lost receipt cannot prove no native handle was opened.
      const inspected = await io.inspectRoot(portRequest({ path: selectedPath }));
      // Register even a late/invalid receipt before testing liveness, so its owned
      // resource is closed. A missing handle is unknown, never a zero-resource proof.
      if (record(inspected) && object(inspected.resource)) { resource = inspected.resource; unknownResource = false; }
      if (!guard()) return view();
      if (!exact(inspected, ['resource', 'identity']) || !resource || !identity(inspected.identity)) {
        stop('metadata_invalid'); return view();
      }
      rootIdentity = Object.freeze({ ...inspected.identity }); rootRef = ref(); phase = 'awaiting_local_approval';
      return view();
    }).then(() => view());
  }
  function confirm(event, raw) {
    if (!request(event, raw, ['documentRef', 'selectionRef']) || raw.selectionRef !== selectionRef) return Promise.resolve(null);
    if (phase !== 'awaiting_local_approval' || confirmationUsed || confirming) return Promise.resolve(null);
    confirmationUsed = true; confirming = true;
    return start(async () => {
      try {
        if (!await verify() || !reserve('confirm_local_read')) return null;
        const accepted = await io.confirmLocalRead(portRequest({ path: selectedPath, identity: rootIdentity,
          scope: 'bounded-local-read-only', policyRevision, recipientRevision: bound.recipientRevision }));
        if (!guard()) return null;
        if (accepted !== true) { stop('approval_denied'); return null; }
        if (!await verify()) return null;
        lease = Object.freeze({ kind: VERSION }); phase = 'authorized_local_read';
        return lease; // Private host-only object. view() never serializes the lease/path/identity.
      } finally { confirming = false; }
    });
  }
  function takeLocalLeaseForTest(grant, target) {
    const owned = lease !== null && lease === grant;
    lease = null; // Burn before any await or verification; invalid use cannot replay.
    if (!guard()) return Promise.resolve(null);
    if (!owned || takeUsed || !exact(target, ['task', 'budget', 'recipient', 'rootRef'])
        || target.task !== task || target.budget !== budget || target.recipient !== recipient || target.rootRef !== rootRef) {
      stop('lease_invalid'); return Promise.resolve(null);
    }
    takeUsed = true;
    return start(async () => {
      if (!await verify()) return null;
      phase = 'lease_consumed';
      // Evidence of contract consumption, NOT a native/read capability. No handle
      // or path escapes. PR2/PR3 require their own native and real-parent evidence.
      return Object.freeze({ version: VERSION, selectionRef, rootRef, identity: rootIdentity,
        limits: LIMITS, expiresAtMs, scope: 'bounded-local-read-only', contractOnly: true });
    });
  }
  async function settled() {
    for (;;) {
      const jobs = [...pending].map(p => p.promise || p);
      if (closing) jobs.push(closing);
      if (!jobs.length) return view();
      await Promise.allSettled(jobs);
    }
  }
  function cancel(event, raw) {
    if (!request(event, raw, ['documentRef', 'selectionRef']) || raw.selectionRef !== selectionRef) return view(reason || 'request_invalid');
    stop('cancelled'); return view();
  }
  function revoke(code = 'cancelled') {
    if (!REASONS.has(code)) fail('reason_invalid');
    stop(code); return view();
  }
  TASKS.add(task); BUDGETS.add(budget);
  signal.addEventListener('abort', onAbort, { once: true });
  // Start checking only after the handle exists; malformed async dependencies
  // remain observable through settled(), rather than escaping the constructor.
  const api = Object.freeze({ state: () => { guard(); return view(); }, select, confirm, cancel,
    takeLocalLeaseForTest, revoke, settled });
  guard();
  return api;
}

module.exports = Object.freeze({ VERSION, LIMITS, selectedRootSyntax, createProjectReadAuthorityForTest });
