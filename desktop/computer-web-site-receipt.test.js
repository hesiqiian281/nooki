'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStrictReceiptJson, findDuplicateKey, issueSiteBusinessEvidence,
  takeSiteBusinessEvidence, hasSiteBusinessEvidence, receiptEcho } = require('./computer-web-site-receipt');

const body = 'item=Whale&note=Hello', echo = receiptEcho(body);
const receipt = () => ({ version: 2, status: 'created', recordId: 'rec_1', acceptedAt: 2000, echoDigest: echo });
const opts = { bodyDigest: echo, issuedAtMs: 1000, deadlineMs: 5000, now: 2000 };
const text = patch => JSON.stringify({ ...receipt(), ...patch });

test('G2-H4-B strict parsing rejects duplicate keys without misreading strings', () => {
  assert.equal(parseStrictReceiptJson('{"a":1}').ok, true);
  assert.equal(parseStrictReceiptJson('{"a":1,"a":2}').code, 'receipt_duplicate_key', '顶层重复键');
  assert.equal(parseStrictReceiptJson('{"a":{"b":1,"b":2}}').code, 'receipt_duplicate_key', '嵌套重复键');
  assert.equal(parseStrictReceiptJson('{"a":[{"b":1},{"b":1}]}').ok, true, '不同对象内的同名键不算重复');
  assert.equal(parseStrictReceiptJson('{"x":"x"}').ok, true, '键名与字符串值相同不算重复');
  assert.equal(parseStrictReceiptJson('[1,2]').code, 'receipt_json_invalid', '顶层必须是对象');
  assert.equal(parseStrictReceiptJson('{').code, 'receipt_json_invalid');
  assert.equal(parseStrictReceiptJson('').code, 'receipt_text_invalid');
  assert.equal(parseStrictReceiptJson('null').code, 'receipt_json_invalid');
  assert.equal(findDuplicateKey('{"a":"{,\\"x\\":1}"}'), 'ok', '字符串里的花括号/转义引号不误判');
  assert.equal(findDuplicateKey('{"a":"\\""}'), 'ok');
  assert.equal(parseStrictReceiptJson('x'.repeat(5000)).code, 'receipt_bytes_exceeded', '超过业务回执上限');
});

test('H4 evidence cannot be issued from a receipt DTO without a genuine HTTP request permit', () => {
  const response = { statusCode: 201, complete: () => true };
  assert.equal(issueSiteBusinessEvidence(response, { bodyText: text({}), ...opts }), null);
  assert.equal(issueSiteBusinessEvidence(response, { bodyText: text({}), ...opts, permit: {}, request: {} }), null);
  assert.equal(hasSiteBusinessEvidence(response), false);
  assert.equal(takeSiteBusinessEvidence(response), null, '同一响应只能消费一次');
  assert.equal(takeSiteBusinessEvidence({ statusCode: 201, complete: () => true }), null, '另一个对象拿不到');
  assert.equal(takeSiteBusinessEvidence(JSON.parse(JSON.stringify(response))), null, 'JSON 克隆拿不到');
  assert.equal(takeSiteBusinessEvidence({}), null);
});

test('H4 untrusted receipt DTOs, including valid-looking ones, never replace a branded request context', () => {
  const issue = patch => {
    const response = {};
    const ok = issueSiteBusinessEvidence(response, { bodyText: text(patch), ...opts });
    return { ok, response };
  };
  assert.equal(issue({ echoDigest: 'a'.repeat(64) }).ok, null, '错摘要不生成');
  assert.equal(issue({ businessVerified: true }).ok, null, '自证字段/未知键不生成');
  assert.equal(issue({ status: 'ok' }).ok, null, '非冻结业务状态不生成');
  assert.equal(issue({ recordId: 'x y' }).ok, null, '非法记录号不生成');
  assert.equal(issueFile('{"version":2,"status":"created","recordId":"r","acceptedAt":2000,"echoDigest":"' + echo + '","echoDigest":"' + echo + '"}'), null, '重复键不生成');
  assert.equal(issueFile(''), null, '空正文不生成');
  assert.equal(issueFile('not json'), null, '非 JSON 不生成');
  assert.equal(issueSiteBusinessEvidence({}, { ...opts, bodyText: text({}), bodyDigest: 'short' }), null, '缺少本次正文摘要上下文不生成');
  const shared = {};
  assert.equal(issueSiteBusinessEvidence(shared, { bodyText: text({}), ...opts }), null);
  assert.equal(issueSiteBusinessEvidence(shared, { bodyText: text({}), ...opts }), null, '同一对象不重复发行');
  function issueFile(bodyText) { return issueSiteBusinessEvidence({}, { bodyText, ...opts }); }
});

test('strict JSON compares decoded Unicode keys and bounds nesting', () => {
  for (const value of ['{"recordId":"a","\\u0072ecordId":"b"}',
    '{"x":{"a":1,"\\u0061":2}}', '{"a\\/b":1,"a/b":2}', '{"\\\"":1,"\\u0022":2}']) {
    assert.equal(parseStrictReceiptJson(value).code, 'receipt_duplicate_key');
  }
  assert.equal(parseStrictReceiptJson('{"a":"\\u0072ecordId","recordId":"r"}').ok, true);
  assert.equal(parseStrictReceiptJson('{"a":{"b":1},"b":1}').ok, true);
  assert.equal(parseStrictReceiptJson('{"\\u00GG":1}').code, 'receipt_json_invalid');
  assert.equal(parseStrictReceiptJson('{"a":'.repeat(65) + '0' + '}'.repeat(65)).code, 'receipt_json_invalid');
});
