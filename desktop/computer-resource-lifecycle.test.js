'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const turn = () => new Promise(resolve => setImmediate(resolve));
function harness() {
  let time = 1000, active = true; const timers = new Set(), parent = new AbortController();
  const options = { signal: parent.signal, expiresAtMs: 4000, current: () => active, now: () => time,
    setTimer(fn, ms) { const row = { fn, ms }; timers.add(row); return row; }, clearTimer: row => timers.delete(row) };
  const fence = createComputerResourceLifecycle(options);
  return { fence, options, parent, timers, tick: value => { time = value; }, invalidate: () => { active = false; },
    expire: () => { time = 4000; for (const row of timers) row.fn(); } };
}
test('resource fence preserves original deadline, child signal and non-boolean results without granting permission', async () => {
  const h = harness(); assert.equal([...h.timers][0].ms, 3000);
  const value = { opaque: true };
  assert.equal(await h.fence.wait(signal => { assert.equal(signal, h.fence.signal); return value; }), value);
  assert.equal(h.fence.signal.aborted, false); assert.equal(h.parent.signal.aborted, false);
  assert.equal(getEventListeners(h.fence.signal, 'abort').length, 0);
  h.fence.dispose(); h.fence.dispose();
  assert.equal(h.fence.signal.aborted, true); assert.equal(h.parent.signal.aborted, false); assert.equal(h.timers.size, 0);
  assert.equal(getEventListeners(h.parent.signal, 'abort').length, 0);
});
test('cancel releases hung wait, rejects late owned result once and never reruns operation', async () => {
  const h = harness(); let finish, calls = 0, releases = 0;
  const pending = h.fence.wait(() => { calls++; return new Promise(resolve => { finish = resolve; }); },
    value => { assert.equal(value.fixture, true); releases++; });
  const rejected = assert.rejects(pending, /cancelled/); await turn(); h.parent.abort(); await rejected;
  finish({ fixture: true }); await turn();
  assert.equal(calls, 1); assert.equal(releases, 1); assert.equal(h.fence.signal.aborted, true);
  assert.equal(getEventListeners(h.fence.signal, 'abort').length, 0); h.fence.dispose();
});
test('original deadline expires even when dependency never returns; callbacks do not reset it', async () => {
  const h = harness(); let calls = 0;
  await h.fence.wait(() => ++calls); assert.equal(h.timers.size, 1); assert.equal([...h.timers][0].ms, 3000);
  const pending = h.fence.wait(() => new Promise(() => {})); const rejected = assert.rejects(pending, /resource_expired/);
  await turn(); h.expire(); await rejected;
  await assert.rejects(h.fence.wait(() => ++calls), /resource_expired/); assert.equal(calls, 1); h.fence.dispose();
});
test('changed scope/expired wall clock rejects resolved value and releases only failed handoff', async () => {
  for (const reason of ['scope', 'clock']) {
    const h = harness(); let releases = 0;
    const result = h.fence.wait(() => { reason === 'scope' ? h.invalidate() : h.tick(4000); return { owned: true }; },
      value => { assert.equal(value.owned, true); releases++; });
    await assert.rejects(result, reason === 'scope' ? /cancelled/ : /resource_expired/); await turn();
    assert.equal(releases, 1); h.fence.dispose();
  }
  const h = harness(); let releases = 0;
  await h.fence.wait(() => ({ owned: true }), () => releases++); h.fence.dispose(); await turn(); assert.equal(releases, 0);
});
test('invalid/already canceled/expired scope cannot call a resource dependency', async () => {
  assert.throws(() => createComputerResourceLifecycle(), /invalid_scope/);
  const h = harness(); h.fence.dispose(); h.parent.abort(); let calls = 0;
  const cancelled = createComputerResourceLifecycle(h.options);
  await assert.rejects(cancelled.wait(() => calls++), /cancelled/); cancelled.dispose();
  h.tick(4000); const expired = createComputerResourceLifecycle({ ...h.options, signal: new AbortController().signal });
  await assert.rejects(expired.wait(() => calls++), /resource_expired/); expired.dispose(); assert.equal(calls, 0);
});
test('late dependency rejection or failed cleanup never becomes unhandled rejection or a new task', async () => {
  for (const mode of ['reject', 'cleanup']) {
    const h = harness(); let finish;
    const pending = h.fence.wait(() => new Promise((resolve, reject) => { finish = mode === 'reject' ? reject : resolve; }),
      async () => { throw Error('owned_cleanup_failed'); });
    const rejected = assert.rejects(pending, /cancelled/); await turn(); h.parent.abort(); await rejected;
    finish(mode === 'reject' ? Error('late_failure') : { owned: true }); await turn(); h.fence.dispose();
  }
});
