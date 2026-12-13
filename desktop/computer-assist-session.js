'use strict';

const SESSION_ID_PATTERN = /^[a-f0-9]{48}$/;
const TOKEN_PATTERN = /^[a-f0-9]{48}$/;
const MAX_STEPS = 40;
const MAX_DURATION_SECONDS = 600;
const LIVE_STATUSES = new Set(['active', 'limit_reached', 'pause_requested', 'paused', 'resume_pending']);

function validateLimits(maxSteps, maxDurationSeconds) {
  return Number.isInteger(maxSteps) && maxSteps >= 1 && maxSteps <= MAX_STEPS
    && Number.isInteger(maxDurationSeconds) && maxDurationSeconds >= 1
    && maxDurationSeconds <= MAX_DURATION_SECONDS;
}

function createComputerAssistSession({
  sessionId,
  targetWindowId,
  maxSteps,
  maxDurationSeconds,
  observationToken,
  expiresAtMs,
  now = () => Date.now(),
} = {}) {
  if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)
      || typeof targetWindowId !== 'string' || !/^window:\d{1,20}:\d+$/.test(targetWindowId)
      || !validateLimits(maxSteps, maxDurationSeconds)
      || typeof observationToken !== 'string' || !TOKEN_PATTERN.test(observationToken)) return null;
  const createdAtMs = now();
  if (expiresAtMs !== undefined && (!Number.isFinite(expiresAtMs) || expiresAtMs <= createdAtMs)) return null;
  const state = {
    sessionId,
    targetWindowId,
    maxSteps,
    maxDurationSeconds,
    createdAtMs,
    expiresAtMs: Math.min(createdAtMs + maxDurationSeconds * 1000, expiresAtMs ?? Infinity),
    steps: 0,
    toolCalls: 0,
    readOnlySteps: 0,
    observationToken,
    status: 'active',
    reason: '',
    generation: 0,
  };
  // The token a dispatched action consumed, kept outside the frozen snapshot: it is a
  // capability, and it is what lets an action that was refused before any input hand its
  // step and screenshot back to the model instead of burning both.
  let lastConsumedToken = '';

  function snapshot() {
    if (LIVE_STATUSES.has(state.status) && now() >= state.expiresAtMs) stop('expired', 'time_limit');
    return Object.freeze({ ...state });
  }

  function stop(status, reason) {
    if (LIVE_STATUSES.has(state.status)) {
      state.status = status;
      state.reason = reason;
      state.observationToken = '';
      lastConsumedToken = '';
      state.generation += 1;
    }
    return snapshot();
  }

  return Object.freeze({
    cancel: (reason = 'cancelled') => stop('cancelled', reason),
    finish: (reason = 'completed') => stop(['failed', 'partial', 'needs_user'].includes(reason) ? reason : 'completed', reason),
    get: snapshot,
    pause(reason = 'user_paused', inputInFlight = false) {
      snapshot();
      if (['active', 'limit_reached', 'resume_pending'].includes(state.status)) {
        state.status = inputInFlight ? 'pause_requested' : 'paused';
        state.reason = reason;
        state.observationToken = '';
        state.generation += 1;
      }
      return snapshot();
    },
    settlePause() {
      snapshot();
      if (state.status === 'pause_requested') state.status = 'paused';
      return snapshot();
    },
    beginResume() {
      snapshot();
      if (state.status !== 'paused') return false;
      state.status = 'resume_pending';
      return true;
    },
    deferResume() {
      snapshot();
      if (state.status !== 'resume_pending' && state.status !== 'paused') return false;
      state.status = 'paused';
      state.observationToken = '';
      return true; // Same acknowledged generation, no input token or budget renewal.
    },
    resume(token, generation, targetWindowId = state.targetWindowId) {
      snapshot();
      if (state.status !== 'resume_pending' || generation !== state.generation
          || typeof token !== 'string' || !TOKEN_PATTERN.test(token)
          || typeof targetWindowId !== 'string' || !/^window:\d{1,20}:\d+$/.test(targetWindowId)) return false;
      state.targetWindowId = targetWindowId;
      state.status = state.steps >= state.maxSteps ? 'limit_reached' : 'active';
      state.reason = '';
      state.observationToken = token;
      return true;
    },
    issueObservation(token) {
      // The final authorized input still needs one fresh screenshot so the
      // agent can report what it sees; limit_reached can never authorize more tools.
      // A paused run still needs a fresh token when its window is replaced: the
      // resume handshake re-checks the new window before any tool can consume it.
      if (!['active', 'limit_reached', 'pause_requested', 'paused', 'resume_pending'].includes(state.status)
          || typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return false;
      if (now() >= state.expiresAtMs) {
        stop('expired', 'time_limit');
        return false;
      }
      state.observationToken = token;
      return true;
    },
    consumeReadOnlyStep() {
      if (state.status !== 'active') return { ok: false, status: state.status };
      if (now() >= state.expiresAtMs) {
        stop('expired', 'time_limit');
        return { ok: false, status: 'expired' };
      }
      if (state.toolCalls >= state.maxSteps * 4) {
        stop('limit_reached', 'tool_call_limit');
        return { ok: false, status: 'limit_reached' };
      }
      state.toolCalls += 1;
      state.readOnlySteps += 1;
      return { ok: true, steps: state.steps, remainingSteps: Math.max(0, state.maxSteps - state.steps) };
    },
    consumeAction(token) {
      if (state.status !== 'active') return { ok: false, status: state.status };
      if (now() >= state.expiresAtMs) {
        stop('expired', 'time_limit');
        return { ok: false, status: 'expired' };
      }
      if (state.steps >= state.maxSteps) {
        stop('limit_reached', 'step_limit');
        return { ok: false, status: 'limit_reached' };
      }
      if (state.toolCalls >= state.maxSteps * 4) {
        stop('limit_reached', 'tool_call_limit');
        return { ok: false, status: 'limit_reached' };
      }
      if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)
          || token !== state.observationToken) return { ok: false, status: 'stale_observation' };
      state.steps += 1;
      state.toolCalls += 1;
      lastConsumedToken = token;
      state.observationToken = '';
      if (state.steps >= state.maxSteps) {
        // The current action is allowed; no token may authorize a following action.
        state.status = 'limit_reached';
        state.reason = 'step_limit';
      }
      return { ok: true, steps: state.steps, remainingSteps: Math.max(0, state.maxSteps - state.steps) };
    },
    // The action happened (something reached the screen): its token may never come back.
    commitAction() {
      lastConsumedToken = '';
      return snapshot();
    },
    // The action was refused before any input. Hand the step, the tool-call slot and the
    // screenshot token back, so the model can retry on the same picture instead of being
    // told its observation is stale and stopping a run whose screen never changed.
    // `token` names the one consumption this refusal belongs to: a pending token left by an
    // earlier request must never be refunded by a later one, so a mismatch refunds nothing.
    refundAction(token) {
      if (!lastConsumedToken) return { ok: false, status: 'no_pending_action' };
      if (typeof token === 'string' && token && token !== lastConsumedToken) {
        return { ok: false, status: 'not_the_pending_action' };
      }
      if (state.status === 'limit_reached' && state.reason === 'step_limit') {
        state.status = 'active';
        state.reason = '';
      }
      if (state.status !== 'active') return { ok: false, status: 'session_not_active' };
      state.steps = Math.max(0, state.steps - 1);
      state.toolCalls = Math.max(0, state.toolCalls - 1);
      state.observationToken = lastConsumedToken;
      lastConsumedToken = '';
      return { ok: true, steps: state.steps };
    },
  });
}

module.exports = {
  MAX_DURATION_SECONDS,
  MAX_STEPS,
  SESSION_ID_PATTERN,
  createComputerAssistSession,
  validateLimits,
};
