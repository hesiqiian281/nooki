'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { restorePendingWindows } = require('./screen-window-recovery');

test('deferred windows stay hidden while locked and are restored after unlock', () => {
  const restored = [];
  const window = { isDestroyed: () => false };
  const pending = new Set([window]);
  assert.deepEqual(restorePendingWindows(pending, { isLocked: true, showWindow: (item) => restored.push(item) }), {
    restored: 0, pending: 1,
  });
  assert.deepEqual(restorePendingWindows(pending, { isLocked: false, showWindow: (item) => restored.push(item) }), {
    restored: 1, pending: 0,
  });
  assert.deepEqual(restored, [window]);
});

test('destroyed windows are discarded and failed restores remain available for retry', () => {
  const destroyed = { isDestroyed: () => true };
  const unavailable = { isDestroyed: () => false };
  const pending = new Set([destroyed, unavailable]);
  const errors = [];
  const result = restorePendingWindows(pending, {
    isLocked: false,
    showWindow: () => { throw new Error('window unavailable'); },
    onError: (error, window) => errors.push([error.message, window]),
  });
  assert.deepEqual(result, { restored: 0, pending: 1 });
  assert.deepEqual(errors, [['window unavailable', unavailable]]);
  assert.equal(pending.has(unavailable), true);
  assert.equal(pending.has(destroyed), false);
});
