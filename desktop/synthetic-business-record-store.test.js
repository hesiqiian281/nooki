'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createRecordStore, receiptForRecord } = require('../scripts/synthetic-business-record-store.cjs');
test('owned service stores immutable actual fields/revision before deriving a receipt', () => {
  const store = createRecordStore({ now: () => 1234 });
  const record = store.create('item=Whale&note=Hello&quantity=2'), reply = receiptForRecord(record);
  assert.deepEqual(store.get(reply.recordId).fields, { item: 'Whale', note: 'Hello', quantity: '2' });
  assert.equal(reply.serverRevision, store.get(reply.recordId).serverRevision);
  assert.equal(reply.acceptedAt, 1234); assert.equal(store.count(), 1);
  assert.throws(() => { record.fields.item = 'Changed'; }, TypeError);
  assert.equal(store.get('other'), null);
});
test('owned service rejects unknown/duplicate/invalid fields atomically without creating records', () => {
  const store = createRecordStore();
  for (const body of ['item=A&item=B', 'item=A&%69tem=B', 'item=A&token=x', 'note=Hello', 'item=',
    'item=%FF', 'item=%xy', 'item=A&quantity=0', 'item=A&note=%00', 'item=A&note=' + 'x'.repeat(281)]) {
    assert.throws(() => store.create(body)); assert.equal(store.count(), 0);
  }
  assert.equal(store.create('item=A&note=').fields.note, '');
});
