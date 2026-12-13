'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createPumpRecovery } = require('./pump-recovery');

function fakeTimers() {
  const items = [];
  return {
    items,
    setTimer(fn, delay) {
      const timer = { fn, delay, unrefCalled: false, unref() { this.unrefCalled = true; } };
      items.push(timer);
      return timer;
    },
    clearTimer(timer) {
      timer.cancelled = true;
    },
  };
}

test('polling pump recovery backs off, caps its delay, and resets after a healthy poll', async () => {
  const timers = fakeTimers();
  const retries = [];
  const recovery = createPumpRecovery({
    retryDelaysMs: [100, 300, 800],
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onRetry: (retry) => retries.push(retry),
  });
  const run = () => {};

  assert.equal(recovery.schedule(run, new Error('first')), true);
  assert.equal(timers.items[0].delay, 100);
  assert.equal(timers.items[0].unrefCalled, true);
  assert.equal(recovery.schedule(run, new Error('duplicate')), false);
  timers.items[0].fn();
  await Promise.resolve();
  assert.equal(recovery.scheduled, false);

  recovery.schedule(run, new Error('again'));
  assert.equal(timers.items[1].delay, 300);
  recovery.reset();
  timers.items[1].fn();
  await Promise.resolve();
  recovery.schedule(run, new Error('after healthy'));
  assert.equal(timers.items[2].delay, 100);
  assert.equal(retries.length, 3);
});

test('polling pump recovery cancels on shutdown and checks shutdown before restart', async () => {
  const timers = fakeTimers();
  let stopping = false;
  let ran = false;
  const recovery = createPumpRecovery({
    shouldStop: () => stopping,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  recovery.schedule(() => { ran = true; });
  recovery.cancel();
  assert.equal(timers.items[0].cancelled, true);
  assert.equal(recovery.scheduled, false);

  recovery.schedule(() => { ran = true; });
  stopping = true;
  timers.items[1].fn();
  await Promise.resolve();
  assert.equal(ran, false);
});
