'use strict';
// Default-off T2-A candidate: host-private metadata/approval/plan issuance only.
// No FS/native capture/IPC/main/model. Injected ports do not prove production authority.
const crypto = require('node:crypto');
const { exact } = require('./local-code-channel');
const contract = require('./project-read-copy-contract');
const { selectedRootSyntax } = require('./project-read-authority');
const TASKS = new WeakSet(), BUDGETS = new WeakSet();
const LEASES = new WeakMap(), PLANS = new WeakMap();
const BINDING_KEYS = ['window', 'contents', 'frame', 'document', 'generation', 'processId', 'routingId', 'recipientRevision'];
const CURRENT_KEYS = ['task', 'budget', 'recipient', ...BINDING_KEYS, 'policyRevision', 'contractVersion', 'deadline', 'expiresAtMs', 'active', 'locked', 'metadataOnlyAllowed'];
const PORT_KEYS = ['pickCopy', 'inspectSelection', 'verifySelection', 'confirmLocalRead', 'closeSelection'];
const REASONS = new Set(['cancelled', 'document_changed', 'owner_gone', 'locked', 'policy_changed', 'recipient_changed', 'task_changed', 'root_changed', 'released']);
const CODES = new Set(['configuration_invalid', 'clock_invalid', 'expired', 'cancelled', 'document_changed', 'owner_gone', 'locked',
  'policy_changed', 'recipient_changed', 'task_changed', 'root_changed', 'released', 'budget_denied', 'audit_failed', 'context_invalid',
  'parent_denied', 'selection_denied', 'file_scope_invalid', 'metadata_invalid', 'limits_invalid', 'object_alias', 'port_failed', 'approval_denied', 'lease_invalid']);
const ID = /^[a-f0-9]{48}$/;
const object = value => value !== null && typeof value === 'object';
const ref = () => crypto.randomBytes(24).toString('hex');
function fail(code) { const e = new Error(code); e.code = code; throw e; }
function createCooperativeCopyAuthorityCandidate({ enabled = false, task, budget, recipient, binding, policy, current,
  reserveAction, audit, ports, signal, deadline, expiresAtMs, now = Date.now, clock = () => performance.now()/1000 } = {}) {
  if (typeof enabled !== 'boolean') fail('enablement_invalid');
  if (!enabled) return null;
  if (![task, budget, recipient].every(object) || !exact(binding, BINDING_KEYS)
      || !['window', 'contents', 'frame', 'document'].every(k => object(binding[k]))
      || !['generation', 'processId', 'routingId'].every(k => Number.isSafeInteger(binding[k]) && binding[k] >= 0)
      || !contract.revision(binding.recipientRevision) || !exact(policy, ['revision', 'contractVersion', 'deniedRoots', 'limits'])
      || !contract.revision(policy.revision) || policy.contractVersion !== contract.VERSION
      || !Array.isArray(policy.deniedRoots) || policy.deniedRoots.length < 1 || policy.deniedRoots.length > 32
      || policy.deniedRoots.some(p => !selectedRootSyntax(p)) || !exact(ports, PORT_KEYS) || !Object.values(ports).every(f => typeof f === 'function')
      || ![current, reserveAction, audit, now, clock].every(f => typeof f === 'function') || !(signal instanceof AbortSignal)
      || !Number.isFinite(deadline) || !Number.isSafeInteger(expiresAtMs) || expiresAtMs < 1) fail('configuration_invalid');
  const limits = contract.freezeLimits(policy.limits), denied = Object.freeze(policy.deniedRoots.map(p => p.toLowerCase()));
  const bound = Object.freeze({ ...binding }), io = Object.freeze({ ...ports }), policyRevision = policy.revision;
  if (TASKS.has(task) || BUDGETS.has(budget)) fail('parent_already_bound');
  const privateOwner = {}, documentRef = ref(), stopSignal = new AbortController(), pending = new Set();
  let phase = 'idle', reason = null, cleanupFailure = null, unknownResource = false, resource = null, closeAttempted = false, closing = null;
  let selectedPath = null, selectedFiles = null, frozen = null, lease = null, plan = null;
  let selectionRef = null, used = false, confirming = false, takeUsed = false, metadataCalls = 0, checking = false;
  let lastWall = -Infinity, lastMono = -Infinity, timer = null;
  function view(code) {
    return Object.freeze({ contractVersion: contract.VERSION, phase, reason: code || reason || 'none', documentRef, selectionRef,
      manifestDigest: frozen?.digest || null, selectedFiles: frozen?.manifest.files.length || 0, selectedBytes: frozen?.manifest.selectedBytes || 0,
      deadline, expiresAtMs, metadataCalls, bodyRead: false, inventoryComplete: false,
      cleanup: cleanupFailure ? 'failed' : pending.size || closing ? 'pending' : unknownResource ? 'unknown' : resource ? 'held' : 'complete',
      cleanupReason: cleanupFailure || (unknownResource ? 'resource_unknown' : 'none'),
      profile: contract.PROFILE, limits, contractOnly: true, nativeReadAuthorized: false,
      applicationParentLedgerBound: false, durableAuditVerified: false, productionReady: false });
  }
  function cleanup() {
    if (!reason || pending.size || closing || closeAttempted) return;
    lease = null; plan = null;
    if (!resource) { if (!unknownResource) phase = 'closed'; return; }
    closeAttempted = true;
    const held = resource;
    closing = Promise.resolve().then(() => io.closeSelection(held)).then(r => {
      if (!exact(r, ['closed']) || r.closed !== true) fail('cleanup_failed');
      resource = null; selectedPath = null; selectedFiles = null; phase = 'closed';
    }).catch(() => { cleanupFailure = 'cleanup_failed'; }).finally(() => { closing = null; });
  }
  function stop(code) {
    if (!reason) {
      reason = CODES.has(code) ? code : 'port_failed'; phase = 'stopped';
      lease = null; plan = null; clearTimeout(timer); stopSignal.abort(); signal.removeEventListener('abort', onAbort);
    }
    cleanup();
  }
  function onAbort() { stop('cancelled'); }
  function unexpectedPromise(value) {
    if (!value || typeof value.then !== 'function') return false;
    const job = Promise.resolve(value).catch(() => {}).finally(() => { pending.delete(job); cleanup(); });
    pending.add(job); return true;
  }
  function checkClocks() {
    const a = now(), b = clock();
    if (!Number.isSafeInteger(a) || !Number.isFinite(b) || a < lastWall || b < lastMono) fail('clock_invalid');
    lastWall = a; lastMono = b;
    if (a >= expiresAtMs || b >= deadline) fail('expired');
  }
  function guard() {
    if (reason) return false;
    if (checking) { stop('context_invalid'); return false; }
    checking = true;
    try {
      checkClocks(); if (signal.aborted) fail('cancelled');
      const c = current();
      if (unexpectedPromise(c) || !exact(c, CURRENT_KEYS)) fail('context_invalid');
      if (c.task !== task || c.budget !== budget || c.deadline !== deadline || c.expiresAtMs !== expiresAtMs) fail('task_changed');
      if (c.recipient !== recipient || c.recipientRevision !== bound.recipientRevision) fail('recipient_changed');
      if (c.policyRevision !== policyRevision || c.contractVersion !== contract.VERSION) fail('policy_changed');
      if (c.active !== true || c.metadataOnlyAllowed !== true) fail('parent_denied');
      if (c.locked !== false) fail('locked');
      if (BINDING_KEYS.some(k => c[k] !== bound[k]) || bound.window.webContents !== bound.contents || bound.contents.mainFrame !== bound.frame
          || bound.frame.parent !== null || bound.frame.detached !== false || bound.frame.processId !== bound.processId || bound.frame.routingId !== bound.routingId) fail('document_changed');
      checkClocks(); if (reason || signal.aborted) fail('cancelled');
      return true;
    } catch (e) { stop(CODES.has(e.code) ? e.code : 'context_invalid'); return false; }
    finally { checking = false; }
  }
  function request(event, raw, keys) {
    if (!guard()) return false;
    return exact(event, ['sender', 'senderFrame']) && event.sender === bound.contents && event.senderFrame === bound.frame
      && exact(raw, keys) && raw.documentRef === documentRef && keys.every(k => typeof raw[k] === 'string' && ID.test(raw[k]));
  }
  function reserve(stage) {
    if (!guard()) return false;
    try {
      const ok = reserveAction(Object.freeze({ task, budget, stage, deadline, expiresAtMs }));
      if (unexpectedPromise(ok) || ok !== true) { stop('budget_denied'); return false; }
      return guard();
    } catch { stop('budget_denied'); return false; }
  }
  function record(stage) {
    if (!guard()) return false;
    const event = Object.freeze({ contractVersion: contract.VERSION, selectionRef, manifestDigest: frozen?.digest || null,
      stage, expiresAtMs, localOnly: true }); // no paths, IDs, content or grant object in durable event
    try {
      const ok = audit(Object.freeze({ task, budget, event }));
      if (unexpectedPromise(ok) || ok !== true) { stop('audit_failed'); return false; }
      return guard();
    } catch { stop('audit_failed'); return false; }
  }
  function start(fn) {
    const token = {}; pending.add(token);
    const promise = Promise.resolve().then(fn).catch(e => { stop(CODES.has(e.code) ? e.code : 'port_failed'); return null; })
      .finally(() => { pending.delete(token); cleanup(); });
    token.promise = promise; return promise;
  }
  const portRequest = extra => Object.freeze({ task, budget, recipient, contractVersion: contract.VERSION, profile: contract.PROFILE,
    selectionRef, deadline, expiresAtMs, limits, signal: stopSignal.signal, ...extra });
  async function verify() {
    if (!guard()) return false;
    if (++metadataCalls > limits.metadataCalls || !reserve('verify_copy_metadata')) { stop('budget_denied'); return false; }
    const raw = await io.verifySelection(portRequest({ resource, selectedFiles, metadataDigest: frozen.digest }));
    if (!guard()) return false;
    const value = contract.freezeManifest(raw, selectedFiles, limits);
    if (value.digest !== frozen.digest) { stop('root_changed'); return false; }
    return true;
  }
  function select(event, raw) {
    if (!request(event, raw, ['documentRef', 'intentId'])) return Promise.resolve(view(reason || 'request_invalid'));
    if (used) return Promise.resolve(view('selection_used'));
    used = true; selectionRef = ref(); phase = 'picking';
    return start(async () => {
      if (!reserve('pick_copy') || !record('selection_started')) return;
      const picked = await io.pickCopy(portRequest({}));
      if (!guard()) return;
      if (exact(picked, ['cancelled']) && picked.cancelled === true) { stop('cancelled'); return; }
      if (!exact(picked, ['cancelled', 'rootPath', 'relativeFiles']) || picked.cancelled !== false || !contract.rootAllowed(picked.rootPath, denied)) { stop('selection_denied'); return; }
      selectedPath = picked.rootPath; selectedFiles = contract.freezeFiles(picked.relativeFiles, limits);
      if (++metadataCalls > limits.metadataCalls || !reserve('inspect_copy_metadata')) return;
      unknownResource = true;
      const inspected = await io.inspectSelection(portRequest({ rootPath: selectedPath, selectedFiles }));
      if (object(inspected) && object(inspected.resource)) { resource = inspected.resource; unknownResource = false; }
      if (!guard()) return;
      if (!exact(inspected, ['resource', 'metadata']) || !resource) { stop('metadata_invalid'); return; }
      frozen = contract.freezeManifest(inspected.metadata, selectedFiles, limits);
      if (!record('metadata_ready')) return;
      phase = 'awaiting_local_approval';
    }).then(() => view());
  }
  function confirm(event, raw) {
    if (!request(event, raw, ['documentRef', 'selectionRef']) || raw.selectionRef !== selectionRef || phase !== 'awaiting_local_approval' || confirming) return Promise.resolve(null);
    confirming = true; // one attempt, never reset for a second dialog or a retry
    return start(async () => {
      if (!await verify() || !reserve('confirm_copy_read')) return null;
      const decision = await io.confirmLocalRead(portRequest({ rootPath: selectedPath, manifest: frozen.manifest, metadataDigest: frozen.digest }));
      if (!guard()) return null;
      if (!exact(decision, ['accepted', 'contractVersion', 'metadataDigest']) || decision.accepted !== true
          || decision.contractVersion !== contract.VERSION || decision.metadataDigest !== frozen.digest) { stop('approval_denied'); return null; }
      if (!await verify() || !record('approved')) return null;
      lease = Object.freeze({ contractVersion: contract.VERSION }); LEASES.set(lease, privateOwner); phase = 'authorized_local_plan';
      return lease;
    });
  }
  function consumeLocalPlan(grant, target) {
    const owned = lease !== null && lease === grant && LEASES.get(grant) === privateOwner;
    lease = null; // invalid, duplicate or wrong-owner consumption burns original permission
    if (!guard()) return Promise.resolve(null);
    if (!owned || takeUsed || !exact(target, ['task', 'budget', 'recipient', 'metadataDigest']) || target.task !== task || target.budget !== budget
        || target.recipient !== recipient || target.metadataDigest !== frozen?.digest) { stop('lease_invalid'); return Promise.resolve(null); }
    takeUsed = true;
    return start(async () => {
      if (!await verify() || !record('plan_consumed')) return null;
      plan = Object.freeze({ contractVersion: contract.VERSION });
      PLANS.set(plan, { owner: privateOwner, manifest: frozen.manifest }); phase = 'plan_consumed';
      return plan; // opaque candidate plan; no native handle/path/body capability exposed
    });
  }
  function describeLocalPlan(value) {
    if (!guard() || value !== plan || PLANS.get(value)?.owner !== privateOwner) return null;
    return Object.freeze({ contractVersion: contract.VERSION, metadataDigest: frozen.digest,
      manifest: PLANS.get(value).manifest, expiresAtMs, deadline, contractOnly: true, nativeReadAuthorized: false, productionReady: false });
  }
  async function settled() {
    for (;;) {
      const jobs = [...pending].map(p => p.promise || p); if (closing) jobs.push(closing);
      if (!jobs.length) return view();
      await Promise.allSettled(jobs);
    }
  }
  const api = Object.freeze({ state: () => { guard(); return view(); }, select, confirm, consumeLocalPlan, describeLocalPlan,
    revoke: (code = 'cancelled') => { if (!REASONS.has(code)) fail('reason_invalid'); stop(code); return view(); }, settled });
  TASKS.add(task); BUDGETS.add(budget); signal.addEventListener('abort', onAbort, { once: true });
  if (guard()) {
    const remaining = Math.min(expiresAtMs-lastWall, Math.max(0, (deadline-lastMono)*1000));
    timer = setTimeout(() => stop('expired'), Math.min(remaining, 2147483647)); timer.unref?.();
  }
  return api;
}
module.exports = Object.freeze({ createCooperativeCopyAuthorityCandidate });
