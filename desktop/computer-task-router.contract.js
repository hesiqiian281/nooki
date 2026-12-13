'use strict';

const { randomBytes } = require('node:crypto');
const { normalizeComputerTaskRequest, taskError } = require('./computer-task-protocol');

const TERMINAL_STATES = new Set(['completed', 'stopped', 'expired', 'blocked', 'failed', 'uncertain']);
const TRANSITIONS = Object.freeze({
  resolving: ['awaiting_scope', 'launching', 'activating'],
  awaiting_scope: ['resolving'],
  launching: ['observing'], activating: ['observing'],
  observing: ['running'], running: ['verifying', 'waiting_ui', 'awaiting_commit', 'switching_target'],
  waiting_ui: ['observing'], awaiting_commit: ['observing'], switching_target: ['observing'],
  verifying: ['observing', 'completed'], paused_by_user: ['resuming'], paused_focus: ['resuming'],
  resuming: ['observing'], stopping: ['stopped', 'uncertain'],
});

// State bookkeeping only: no capture, model, app launch, grant or input executor.
// Subsequent batches must supply independent main-process authorization gates.
function createComputerTaskState(raw, { now = Date.now, createId = () => randomBytes(24).toString('hex') } = {}) {
  const normalized = normalizeComputerTaskRequest(raw);
  if (!normalized.ok) return normalized;
  const sessionId = createId();
  const createdAtMs = now();
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{48}$/.test(sessionId)
      || !Number.isFinite(createdAtMs)) return taskError('invalid_request');
  const state = { sessionId, protocolVersion: 2, status: 'resolving', seq: 1, generation: 0,
    steps: 0, maxSteps: normalized.request.maxSteps, createdAtMs,
    expiresAtMs: createdAtMs + normalized.request.maxDurationSeconds * 1000, code: '' };
  function expire() {
    if (!TERMINAL_STATES.has(state.status) && now() >= state.expiresAtMs) {
      state.status = 'expired'; state.code = 'time_limit'; state.seq++; state.generation++;
    }
  }
  function snapshot() {
    expire();
    // No task text, screenshot, window title, path, token or app identity in progress.
    return Object.freeze({ ...state, remainingSeconds: TERMINAL_STATES.has(state.status) ? 0
      : Math.max(0, Math.ceil((state.expiresAtMs - now()) / 1000)) });
  }
  function transition(next, generation) {
    expire();
    if (generation !== state.generation) return taskError('stale_generation');
    if (TERMINAL_STATES.has(state.status)) return taskError('invalid_transition');
    const stopping = state.status === 'stopping';
    const pause = ['paused_by_user', 'paused_focus'].includes(next);
    const terminal = ['stopped', 'blocked', 'failed', 'uncertain'].includes(next);
    if (!(TRANSITIONS[state.status] || []).includes(next)
        && !(pause && !stopping && !state.status.startsWith('paused'))
        && !(next === 'stopping' && !stopping) && !(terminal && !stopping)) return taskError('invalid_transition');
    state.status = next; state.seq++;
    // Target changes, pauses, confirmations and stopping invalidate pending proposals.
    if (pause || terminal || TERMINAL_STATES.has(next)
        || ['stopping', 'switching_target', 'observing', 'awaiting_scope', 'awaiting_commit', 'resuming'].includes(next)) {
      state.generation++;
    }
    return { ok: true, state: snapshot() };
  }
  return Object.freeze({
    ok: true, get: snapshot, transition,
    consumeStep(generation) {
      expire();
      if (generation !== state.generation) return taskError('stale_generation');
      if (state.status !== 'running') return taskError('invalid_transition');
      if (state.steps >= state.maxSteps) return taskError('step_limit');
      state.steps++; state.seq++;
      return { ok: true, state: snapshot() };
    },
  });
}

// Synchronous, intentionally synthetic rehearsal; never registered as an IPC start path.
function runComputerTaskDryRun(raw, options = {}) {
  const task = createComputerTaskState(raw, options);
  if (!task.ok) return task;
  const events = [task.get()];
  for (const status of ['activating', 'observing', 'running', 'verifying', 'completed']) {
    const result = task.transition(status, task.get().generation);
    if (!result.ok) return result;
    events.push(result.state);
  }
  return { ok: true, simulated: true, events, effects: Object.freeze({
    appLaunches: 0, captures: 0, uploads: 0, modelCalls: 0, nativeInputs: 0,
  }) };
}

module.exports = { createComputerTaskState, runComputerTaskDryRun };
