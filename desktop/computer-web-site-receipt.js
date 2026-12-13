'use strict';
// G2-H4-B：主机私有业务证据部件（2026-10-16）。
//
// 职责边界（对应《H4起计划》§3.4）：
// - 严格解析：拒绝重复键（JSON.parse 会静默保留最后一个键，不能当安全校验）、非严格 UTF-8 已在上游 TextDecoder(fatal) 完成。
// - 业务核验：只使用**当前可信合同**（createSyntheticContract 的 WeakMap 品牌）与 v2 回执规则；
//   不接受任意附加的 businessVerified:true，也不接受模型/renderer 提供的证明。
// - 私有证据：以**真实响应对象**为键存进本模块私有 WeakMap；对同一对象只能取证一次。
//   复制 JSON、克隆对象、旧事务、跨 scope 都不可能取得证据（它们不是那个对象）。
// - 响应正文只在核验期间存在，不复制或输出；私有上下文关联原请求，随响应对象回收释放，不落盘。
//
// 本模块不做网络、不读票据、不碰 DOM；它只把"这次真实响应说了什么"变成主机可消费的一次性事实。
const crypto = require('node:crypto');
const { RECEIPT_V2, validateSyntheticReceiptV2, receiptEcho, matchesContract, resolveSyntheticContract } = require('./computer-web-site-contract');
const { readSiteTransactionEvidenceContext } = require('./computer-web-site-transaction-scope');

const EVIDENCE = new WeakMap();
const ISSUED_PERMITS = new WeakSet();
const digest = value => crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
const reason = code => Object.freeze({ ok: false, code });

// 严格 JSON 解析：拒绝重复键、非对象顶层、超长文本。
// 返回 { ok:true, value } 或 { ok:false, code }。绝不抛出解析细节。
function parseStrictReceiptJson(text) {
  if (typeof text !== 'string' || text.length < 1) return reason('receipt_text_invalid');
  if (Buffer.byteLength(text, 'utf8') > RECEIPT_V2.maxBytes) return reason('receipt_bytes_exceeded');
  const duplicate = findDuplicateKey(text);
  if (duplicate === 'invalid') return reason('receipt_json_invalid');
  if (duplicate === 'duplicate') return reason('receipt_duplicate_key');
  let value = null;
  try { value = JSON.parse(text); } catch { return reason('receipt_json_invalid'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return reason('receipt_json_invalid');
  return Object.freeze({ ok: true, value });
}

// 轻量扫描器：只判断"是否存在同一层级内的重复键"，不解释数值语义。
// 返回 'ok' | 'duplicate' | 'invalid'（结构明显不合法时提前放弃，交给 JSON.parse 报错）。
function findDuplicateKey(text) {
  const stack = []; let i = 0, inString = false, escaped = false, expectKey = false, stringStart = -1;
  while (i < text.length) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') {
        inString = false;
        if (expectKey) {
          let key;
          try { key = JSON.parse(text.slice(stringStart, i + 1)); } catch { return 'invalid'; }
          const top = stack[stack.length - 1];
          if (!top || top.kind !== 'object') return 'invalid';
          if (top.keys.has(key)) return 'duplicate';
          top.keys.add(key);
          expectKey = false;
        }
      }
      i++; continue;
    }
    if (char === '"') {
      // 只有在对象内部、且上一个有效字符是 '{' 或 ',' 时，这个字符串才是键。
      const prev = lastMeaningful(text, i - 1);
      inString = true; escaped = false; stringStart = i;
      expectKey = stack.length > 0 && stack[stack.length - 1].kind === 'object' && (prev === '{' || prev === ',');
      i++; continue;
    }
    if (char === '{' || char === '[') { if (stack.length >= 64) return 'invalid'; stack.push({ kind: char === '{' ? 'object' : 'array', keys: new Set() }); i++; continue; }
    if (char === '}' || char === ']') {
      const top = stack.pop();
      if (!top || top.kind !== (char === '}' ? 'object' : 'array')) return 'invalid';
      i++; continue;
    }
    i++;
  }
  return inString || stack.length ? 'invalid' : 'ok';
}
function lastMeaningful(text, index) {
  for (let i = index; i >= 0; i--) { const char = text[i]; if (char !== ' ' && char !== '\t' && char !== '\n' && char !== '\r') return char; }
  return '';
}

// 由真实响应对象生成一次性私有证据。**只应由 transport 在完成全部传输核验后调用。**
// bodyText 是上游已按 contentType/长度/UTF-8 核验过的响应正文；调用方负责在其后擦除 Buffer。
function issueSiteBusinessEvidence(response, { bodyText, bodyDigest, contract, request, permit, issuedAtMs, deadlineMs, now = Date.now(),
  onFailure = null } = {}) {
  // onFailure 只回**有限原因码**（绝不回正文/回执原文），供主机侧诊断；它不是授权，也不改变结果。
  const fail = code => { try { onFailure?.(code); } catch { /* diagnostics are not authority */ }
    // 有限诊断开关：仅在显式开启时输出**原因码**（绝不输出正文/回执/摘要原文）。
    try { if (process.env.WHALE_H4D_DIAG) process.stderr.write('[H4D-EVIDENCE] ' + code + '\n'); } catch { /* no authority */ }
    return null; };
  if (!response || typeof response !== 'object' || EVIDENCE.has(response)) return fail('evidence_target_invalid');
  const context = readSiteTransactionEvidenceContext(permit, request);
  if (!context || ISSUED_PERMITS.has(permit) || request.bodyDigest !== bodyDigest || digest(request.body) !== bodyDigest
      || deadlineMs > request.expiresAtMs) return fail('evidence_request_context_invalid');
  const transaction = context.permission.transaction;
  if (!resolveSyntheticContract(context.permission.binding.url, { contract, effect: transaction.effect })
      || request.url !== contract.action || !matchesContract(transaction, { contract }).ok) return fail('evidence_contract_invalid');
  if (typeof bodyDigest !== 'string' || !/^[a-f0-9]{64}$/.test(bodyDigest)) return fail('evidence_digest_context_invalid');
  const parsed = parseStrictReceiptJson(typeof bodyText === 'string' ? bodyText : '');
  if (!parsed.ok) return fail(parsed.code);
  const validated = validateSyntheticReceiptV2(parsed.value, { bodyDigest, issuedAtMs, deadlineMs, now });
  if (!validated.ok) return fail(validated.code);
  ISSUED_PERMITS.add(permit);
  // 证据只在本进程内、且只与该真实响应对象关联；不复制正文、不保存回执原文。
  EVIDENCE.set(response, Object.freeze({
    kind: 'site-business-receipt', version: RECEIPT_V2.version, contractId: validated.contractId,
    context, request, contract, recordId: validated.recordId, serverRevision: parsed.value.serverRevision ?? null,
    bodyDigest, acceptedAt: parsed.value.acceptedAt, issuedAtMs, deadlineMs, readAtMs: now, consumed: false,
  }));
  return true;
}

// 供 kernel 从**同一个真实响应对象**取证，成功即标记消费（一次性）。
// 复制对象、JSON 克隆、另一个响应、旧事务都拿不到证据。
function takeSiteBusinessEvidence(response, { request, scope, networkScope, inputScope, now = Date.now() } = {}) {
  const row = EVIDENCE.get(response);
  if (!row || row.consumed) return null;
  // Burn even a mismatched consumption attempt. The transport's child signal is
  // closed on return; the original kernel permission must still be current.
  EVIDENCE.set(response, Object.freeze({ ...row, consumed: true }));
  if (row.request !== request || row.context.scope !== scope || row.context.networkScope !== networkScope
      || row.context.inputScope !== inputScope || row.context.parentSignal.aborted
      || !row.context.permission.live() || !Number.isSafeInteger(now)
      || now < row.readAtMs || now >= row.deadlineMs || request.expiresAtMs <= now) return null;
  return Object.freeze({ kind: row.kind, version: row.version, contractId: row.contractId, recordId: row.recordId,
    serverRevision: row.serverRevision, bodyDigest: row.bodyDigest, acceptedAt: row.acceptedAt,
    issuedAtMs: row.issuedAtMs, deadlineMs: row.deadlineMs, readAtMs: row.readAtMs });
}
function hasSiteBusinessEvidence(response) { return EVIDENCE.has(response); }

module.exports = { parseStrictReceiptJson, findDuplicateKey, issueSiteBusinessEvidence, takeSiteBusinessEvidence,
  hasSiteBusinessEvidence, receiptEcho, digest };
