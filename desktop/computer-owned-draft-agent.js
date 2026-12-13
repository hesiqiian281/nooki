'use strict';
const crypto = require('node:crypto');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const { normalizeOwnedDraftSnapshot } = require('./computer-owned-draft-authorization');
const { exact, validText, REF, normalizeOwnedDraftRecipient, normalizeOwnedDraftModelAction,
  OWNED_DRAFT_MODEL_TOOLS, MAX_MODEL_REQUEST_BYTES, MAX_MODEL_OUTPUT_TOKENS } = require('./computer-owned-draft-model-protocol');
const KEYS = ['taskRef', 'appRef', 'policyRevision', 'recipientRevision'];
const same = (a, b, keys) => Boolean(a && b && keys.every(k => a[k] === b[k]));

// MAIN-private generation coordinator, registered once on the sole task host.
// The host supplies the pinned private transport; no renderer append interface.
// Existing local-only creation/save consent is NOT permission to call a model.
// readDraft/appendModel/readBudget are the existing host ledger/shared budget,
// not another draft, independent step pool, public IPC or generic tool broker.
function createComputerOwnedDraftAgent({ taskRef, appRef, draftRef, recipient, expiresAtMs, signal,
  getContext, verifyScope, getRecipient, confirmModel, readDraft, appendModel, readBudget,
  callModel, onMutation, onStop, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const pinned = normalizeOwnedDraftRecipient(recipient);
  if (!pinned || ![taskRef, appRef, draftRef].every(v => typeof v === 'string' && REF.test(v))
      || !signal || typeof signal.addEventListener !== 'function' || signal.aborted
      || ![getContext, verifyScope, getRecipient, confirmModel, readDraft, appendModel, readBudget,
        callModel, onMutation, onStop, now, setTimer, clearTimer].every(v => typeof v === 'function')
      || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000) return null;
  let baseline, maxSteps, closed = false, attempted = false, running = false, outstanding = 0;
  let state = 'idle', modelRequests = 0, appends = 0, payloadBytesReserved = 0, notified = false, timer;
  const controller = new AbortController();
  function context() {
    try {
      const raw = getContext();
      if (closed || controller.signal.aborted || signal.aborted || now() >= expiresAtMs || raw?.active !== true
          || raw.taskRef !== taskRef || raw.appRef !== appRef || typeof raw.policyRevision !== 'string'
          || !REF.test(raw.policyRevision) || raw.recipientRevision !== pinned.revision) return null;
      const value = Object.freeze(Object.fromEntries(KEYS.map(k => [k, raw[k]])));
      return baseline && !same(value, baseline, KEYS) ? null : value;
    } catch { return null; }
  }
  function budget() {
    try {
      const v = readBudget();
      if (!exact(v, ['maxSteps', 'steps']) || !Number.isSafeInteger(v.maxSteps) || v.maxSteps < 1 || v.maxSteps > 40
          || !Number.isSafeInteger(v.steps) || v.steps < 1 || v.steps > v.maxSteps
          || (maxSteps !== undefined && v.maxSteps !== maxSteps)) return null;
      return Object.freeze({ ...v });
    } catch { return null; }
  }
  function snapshot() {
    try {
      const raw = readDraft({ draftRef });
      if (raw && typeof raw.then === 'function') { void Promise.resolve(raw).catch(() => {}); return null; }
      const v = normalizeOwnedDraftSnapshot(raw);
      return v?.taskRef === taskRef && v.appRef === appRef && v.draftRef === draftRef ? v : null;
    } catch { return null; }
  }
  const snapshotMatches = (a, b) => same(a, b, ['taskRef', 'appRef', 'draftRef', 'version', 'textSha256', 'utf8Bytes']);
  baseline = context(); const initialBudget = budget();
  if (!baseline || !initialBudget || !snapshot()) return null;
  maxSteps = initialBudget.maxSteps;
  function stop(reason) {
    if (closed) return;
    closed = true; state = reason; controller.abort(); clearTimer(timer); signal.removeEventListener('abort', parentAbort);
    if (!notified) { notified = true; try { onStop(reason); } catch { /* no text/error fallback */ } }
  }
  const parentAbort = () => stop('cancelled');
  try {
    signal.addEventListener('abort', parentAbort, { once: true });
    timer = setTimer(() => stop('expired'), Math.max(1, expiresAtMs - now())); timer?.unref?.();
  } catch { signal.removeEventListener('abort', parentAbort); return null; }
  if (signal.aborted) parentAbort();
  function result(reason) {
    if (!closed) stop(reason);
    return Object.freeze({ ok: state === 'completed', status: state, modelRequests, appends, settling: outstanding > 0 });
  }
  function fresh(expected, expectedSteps) {
    if (!context()) throw Error('scope_changed');
    const draft = snapshot(), remaining = budget();
    if (!draft || !snapshotMatches(draft, expected)) throw Error('conflict');
    if (!remaining || remaining.steps !== expectedSteps) throw Error('budget_changed');
    return draft;
  }
  // Count the original dependency, not the cancellable race, until it settles.
  // A5b main must include isBusy() in its global gate even after run() returns.
  function tracked(operation, child) {
    outstanding++;
    return Promise.resolve().then(() => {
      if (child.aborted || !context()) throw Error('scope_changed');
      return operation(child);
    }).then(value => { outstanding--; return value; }, error => { outstanding--; throw error; });
  }
  async function stage(limit, operation, hardDeadline = expiresAtMs) {
    const deadline = Math.min(expiresAtMs, hardDeadline, now() + limit);
    const fence = createComputerResourceLifecycle({ signal: controller.signal,
      expiresAtMs: deadline, current: () => Boolean(context()), now, setTimer, clearTimer });
    try { return await operation(fence, deadline); } finally { fence.dispose(); }
  }
  async function scope(deadline = expiresAtMs) {
    await stage(8000, async (fence, scopeDeadline) => {
      if (await fence.wait(child => tracked(s => verifyScope(baseline, { signal: s }), child)) !== true) throw Error('scope_changed');
      const raw = await fence.wait(child => tracked(s => getRecipient({ signal: s, expiresAtMs: scopeDeadline }), child));
      if (!same(normalizeOwnedDraftRecipient(raw), pinned, ['recipient', 'model', 'revision'])) throw Error('recipient_changed');
    }, deadline);
  }
  async function run(raw) {
    if (!exact(raw, ['task']) || !validText(raw.task, 1000, true)) return Object.freeze({ ok: false, status: 'denied' });
    if (attempted || closed || running || outstanding) return Object.freeze({ ok: false, status: 'unavailable' });
    attempted = true; running = true; state = 'confirming';
    const task = raw.task; let expected = snapshot(), expectedSteps = budget()?.steps, phase = 'prepare';
    const preparationDeadline = Math.min(expiresAtMs, now() + 60000);
    try {
      if (!expected || !Number.isSafeInteger(expectedSteps)) throw Error('scope_changed');
      if (expectedSteps >= maxSteps - 1) return result('step_limit'); // Reserve one step for separately confirmed human save.
      await scope(preparationDeadline); fresh(expected, expectedSteps);
      const accepted = await stage(60000, async fence => fence.wait(child => tracked(s => confirmModel(Object.freeze({
        operation: 'model-owned-draft', recipient: pinned, task, draft: expected,
        taskExpiresAtMs: expiresAtMs, expiresAtMs: preparationDeadline,
        maxSteps, remainingSteps: maxSteps - expectedSteps, maxModelRequests: maxSteps,
        sendsTaskAndDraft: true, readsScreen: false, writesFile: false, storesHistory: false,
      }), { signal: s }), child)), preparationDeadline);
      if (accepted !== true) return result('denied');
      await scope(preparationDeadline); fresh(expected, expectedSteps);
      state = 'generating';
      while (modelRequests < maxSteps) {
        phase = 'prepare'; await scope(); fresh(expected, expectedSteps);
        if (expectedSteps >= maxSteps - 1) return result('step_limit');
        const request = Object.freeze({ protocol: 'owned-draft-model/v1', requestId: crypto.randomBytes(24).toString('hex'),
          recipient: pinned, task, draft: Object.freeze({ version: expected.version, text: expected.text }),
          tools: OWNED_DRAFT_MODEL_TOOLS, maxOutputTokens: MAX_MODEL_OUTPUT_TOKENS });
        const bytes = Buffer.byteLength(JSON.stringify(request), 'utf8');
        if (bytes > MAX_MODEL_REQUEST_BYTES) return result('payload_limit');
        modelRequests++; payloadBytesReserved += bytes; phase = 'model';
        const response = await stage(30000, async (fence, deadline) => fence.wait(child => tracked(s => {
          fresh(expected, expectedSteps); return callModel(request, { signal: s, expiresAtMs: deadline });
        }, child)));
        const action = normalizeOwnedDraftModelAction(response);
        if (!action) return result('invalid_response');
        phase = 'prepare'; await scope(); fresh(expected, expectedSteps);
        if (action.arguments.expectedVersion !== expected.version) return result('conflict');
        if (action.tool === 'owned_draft_finish') return result('completed');
        if (Buffer.byteLength(expected.text + action.arguments.text, 'utf8') > 65536) return result('draft_limit');
        phase = 'append';
        const requestId = request.requestId;
        const receipt = await stage(8000, async fence => fence.wait(child => tracked(s => appendModel(Object.freeze({
          requestId, draftRef, expectedVersion: expected.version, text: action.arguments.text }), { signal: s }), child)));
        if (receipt?.ok !== true) return result(receipt?.status === 'conflict' ? 'conflict' : 'append_uncertain');
        const updated = snapshot(), afterBudget = budget();
        if (!context() || !updated || updated.version !== expected.version + 1 || updated.text !== expected.text + action.arguments.text
            || !afterBudget || afterBudget.steps !== expectedSteps + 1
            || receipt.draft?.draftRef !== draftRef || receipt.draft?.version !== updated.version
            || receipt.draft?.textSha256 !== updated.textSha256 || receipt.draft?.utf8Bytes !== updated.utf8Bytes) return result('append_uncertain');
        // MAIN hook invalidates pending save review and publishes metadata only.
        // Must be synchronous; never transfer the full draft through events.
        const mutation = onMutation(Object.freeze({ version: updated.version, utf8Bytes: updated.utf8Bytes }));
        if (mutation && typeof mutation.then === 'function') {
          outstanding++; void Promise.resolve(mutation).then(() => { outstanding--; }, () => { outstanding--; });
          return result('append_uncertain');
        }
        appends++; expected = updated; expectedSteps = afterBudget.steps;
      }
      return result('request_limit');
    } catch (error) {
      if (closed) return result(state);
      const allowed = ['scope_changed', 'recipient_changed', 'conflict', 'budget_changed'];
      return result(allowed.includes(error?.message) ? error.message : phase === 'model' ? 'model_uncertain' : phase === 'append' ? 'append_uncertain' : 'stopped');
    } finally { running = false; }
  }
  return Object.freeze({ run, cancel: () => stop('cancelled'),
    isBusy: () => running || outstanding > 0,
    getStatus: () => Object.freeze({ state, closed, attempted, running, settling: outstanding > 0,
      modelRequests, maxModelRequests: maxSteps, payloadBytesReserved, maxPayloadBytes: maxSteps * MAX_MODEL_REQUEST_BYTES, appends }) });
}
module.exports = { createComputerOwnedDraftAgent };
