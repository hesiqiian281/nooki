'use strict';
const crypto = require('node:crypto');
const { normalizeWebResource } = require('./computer-resource-authorization');
// MAIN-only selection, not renderer JSON, a network grant or proof of origin
// ownership. Production supplies none; an owned fixture opts in explicitly.
const CONTRACTS = new WeakMap();
// G2-H1-1：首个合成业务的静态合同（2026-10-16）。
//
// 设计依据（先读码，避免与现有契约冲突）：
// - `computer-web-site-transaction.js` 的 normalizeTransaction 已要求：
//     effect ∈ ['create-record','update-record'] · action 的 origin 必须 === siteBinding.origin
//     · 字段名 ^[A-Za-z][A-Za-z0-9_-]{0,63}$ · 1..16 个字段 · body ≤ 16 KiB · enctype 固定
//   具体 page/action 必须由可信主机显式选用，不从任务网址推断业务身份。
//   私有选择不会代替站点 scope、网络票据或 TLS 来源核验。
// - 本模块只回答两件事：① 这次事务是否属于本合成业务；② 一个回执能不能算"业务完成"。
//   它不做网络、不碰 DOM、不读执行票据；选择品牌仅在本进程有效。
//
// 三态定义（计划 §6-1 要求）：
//   notSent   —— 确认被拒/取消/发送前失效：0 出站。由调用方（host）判定，不在本模块。
//   uncertain —— 已发出但未取得有效回执：断连、回执缺失/超字节/非 JSON、摘要不符、超出期限。
//   completed —— 收到回执，且 orderId 存在、acceptedAt 有效、echoDigest 与本次 body 完全一致。
//                DTO validation is not a branded execution/goal proof. H4 must
//                bind the actual response and one-time consumption separately.

const CONTRACT_ID = 'synthetic-order-v1';
// 允许的 action 路径：**精确集合**（不是通配）；未列出即拒绝。
const ALLOWED_ACTIONS = Object.freeze(['/synthetic/order', '/order']);
// 允许的业务后果：本合成业务只创建记录，不允许更新既有记录。
const ALLOWED_EFFECTS = Object.freeze(['create-record']);
// 允许的字段名白名单（普通业务字段）；名字格式仍由 normalizeTransaction 校验。
const ALLOWED_FIELDS = Object.freeze(['item', 'quantity', 'note']);
// 回执 schema：合成服务返回的有限字段与大小上限。
// v1（历史，保留）：要求服务回显主机私有 transactionId/revision/formVersion。
//   ⚠️ 实测接缝（2026-10-16）：实际 POST 正文只有业务字段（如 item=Whale&note=Hello），
//   不含主机私有 ID；独立票据也只允许 Accept/Cache-Control/Content-Type 三种应用头，
//   不能加 X-Transaction 等头或隐藏字段。因此 v1 在当前传输合同下无法被真实服务满足。
const RECEIPT_SCHEMA = Object.freeze({ version: 1, contentType: 'application/json', maxBytes: 4096,
  required: Object.freeze(['version', 'transactionId', 'revision', 'formVersion', 'orderId', 'acceptedAt', 'echoDigest']),
  optional: Object.freeze(['serverRevision']) });
// v2（G2-H4-A，A 路线）：服务**只报自己确知的**事实 —— 自己的记录 ID、自己的版本、
// 实际收到正文的摘要、接受时间与明确业务状态。**不要求服务猜主机私有 ID**：
// 与本地事务的关联由主机侧私有证据完成（H4-B），本模块不做执行/目标证明。
const RECEIPT_V2 = Object.freeze({ version: 2, contentType: 'application/json', maxBytes: 4096,
  required: Object.freeze(['version', 'status', 'recordId', 'acceptedAt', 'echoDigest']),
  optional: Object.freeze(['serverRevision']), statuses: Object.freeze(['created']) });

const digest = value => crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
const reason = (code) => Object.freeze({ ok: false, code });
const plain = value => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.values(Object.getOwnPropertyDescriptors(value)).every(row => Object.hasOwn(row, 'value'));
const hex = (value, length) => typeof value === 'string' && new RegExp(`^[a-f0-9]{${length}}$`).test(value);

function createSyntheticContract({ pageUrl, actionUrl } = {}) {
  if (typeof pageUrl !== 'string' || normalizeWebResource(pageUrl) !== pageUrl
      || typeof actionUrl !== 'string' || normalizeWebResource(actionUrl) !== actionUrl) return null;
  const page = new URL(pageUrl), action = new URL(actionUrl);
  if (page.origin !== action.origin || !ALLOWED_ACTIONS.includes(action.pathname)) return null;
  const contract = Object.freeze({ action: actionUrl, effect: 'create-record' });
  CONTRACTS.set(contract, Object.freeze({ pageUrl }));
  return contract;
}

// ① 本次事务是否属于本合成业务。返回 { ok } 或 { ok:false, code }。
// 只做静态合同校验；绑定/新鲜度/代次由 normalizeTransaction 与 host 负责，本模块不越权。
function matchesContract(raw, { contract = null } = {}) {
  if (!CONTRACTS.has(contract)) return reason('contract_missing');
  if (!plain(raw) || raw.action !== contract.action) return reason('action_not_allowed');
  const { effect, fields } = raw;
  if (effect !== contract.effect) return reason('effect_not_allowed');
  if (!Array.isArray(fields) || !fields.length) return reason('fields_missing');
  const names = fields.map(row => row && row.name);
  if (names.some(name => typeof name !== 'string' || !ALLOWED_FIELDS.includes(name))) return reason('field_not_allowed');
  if (new Set(names).size !== names.length) return reason('field_duplicated');
  if (!names.includes('item')) return reason('field_required');
  if (fields.some(row => typeof row.text !== 'string' || row.text.length > 280
      || row.name === 'quantity' && !/^[1-9][0-9]{0,2}$/.test(row.text))) return reason('field_value_invalid');
  return Object.freeze({ ok: true, contractId: CONTRACT_ID });
}

// ② 回执能否算"业务完成"。raw 为已解析对象（解析/读取由 transport/adapter 负责）。
// 任何不符合都返回 uncertain —— **绝不当成完成**。
function validateSyntheticReceipt(raw, { bodyDigest, transactionId, revision, formVersion,
  issuedAtMs, deadlineMs, now = Date.now() } = {}) {
  if (!plain(raw)) return reason('receipt_missing');
  if (RECEIPT_SCHEMA.required.some(key => !Object.hasOwn(raw, key))
      || Object.keys(raw).some(key => !RECEIPT_SCHEMA.required.includes(key) && !RECEIPT_SCHEMA.optional.includes(key))) return reason('receipt_shape_invalid');
  if (!hex(bodyDigest, 64) || !hex(transactionId, 48) || !hex(revision, 64)
      || !Number.isSafeInteger(formVersion) || formVersion < 1
      || ![issuedAtMs, deadlineMs, now].every(Number.isSafeInteger)
      || issuedAtMs < 1 || deadlineMs < issuedAtMs || now < issuedAtMs || now > deadlineMs) return reason('receipt_context_invalid');
  if (raw.version !== RECEIPT_SCHEMA.version || raw.transactionId !== transactionId || raw.revision !== revision
      || raw.formVersion !== formVersion || raw.echoDigest !== bodyDigest) return reason('receipt_binding_mismatch');
  if (typeof raw.orderId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(raw.orderId)
      || !Number.isSafeInteger(raw.acceptedAt) || raw.acceptedAt < issuedAtMs || raw.acceptedAt > now || raw.acceptedAt > deadlineMs
      || raw.serverRevision !== undefined && (typeof raw.serverRevision !== 'string'
        || !/^[A-Za-z0-9_-]{1,128}$/.test(raw.serverRevision))) return reason('receipt_shape_invalid');
  return Object.freeze({ ok: true, outcome: 'completed', contractId: CONTRACT_ID, orderId: raw.orderId });
}

// 服务端回显用：给定收到的原始 body，返回 echoDigest（仅合成服务使用）。
function receiptEcho(body) { return digest(body); }

// ②v2 回执能否算"业务完成"（G2-H4-A，A 路线）。
// 只做**静态**校验：服务自报记录身份 + 收到正文摘要与本进程实际发出的正文一致 + 时间在本次窗口内。
// 仍然**不是**执行/目标证明：与真实响应对象、一次性消费、原批准/请求的绑定由 H4-B 的主机私有证据完成。
// 重复键必须在**解析层**拒绝（JSON.parse 会静默保留最后一个键），这里只处理已解析的普通对象。
function validateSyntheticReceiptV2(raw, { bodyDigest, issuedAtMs, deadlineMs, now = Date.now() } = {}) {
  if (!plain(raw)) return reason('receipt_missing');
  const allowed = [...RECEIPT_V2.required, ...RECEIPT_V2.optional];
  if (RECEIPT_V2.required.some(key => !Object.hasOwn(raw, key))
      || Object.keys(raw).some(key => !allowed.includes(key))) return reason('receipt_shape_invalid');
  if (!hex(bodyDigest, 64) || ![issuedAtMs, deadlineMs, now].every(Number.isSafeInteger)
      || issuedAtMs < 1 || deadlineMs < issuedAtMs || now < issuedAtMs || now > deadlineMs) return reason('receipt_context_invalid');
  if (raw.version !== RECEIPT_V2.version) return reason('receipt_version_unsupported');
  if (!RECEIPT_V2.statuses.includes(raw.status)) return reason('receipt_status_invalid');
  if (typeof raw.recordId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(raw.recordId)) return reason('receipt_shape_invalid');
  if (!Number.isSafeInteger(raw.acceptedAt) || raw.acceptedAt < issuedAtMs || raw.acceptedAt > now
      || raw.acceptedAt > deadlineMs) return reason('receipt_acceptedAt_invalid');
  if (!hex(raw.echoDigest, 64) || raw.echoDigest !== bodyDigest) return reason('receipt_digest_mismatch');
  if (raw.serverRevision !== undefined && (typeof raw.serverRevision !== 'string'
      || !/^[A-Za-z0-9_-]{1,128}$/.test(raw.serverRevision))) return reason('receipt_revision_invalid');
  return Object.freeze({ ok: true, outcome: 'completed', receiptVersion: 2, contractId: CONTRACT_ID, recordId: raw.recordId });
}

// H1-3 接缝：核对可信主机已经选用的精确 page/action，不自动派生。
// 形状必须满足 `createSiteFormReader` 的契约：`exact(contract, ['action','effect'])`，
// 且 `normalizeWebResource(contract.action) === contract.action`、action 的 origin 与站点绑定一致。
// JSON 副本、相同源不同页面或任何未选业务都不能取得合同。
function resolveSyntheticContract(siteUrl, { contract = null, effect = 'create-record' } = {}) {
  const selected = CONTRACTS.get(contract);
  return selected && selected.pageUrl === siteUrl && contract.effect === effect ? contract : null;
}

module.exports = { CONTRACT_ID, ALLOWED_ACTIONS, ALLOWED_EFFECTS, ALLOWED_FIELDS, RECEIPT_SCHEMA, RECEIPT_V2,
  createSyntheticContract, matchesContract, validateSyntheticReceipt, validateSyntheticReceiptV2, receiptEcho, resolveSyntheticContract };
