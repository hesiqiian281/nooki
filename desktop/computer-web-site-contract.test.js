'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CONTRACT_ID, ALLOWED_ACTIONS, ALLOWED_EFFECTS, ALLOWED_FIELDS, RECEIPT_SCHEMA, RECEIPT_V2,
  createSyntheticContract, matchesContract, validateSyntheticReceipt, validateSyntheticReceiptV2, receiptEcho, resolveSyntheticContract } = require('./computer-web-site-contract');

const ORIGIN = 'https://example.com';
const goodFields = () => [{ name: 'item', label: '商品', text: '小说' }, { name: 'quantity', label: '数量', text: '1' }];
const contract = createSyntheticContract({ pageUrl: ORIGIN + '/', actionUrl: ORIGIN + '/synthetic/order' });
const match = raw => matchesContract(raw, { contract });

test('G2-H1-1 the synthetic contract accepts only its own action, effect and field names', () => {
  assert.deepEqual(match({ action: `${ORIGIN}/synthetic/order`, effect: 'create-record', fields: goodFields() }),
    { ok: true, contractId: CONTRACT_ID });
  assert.equal(match({ action: `${ORIGIN}/order`, effect: 'create-record', fields: goodFields() }).ok, false);
  // 未列入的路径一律拒绝（精确集合，不是通配）
  assert.equal(match({ action: `${ORIGIN}/submit`, effect: 'create-record', fields: goodFields() }).code, 'action_not_allowed');
  assert.equal(match({ action: `${ORIGIN}/synthetic/order/extra`, effect: 'create-record', fields: goodFields() }).code, 'action_not_allowed');
  // 本合成业务不更新既有记录
  assert.equal(match({ action: `${ORIGIN}/synthetic/order`, effect: 'update-record', fields: goodFields() }).code, 'effect_not_allowed');
  // 字段白名单之外、重复、缺失
  assert.equal(match({ action: `${ORIGIN}/synthetic/order`, effect: 'create-record',
    fields: [{ name: 'email', label: '邮箱', text: 'a@b.c' }] }).code, 'field_not_allowed');
  assert.equal(match({ action: `${ORIGIN}/synthetic/order`, effect: 'create-record',
    fields: [{ name: 'item', label: 'a', text: 'x' }, { name: 'item', label: 'b', text: 'y' }] }).code, 'field_duplicated');
  assert.equal(match({ action: `${ORIGIN}/synthetic/order`, effect: 'create-record', fields: [] }).code, 'fields_missing');
  assert.equal(match({ action: 'not a url', effect: 'create-record', fields: goodFields() }).code, 'action_not_allowed');
  assert.equal(matchesContract({}).code, 'contract_missing');
});

test('G2-H1 receipt DTO binds this transaction/version and time window, not just a replayable body hash', () => {
  const body = 'item=%E5%B0%8F%E8%AF%B4&quantity=1';
  const echo = receiptEcho(body);
  const context = { bodyDigest: echo, transactionId: 'a'.repeat(48), revision: 'b'.repeat(64), formVersion: 2,
    issuedAtMs: 1000, now: 2000, deadlineMs: 5000 };
  const receipt = { version: 1, transactionId: context.transactionId, revision: context.revision, formVersion: 2,
    orderId: 'ord-1', acceptedAt: 1500, echoDigest: echo };
  assert.deepEqual(validateSyntheticReceipt(receipt, context),
    { ok: true, outcome: 'completed', contractId: CONTRACT_ID, orderId: 'ord-1' });
  // 摘要不符 = 未核验（可能服务收到的是别的东西/旧请求）
  assert.equal(validateSyntheticReceipt({ ...receipt, echoDigest: 'a'.repeat(64) }, context).code, 'receipt_binding_mismatch');
  assert.equal(validateSyntheticReceipt(receipt, { ...context, bodyDigest: '' }).code, 'receipt_context_invalid');
  // 缺字段 / 形状错
  const { orderId, ...noId } = receipt;
  assert.equal(validateSyntheticReceipt(noId, context).code, 'receipt_shape_invalid');
  assert.equal(validateSyntheticReceipt({ ...receipt, echoDigest: 'short' }, context).code, 'receipt_binding_mismatch');
  for (const acceptedAt of ['1500', true, 'NaN', NaN, Infinity, 999, 2001, 6000]) {
    assert.equal(validateSyntheticReceipt({ ...receipt, acceptedAt }, context).ok, false);
  }
  // 时间边界
  assert.equal(validateSyntheticReceipt(receipt, { ...context, now: 6000 }).code, 'receipt_context_invalid');
  assert.equal(validateSyntheticReceipt(receipt, context).acceptedAt, undefined,
    'completed 结果不携带回执原文以外的东西');
  for (const patch of [{ transactionId: 'c'.repeat(48) }, { revision: 'd'.repeat(64) }, { formVersion: 1 }, { version: 2 }, { extra: 'x' }]) {
    assert.equal(validateSyntheticReceipt({ ...receipt, ...patch }, context).ok, false);
  }
  assert.equal(validateSyntheticReceipt(receipt, { bodyDigest: echo }).ok, false);
  // 任何非对象都不得当成完成
  assert.equal(validateSyntheticReceipt(null, context).code, 'receipt_missing');
  assert.equal(validateSyntheticReceipt('ok', context).code, 'receipt_missing');
  assert.equal(validateSyntheticReceipt([], context).code, 'receipt_missing');
});

test('G2-H1-1 contract constants stay frozen and self-consistent', () => {
  assert(Object.isFrozen(ALLOWED_ACTIONS) && Object.isFrozen(ALLOWED_EFFECTS) && Object.isFrozen(ALLOWED_FIELDS));
  assert(Object.isFrozen(RECEIPT_SCHEMA) && Object.isFrozen(RECEIPT_SCHEMA.required));
  assert(ALLOWED_EFFECTS.every(effect => ['create-record', 'update-record'].includes(effect)),
    'effect 必须与 normalizeTransaction 的枚举一致');
  assert(ALLOWED_FIELDS.every(name => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)), '字段名必须满足 normalizeTransaction 的格式');
  assert(ALLOWED_FIELDS.length <= 16, '不得超过 MAX_FIELDS(16)');
  assert(receiptEcho('x') === receiptEcho('x') && receiptEcho('x') !== receiptEcho('y'), 'echo 必须是稳定摘要');
});

test('G2-H1 no public site, cloned JSON or unselected path acquires a synthetic business contract', () => {
  // 接缝：createSiteFormReader 要求 exact(contract, ['action','effect']) 且 action 为精确 URL、
  // origin 与站点绑定一致 —— 因此这里只从任务 URL 取 origin，路径取合同允许集合。
  const derived = resolveSyntheticContract(ORIGIN + '/', { contract });
  assert.deepEqual(derived, { action: 'https://example.com/synthetic/order', effect: 'create-record' });
  assert.equal(Object.isFrozen(derived), true);
  assert.deepEqual(Object.keys(derived).sort(), ['action', 'effect'], '形状必须与 reader 契约一致');
  // 仅 HTTPS、精确 URL；effect 必须在允许集合内
  assert.equal(resolveSyntheticContract('http://example.com/'), null);
  assert.equal(resolveSyntheticContract('not a url'), null);
  assert.equal(resolveSyntheticContract(ORIGIN + '/', { contract, effect: 'update-record' }), null);
  // 派生出的 action 必须能通过 reader 的精确 URL 校验（与 normalizeWebResource 一致）
  for (const url of [ORIGIN + '/', 'https://www.bing.com/', 'https://github.com/']) assert.equal(resolveSyntheticContract(url), null);
  assert.equal(resolveSyntheticContract('https://github.com/', { contract }), null);
  assert.equal(resolveSyntheticContract(ORIGIN + '/other', { contract }), null);
  assert.equal(resolveSyntheticContract(ORIGIN + '/', { contract: structuredClone(contract) }), null);
  for (const actionUrl of [ORIGIN + '/synthetic/order?x=1', ORIGIN + '/order#x', 'http://example.com/order', 'https://github.com/order']) {
    assert.equal(createSyntheticContract({ pageUrl: ORIGIN + '/', actionUrl }), null);
  }
  const different = createSyntheticContract({ pageUrl: ORIGIN + '/', actionUrl: ORIGIN + '/order' });
  assert.equal(matchesContract({ action: contract.action, effect: contract.effect, fields: goodFields() }, { contract: different }).ok, false);
});

test('G2-H1 business field rules are applied to the actual reader payload', () => {
  const raw = { action: contract.action, effect: contract.effect, fields: goodFields() };
  for (const fields of [[{ name: 'note', text: 'x' }], [{ name: 'item', text: 'x'.repeat(281) }],
    [{ name: 'item', text: 'x' }, { name: 'quantity', text: '0' }], [{ name: 'item', text: true }]]) {
    assert.equal(match({ ...raw, fields }).ok, false);
  }
  let reads = 0;
  const receipt = Object.defineProperty({}, 'orderId', { enumerable: true, get() { reads++; return 'secret'; } });
  assert.equal(validateSyntheticReceipt(receipt).ok, false); assert.equal(reads, 0);
});

test('G2-H4-A a v2 receipt is accepted only when it reports this exact body', () => {
  const body = 'item=Whale&note=Hello', echo = receiptEcho(body);
  const opts = { bodyDigest: echo, issuedAtMs: 1000, deadlineMs: 5000, now: 2000 };
  const base = { version: RECEIPT_V2.version, status: 'created', recordId: 'rec_1', acceptedAt: 2000, echoDigest: echo };
  const ok = validateSyntheticReceiptV2(base, opts);
  assert.equal(ok.ok, true); assert.equal(ok.outcome, 'completed');
  assert.equal(ok.receiptVersion, 2); assert.equal(ok.recordId, 'rec_1');
  assert.equal(validateSyntheticReceiptV2({ ...base, serverRevision: 'rev_9' }, opts).ok, true, '服务自己的版本号可选且格式合法时通过');
  assert(Object.isFrozen(RECEIPT_V2) && Object.isFrozen(RECEIPT_V2.statuses) && RECEIPT_V2.version === 2);
});

test('G2-H4-A a v2 receipt never becomes business success without an exact binding', () => {
  const body = 'item=Whale&note=Hello', echo = receiptEcho(body);
  const opts = { bodyDigest: echo, issuedAtMs: 1000, deadlineMs: 5000, now: 2000 };
  const base = { version: 2, status: 'created', recordId: 'rec_1', acceptedAt: 2000, echoDigest: echo };
  const cases = [
    [null, 'receipt_missing'], ['ok', 'receipt_missing'], [[], 'receipt_missing'],
    [{ ...base, echoDigest: 'a'.repeat(64) }, 'receipt_digest_mismatch'],
    [{ ...base, extra: 1 }, 'receipt_shape_invalid'],
    [{ version: 2, status: 'created', recordId: 'r', acceptedAt: 2000 }, 'receipt_shape_invalid'],
    [{ ...base, version: 1 }, 'receipt_version_unsupported'],
    [{ ...base, version: '2' }, 'receipt_version_unsupported'],
    [{ ...base, status: 'ok' }, 'receipt_status_invalid'],
    [{ ...base, status: 'accepted' }, 'receipt_status_invalid'],
    [{ ...base, recordId: 7 }, 'receipt_shape_invalid'],
    [{ ...base, recordId: 'a'.repeat(129) }, 'receipt_shape_invalid'],
    [{ ...base, acceptedAt: '2000' }, 'receipt_acceptedAt_invalid'],
    [{ ...base, acceptedAt: 500 }, 'receipt_acceptedAt_invalid'],
    [{ ...base, acceptedAt: 2001 }, 'receipt_acceptedAt_invalid'],
    [{ ...base, acceptedAt: 5001 }, 'receipt_acceptedAt_invalid'],
    [{ ...base, serverRevision: 5 }, 'receipt_revision_invalid'],
  ];
  for (const [raw, code] of cases) assert.equal(validateSyntheticReceiptV2(raw, opts).code, code, JSON.stringify(raw));
  assert.equal(validateSyntheticReceiptV2(base, { bodyDigest: echo, issuedAtMs: 1000, deadlineMs: 5000, now: 6000 }).ok, false, '超出原期限不成立');
  assert.equal(validateSyntheticReceiptV2(base, { bodyDigest: 'short', issuedAtMs: 1000, deadlineMs: 5000, now: 2000 }).code, 'receipt_context_invalid');
  assert.equal(validateSyntheticReceiptV2(base, { bodyDigest: echo, issuedAtMs: 1000, deadlineMs: 900, now: 2000 }).code, 'receipt_context_invalid');
  assert.equal(validateSyntheticReceipt(base, { bodyDigest: echo, transactionId: 'a'.repeat(48), revision: 'b'.repeat(64),
    formVersion: 1, issuedAtMs: 1000, deadlineMs: 5000, now: 2000 }).ok, false, 'v1 校验器不得把 v2 回执当成功');
});
