'use strict';
const { performance } = require('node:perf_hooks');
const STAGES = Object.freeze(['targetCheckMs', 'confirmationMs', 'focusMs', 'firstFrameMs',
  'leaseMs', 'decorationMs', 'backendRequestMs', 'toolMs', 'nativeInputMs', 'recaptureMs']);
const ENTRY_STAGES = Object.freeze(['recipientMs', 'resolveMs', 'scopeConfirmationMs', 'launchMs',
  'activationMs', 'initialPreviewMs', 'executionMs', 'textResourceMs', 'webResourceMs',
  'resourcePickerMs', 'resourceInspectionMs', 'resourceConsentMs', 'resourceOpenMs',
  'resourceIdentityMs', 'observationConsentMs', 'documentScopeMs', 'resourceContinuationMs',
  'webLoadMs', 'webPreviewMs', 'webAnalysisMs', 'resourceCleanupMs']);
const MAX_MS = 620000;
// Codes describe host-observed results, not model risk labels or error text.
const OUTCOME = Object.freeze({ running: 0, completed: 1, failed: 2, cancelled: 3, uncertain: 4,
  partial: 7, needs_user: 8, open_requested: 9 }); // 5/6 remain entry ambiguity/expiry
function outcome(result, kind) {
  if (result?.uncertain === true || ['uncertain', 'preparation_uncertain'].includes(result?.status)) return OUTCOME.uncertain;
  if (kind === 'entry' && result?.code === 'time_limit') return 6;
  if (result?.cancelled === true || result?.status === 'cancelled') return OUTCOME.cancelled;
  if (['partial', 'needs_user', 'open_requested'].includes(result?.outcome)) return OUTCOME[result.outcome];
  if (kind === 'entry' && ['ambiguous_app', 'ambiguous_target'].includes(result?.code)) return 5;
  return result?.ok === true ? OUTCOME.completed : OUTCOME.failed;
}
function createComputerTaskTelemetry({ now = () => performance.now(), kind = 'window' } = {}) {
  if (!['window', 'entry'].includes(kind)) throw new TypeError('invalid telemetry kind');
  const stages = kind === 'entry' ? ENTRY_STAGES : STAGES;
  let active = null, last = null;
  function begin() {
    // Diagnostics cannot replace an active receipt or confer execution rights.
    if (active) return null;
    let clock = 0, clamped = 0, done = false, ended = null, resultCode = OUTCOME.running;
    let pending = 0, failedStageCode = 0;
    const values = Object.fromEntries(stages.map(key => [key, null]));
    const calls = Object.fromEntries(stages.map(key => [`${key}Calls`, 0]));
    function time() {
      const value = now();
      if (!Number.isFinite(value) || value < clock) clamped = 1;
      else clock = value;
      return clock;
    }
    const started = time();
    function bound(value) { if (value > MAX_MS) clamped = 1; return Math.min(MAX_MS, Math.max(0, Math.floor(value))); }
    const receipt = {
      async measure(stage, operation) {
        if (!stages.includes(stage) || typeof operation !== 'function') throw new TypeError('invalid telemetry stage');
        // Late callbacks use their original receipt, never the new active task.
        if (done) return operation();
        const before = time(); pending++; calls[`${stage}Calls`] = Math.min(10000, calls[`${stage}Calls`] + 1);
        let failed = false;
        try {
          const value = await operation();
          failed = value === false || value?.ok === false;
          return value;
        } catch (error) { failed = true; throw error; }
        finally {
          pending--;
          if (!done) {
            values[stage] = bound((values[stage] || 0) + time() - before);
            if (failed) failedStageCode = stages.indexOf(stage) + 1;
          }
        }
      },
      finish(result) {
        if (done) return;
        ended = time(); resultCode = outcome(result, kind); done = true;
        if (active === receipt) { active = null; last = receipt; }
      },
      snapshot() {
        // No timers, histories, handles, errors, model payloads or result objects.
        const elapsedMs = bound((done ? ended : time()) - started);
        return Object.freeze({ ...values, ...calls, elapsedMs, outcomeCode: resultCode,
          failedStageCode, pendingStages: pending, timingClamped: clamped });
      },
    };
    active = receipt; return receipt;
  }
  return Object.freeze({ begin, snapshot: () => Object.freeze({ activeRuns: active ? 1 : 0,
    lastRun: (active || last)?.snapshot() || null }) });
}
module.exports = { createComputerTaskTelemetry, STAGES, ENTRY_STAGES, OUTCOME };
