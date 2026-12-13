'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { waitForOwnedBrowserExit } = require('../scripts/browser-cleanup-fixture.cjs');
test('fixture wait observes only the existing browser exit; unknown or failed operations are never accepted', async () => {
  const pending = { reason: 'busy', cleanupPending: true, cleanupStage: 'browser', activeSlots: 1, nativePending: 1 };
  let clock = 0, polls = 0;
  const manager = { diagnostics: () => ++polls < 3 ? pending : { reason: 'ready', cleanupPending: false, activeSlots: 0, nativePending: 0 } };
  const result = await waitForOwnedBrowserExit(manager, { now: () => clock, sleep: async ms => { clock += ms; } });
  assert.equal(result.cleanupSettled, true); assert.equal(polls, 3);
  for (const state of [{ ...pending, cleanupStage: 'context' }, { ...pending, nativePending: 2 },
    { reason: 'cleanup_failed', cleanupPending: false }])
    await assert.rejects(waitForOwnedBrowserExit({ diagnostics: () => state }, { now: () => clock, sleep: async ms => { clock += ms; }, maxWaitMs: 50 }));
});
