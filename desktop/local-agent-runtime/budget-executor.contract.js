'use strict';
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { exact } = require('./policy.contract');
const { canonical, MESSAGE } = require('./messages.contract');
const VERSION = 'local-agent-budget-port-v1', ERRORS = new WeakMap();
const ID = /^[a-f0-9]{48}$/;
const FRAME_LIMIT = 512, CLEANUP_RESERVE = 24, POLL_MS = 100, CLEANUP_MS = 2000;
const CODES = new Set(['accepted', 'denied', 'busy', 'state', 'pending', 'cancelled', 'closed', 'expired', 'clock_invalid',
  'configuration_changed', 'configuration_unavailable', 'budget_exhausted', 'execution_failed']);
const STOP_CODES = new Set(['expired', 'clock_invalid', 'configuration_changed', 'configuration_unavailable', 'budget_exhausted', 'execution_failed', 'cancelled']);
const deniedCode = code => STOP_CODES.has(code) ? code : code === 'busy' ? 'service_busy' : 'service_denied';
function failure(code) { const error = new Error(code); ERRORS.set(error, code); return error; }
function settlementCode(error) { return ERRORS.get(error) || 'execution_failed'; }
function createBudgetExecutor(parents, owner, ports) {
  if (!exact(ports, ['binding', 'request', 'ownerExit']) || typeof ports.request !== 'function' || !(ports.ownerExit instanceof Promise)
    || !exact(ports.binding, ['runId', 'bootRef', 'generation']) || !['runId', 'bootRef'].every(k => typeof ports.binding[k] === 'string' && ID.test(ports.binding[k]))
    || !Number.isSafeInteger(ports.binding.generation) || ports.binding.generation < 0 || ports.binding.generation > 1000000
    || !parents.authority(owner).ok) throw new Error('service_ports_invalid');
  const binding = { ...ports.binding }, jobs = new Set();
  let sequence = 0, calls = 0, active = false, exited = false, unknown = false, accepted = 0, queries = 0, closed = false, lastRequest = null, observationFailed = false;
  let exitResolve;
  const exit = new Promise(resolve => { exitResolve = resolve; });
  const exitSignal = new AbortController();
  let waiters = 0, cancelRequests = 0, cleanupQueries = 0, cleanupReason = '', cleanupElapsedMs = 0;
  ports.ownerExit.then(() => { exited = true; exitSignal.abort(); exitResolve(); }, () => { observationFailed = true; unknown = true; });
  async function rpc(operation, payload = {}) {
    if (exited || sequence >= FRAME_LIMIT) throw failure('transport_uncertain');
    const frame = { portVersion: VERSION, ...binding, sequence: ++sequence, operation, payload };
    let promise;
    try { promise = Promise.resolve(ports.request(canonical(frame))); } catch { throw failure('transport_uncertain'); }
    jobs.add(promise);
    try {
      const raw = await promise;
      if (typeof raw !== 'string') throw failure('transport_uncertain');
      const reply = JSON.parse(raw);
      if (canonical(reply) !== raw || !exact(reply, ['portVersion', ...Object.keys(binding), 'sequence', 'operation', 'code', 'payload'])
        || ['portVersion', ...Object.keys(binding), 'sequence', 'operation'].some(k => reply[k] !== frame[k]) || !CODES.has(reply.code)) throw failure('transport_uncertain');
      return reply;
    } finally { jobs.delete(promise); }
  }
  const waitExit = async () => {
    unknown = true; await exit;
    // Owner death is not proof that an ignored request Promise/reader has closed.
    await Promise.allSettled([...jobs]);
    throw failure('owner_exited_unknown');
  };
  function within(task, deadline, signal, reason) {
    waiters++;
    return new Promise(resolve => {
      let ended = false, timer;
      const done = value => {
        if (ended) return;
        ended = true; clearTimeout(timer); waiters--;
        signal?.removeEventListener('abort', aborted); exitSignal.signal.removeEventListener('abort', ownerEnded);
        resolve(value);
      };
      const aborted = () => done({ kind: 'stop' });
      const ownerEnded = () => done({ kind: 'owner' });
      const tick = () => {
        if (ended) return;
        if (reason && reason()) { done({ kind: 'stop' }); return; }
        if (ended) return; // reason may synchronously abort the original parent
        const remaining = deadline - performance.now();
        if (remaining <= 0) { done({ kind: 'timeout' }); return; }
        timer = setTimeout(tick, Math.min(POLL_MS, remaining));
      };
      Promise.resolve(task).then(value => done({ kind: 'reply', value }), error => done({ kind: 'error', error }));
      signal?.addEventListener('abort', aborted, { once: true });
      exitSignal.signal.addEventListener('abort', ownerEnded, { once: true });
      if (signal?.aborted) aborted();
      else if (exited) ownerEnded();
      else tick();
    });
  }
  function validState(p, id) {
    return exact(p, ['callId', 'stage', 'code', 'usageState', 'busy', 'budgetRequest', 'deliveryUnknown']) && p.callId === id
      && ['none', 'running', 'settled'].includes(p.stage) && typeof p.busy === 'boolean' && typeof p.deliveryUnknown === 'boolean'
      && ['unknown', 'valid', 'invalid'].includes(p.usageState) && typeof p.code === 'string'
      && (p.stage === 'none' ? p.budgetRequest === null && p.code === 'none' && !p.busy
        : Number.isSafeInteger(p.budgetRequest) && p.budgetRequest > 0 && p.budgetRequest <= 1000000
          && (p.stage === 'running' ? p.busy : !p.busy)
          && (p.code === 'pending' || p.code === 'model_settled' || STOP_CODES.has(p.code)));
  }
  async function execute(body, authority) {
    const live = parents.authority(owner);
    if (closed || active || exited || observationFailed || !live.ok || calls >= 2 || !authority || authority.signal !== live.signal
      || authority.messageVersion !== MESSAGE || canonical(authority.recipient) !== canonical({ origin: live.recipient.origin, model: live.recipient.model, revision: live.recipient.revision })) throw failure('service_denied');
    if (sequence >= FRAME_LIMIT - CLEANUP_RESERVE) throw failure('budget_exhausted');
    if (unknown || jobs.size) throw failure('service_denied');
    let lastMono = performance.now(), lastWall = Date.now();
    let deadline = lastMono + Math.min(live.remainingMs, live.expiresAtMs - lastWall);
    let expiresAt = live.expiresAtMs, stopReason = '', cleanupDeadline = null, cleanupStartedAt = null;
    function normalReason() {
      const mono = performance.now(), wall = Date.now();
      if (!Number.isFinite(mono) || !Number.isSafeInteger(wall) || mono < lastMono || wall < lastWall) return 'clock_invalid';
      lastMono = mono; lastWall = wall;
      const current = parents.authority(owner);
      if (!current.ok) return current.code;
      deadline = Math.min(deadline, mono + current.remainingMs); expiresAt = Math.min(expiresAt, current.expiresAtMs);
      return mono >= deadline || wall >= expiresAt ? 'expired' : '';
    }
    function cleanup(reason) {
      if (!stopReason) {
        stopReason = reason; cleanupReason = reason; cleanupStartedAt = performance.now();
        cleanupDeadline = cleanupStartedAt + CLEANUP_MS;
      }
    }
    async function call(operation, payload) {
      const inCleanup = Boolean(stopReason);
      return within(rpc(operation, payload), inCleanup ? cleanupDeadline : deadline,
        inCleanup ? null : live.signal, inCleanup ? null : normalReason);
    }
    async function pause() {
      let timer;
      const task = new Promise(resolve => { timer = setTimeout(resolve, POLL_MS); });
      try { return await within(task, stopReason ? cleanupDeadline : deadline, stopReason ? null : live.signal, stopReason ? null : normalReason); }
      finally { clearTimeout(timer); }
    }
    active = true;
    const callId = crypto.randomBytes(24).toString('hex'), phase = calls++ === 0 ? 'initial' : 'result';
    let cancelSent = false;
    let budgetRequest = null;
    try {
      const first = await call('execute', { callId, phase, messageVersion: MESSAGE, recipient: authority.recipient, body,
        expiresAtMs: live.expiresAtMs, remainingMs: live.remainingMs });
      if (first.kind === 'owner') return await waitExit();
      if (first.kind === 'stop' || first.kind === 'timeout') cleanup(normalReason() || 'expired');
      // ACK failure permits read-only recovery, never a second execute.
      let reply = first.kind === 'reply' ? first.value : null;
      if (reply && reply.code !== 'accepted') {
        if (!exact(reply.payload, []) || !['denied', 'busy', ...STOP_CODES].includes(reply.code)) return await waitExit();
        throw failure(deniedCode(reply.code));
      }
      if (reply && (!exact(reply.payload, ['callId']) || reply.payload.callId !== callId)) reply = undefined;
      if (reply) accepted++;
      for (let poll = 0; poll < FRAME_LIMIT; poll++) {
        if (exited) return await waitExit();
        if (!stopReason) {
          const reason = normalReason();
          if (reason) cleanup(reason);
          else if (sequence >= FRAME_LIMIT - CLEANUP_RESERVE) cleanup('budget_exhausted');
        }
        if (stopReason) {
          if (performance.now() >= cleanupDeadline || sequence >= FRAME_LIMIT - 1) return await waitExit();
          if (!cancelSent) {
            cancelSent = true; cancelRequests++;
            const cancelled = await call('cancel', {});
            if (cancelled.kind !== 'reply' || !['pending', 'cancelled'].includes(cancelled.value.code)
              || !exact(cancelled.value.payload, [])) return await waitExit();
          }
        }
        queries++; if (stopReason) cleanupQueries++;
        const queried = await call('state', { callId });
        if (queried.kind === 'stop' || queried.kind === 'timeout') {
          if (stopReason) return await waitExit();
          cleanup(normalReason() || 'expired'); continue;
        }
        if (queried.kind !== 'reply') return await waitExit();
        const state = queried.value;
        if (state.code !== 'state' || !validState(state.payload, callId)) return await waitExit();
        const p = state.payload;
        if (p.stage === 'none') {
          if (jobs.size) return await waitExit();
          throw failure(stopReason || 'service_denied');
        }
        if (budgetRequest === null) budgetRequest = p.budgetRequest;
        if (p.budgetRequest !== budgetRequest || lastRequest !== null && budgetRequest !== lastRequest + 1) return await waitExit();
        if (!reply && poll === 0) accepted++;
        if (p.stage === 'settled') {
          lastRequest = budgetRequest;
          unknown = unknown || p.deliveryUnknown;
          if (!stopReason) { const reason = normalReason(); if (reason) cleanup(reason); }
          if (jobs.size) {
            cleanup(stopReason || 'cancelled');
            const drained = await within(Promise.allSettled([...jobs]), cleanupDeadline, null, null);
            if (drained.kind !== 'reply') return await waitExit();
          }
          if (stopReason) throw failure(stopReason);
          if (p.code === 'model_settled' && p.usageState === 'valid' && !p.deliveryUnknown) return Object.freeze({ outcome: 'completed', usageState: 'valid' });
          throw failure(deniedCode(p.code));
        }
        const paused = await pause();
        if (paused.kind === 'owner') return await waitExit();
        if (paused.kind === 'stop' || paused.kind === 'timeout') {
          if (stopReason) return await waitExit();
          cleanup(normalReason() || 'expired');
        }
      }
      return await waitExit();
    } finally { active = false; if (cleanupStartedAt !== null) cleanupElapsedMs = Math.round(performance.now() - cleanupStartedAt); }
  }
  async function close() {
    if (active || jobs.size) return false;
    if (exited) { closed = true; return true; }
    try {
      const response = await within(rpc('close'), performance.now() + CLEANUP_MS, null, null);
      closed = response.kind === 'reply' && response.value.code === 'closed' && exact(response.value.payload, []);
      if (!closed) unknown = true;
    } catch { unknown = true; }
    return closed;
  }
  return Object.freeze({ execute, close, status: () => Object.freeze({ active, calls, accepted, queries, ownerExited: exited,
    deliveryUnknown: unknown, ownerObservationFailed: observationFailed, pendingRequests: jobs.size, closed,
    sequence, waiters, cancelRequests, cleanupQueries, cleanupReason, cleanupElapsedMs }) });
}
module.exports = { createBudgetExecutor, settlementCode };
