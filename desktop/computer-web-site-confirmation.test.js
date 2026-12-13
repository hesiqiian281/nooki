'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createSiteTransactionConfirmer } = require('./computer-web-site-confirmation');
function preview() { return { operation: 'web-exact-site-transaction', method: 'POST', singleUse: true,
  bootstrapRemainsFrozen: true, cookies: false, redirects: false, retries: false, modelUpload: false,
  effect: 'create-record', task: 'Owned record', binding: { url: 'https://example.com/', generation: 1 },
  url: 'https://example.com/order', formVersion: 2, expiresAtMs: 5000,
  bodyDigest: 'a'.repeat(64), revision: 'b'.repeat(64), fields: [{ name: 'item', label: '<tag> Item', text: 'Full own text\nSecond line' }] }; }
function fixture(show = async () => ({ response: 0 })) {
  let clock = 1000, current = true, depth = 0; const calls = [], controller = new AbortController();
  const window = { isDestroyed: () => false, isMinimized: () => true,
    restore: () => calls.push('restore'), show: () => calls.push('show'), focus: () => calls.push('focus') };
  const confirm = createSiteTransactionConfirmer({ show: async (parent, options) => { calls.push(options); assert.equal(parent, window); return show(options); },
    parent: () => window, current: () => current, now: () => clock, activity: delta => { depth += delta; } });
  return { confirm, controller, calls, window, depth: () => depth, clock: value => { clock = value; }, current: value => { current = value; } };
}
test('H3 native review contains actual full content/destination/version, defaults cancel and raises only once', async () => {
  const h = fixture(); assert(await h.confirm(preview(), { signal: h.controller.signal }));
  assert.deepEqual(h.calls.slice(0, 3), ['restore', 'show', 'focus']); assert.equal(h.calls.length, 4);
  const options = h.calls[3]; assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1); assert(options.noLink);
  assert.equal(options.signal, h.controller.signal);
  for (const text of ['https://example.com/order', 'Full own text\nSecond line', 'POST', '表单编辑版本：2', '不延长原任务', '不等于业务成功']) assert(options.detail.includes(text));
  assert.equal(h.depth(), 0);
});
for (const response of [1, undefined, -1]) test('H3 native close/cancel/invalid answer does not approve: ' + response, async () => {
  const h = fixture(async () => ({ response })); assert.equal(await h.confirm(preview(), { signal: h.controller.signal }), false); assert.equal(h.depth(), 0);
});
for (const reason of ['cancelled', 'expired', 'lock', 'cookies', 'redirects', 'not-single', 'no-signal']) test('H3 invalid native review never raises the workbench: ' + reason, async () => {
  const h = fixture(), value = preview(); let signal = h.controller.signal;
  if (reason === 'cancelled') h.controller.abort(); if (reason === 'expired') h.clock(5000);
  if (reason === 'lock') h.current(false); if (reason === 'cookies') value.cookies = true;
  if (reason === 'redirects') value.redirects = true; if (reason === 'not-single') value.singleUse = false;
  if (reason === 'no-signal') signal = undefined;
  assert.equal(await h.confirm(value, { signal }), false); assert.equal(h.calls.length, 0); assert.equal(h.depth(), 0);
});
test('H3 late native yes after expiry or lock does not approve and balances original activity', async () => {
  for (const reason of ['expired', 'lock', 'cancelled']) {
    let h; h = fixture(async () => { if (reason === 'expired') h.clock(5000); if (reason === 'lock') h.current(false);
      if (reason === 'cancelled') h.controller.abort(); return { response: 0 }; });
    assert.equal(await h.confirm(preview(), { signal: h.controller.signal }), false); assert.equal(h.depth(), 0);
  }
});
test('H3 original native dialog remains active until its own promise settles after cancellation', async () => {
  let resolve; const hold = new Promise(done => { resolve = done; }); const h = fixture(() => hold);
  const pending = h.confirm(preview(), { signal: h.controller.signal });
  assert.equal(h.depth(), 1); h.controller.abort(); assert.equal(h.depth(), 1);
  resolve({ response: 0 }); assert.equal(await pending, false); assert.equal(h.depth(), 0);
});
test('H3 native errors deny without leaking raw content or leaving dialog occupancy', async () => {
  const h = fixture(async () => { throw Error('RAW_PRIVATE_NATIVE_ERROR'); });
  assert.equal(await h.confirm(preview(), { signal: h.controller.signal }), false); assert.equal(h.depth(), 0);
});

test('only an actual live native cancel reports a user decision, never an error or stale answer', async () => {
  for (const mode of ['cancel', 'approve', 'invalid', 'expired', 'aborted', 'changed', 'error']) {
    const reasons = []; let h;
    h = fixture(async () => {
      if (mode === 'expired') h.clock(5000);
      if (mode === 'aborted') h.controller.abort();
      if (mode === 'changed') h.current(false);
      if (mode === 'error') throw Error('PRIVATE');
      return { response: mode === 'approve' ? 0 : mode === 'invalid' ? -1 : 1 };
    });
    assert.equal(await h.confirm(preview(), { signal: h.controller.signal, onDeclined: reason => reasons.push(reason) }), mode === 'approve');
    assert.deepEqual(reasons, mode === 'cancel' ? ['user_cancelled'] : [], mode);
    assert.equal(h.depth(), 0);
  }
});
