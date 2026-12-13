'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBackendRecoveryPolicy } = require('./backend-recovery');

test('backend recovery uses bounded increasing delays and stops after the retry budget', () => {
  const policy = createBackendRecoveryPolicy();
  assert.deepEqual(policy.onUnexpectedExit(1000), { attempt: 1, maxAttempts: 3, delayMs: 1000 });
  assert.deepEqual(policy.onUnexpectedExit(5000), { attempt: 2, maxAttempts: 3, delayMs: 3000 });
  assert.deepEqual(policy.onUnexpectedExit(5000), { attempt: 3, maxAttempts: 3, delayMs: 8000 });
  assert.equal(policy.onUnexpectedExit(5000), null);
  assert.equal(policy.attempts, 3);
});

test('a stable run resets the retry budget, and manual reset clears it immediately', () => {
  const policy = createBackendRecoveryPolicy({ stableUptimeMs: 10_000 });
  policy.onUnexpectedExit(1000);
  policy.onUnexpectedExit(1000);
  assert.deepEqual(policy.onUnexpectedExit(10_000), { attempt: 1, maxAttempts: 3, delayMs: 1000 });
  policy.reset();
  assert.equal(policy.attempts, 0);
  assert.deepEqual(policy.onUnexpectedExit(0), { attempt: 1, maxAttempts: 3, delayMs: 1000 });
});

test('retry configuration rejects invalid delays and clamps excessive retry counts', () => {
  const policy = createBackendRecoveryPolicy({ retryDelaysMs: [0, -1, 'bad', 250, 500, 1000, 2000, 3000] });
  assert.equal(policy.maxAttempts, 5);
  assert.deepEqual(policy.onUnexpectedExit(0), { attempt: 1, maxAttempts: 5, delayMs: 250 });
  assert.equal(policy.onUnexpectedExit(Number.NaN).delayMs, 500);
});
