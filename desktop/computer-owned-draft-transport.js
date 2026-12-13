'use strict';
const { exact, validText, REF, normalizeOwnedDraftRecipient, normalizeOwnedDraftModelAction,
  OWNED_DRAFT_MODEL_TOOLS, MAX_MODEL_REQUEST_BYTES } = require('./computer-owned-draft-model-protocol');

// MAIN-private local HTTP only. No preload/renderer surface, permission default
// or model fallback. A future unique host must provide authorized requests.
function createComputerOwnedDraftTransport({ getBackend, fetchImpl = globalThis.fetch,
  now = Date.now, delay = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (![getBackend, fetchImpl, now, delay].every(v => typeof v === 'function')) throw Error('invalid_transport');
  let active = false, uncertain = false, activeEpoch = null, uncertainEpoch = null, exitedEpoch = null;
  const retired = new Set();
  function backend() {
    const raw = getBackend();
    if (!exact(raw, ['origin', 'token', 'epoch']) || typeof raw.token !== 'string' || !/^[\x21-\x7e]{8,512}$/.test(raw.token)
        || typeof raw.epoch !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(raw.epoch)) throw Error('unavailable');
    const url = new URL(raw.origin);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password
        || url.pathname !== '/' || url.search || url.hash) throw Error('unavailable');
    return Object.freeze({ origin: url.origin, token: raw.token, epoch: raw.epoch });
  }
  function current(pinned) {
    const value = backend();
    if (value.origin !== pinned.origin || value.token !== pinned.token || value.epoch !== pinned.epoch) throw Error('backend_changed');
  }
  async function request(pinned, route, body, signal, deadline) {
    current(pinned);
    if (signal?.aborted || now() >= deadline) throw Error('cancelled');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.max(1, deadline - now())); timer.unref?.();
    let reader;
    try {
      const response = await fetchImpl(pinned.origin + route, { method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${pinned.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: controller.signal, redirect: 'error' });
      if (response.status !== 200 || !response.body?.getReader) throw Error('service_failed');
      reader = response.body.getReader(); let bytes = 0; const chunks = [];
      while (true) {
        const result = await reader.read();
        if (controller.signal.aborted || now() >= deadline) throw Error('cancelled');
        if (result.done) break;
        bytes += result.value.byteLength;
        if (bytes > 8192) throw Error('response_limit');
        chunks.push(Buffer.from(result.value));
      }
      current(pinned);
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      // Don't wait for a hostile/ignored cancellation in cleanup.
      try { Promise.resolve(reader?.cancel()).catch(() => {}); } catch { /* fixed failure only */ }
    }
  }
  async function settle(pinned, requestId, originalDeadline) {
    const deadline = Math.max(now() + 1000, originalDeadline + 1000);
    try {
      let operation = 'cancel';
      while (now() < deadline) {
        const state = await request(pinned, '/app/api/owned-draft/control', { operation, requestId }, null, deadline);
        if (!exact(state, ['ok', 'known', 'settling']) || state.ok !== true || state.known !== true
            || typeof state.settling !== 'boolean') throw Error('settlement_unknown');
        if (!state.settling) return true;
        operation = 'state'; await delay(Math.min(100, Math.max(1, deadline - now())));
      }
    } catch { /* unknown never frees the global model gate */ }
    uncertain = true; uncertainEpoch = pinned.epoch; return false;
  }
  // MAIN-only proof: call exclusively from the managed ChildProcess exit event.
  // Changing PID/token/config is not proof. An unresolved local Promise still
  // owns the gate even after process exit; retired request IDs are never reset.
  function backendExited(epoch) {
    if (typeof epoch !== 'string' || (epoch !== activeEpoch && epoch !== uncertainEpoch)) return false;
    exitedEpoch = epoch;
    if (!active && uncertainEpoch === epoch) { uncertain = false; uncertainEpoch = null; exitedEpoch = null; }
    return true;
  }
  async function recipient({ signal } = {}) {
    if (active || uncertain) throw Error('busy');
    active = true;
    try {
      const pinned = backend();
      const result = await request(pinned, '/app/api/owned-draft/recipient', null, signal, now() + 8000);
      if (!exact(result, ['ok', 'recipient']) || result.ok !== true || !normalizeOwnedDraftRecipient(result.recipient)) throw Error('invalid_recipient');
      return Object.freeze({ ...result.recipient });
    } catch { throw Error('recipient_unavailable'); }
    finally { active = false; }
  }
  async function call(raw, { signal, expiresAtMs } = {}) {
    if (active || uncertain) throw Error('busy');
    let frozen;
    try {
      if (!exact(raw, ['protocol', 'requestId', 'recipient', 'task', 'draft', 'tools', 'maxOutputTokens'])
          || raw.protocol !== 'owned-draft-model/v1' || !REF.test(raw.requestId) || typeof raw.requestId !== 'string'
          || !exact(raw.recipient, ['recipient', 'model', 'revision'])
          || !normalizeOwnedDraftRecipient({ configured: true, ...raw.recipient })
          || !validText(raw.task, 1000, true) || !exact(raw.draft, ['version', 'text'])
          || !Number.isSafeInteger(raw.draft.version) || raw.draft.version < 0
          || !validText(raw.draft.text, 65536) || Buffer.byteLength(raw.draft.text, 'utf8') > 65536
          || JSON.stringify(raw.tools) !== JSON.stringify(OWNED_DRAFT_MODEL_TOOLS) || raw.maxOutputTokens !== 512
          || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 30000
          || signal?.aborted || retired.has(raw.requestId) || retired.size >= 4096) throw Error();
      const json = JSON.stringify(raw);
      if (Buffer.byteLength(json) > MAX_MODEL_REQUEST_BYTES) throw Error();
      frozen = JSON.parse(json);
    } catch { throw Error('invalid_request'); }
    const pinned = backend(); active = true; activeEpoch = pinned.epoch; retired.add(frozen.requestId);
    let completed = false;
    try {
      const result = await request(pinned, '/app/api/owned-draft/turn', { request: frozen, expiresAtMs }, signal, expiresAtMs);
      if (!exact(result, ['ok', 'action']) || result.ok !== true) throw Error('invalid_response');
      const action = normalizeOwnedDraftModelAction(result.action);
      if (!action || action.arguments.expectedVersion !== frozen.draft.version || signal?.aborted) throw Error('invalid_response');
      completed = true; return action;
    } catch { throw Error('model_unavailable'); }
    finally {
      if (!completed) await settle(pinned, frozen.requestId, expiresAtMs);
      active = false;
      if (exitedEpoch === pinned.epoch) { uncertain = false; uncertainEpoch = null; exitedEpoch = null; }
      activeEpoch = null;
    }
  }
  return Object.freeze({ recipient, call, backendExited, isBusy: () => active || uncertain,
    getStatus: () => Object.freeze({ busy: active || uncertain, uncertain, requests: retired.size }) });
}
module.exports = { createComputerOwnedDraftTransport };
