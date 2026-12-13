'use strict';
// Synthetic offline test data only. Not shipped in desktop/** and not a
// resolver or parser. Invalid answers deliberately remain invalid on the wire.
const { bingDnsQuery } = require('../desktop/computer-web-bing-doh-wire');
function encodedName(name) {
  return Buffer.concat([...name.replace(/\.$/, '').split('.').map(label =>
    Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])), Buffer.from([0])]);
}
function testBingDnsWire(data) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0x8000 | (data.RD ? 0x100 : 0) | (data.RA ? 0x80 : 0)
    | (data.TC ? 0x200 : 0) | (data.CD ? 0x10 : 0) | (data.AD ? 0x20 : 0) | data.Status, 2);
  header.writeUInt16BE(data.Question.length, 4); header.writeUInt16BE(data.Answer.length, 6); header.writeUInt16BE(1, 10);
  const questions = data.Question.map(row => {
    const fields = Buffer.alloc(4); fields.writeUInt16BE(row.type); fields.writeUInt16BE(1, 2);
    return Buffer.concat([encodedName(row.name), fields]);
  });
  const rows = data.Answer.map(row => {
    const payload = row.type === 5 ? encodedName(row.data) : Buffer.from(row.data.split('.').map(Number));
    const fields = Buffer.alloc(10); fields.writeUInt16BE(row.type); fields.writeUInt16BE(1, 2);
    fields.writeUInt32BE(row.TTL, 4); fields.writeUInt16BE(payload.length, 8);
    return Buffer.concat([encodedName(row.name), fields, payload]);
  });
  return Buffer.concat([header, ...questions, ...rows, bingDnsQuery().subarray(30)]);
}
module.exports = { testBingDnsWire };
