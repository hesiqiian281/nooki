'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createComputerAssistSession, validateLimits } = require('./computer-assist-session');

const token = 'a'.repeat(48);
const sessionId = 'b'.repeat(48);
const targetWindowId = 'window:12345:0';

test('deferred observation keeps acknowledged generation and original budget without granting an action token', () => {
  const session = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 2,
    maxDurationSeconds: 60, observationToken: token });
  assert.equal(session.deferResume(), false);
  session.consumeAction(token); const paused = session.pause('window_refresh');
  assert.equal(session.beginResume(), true); assert.equal(session.deferResume(), true);
  const state = session.get();
  assert.equal(state.status, 'paused'); assert.equal(state.observationToken, '');
  assert.equal(state.generation, paused.generation); assert.equal(state.steps, 1);
  assert.equal(state.expiresAtMs, paused.expiresAtMs);
  session.cancel(); assert.equal(session.deferResume(), false);
});

test('deferred observation cannot revive an expired session', () => {
  let time = 1000;
  const session = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 2,
    maxDurationSeconds: 1, observationToken: token, now: () => time });
  session.pause(); session.beginResume(); time = 2001;
  assert.equal(session.deferResume(), false); assert.equal(session.get().status, 'expired');
});

test('continuation deadline is bounded by original authorization, including pause time', () => {
  let time = 1000;
  const args = { sessionId, targetWindowId, maxSteps: 2, maxDurationSeconds: 60, observationToken: token, now: () => time };
  for (const expiry of [NaN, Infinity, 1000, 999]) assert.equal(createComputerAssistSession({ ...args, expiresAtMs: expiry }), null);
  assert.equal(createComputerAssistSession({ ...args, expiresAtMs: 121000 }).get().expiresAtMs, 61000);
  const session = createComputerAssistSession({ ...args, expiresAtMs: 11000 });
  assert.equal(session.get().expiresAtMs, 11000); session.pause(); time = 11000;
  assert.equal(session.get().status, 'expired'); assert.equal(session.get().expiresAtMs, 11000);
});

test('requires bounded, explicit task limits and valid one-use identities', () => {
  assert.equal(validateLimits(1, 1), true);
  assert.equal(validateLimits(41, 1), false);
  assert.equal(validateLimits(1, 601), false);
  assert.equal(createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 2,
    maxDurationSeconds: 3, observationToken: 'bad' }), null);
  assert.equal(createComputerAssistSession({ sessionId, targetWindowId: 'screen:1', maxSteps: 2,
    maxDurationSeconds: 3, observationToken: token }), null);
});

test('consumes each observation once and stops at the configured step limit', () => {
  const session = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 2,
    maxDurationSeconds: 60, observationToken: token });
  assert.equal(session.consumeAction('c'.repeat(48)).status, 'stale_observation');
  assert.equal(session.consumeAction(token).ok, true);
  assert.equal(session.consumeAction(token).status, 'stale_observation');
  assert.equal(session.issueObservation('d'.repeat(48)), true);
  assert.deepEqual(session.consumeAction('d'.repeat(48)), {
    ok: true, steps: 2, remainingSteps: 0,
  });
  assert.equal(session.get().status, 'limit_reached');
  assert.equal(session.issueObservation('e'.repeat(48)), true);
  assert.equal(session.consumeAction('e'.repeat(48)).status, 'limit_reached');
});

test('read-only tools have a bounded total-call budget but do not consume actions or image tokens', () => {
  const session = createComputerAssistSession({
    sessionId: 'a'.repeat(48), targetWindowId: 'window:123456:0',
    maxSteps: 2, maxDurationSeconds: 60, observationToken: 'b'.repeat(48),
  });
  assert.deepEqual(session.consumeReadOnlyStep(), { ok: true, steps: 0, remainingSteps: 2 });
  assert.equal(session.get().observationToken, 'b'.repeat(48));
  assert.deepEqual(session.consumeAction('b'.repeat(48)), { ok: true, steps: 1, remainingSteps: 1 });
  assert.equal(session.get().observationToken, '');
  assert.equal(session.get().toolCalls, 2); assert.equal(session.get().readOnlySteps, 1);
});

test('one action remains available after three observations; total calls remain bounded across pause/resume', () => {
  const make = () => createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 1,
    maxDurationSeconds: 60, observationToken: token });
  const session = make();
  for (let n = 0; n < 3; n++) assert.equal(session.consumeReadOnlyStep().ok, true);
  assert.equal(session.consumeAction(token).ok, true);
  assert.equal(session.get().steps, 1); assert.equal(session.get().toolCalls, 4);
  assert.equal(session.consumeAction(token).ok, false);
  const observations = make();
  for (let n = 0; n < 4; n++) assert.equal(observations.consumeReadOnlyStep().ok, true);
  observations.pause(); observations.beginResume(); observations.resume(token, observations.get().generation);
  assert.equal(observations.consumeReadOnlyStep().ok, false);
  assert.equal(observations.get().reason, 'tool_call_limit'); assert.equal(observations.get().steps, 0);
});

test('the final authorized action may publish one verification frame but cannot authorize another action', () => {
  const session = createComputerAssistSession({
    sessionId: 'a'.repeat(48), targetWindowId: 'window:123456:0',
    maxSteps: 1, maxDurationSeconds: 60, observationToken: 'b'.repeat(48),
  });
  assert.deepEqual(session.consumeAction('b'.repeat(48)), { ok: true, steps: 1, remainingSteps: 0 });
  assert.equal(session.issueObservation('c'.repeat(48)), true);
  assert.deepEqual(session.consumeAction('c'.repeat(48)), { ok: false, status: 'limit_reached' });
  assert.equal(session.get().observationToken, 'c'.repeat(48));
});

test('expires and cancels sessions without preserving an actionable observation', () => {
  let now = 1000;
  const session = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 3,
    maxDurationSeconds: 1, observationToken: token, now: () => now });
  now = 2000;
  assert.equal(session.consumeAction(token).status, 'expired');
  assert.equal(session.get().observationToken, '');

  const second = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 3,
    maxDurationSeconds: 60, observationToken: token, now: () => now });
  assert.equal(second.cancel('user_cancelled').status, 'cancelled');
  assert.equal(second.consumeAction(token).status, 'cancelled');
});

test('pause invalidates the old generation and resume requires a new observation without extending time', () => {
  let now = 1000;
  const session = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 3,
    maxDurationSeconds: 60, observationToken: token, now: () => now });
  const expires = session.get().expiresAtMs;
  const paused = session.pause('workbench_focused');
  assert.equal(paused.status, 'paused');
  assert.equal(paused.generation, 1);
  assert.equal(paused.observationToken, '');
  assert.equal(session.pause().generation, 1);
  assert.equal(session.consumeAction(token).ok, false);
  assert.equal(session.consumeReadOnlyStep().ok, false);
  assert.equal(session.beginResume(), true);
  assert.equal(session.resume(token, 0), false);
  assert.equal(session.resume('c'.repeat(48), 1), true);
  assert.equal(session.consumeAction(token).ok, false);
  assert.equal(session.consumeAction('c'.repeat(48)).ok, true);
  assert.equal(session.get().expiresAtMs, expires);
  session.pause('input', true);
  assert.equal(session.get().status, 'pause_requested');
  assert.equal(session.settlePause().status, 'paused');
  now = expires;
  assert.equal(session.get().status, 'expired');
  assert.equal(session.beginResume(), false);
});
// 2026-10-18: a click whose name resolved to several rows was refused before any input,
// yet it had already spent the step *and* the one-use screenshot token. The model's retry
// then died as stale_observation and the run reported "out of steps" at 2/40.
test('an action refused before input hands its step and screenshot token back', () => {
  const session = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 3,
    maxDurationSeconds: 60, observationToken: token });
  assert.equal(session.consumeAction(token).ok, true);
  assert.equal(session.get().steps, 1);
  assert.equal(session.consumeAction(token).status, 'stale_observation');
  assert.equal(session.refundAction().ok, true);
  assert.equal(session.get().steps, 0);
  assert.equal(session.get().observationToken, token);
  assert.equal(session.consumeAction(token).ok, true);
  assert.equal(session.get().steps, 1);
});

test('a committed action can never be refunded', () => {
  const session = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 3,
    maxDurationSeconds: 60, observationToken: token });
  session.consumeAction(token); session.commitAction();
  assert.equal(session.refundAction().ok, false);
  assert.equal(session.get().steps, 1);
  assert.equal(session.get().observationToken, '');
});

test('refunding the very last step does not leave the session at its limit', () => {
  const session = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 1,
    maxDurationSeconds: 60, observationToken: token });
  assert.equal(session.consumeAction(token).ok, true);
  assert.equal(session.get().status, 'limit_reached');
  assert.equal(session.refundAction().ok, true);
  assert.equal(session.get().status, 'active');
  assert.equal(session.get().steps, 0);
  assert.equal(session.consumeAction(token).ok, true);
});

test('refund is refused once the session is no longer live', () => {
  const session = createComputerAssistSession({ sessionId, targetWindowId, maxSteps: 3,
    maxDurationSeconds: 60, observationToken: token });
  session.consumeAction(token); session.cancel();
  assert.equal(session.refundAction().ok, false);
});
test('a paused run may take a fresh verification frame but never authorize an action from it', () => {
  const session = createComputerAssistSession({ sessionId: 'a'.repeat(48), targetWindowId: 'window:123456:0',
    maxSteps: 3, maxDurationSeconds: 60, observationToken: 'b'.repeat(48) });
  assert.equal(session.pause('workbench_focused').status, 'paused');
  assert.equal(session.issueObservation('c'.repeat(48)), true);
  assert.equal(session.get().observationToken, 'c'.repeat(48));
  assert.deepEqual(session.consumeAction('c'.repeat(48)), { ok: false, status: 'paused' });
  assert.equal(session.beginResume(), true);
  assert.equal(session.issueObservation('d'.repeat(48)), true);
  assert.equal(session.get().observationToken, 'd'.repeat(48));
});
