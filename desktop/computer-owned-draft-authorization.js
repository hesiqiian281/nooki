'use strict';
const crypto = require('node:crypto');
const { MAX_OWNED_DRAFT_BYTES } = require('./computer-owned-drafts');
const { normalizeTextPath } = require('./computer-resource-authorization');
const { normalizeNewTextDestination } = require('./computer-draft-authorization');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');

const REF = /^[a-f0-9]{48}$/, HASH = /^[a-f0-9]{64}$/;
const CONTEXT = ['taskRef', 'appRef', 'policyRevision', 'recipientRevision'];
const SNAPSHOT = ['kind', 'taskRef', 'appRef', 'draftRef', 'version', 'modified', 'textSha256', 'utf8Bytes', 'utf16Length', 'text'];
const DESTINATION = ['kind', 'path', 'parentIdentity', 'exists', 'reparse'];
const exact = (v, keys) => Boolean(v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k)));
const same = (a, b, keys) => Boolean(a && b && keys.every(k => a[k] === b[k]));
const ref = v => typeof v === 'string' && REF.test(v);

function normalizeOwnedDraftSnapshot(raw) {
  if (!exact(raw, SNAPSHOT) || raw.kind !== 'app-owned-text'
      || ![raw.taskRef, raw.appRef, raw.draftRef].every(ref)
      || !Number.isSafeInteger(raw.version) || raw.version < 0 || raw.modified !== (raw.version !== 0)
      || typeof raw.text !== 'string' || raw.text.length > MAX_OWNED_DRAFT_BYTES
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(raw.text)) return null;
  for (let i = 0; i < raw.text.length; i++) {
    const code = raw.text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = raw.text.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return null;
    } else if (code >= 0xdc00 && code <= 0xdfff) return null;
  }
  const bytes = Buffer.byteLength(raw.text, 'utf8');
  if (bytes > MAX_OWNED_DRAFT_BYTES || raw.utf8Bytes !== bytes || raw.utf16Length !== raw.text.length
      || raw.textSha256 !== crypto.createHash('sha256').update(raw.text, 'utf8').digest('hex')) return null;
  return Object.freeze(Object.fromEntries(SNAPSHOT.map(k => [k, raw[k]])));
}

// MAIN-private contract; the sole A3b host authenticates dedicated human IPC.
// Dependencies must be trusted: native-selected path, MAIN ledger snapshot,
// explicit full-body/path/version confirmation, and read-only NTFS preflight.
// readDraft MUST be synchronous (the A1 ledger preview), so the last in-memory
// version check and commit share one JS turn, with no await in between.
// A returned intent is NOT a durable directory lease or filesystem write grant.
// A4 must retain/revalidate native directory identity through exclusive publish
// and readback. No file, clipboard, history, model or native-input sink here.
function createComputerOwnedDraftAuthorizer({ taskRef, appRef, draftRef, expiresAtMs, signal,
  getContext, verifyScope, readDraft, inspectDestination, confirm,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (![taskRef, appRef, draftRef].every(ref) || !signal || typeof signal.addEventListener !== 'function' || signal.aborted
      || ![getContext, verifyScope, readDraft, inspectDestination, confirm, now, setTimer, clearTimer].every(fn => typeof fn === 'function')
      || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000) return null;
  const identity = Object.freeze({ taskRef, appRef, draftRef });
  const lifecycle = new AbortController();
  let closed = false, busy = false, issued = false, attempts = 0, candidate = null, pending = null, timer, baseline, revision = 0;
  function clearCandidate() { candidate = null; pending = null; revision++; }
  function revoke() {
    if (closed) return;
    closed = true; clearCandidate(); lifecycle.abort(); clearTimer(timer); signal.removeEventListener('abort', revoke);
  }
  function context() {
    try {
      if (closed) return null;
      const raw = getContext();
      if (signal.aborted || now() >= expiresAtMs || raw?.active !== true
          || raw.taskRef !== taskRef || raw.appRef !== appRef || !ref(raw.policyRevision)
          || typeof raw.recipientRevision !== 'string' || !HASH.test(raw.recipientRevision)) { revoke(); return null; }
      const value = Object.freeze(Object.fromEntries(CONTEXT.map(k => [k, raw[k]])));
      if (baseline && !same(value, baseline, CONTEXT)) { revoke(); return null; }
      return value;
    } catch { revoke(); return null; }
  }
  baseline = context(); if (!baseline) return null;
  try {
    signal.addEventListener('abort', revoke, { once: true });
    timer = setTimer(revoke, Math.max(1, expiresAtMs - now())); timer?.unref?.();
  } catch { revoke(); return null; }
  if (!context()) return null;
  function live(state, row) {
    return same(context(), state, CONTEXT) && (!row || (candidate === row && now() < row.expiresAtMs));
  }
  async function bounded(state, deadline, operation, row) {
    if (busy || issued || !live(state, row)) return null;
    busy = true; let fence;
    const operationRevision = revision;
    try {
      fence = createComputerResourceLifecycle({ signal: lifecycle.signal, expiresAtMs: deadline,
        current: () => revision === operationRevision && live(state, row), now, setTimer, clearTimer });
      return await operation(fence);
    } catch { revoke(); return null; }
    finally { fence?.dispose(); busy = false; }
  }
  async function snapshot(state, fence) {
    if (await fence.wait(child => verifyScope(identity, { signal: child })) !== true) throw Error('scope_denied');
    if (await fence.wait(child => verifyScope(identity, { signal: child })) !== true) throw Error('scope_denied');
    return localSnapshot(state, fence);
  }
  function localSnapshot(state, fence, expected) {
    const raw = readDraft(identity, { signal: fence.signal });
    if (raw && typeof raw.then === 'function') {
      void Promise.resolve(raw).catch(() => {}); // Discard, including a late rejection; never adopt async text.
      throw Error('async_draft_reader');
    }
    const value = normalizeOwnedDraftSnapshot(raw);
    if (!value || !same(value, identity, ['taskRef', 'appRef', 'draftRef']) || !same(context(), state, CONTEXT)
        || (expected && !same(value, expected, SNAPSHOT)) || !fence.live()) throw Error('draft_changed');
    return value;
  }
  async function destination(path, expected, fence) {
    const value = normalizeNewTextDestination(await fence.wait(child => inspectDestination(path, { signal: child })), path);
    if (!value || (expected && !same(value, expected, DESTINATION))) throw Error('destination_changed');
    return value;
  }
  function prune() { if (candidate && now() >= candidate.expiresAtMs) clearCandidate(); }
  async function prepareDestination(rawPath) {
    // Private MAIN call only. Re-selecting (even an invalid path) invalidates old
    // confirmation; do not let an old grant silently apply to a new destination.
    if (busy || issued || !context()) return null;
    clearCandidate();
    const path = normalizeTextPath(rawPath), state = context();
    if (!path || !state || attempts >= 128) return null;
    attempts++;
    const deadline = Math.min(expiresAtMs, now() + 60000);
    return bounded(state, Math.min(deadline, now() + 8000), async fence => {
      const draft = await snapshot(state, fence), dest = await destination(path, null, fence);
      if (!same(await snapshot(state, fence), draft, SNAPSHOT)) throw Error('draft_changed');
      localSnapshot(state, fence, draft);
      candidate = Object.freeze({ ref: crypto.randomBytes(24).toString('hex'), context: state, draft,
        destination: dest, expiresAtMs: deadline });
      return Object.freeze({ saveRef: candidate.ref, kind: 'new-local-text' }); // No body/path broadcast.
    });
  }
  async function authorize(raw) {
    prune();
    const row = candidate;
    if (busy || issued || pending || !row || !exact(raw, ['saveRef']) || raw.saveRef !== row.ref || !live(row.context, row)) return null;
    // Only one confirm attempt per candidate. Cancellation does not retain it.
    const result = await bounded(row.context, row.expiresAtMs, async fence => {
      if (!same(await snapshot(row.context, fence), row.draft, SNAPSHOT)) throw Error('draft_changed');
      await destination(row.destination.path, row.destination, fence);
      const accepted = await fence.wait(child => confirm(Object.freeze({ operation: 'confirm-owned-text-intent',
        writesFile: false, overwrite: false, path: row.destination.path, draft: row.draft,
        context: row.context, expiresAtMs: row.expiresAtMs }), { signal: child }));
      if (accepted !== true) return null;
      await destination(row.destination.path, row.destination, fence);
      if (!same(await snapshot(row.context, fence), row.draft, SNAPSHOT)) throw Error('draft_changed');
      localSnapshot(row.context, fence, row.draft);
      const grant = Object.freeze({});
      pending = { grant, row };
      return grant; // Object identity stays private; cannot serialize as approved:true.
    }, row);
    if (!result) clearCandidate();
    return result;
  }
  async function take(grant) {
    if (busy || issued) return null;
    prune();
    const owned = pending;
    pending = null; // Burn before every asynchronous check, including forged attempts.
    if (!owned || owned.grant !== grant || !live(owned.row.context, owned.row)) { clearCandidate(); return null; }
    const row = owned.row;
    const intent = await bounded(row.context, Math.min(row.expiresAtMs, now() + 8000), async fence => {
      const dest = await destination(row.destination.path, row.destination, fence);
      if (!same(await snapshot(row.context, fence), row.draft, SNAPSHOT)) throw Error('draft_changed');
      const draft = localSnapshot(row.context, fence, row.draft);
      return Object.freeze({ operation: 'save-new-owned-text', overwrite: false, path: dest.path,
        parentIdentity: dest.parentIdentity, draft, context: row.context, expiresAtMs: row.expiresAtMs });
    }, row);
    clearCandidate();
    if (intent) { issued = true; revoke(); }
    return intent;
  }
  // Host must call on every edit/reselection event; never restore an old grant.
  // In-flight fences observe the cleared candidate and reject late approval.
  function invalidateCandidate() { if (busy) revoke(); else clearCandidate(); }
  function previewCandidate(raw) {
    prune(); const row = candidate;
    if (busy || pending || !row || !exact(raw, ['saveRef']) || raw.saveRef !== row.ref || !live(row.context, row)) return null;
    try {
      localSnapshot(row.context, { signal: lifecycle.signal, live: () => live(row.context, row) }, row.draft);
      return Object.freeze({ saveRef: row.ref, path: row.destination.path, parentIdentity: row.destination.parentIdentity,
        draft: row.draft, expiresAtMs: row.expiresAtMs });
    } catch { revoke(); return null; }
  }
  function getStatus() {
    context(); prune();
    return Object.freeze({ closed, busy, issued, hasCandidate: candidate !== null, hasGrant: pending !== null, attempts });
  }
  return Object.freeze({ prepareDestination, previewCandidate, authorize, take, invalidateCandidate, revoke, getStatus });
}
module.exports = { normalizeOwnedDraftSnapshot, createComputerOwnedDraftAuthorizer };
