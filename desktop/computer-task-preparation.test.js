'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { waitForComputerPreparation: wait, isComputerPreparationStop: branded } = require('./computer-task-preparation');
const turn = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  let time = 1000, current = true;
  const timers = [], cleared = [], controller = new AbortController();
  const options = { controller, expiresAtMs: 5000, current: () => current, now: () => time,
    setTimer: (callback, ms) => { const timer = { callback, ms, unref() {} }; timers.push(timer); return timer; },
    clearTimer: timer => cleared.push(timer) };
  return { options, timers, cleared, controller, tick: value => { time = value; }, stale: () => { current = false; } };
}
test('preparation successful waits preserve parent and original budget, remove timers/listeners', async () => {
  const h = fixture();
  assert.equal(await wait(signal => { assert.equal(signal, h.controller.signal); return 'metadata'; }, h.options), 'metadata');
  h.tick(3000); assert.equal(await wait(() => true, h.options), true);
  assert.deepEqual(h.timers.map(timer => timer.ms), [4000, 2000]);
  assert.equal(h.controller.signal.aborted, false); assert.deepEqual(h.cleared, h.timers);
  assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
});
test('hung preparation returns on cancel without dependency settlement; late rejection is observed', async () => {
  const h = fixture(); let reject, calls = 0;
  const dependency = new Promise((_, fail) => { reject = fail; });
  const result = wait(() => { calls++; return dependency; }, h.options);
  await turn(); h.controller.abort();
  await assert.rejects(result, error => branded(error) && error.message === 'preparation_cancelled');
  reject(Error('late failure')); await turn();
  assert.equal(calls, 1); assert.deepEqual(h.cleared, h.timers);
  assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
});
test('original deadline aborts dependency even when it never settles', async () => {
  const h = fixture(); const result = wait(() => new Promise(() => {}), h.options);
  await turn(); h.tick(5000); h.timers[0].callback();
  await assert.rejects(result, error => branded(error) && error.message === 'preparation_expired');
  assert.equal(h.controller.signal.aborted, true); assert.deepEqual(h.cleared, h.timers);
});
test('expired, cancelled and stale preparations never invoke the dependency', async () => {
  for (const mode of ['expired', 'cancelled', 'stale']) {
    const h = fixture(); let calls = 0;
    if (mode === 'expired') h.tick(5000);
    if (mode === 'cancelled') h.controller.abort();
    if (mode === 'stale') h.stale();
    await assert.rejects(wait(() => { calls++; }, h.options), branded);
    assert.equal(calls, 0); assert.equal(h.timers.length, 0);
  }
  await assert.rejects(wait(() => true, {}), /invalid_preparation_scope/);
});
test('late metadata is discarded by wall-clock and current checks even before timer dispatch', async () => {
  for (const mode of ['expired', 'stale']) {
    const h = fixture(); let resolve;
    const result = wait(() => new Promise(done => { resolve = done; }), h.options);
    await turn(); if (mode === 'expired') h.tick(5000); else h.stale();
    resolve({ ok: true }); await assert.rejects(result, branded);
    assert.deepEqual(h.cleared, h.timers);
  }
});
test('dependency errors cannot impersonate private stop errors and still clean up waits', async () => {
  const h = fixture(), spoofed = Error('preparation_cancelled');
  assert.equal(branded(spoofed), false);
  await assert.rejects(wait(() => { throw spoofed; }, h.options), error => error === spoofed && !branded(error));
  assert.deepEqual(h.cleared, h.timers); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
});
test('three preparation causes name themselves without changing the two public messages', async () => {
  // 成因和 message 是两个层面：message 仍是既有的两种（渲染进程看到的文案，不许改），
  // 真实成因挂在只读的 preparationReason 上，复跑台才读得出是谁停的准备。
  const table = [
    { mode: 'expired', reason: 'expired', message: 'preparation_expired' },
    { mode: 'cancelled', reason: 'aborted', message: 'preparation_cancelled' },
    { mode: 'stale', reason: 'scope_changed', message: 'preparation_cancelled' },
  ];
  for (const row of table) {
    const h = fixture();
    if (row.mode === 'expired') h.tick(5000);
    if (row.mode === 'cancelled') h.controller.abort();
    if (row.mode === 'stale') h.stale();
    await assert.rejects(wait(() => true, h.options), error => {
      assert.equal(error.preparationReason, row.reason);
      assert.equal(error.message, row.message);
      return branded(error);
    });
  }
});
test('a preparation cause cannot be rewritten after the stop', async () => {
  const h = fixture(); h.tick(5000);
  await assert.rejects(wait(() => true, h.options), error => {
    assert.throws(() => { error.preparationReason = 'aborted'; }, TypeError);
    const descriptor = Object.getOwnPropertyDescriptor(error, 'preparationReason');
    assert.deepEqual({ value: descriptor.value, writable: descriptor.writable, configurable: descriptor.configurable },
      { value: 'expired', writable: false, configurable: false });
    return branded(error);
  });
});
test('a stop that races the deadline says expired exactly when the message already said so', async () => {
  const h = fixture(), result = wait(() => new Promise(() => {}), h.options);
  await turn(); h.tick(5000); h.controller.abort();
  await assert.rejects(result, error => error.preparationReason === 'expired' && error.message === 'preparation_expired');
});
