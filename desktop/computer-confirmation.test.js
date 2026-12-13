'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { confirmComputerScope } = require('./computer-confirmation');
function clock() {
  let time = 1000; const timers = new Set();
  return { now: () => time, setTimer(fn, ms) { const timer = { fn, ms }; timers.add(timer); return timer; },
    clearTimer: timer => timers.delete(timer), size: () => timers.size,
    expire() { time = 2000; for (const timer of [...timers]) timer.fn(); }, tick: value => { time = value; } };
}
const turn = () => new Promise(resolve => setImmediate(resolve));
test('confirmation accepts strict true once, releases child signal/timer without aborting parent', async () => {
  const parent = new AbortController(), timer = clock(); let child;
  assert.equal(await confirmComputerScope(signal => { child = signal; return true; },
    { ...timer, signal: parent.signal, expiresAtMs: 2000 }), true);
  assert.equal(child.aborted, true); assert.equal(parent.signal.aborted, false); assert.equal(timer.size(), 0);
});
test('preview deadline aborts native child immediately and late approval cannot grant', async () => {
  const parent = new AbortController(), timer = clock(); let resolve, child;
  const run = confirmComputerScope(signal => { child = signal; return new Promise(done => { resolve = done; }); },
    { ...timer, signal: parent.signal, expiresAtMs: 2000 });
  const rejected = assert.rejects(run, /confirmation_expired/);
  await turn(); timer.expire(); await rejected;
  assert.equal(child.aborted, true); assert.equal(timer.size(), 0); assert.equal(parent.signal.aborted, false);
  resolve(true); await turn();
});
test('task cancellation closes child before deadline and a nonresponsive dialog cannot retain wait', async () => {
  const parent = new AbortController(), timer = clock(); let child;
  const run = confirmComputerScope(signal => { child = signal; return new Promise(() => {}); },
    { ...timer, signal: parent.signal, expiresAtMs: 2000 });
  const rejected = assert.rejects(run, /cancelled/);
  await turn(); parent.abort(); await rejected;
  assert.equal(child.aborted, true); assert.equal(timer.size(), 0);
});
test('already cancelled/expired or invalid confirmations never invoke native callback', async () => {
  let calls = 0; const callback = () => { calls++; return true; }, timer = clock(), parent = new AbortController();
  await assert.rejects(confirmComputerScope(callback, { ...timer, signal: parent.signal, expiresAtMs: 1000 }), /expired/);
  parent.abort(); await assert.rejects(confirmComputerScope(callback, { ...timer, signal: parent.signal, expiresAtMs: 2000 }), /cancelled/);
  await assert.rejects(confirmComputerScope(callback, { expiresAtMs: NaN }), /invalid_scope/);
  assert.equal(calls, 0); assert.equal(timer.size(), 0);
});
test('truthy/failed response is not native consent and cleanup always runs', async () => {
  for (const response of [1, 'true', { response: 1 }, false]) {
    const timer = clock(), parent = new AbortController(); let child;
    assert.equal(await confirmComputerScope(signal => { child = signal; return response; },
      { ...timer, signal: parent.signal, expiresAtMs: 2000 }), false);
    assert.equal(child.aborted, true); assert.equal(timer.size(), 0);
  }
  const timer = clock(); let child;
  await assert.rejects(confirmComputerScope(signal => { child = signal; throw Error('native_failure'); },
    { ...timer, signal: new AbortController().signal, expiresAtMs: 2000 }), /native_failure/);
  assert.equal(child.aborted, true); assert.equal(timer.size(), 0);
});
test('callback resolving on expired wall clock is rejected even before timer dispatch', async () => {
  const timer = clock();
  await assert.rejects(confirmComputerScope(() => { timer.tick(2000); return true; },
    { ...timer, signal: new AbortController().signal, expiresAtMs: 2000 }), /confirmation_expired/);
  assert.equal(timer.size(), 0);
});
