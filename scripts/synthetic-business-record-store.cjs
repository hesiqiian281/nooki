'use strict';
// Owned offline fixture ONLY. Volatile records, not production persistence.
const { receiptEcho } = require('../desktop/computer-web-site-contract');
function createRecordStore({ now = Date.now } = {}) {
  const records = new Map();
  return Object.freeze({
    create(body) {
      if (typeof body !== 'string' || Buffer.byteLength(body, 'utf8') > 16384 || records.size >= 128) throw Error('fixture_body_invalid');
      const fields = Object.create(null);
      for (const pair of body.split('&')) {
        const index = pair.indexOf('=');
        if (index < 1) throw Error('fixture_body_invalid');
        const decode = value => decodeURIComponent(value.replace(/\+/g, ' '));
        const name = decode(pair.slice(0, index)), value = decode(pair.slice(index + 1));
        if (!['item', 'quantity', 'note'].includes(name) || Object.hasOwn(fields, name) || value.length > 280
            || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
            || name === 'quantity' && !/^[1-9][0-9]{0,2}$/.test(value)) throw Error('fixture_body_invalid');
        fields[name] = value;
      }
      if (!fields.item) throw Error('fixture_body_invalid');
      const record = Object.freeze({ recordId: 'record-' + (records.size + 1), serverRevision: 'v1',
        acceptedAt: now(), fields: Object.freeze({ ...fields }), bodyDigest: receiptEcho(body) });
      records.set(record.recordId, record);
      return record;
    },
    get: recordId => records.get(recordId) || null,
    count: () => records.size,
  });
}
function receiptForRecord(record) {
  return Object.freeze({ version: 2, status: 'created', recordId: record.recordId, acceptedAt: record.acceptedAt,
    echoDigest: record.bodyDigest, serverRevision: record.serverRevision });
}
module.exports = { createRecordStore, receiptForRecord };
