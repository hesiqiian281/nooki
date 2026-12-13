'use strict';
const crypto = require('node:crypto');
const { normalizeTextPath, MAX_TEXT_BYTES, LIFETIME_MS } = require('./computer-resource-authorization');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');

const REF = /^[a-f0-9]{48}$/, HASH = /^[a-f0-9]{64}$/, HANDLE = /^[1-9]\d{0,19}$/;
const EMPTY_HASH = crypto.createHash('sha256').update('').digest('hex');
const REQUEST_KEYS = ['saveRef', 'requestId', 'appRef', 'generation', 'snapshotToken'];
const CONTEXT_KEYS = ['taskRef', 'appRef', 'policyRevision', 'recipientRevision', 'generation', 'snapshotToken'];
const DOCUMENT_KEYS = ['rootHandle', 'processId', 'editorHandle', 'documentId', 'path', 'readOnly',
  'codePage', 'modified', 'textSha256', 'utf8Bytes', 'utf16Length'];
function exactKeys(value, keys) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key)));
}
const same = (a, b, keys) => Boolean(a && b && keys.every(key => a[key] === b[key]));
function normalizeDraftEvidence(value) {
  if (!exactKeys(value, DOCUMENT_KEYS) || ![value.rootHandle, value.editorHandle, value.documentId].every(v => typeof v === 'string' && HANDLE.test(v))
      || !Number.isSafeInteger(value.processId) || value.processId < 1 || value.processId > 0xffffffff
      || value.path !== null || value.readOnly !== false || value.codePage !== 65001
      || typeof value.modified !== 'boolean' || typeof value.textSha256 !== 'string' || !HASH.test(value.textSha256)
      || !Number.isSafeInteger(value.utf8Bytes) || value.utf8Bytes < 0 || value.utf8Bytes > MAX_TEXT_BYTES
      || !Number.isSafeInteger(value.utf16Length) || value.utf16Length < 0 || value.utf16Length > value.utf8Bytes
      || value.utf8Bytes > value.utf16Length * 3
      || (value.utf8Bytes === 0 && value.textSha256 !== EMPTY_HASH)) return null;
  return Object.freeze(Object.fromEntries(DOCUMENT_KEYS.map(key => [key, value[key]])));
}
function normalizeNewTextDestination(value, expectedPath) {
  const keys = ['kind', 'path', 'parentIdentity', 'exists', 'reparse'];
  if (!normalizeTextPath(expectedPath) || !exactKeys(value, keys) || value.kind !== 'new-local-text'
      || value.path !== expectedPath || value.exists !== false || value.reparse !== false
      || typeof value.parentIdentity !== 'string' || !HASH.test(value.parentIdentity)) return null;
  return Object.freeze(Object.fromEntries(keys.map(key => [key, value[key]])));
}

// Offline foundation, NO production caller or default native/filesystem adapter.
// Main must supply a creation receipt from a verified new-document transaction,
// not infer ownership from an empty editor or a renderer/model "new:true" field.
// take() yields a private checked intent, NOT permission to blindly press Ctrl+S.
// A future executor still needs identity/risk checks and exclusive no-overwrite
// publication. Preflight absence cannot remove the final filesystem TOCTOU race.
async function createComputerDraftAuthorizer({ creation, expiresAtMs, signal, getContext,
  verifyDraftScope, readDraft, inspectDestination, confirm, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const creationKeys = ['taskRef', 'appRef', 'creationRef', 'rootHandle', 'processId', 'editorHandle', 'documentId', 'previousDocumentId'];
  if (!exactKeys(creation, creationKeys) || ![creation.taskRef, creation.appRef, creation.creationRef].every(v => typeof v === 'string' && REF.test(v))
      || ![creation.rootHandle, creation.editorHandle, creation.documentId, creation.previousDocumentId].every(v => typeof v === 'string' && HANDLE.test(v))
      || creation.documentId === creation.previousDocumentId || !Number.isSafeInteger(creation.processId) || creation.processId < 1 || creation.processId > 0xffffffff
      || !signal || typeof signal.addEventListener !== 'function' || signal.aborted
      || ![getContext, verifyDraftScope, readDraft, inspectDestination, confirm, now, setTimer, clearTimer].every(fn => typeof fn === 'function')
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000) return null;
  const pinned = Object.freeze({ ...creation });
  let closed = false, busy = false, candidate = null, pending = null, expiryTimer;
  function revoke() {
    closed = true; candidate = null; pending = null;
    clearTimer(expiryTimer);
    signal.removeEventListener('abort', revoke);
  }
  signal.addEventListener('abort', revoke, { once: true });
  expiryTimer = setTimer(revoke, Math.max(1, expiresAtMs - now()));
  expiryTimer?.unref?.();
  function context() {
    try {
      if (closed || signal.aborted || now() >= expiresAtMs) { revoke(); return null; }
      const value = getContext();
      if (value?.active !== true || value.taskRef !== pinned.taskRef || value.appRef !== pinned.appRef
          || ![value.policyRevision, value.snapshotToken].every(v => typeof v === 'string' && REF.test(v))
          || typeof value.recipientRevision !== 'string' || !HASH.test(value.recipientRevision)
          || !Number.isSafeInteger(value.generation) || value.generation < 0) return null;
      return Object.freeze(Object.fromEntries(CONTEXT_KEYS.map(key => [key, value[key]])));
    } catch { return null; }
  }
  const initial = context();
  if (!initial) { revoke(); return null; }
  function current(state) {
    const latest = context();
    // A policy/provider revision change must not revive this old scope if a
    // later caller restores the old fields. A fresh task/creation is required.
    if (latest && (latest.policyRevision !== initial.policyRevision || latest.recipientRevision !== initial.recipientRevision)) {
      revoke(); return false;
    }
    return same(latest, state, CONTEXT_KEYS);
  }
  function fields(raw, row) {
    return Boolean(row && exactKeys(raw, REQUEST_KEYS) && typeof raw.saveRef === 'string' && REF.test(raw.saveRef)
      && typeof raw.requestId === 'string' && REF.test(raw.requestId) && raw.saveRef === row.ref
      && same(raw, row.context, ['appRef', 'generation', 'snapshotToken']) && current(row.context));
  }
  function prune() {
    if (candidate && (now() >= candidate.expiresAtMs || !current(candidate.context))) { candidate = null; pending = null; }
  }
  async function bounded(state, deadline, operation) {
    if (busy || !current(state)) return null;
    busy = true;
    let fence;
    try {
      fence = createComputerResourceLifecycle({ signal, expiresAtMs: deadline, current: () => current(state), now, setTimer, clearTimer });
      return await fence.wait(child => operation(child, fence));
    } catch { revoke(); return null; }
    finally { fence?.dispose(); busy = false; }
  }
  async function document(state, child, fence) {
    // Future main adapter must verify the creation transaction, application
    // identity/window lease, foreground and sensitive/risk gates. A PID/title
    // or document hash alone is never sufficient authorization.
    if (await fence.wait(() => verifyDraftScope(pinned, { signal: child })) !== true) throw Error('draft_scope_invalid');
    const evidence = normalizeDraftEvidence(await fence.wait(() => readDraft(pinned, { signal: child })));
    if (!evidence || !same(evidence, pinned, ['rootHandle', 'processId', 'editorHandle', 'documentId']) || !current(state))
      throw Error('draft_changed');
    if (await fence.wait(() => verifyDraftScope(pinned, { signal: child })) !== true) throw Error('draft_scope_invalid');
    return evidence;
  }
  async function destination(row, child, fence) {
    const latest = normalizeNewTextDestination(await fence.wait(() => inspectDestination(row.destination.path, { signal: child })), row.destination.path);
    if (!latest || !same(latest, row.destination, ['kind', 'path', 'parentIdentity', 'exists', 'reparse'])) throw Error('destination_changed');
    return latest;
  }
  const first = await bounded(initial, Math.min(now() + LIFETIME_MS, expiresAtMs), async (child, fence) => {
    const value = await document(initial, child, fence);
    return value.utf8Bytes === 0 && value.utf16Length === 0 && value.modified === false;
  });
  if (first !== true) { revoke(); return null; }
  async function checkDraft() {
    const state = context();
    if (candidate || pending || !state) return null;
    return bounded(state, Math.min(now() + LIFETIME_MS, expiresAtMs), (child, fence) => document(state, child, fence));
  }
  async function prepareDestination(raw) {
    prune();
    const state = context(), filePath = normalizeTextPath(raw);
    if (candidate || pending || !state || !filePath) return null;
    return bounded(state, Math.min(now() + LIFETIME_MS, expiresAtMs), async (child, fence) => {
      const draft = await document(state, child, fence);
      const dest = normalizeNewTextDestination(await fence.wait(() => inspectDestination(filePath, { signal: child })), filePath);
      if (!dest || !current(state)) return null;
      if (!same(await document(state, child, fence), draft, DOCUMENT_KEYS)) throw Error('draft_changed');
      const ref = crypto.randomBytes(24).toString('hex');
      candidate = Object.freeze({ ref, context: state, draft, destination: dest,
        expiresAtMs: Math.min(now() + LIFETIME_MS, expiresAtMs) });
      return Object.freeze({ saveRef: ref, kind: 'new-local-text' }); // No path/content/document handle for model tools.
    });
  }
  async function authorize(raw) {
    prune();
    const row = candidate;
    if (pending || busy || !fields(raw, row)) return null;
    const request = Object.freeze({ ...raw });
    const result = await bounded(row.context, row.expiresAtMs, async (child, fence) => {
      const before = await document(row.context, child, fence);
      if (!same(before, row.draft, DOCUMENT_KEYS)) throw Error('draft_changed');
      await destination(row, child, fence);
      const accepted = await fence.wait(() => confirm(Object.freeze({ operation: 'save-new-text', overwrite: false,
        path: row.destination.path, draft: row.draft, requestId: request.requestId, appRef: request.appRef,
        generation: request.generation, snapshotToken: request.snapshotToken, expiresAtMs: row.expiresAtMs }), { signal: child }));
      if (accepted !== true || candidate !== row || !fields(request, row)) return null;
      await destination(row, child, fence);
      const after = await document(row.context, child, fence);
      if (!same(after, row.draft, DOCUMENT_KEYS)) throw Error('draft_changed');
      if (!fields(request, row)) return null;
      const grant = Object.freeze({}); // Private object identity, not renderer/model approved:true.
      pending = { grant, request, row };
      return grant;
    });
    if (!result) candidate = null;
    return result;
  }
  async function take(grant, raw) {
    if (busy) return null;
    const owned = pending;
    pending = null; candidate = null; // Burn BEFORE awaiting; malformed/forged attempts cannot replay.
    if (!owned || owned.grant !== grant || !same(raw, owned.request, REQUEST_KEYS) || !fields(raw, owned.row)
        || now() >= owned.row.expiresAtMs) return null;
    const { row, request } = owned;
    return bounded(row.context, row.expiresAtMs, async (child, fence) => {
      const dest = await destination(row, child, fence);
      const draft = await document(row.context, child, fence);
      if (!same(draft, row.draft, DOCUMENT_KEYS)) throw Error('draft_changed');
      if (!fields(request, row)) return null;
      return Object.freeze({ operation: 'save-new-text', overwrite: false, path: dest.path,
        parentIdentity: dest.parentIdentity, draft, requestId: request.requestId,
        taskRef: pinned.taskRef, appRef: pinned.appRef, creationRef: pinned.creationRef,
        policyRevision: row.context.policyRevision, recipientRevision: row.context.recipientRevision,
        generation: request.generation, snapshotToken: request.snapshotToken, expiresAtMs: row.expiresAtMs });
    });
  }
  return Object.freeze({ checkDraft, prepareDestination, authorize, take, revoke });
}
module.exports = { normalizeDraftEvidence, normalizeNewTextDestination, createComputerDraftAuthorizer };
