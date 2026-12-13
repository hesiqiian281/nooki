'use strict';

// C1: a refusal before any input hands the step and the one-use screenshot token back.
// These tests pin the *precision* of that refund: it may only ever undo the single
// consumption the caller names, never a step that already ran and never an older
// pending one, so a handed-back step can never be replayed on stale evidence.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createComputerAssistSession } = require('./computer-assist-session');

const sessionId = 'a'.repeat(48);
const targetWindowId = 'window:1:0';
const tokenA = 'b'.repeat(48);
const tokenB = 'c'.repeat(48);

function liveSession(maxSteps = 8) {
  return createComputerAssistSession({ sessionId, targetWindowId, maxSteps, maxDurationSeconds: 60,
    observationToken: tokenA });
}

test('C1 a refund restores the step, the tool-call slot and the screenshot token', () => {
  const session = liveSession();
  assert.equal(session.consumeAction(tokenA).ok, true);
  assert.equal(session.get().steps, 1);
  assert.equal(session.get().toolCalls, 1);
  assert.equal(session.get().observationToken, '');
  const refund = session.refundAction(tokenA);
  assert.deepEqual(refund, { ok: true, steps: 0 });
  assert.equal(session.get().steps, 0);
  assert.equal(session.get().toolCalls, 0);
  assert.equal(session.get().observationToken, tokenA);
  // The handed-back token is really usable: the same picture authorizes the retry.
  assert.equal(session.consumeAction(tokenA).ok, true);
});

test('C1 nothing pending means nothing to refund', () => {
  const session = liveSession();
  assert.equal(session.refundAction(tokenA).ok, false);
  assert.equal(session.get().steps, 0);
});

test('C1 a committed action can never be refunded, not even by name', () => {
  const session = liveSession();
  assert.equal(session.consumeAction(tokenA).ok, true);
  session.commitAction();
  assert.equal(session.refundAction(tokenA).ok, false);
  assert.equal(session.get().steps, 1);
  assert.equal(session.get().observationToken, '');
});

test('C1 two consecutive consumptions never refund each other', () => {
  const session = liveSession();
  assert.equal(session.consumeAction(tokenA).ok, true);
  assert.equal(session.refundAction(tokenA).ok, true);
  assert.equal(session.get().steps, 0);
  assert.equal(session.consumeAction(tokenA).ok, true);
  assert.equal(session.get().steps, 1);
  // A refusal that names the *previous* consumption must not undo this one.
  assert.deepEqual(session.refundAction(tokenB), { ok: false, status: 'not_the_pending_action' });
  assert.equal(session.get().steps, 1);
  assert.equal(session.get().observationToken, '');
  assert.deepEqual(session.refundAction(tokenA), { ok: true, steps: 0 });
  assert.equal(session.get().observationToken, tokenA);
});

test('C1 a refund of the last authorized step un-limits the session again', () => {
  const session = liveSession(1);
  assert.equal(session.consumeAction(tokenA).ok, true);
  assert.equal(session.get().status, 'limit_reached');
  assert.equal(session.refundAction(tokenA).ok, true);
  assert.equal(session.get().status, 'active');
  assert.equal(session.get().steps, 0);
});

test('C1 a stopped session refuses every refund, so an issued input is never replayed', () => {
  const session = liveSession();
  assert.equal(session.consumeAction(tokenA).ok, true);
  session.cancel('input_uncertain');
  assert.deepEqual(session.refundAction(tokenA), { ok: false, status: 'no_pending_action' });
  assert.equal(session.get().status, 'cancelled');
  assert.equal(session.get().steps, 1);
  assert.equal(session.get().observationToken, '');
});
