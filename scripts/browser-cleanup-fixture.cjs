'use strict';
const assert = require('node:assert/strict');
// Test-only verified wait for the SAME browser.close already owned by the
// manager. No launch, navigation, retry, authorization or input is performed.
async function waitForOwnedBrowserExit(manager, { now = () => performance.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), maxWaitMs = 15000 } = {}) {
  assert(Number.isFinite(maxWaitMs) && maxWaitMs > 0 && maxWaitMs <= 15000);
  const started = now(); let state = manager.diagnostics();
  assert.equal(state.cleanupPending, true, 'only known pending cleanup may be awaited');
  while (state.cleanupPending && now() - started < maxWaitMs) {
    assert.equal(state.cleanupStage, 'browser'); assert.equal(state.activeSlots, 1); assert.equal(state.nativePending, 1);
    await sleep(50); state = manager.diagnostics();
  }
  assert.equal(state.reason, 'ready', JSON.stringify(state)); assert.equal(state.activeSlots, 0); assert.equal(state.nativePending, 0);
  return Object.freeze({ cleanupSettled: true, verifiedWaitMs: Math.round(now() - started) });
}
module.exports = { waitForOwnedBrowserExit };
