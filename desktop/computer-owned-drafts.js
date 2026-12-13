'use strict';
const crypto = require('node:crypto');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');

const REF = /^[a-f0-9]{48}$/, HASH = /^[a-f0-9]{64}$/;
const CONTEXT = ['taskRef', 'appRef', 'policyRevision', 'recipientRevision'];
const MAX_OWNED_DRAFT_BYTES = 65536, MAX_MODEL_TEXT_UNITS = 280, MAX_REQUESTS = 128, MAX_STEPS = 40;
const exact = (value, keys) => Boolean(value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)));
const same = (a, b) => Boolean(a && b && CONTEXT.every(key => a[key] === b[key]));
const validRef = value => typeof value === 'string' && REF.test(value);
function validText(text, maxUnits = MAX_OWNED_DRAFT_BYTES) {
  if (typeof text !== 'string' || text.length > maxUnits || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(text)) return false;
  // UTF-8 encoding must not silently turn an isolated surrogate into U+FFFD.
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return Buffer.byteLength(text, 'utf8') <= MAX_OWNED_DRAFT_BYTES;
}

// Private MAIN-owned A-route ledger, not Notepad++ evidence, not a write grant.
// A2 dedicated human IPC uses one MAIN host; no production model caller yet.
// Host must own ONE instance per task/app;
// a renderer/model must never call editUser or preview through generic tools.
// No filesystem, backup, clipboard, OS input, history or long-term memory sink.
function createComputerOwnedDrafts({ taskRef, appRef, expiresAtMs, signal, getContext,
  verifyScope, authorizeCreate, consumeStep, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (![taskRef, appRef].every(validRef) || !signal || typeof signal.addEventListener !== 'function' || signal.aborted
      || ![getContext, verifyScope, authorizeCreate, consumeStep, now, setTimer, clearTimer].every(fn => typeof fn === 'function')
      || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000) return null;
  let closed = false, busy = false, attempted = false, phase = 'idle', draft = null, timer, steps = 0, baseline;
  const requests = new Set();
  function revoke(reason = 'revoked') {
    if (closed) return;
    closed = true; phase = reason; draft = null; requests.clear();
    clearTimer(timer); signal.removeEventListener('abort', onAbort);
  }
  const onAbort = () => revoke('cancelled');
  function context() {
    try {
      if (closed) return null;
      if (signal.aborted || now() >= expiresAtMs) { revoke(signal.aborted ? 'cancelled' : 'expired'); return null; }
      const raw = getContext();
      if (raw?.active !== true || raw.taskRef !== taskRef || raw.appRef !== appRef
          || !validRef(raw.policyRevision) || typeof raw.recipientRevision !== 'string' || !HASH.test(raw.recipientRevision)) {
        revoke(); return null;
      }
      const state = Object.freeze(Object.fromEntries(CONTEXT.map(key => [key, raw[key]])));
      if (baseline && !same(state, baseline)) { revoke(); return null; }
      return state;
    } catch { revoke(); return null; }
  }
  baseline = context(); if (!baseline) return null;
  try {
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimer(() => revoke('expired'), Math.max(1, expiresAtMs - now())); timer?.unref?.();
  } catch { revoke(); return null; }
  if (!context()) return null;
  const failure = status => Object.freeze({ ok: false, status });
  function evidence() {
    return Object.freeze({ kind: 'app-owned-text', taskRef, appRef, draftRef: draft.ref, version: draft.version,
      modified: draft.version !== 0, textSha256: crypto.createHash('sha256').update(draft.text, 'utf8').digest('hex'),
      utf8Bytes: Buffer.byteLength(draft.text, 'utf8'), utf16Length: draft.text.length });
  }
  function reference(raw) { return context() && draft && exact(raw, ['draftRef']) && raw.draftRef === draft.ref; }
  function editRequest(raw, model) {
    return exact(raw, ['requestId', 'draftRef', 'expectedVersion', 'text']) && validRef(raw.requestId)
      && draft && raw.draftRef === draft.ref && Number.isSafeInteger(raw.expectedVersion) && raw.expectedVersion >= 0
      && validText(raw.text, model ? MAX_MODEL_TEXT_UNITS : MAX_OWNED_DRAFT_BYTES) && (!model || raw.text.length > 0);
  }
  function reserve(id) {
    if (requests.has(id) || requests.size >= MAX_REQUESTS) return false;
    requests.add(id); return true; // Burn before awaiting: no automatic replay/retry.
  }
  async function bounded(state, limit, operation, operationSignal = signal) {
    busy = true; let fence, offOperation;
    try {
      const deadline = Math.min(expiresAtMs, now() + limit);
      fence = createComputerResourceLifecycle({ signal, expiresAtMs: deadline, current: () => same(context(), state), now, setTimer, clearTimer });
      if (operationSignal !== signal) {
        const abortOperation = () => fence.dispose();
        operationSignal.addEventListener('abort', abortOperation, { once: true });
        offOperation = () => operationSignal.removeEventListener('abort', abortOperation);
        if (operationSignal.aborted) fence.dispose();
      }
      return await operation(fence, deadline);
    } catch {
      // A5's private generation abort stops this append, not an otherwise live
      // human draft. No late scope/budget callback can commit after fence abort.
      if (operationSignal !== signal && operationSignal.aborted && same(context(), state)) return failure('cancelled');
      revoke(signal.aborted ? 'cancelled' : 'revoked'); return failure('cancelled');
    }
    finally { offOperation?.(); fence?.dispose(); busy = false; }
  }
  async function scope(state, fence) {
    if (await fence.wait(child => verifyScope(state, { signal: child })) !== true) throw Error('scope_denied');
  }
  async function step(state, fence) {
    if (steps >= MAX_STEPS || await fence.wait(child => consumeStep(state, { signal: child })) !== true) throw Error('budget_denied');
    steps++; // This local ceiling is additional to the host's task-wide budget.
  }
  async function create(raw) {
    const state = context();
    if (busy) return failure('busy');
    if (!state || attempted || !exact(raw, ['requestId']) || !validRef(raw.requestId)) return failure('denied');
    const request = Object.freeze({ ...raw });
    attempted = true; phase = 'creating'; reserve(request.requestId);
    return bounded(state, 60000, async (fence, deadline) => {
      await scope(state, fence);
      const accepted = await fence.wait(child => authorizeCreate(Object.freeze({ operation: 'create-owned-text',
        context: state, requestId: request.requestId, expiresAtMs: deadline }), { signal: child }));
      if (accepted !== true) { revoke('denied'); return failure('denied'); }
      await scope(state, fence); await step(state, fence); await scope(state, fence);
      if (!fence.live()) throw Error('cancelled');
      draft = { ref: crypto.randomBytes(24).toString('hex'), version: 0, text: '' }; phase = 'ready';
      return Object.freeze({ ok: true, draft: evidence() });
    });
  }
  async function appendModel(raw, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)
        || (Object.keys(options).length && !exact(options, ['signal']))) return failure('denied');
    const operationSignal = Object.hasOwn(options, 'signal') ? options.signal : signal;
    if (!operationSignal || typeof operationSignal.addEventListener !== 'function'
        || typeof operationSignal.removeEventListener !== 'function' || typeof operationSignal.aborted !== 'boolean') return failure('denied');
    if (operationSignal.aborted) return failure('cancelled');
    const state = context();
    if (busy) return failure('busy');
    if (!state || !editRequest(raw, true)) return failure('denied');
    if (raw.expectedVersion !== draft.version) return failure('conflict');
    if (!validText(draft.text + raw.text) || !reserve(raw.requestId)) return failure('denied');
    const request = Object.freeze({ ...raw }), target = draft;
    return bounded(state, 8000, async fence => {
      await scope(state, fence); await step(state, fence); await scope(state, fence);
      // User edits are allowed while callbacks await. Never overwrite them or
      // refund/retry an already consumed step after a version conflict.
      if (draft !== target || draft.version !== request.expectedVersion) return failure('conflict');
      if (!fence.live()) throw Error('cancelled');
      draft = { ref: target.ref, version: target.version + 1, text: target.text + request.text };
      return Object.freeze({ ok: true, draft: evidence() });
    }, operationSignal);
  }
  // MAIN may call only after authenticating the dedicated human-editor IPC.
  // Human edits are CAS replacements, do not consume an automated task step.
  function editUser(raw) {
    if (!context() || !editRequest(raw, false)) return failure('denied');
    if (raw.expectedVersion !== draft.version) return failure('conflict');
    if (!reserve(raw.requestId)) return failure('denied');
    if (raw.text === draft.text) return Object.freeze({ ok: true, draft: evidence() });
    draft = { ref: draft.ref, version: draft.version + 1, text: raw.text };
    return Object.freeze({ ok: true, draft: evidence() });
  }
  function readEvidence(raw) { return reference(raw) ? evidence() : null; }
  // Full text is for trusted UI or the separately consented A5 MAIN adapter,
  // never a generic tool, status event or log.
  function preview(raw) { return reference(raw) ? Object.freeze({ ...evidence(), text: draft.text }) : null; }
  function getStatus() { context(); return Object.freeze({ state: phase, busy, hasDraft: draft !== null, steps }); }
  return Object.freeze({ create, appendModel, editUser, readEvidence, preview, getStatus, revoke });
}
module.exports = { createComputerOwnedDrafts, MAX_OWNED_DRAFT_BYTES, MAX_MODEL_TEXT_UNITS };
