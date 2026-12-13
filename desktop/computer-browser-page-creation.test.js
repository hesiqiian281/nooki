'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createPageCreationLease } = require('./computer-browser-page-creation');
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  let resolve, reject, notifications = 0;
  const actual = new Promise((yes, no) => { resolve = yes; reject = no; });
  const context = new EventEmitter(); context.newPage = () => actual;
  const lease = createPageCreationLease({ context, onUnexpectedClose: () => { notifications++; } });
  return { context, lease, resolve, reject, notifications: () => notifications };
}
test('normal owned page creation returns the one page and removes listener only at verified exit', async () => {
  const f = fixture(), page = {};
  const result = f.lease.create(); f.resolve(page); assert.equal(await result, page);
  assert.equal(f.lease.diagnostics().pending, 0); assert.equal(f.lease.diagnostics().sdkOutstanding, 0);
  f.lease.beginCleanup(); f.context.emit('close'); assert.equal(f.notifications(), 0);
  f.lease.browserExitConfirmed(); assert.equal(f.context.listenerCount('close'), 0);
  await assert.rejects(f.lease.create());
});
test('context close interrupts task but cannot retire unresolved SDK work before browser exit proof', async () => {
  const f = fixture(); let settled = false;
  const result = f.lease.create().finally(() => { settled = true; });
  const failure = assert.rejects(result, /browser_context_closed/);
  await tick(); f.context.emit('close'); await tick();
  assert.equal(f.notifications(), 1); assert.equal(settled, false);
  assert.deepEqual(f.lease.diagnostics(), { pending: 1, sdkOutstanding: 1, retiredAfterExit: 0, exitConfirmed: false });
  f.lease.beginCleanup(); await tick(); assert.equal(settled, false);
  f.lease.browserExitConfirmed(); await failure;
  assert.deepEqual(f.lease.diagnostics(), { pending: 0, sdkOutstanding: 1, retiredAfterExit: 1, exitConfirmed: true });
  f.resolve({}); await tick(); assert.equal(f.lease.diagnostics().sdkOutstanding, 0);
});
test('SDK exceptions are finite errors, not raw native or profile details', async () => {
  const f = fixture(), result = f.lease.create(); f.reject(Error('PRIVATE PATH OR PAGE'));
  await assert.rejects(result, error => error.code === 'browser_page_creation_failed' && !error.message.includes('PRIVATE'));
  assert.equal(f.lease.diagnostics().sdkOutstanding, 0); f.lease.browserExitConfirmed();
});
test('one context cannot create a second page or revive after cleanup', async () => {
  const f = fixture(), result = f.lease.create();
  await assert.rejects(f.lease.create()); f.lease.beginCleanup();
  const failure = assert.rejects(result); f.lease.browserExitConfirmed(); await failure;
  f.resolve({}); await tick(); await assert.rejects(f.lease.create());
  assert.equal(f.notifications(), 0);
});
test('normal cancellation is not reported as unexpected context closure', async () => {
  const f = fixture(), result = f.lease.create(); const failure = assert.rejects(result);
  await tick(); f.lease.beginCleanup(); f.context.emit('close');
  assert.equal(f.notifications(), 0); assert.equal(f.lease.failureCode(), null);
  assert.equal(f.lease.diagnostics().pending, 1); f.lease.browserExitConfirmed(); await failure;
  f.reject(Error('late')); await tick(); assert.equal(f.lease.diagnostics().pending, 0);
});
