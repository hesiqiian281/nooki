'use strict';
const { normalizeOwnedDraftSnapshot } = require('./computer-owned-draft-authorization');
const { normalizeNewTextDestination } = require('./computer-draft-authorization');
const { normalizeTextPath } = require('./computer-resource-authorization');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const REF = /^[a-f0-9]{48}$/, HASH = /^[a-f0-9]{64}$/;
const exact = (v, keys) => v && !Array.isArray(v) && typeof v === 'object'
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const CONTEXT = ['taskRef', 'appRef', 'policyRevision', 'recipientRevision'];
const same = (a, b, keys) => a && b && keys.every(k => a[k] === b[k]);
const DRAFT_KEYS = ['taskRef', 'appRef', 'draftRef', 'version', 'textSha256', 'utf8Bytes', 'utf16Length'];

// A4a separate WRITE transaction; A3 check grants/intents are NEVER accepted.
// The sole host owns one instance per task and supplies native-picked paths,
// strict native WRITE consent and the shared budget.
function createComputerOwnedDraftPublisher({ taskRef, appRef, draftRef, expiresAtMs, signal,
  getContext, readDraft, verifyScope, inspectDestination, confirmWrite, consumeStep, write,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (![taskRef, appRef, draftRef].every(v => typeof v === 'string' && REF.test(v))
      || !signal || typeof signal.addEventListener !== 'function' || signal.aborted
      || ![getContext, readDraft, verifyScope, inspectDestination, confirmWrite, consumeStep, write, now, setTimer, clearTimer].every(v => typeof v === 'function')
      || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000) return null;
  let closed = false, attempted = false, issued = false, state = 'idle', context, snapshot, timer;
  const controller = new AbortController();
  function revoke() {
    if (closed) return; closed = true; controller.abort(); snapshot = null; context = null;
    clearTimer(timer); signal.removeEventListener('abort', revoke);
  }
  function current() {
    if (closed || signal.aborted || now() >= expiresAtMs) { revoke(); return false; }
    try {
      const c = getContext(), raw = readDraft();
      if (raw && typeof raw.then === 'function') { void Promise.resolve(raw).catch(() => {}); revoke(); return false; }
      const d = normalizeOwnedDraftSnapshot(raw);
      if (!c || c.active !== true || c.taskRef !== taskRef || c.appRef !== appRef
          || !REF.test(c.policyRevision) || !HASH.test(c.recipientRevision)
          || !d || d.taskRef !== taskRef || d.appRef !== appRef || d.draftRef !== draftRef
          || (context && !same(c, context, CONTEXT)) || (snapshot && !same(d, snapshot, DRAFT_KEYS))) { revoke(); return false; }
      if (closed || signal.aborted || now() >= expiresAtMs) { revoke(); return false; }
      if (!context) context = Object.freeze(Object.fromEntries(CONTEXT.map(k => [k, c[k]])));
      if (!snapshot) snapshot = d;
      return !closed && !signal.aborted && now() < expiresAtMs;
    } catch { revoke(); return false; }
  }
  signal.addEventListener('abort', revoke, { once: true });
  timer = setTimer(revoke, Math.max(1, expiresAtMs - now())); timer?.unref?.();
  async function publish(request, constraints = { expiresAtMs }) {
    // Raw destination is MAIN-private. Unknown fields (including A3 intent)
    // reject without creating a write-capable transaction.
    if (!exact(request, ['filePath']) || !request.filePath || normalizeTextPath(request.filePath) !== request.filePath
        || attempted || closed || !constraints || typeof constraints !== 'object' || Array.isArray(constraints)
        || Object.keys(constraints).some(k => !['expiresAtMs', 'parentIdentity'].includes(k))
        || !Number.isSafeInteger(constraints.expiresAtMs) || constraints.expiresAtMs <= now() || constraints.expiresAtMs > expiresAtMs
        || (Object.hasOwn(constraints, 'parentIdentity') && (typeof constraints.parentIdentity !== 'string' || !HASH.test(constraints.parentIdentity))))
      return Object.freeze({ status: 'rejected', saved: false });
    attempted = true; state = 'checking';
    if (!current()) return Object.freeze({ status: 'rejected', saved: false });
    const prepareDeadline = Math.min(expiresAtMs, constraints.expiresAtMs, now() + 60000);
    const fence = createComputerResourceLifecycle({ signal: controller.signal, expiresAtMs: prepareDeadline,
      current, now, setTimer, clearTimer });
    let operation;
    try {
      async function scope() { if (await fence.wait(s => verifyScope({ context, signal: s })) !== true) throw Error('scope'); }
      async function inspect(deadline) {
        const value = await fence.wait(s => inspectDestination({ filePath: request.filePath, signal: s, expiresAtMs: deadline, current }));
        const destination = normalizeNewTextDestination(value, request.filePath);
        if (!destination) throw Error('destination'); return destination;
      }
      await scope(); const dest = await inspect(Math.min(expiresAtMs, now() + 8000));
      if (constraints.parentIdentity && dest.parentIdentity !== constraints.parentIdentity) throw Error('reviewed_parent_changed');
      state = 'confirming';
      const consent = Object.freeze({ operation: 'publish-new-owned-text', writesFile: true, overwrite: false,
        path: dest.path, draft: snapshot, context, expiresAtMs: prepareDeadline });
      if (await fence.wait(s => confirmWrite(consent, { signal: s })) !== true) throw Error('consent');
      await scope();
      // Entire native execution, commit handshake and verification share ONE
      // 8-second deadline, bounded by both consent fence and original task.
      const deadline = Math.min(expiresAtMs, prepareDeadline, now() + 8000);
      const after = await inspect(deadline);
      if (after.parentIdentity !== dest.parentIdentity) throw Error('parent_changed');
      if (await fence.wait(s => consumeStep({ context, signal: s })) !== true) throw Error('budget');
      await scope();
      if (!current() || now() >= deadline) throw Error('expired');
      operation = createComputerResourceLifecycle({ signal: fence.signal, expiresAtMs: deadline, current, now, setTimer, clearTimer });
      state = 'writing'; issued = true; // synchronous, before invoking the sink
      const result = await operation.wait(s => write({ filePath: dest.path, parentIdentity: dest.parentIdentity,
        draft: snapshot, expiresAtMs: deadline, signal: s, current,
        authorizeCommit: async () => {
          if (!operation.live()) return false;
          return await operation.wait(ss => verifyScope({ context, signal: ss })) === true && operation.live();
        } }));
      if (!exact(result, ['status', 'saved', 'textSha256', 'utf8Bytes']) || result.status !== 'saved' || result.saved !== true
          || result.textSha256 !== snapshot?.textSha256 || result.utf8Bytes !== snapshot?.utf8Bytes || !operation.live()) throw Error('unknown');
      state = 'saved'; return Object.freeze({ status: 'saved', saved: true, textSha256: result.textSha256, utf8Bytes: result.utf8Bytes });
    } catch {
      state = issued ? 'uncertain' : 'rejected'; return Object.freeze({ status: state, saved: false });
    } finally { operation?.dispose(); fence.dispose(); revoke(); }
  }
  return Object.freeze({ publish, revoke, getStatus: () => Object.freeze({ closed, attempted, issued, state }) });
}
module.exports = { createComputerOwnedDraftPublisher };
