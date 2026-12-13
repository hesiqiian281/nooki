'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createUiaSnapshotStore } = require('./uia-snapshot-store');

test('UIA snapshot is short-lived, single-use, and wrong tokens do not consume it', () => {
  let now = 10_000;
  const store = createUiaSnapshotStore({ now: () => now, ttlMs: 180_000 });
  const id = store.issue({ sourceId: 'window:12:0' });
  assert.match(id, /^[a-f0-9]{48}$/);
  assert.equal(store.consume('0'.repeat(48)), null);
  assert.equal(store.peek(id).sourceId, 'window:12:0');
  assert.equal(store.peek(id).sourceId, 'window:12:0');
  assert.equal(store.consume(id).sourceId, 'window:12:0');
  assert.equal(store.consume(id), null);

  const expired = store.issue({ sourceId: 'window:13:0' });
  now += 180_000;
  assert.equal(store.consume(expired), null);
});

test('UIA snapshot store can discard pending permission after a selection or lock change', () => {
  const store = createUiaSnapshotStore();
  const id = store.issue({ sourceId: 'window:12:0' });
  store.clear();
  assert.equal(store.consume(id), null);
});

test('snapshot lifetime is clamped to a short maximum', () => {
  let now = 0;
  const store = createUiaSnapshotStore({ now: () => now, ttlMs: 99_999_999 });
  const id = store.issue({});
  now = 300_000;
  assert.equal(store.consume(id), null);
});

test('peek rejects an expired token without keeping it alive', () => {
  let now = 0;
  const store = createUiaSnapshotStore({ now: () => now, ttlMs: 20 });
  const id = store.issue({ sourceId: 'window:13:0' });
  now = 20;
  assert.equal(store.peek(id), null);
  assert.equal(store.consume(id), null);
});
