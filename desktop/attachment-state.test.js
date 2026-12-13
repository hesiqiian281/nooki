'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { removeAttachmentWithRollback } = require('../ui/attachment-state');

test('successful attachment removal leaves the item removed', async () => {
  const first = { attachment_id: 'first' };
  const second = { attachment_id: 'second' };
  const items = [first, second];

  const result = await removeAttachmentWithRollback(items, 0, async (id) => ({ ok: id === 'first' }));

  assert.equal(result.ok, true);
  assert.deepEqual(items, [second]);
});

test('failed attachment removal restores the item at its original position', async () => {
  const first = { attachment_id: 'first' };
  const second = { attachment_id: 'second' };
  const third = { attachment_id: 'third' };
  const items = [first, second, third];

  const result = await removeAttachmentWithRollback(items, 1, async () => ({ ok: false, error: 'disk busy' }));

  assert.equal(result.ok, false);
  assert.deepEqual(items, [first, second, third]);
  assert.equal(result.error, 'disk busy');
});

test('thrown delete errors also restore, and unsaved items need no backend delete', async () => {
  const uploaded = { attachment_id: 'uploaded' };
  const queued = { name: 'queued.txt' };
  const items = [uploaded, queued];

  const failed = await removeAttachmentWithRollback(items, 0, async () => { throw new Error('offline'); });
  assert.equal(failed.ok, false);
  assert.deepEqual(items, [uploaded, queued]);

  let called = false;
  const removed = await removeAttachmentWithRollback(items, 1, async () => { called = true; });
  assert.equal(removed.ok, true);
  assert.equal(called, false);
  assert.deepEqual(items, [uploaded]);
});

test('concurrent failed removals restore original attachment order', async () => {
  const first = { attachment_id: 'first' };
  const second = { attachment_id: 'second' };
  const third = { attachment_id: 'third' };
  const items = [first, second, third];
  let failFirst;
  let failSecond;
  const firstDelete = removeAttachmentWithRollback(items, 0,
    () => new Promise((resolve) => { failFirst = resolve; }));
  const secondDelete = removeAttachmentWithRollback(items, 0,
    () => new Promise((resolve) => { failSecond = resolve; }));
  failSecond({ ok: false });
  await secondDelete;
  failFirst({ ok: false });
  await firstDelete;
  assert.deepEqual(items, [first, second, third]);
});

test('stale removal controls cannot accidentally remove the last attachment', async () => {
  const items = [{ attachment_id: 'keep' }];
  const result = await removeAttachmentWithRollback(items, -1, async () => ({ ok: true }));
  assert.equal(result.ok, false);
  assert.deepEqual(items, [{ attachment_id: 'keep' }]);
});
