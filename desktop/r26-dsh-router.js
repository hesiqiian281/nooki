'use strict';
// Model proposals select from two established operations. They are never permits.
const crypto = require('node:crypto');
const { receipt: verifiedReceipt } = require('./r26-dsh-result');
const OPS = Object.freeze({ qq_process: 'qq', directory_count: 'count', directory_list:'list' });
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const CAPABILITIES = '需要本机检查时可提案 {"tool":"dsh.readonly","operation":"qq_process"}、{"tool":"dsh.readonly","operation":"directory_count"} 或 {"tool":"dsh.readonly","operation":"directory_list"}。仅检查QQ.exe进程，或用户原生选择精确目录的当前层数量/名称；列举名称仅显示在本机本次检查进度，最多100项，超出标节选，不发模型。不能登录、启动QQ、读取文件内容或递归；不接受模型路径或命令。主机会另行批准，提案不代表执行。没有必要时正常聊天，不提案。';
function source(value) {
  if (!value || value.channel !== 'desktop' || value.actor !== 'local-user'
      || !/^p_[a-f0-9]{8}$/.test(value.personaId || '')
      || typeof value.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value.requestId)
      || typeof value.text !== 'string' || !value.text.trim() || value.text.length > 4000
      || value.quoteId || value.attachments?.length || value.attachmentIds?.length || value.userParts) return null;
  return { channel: value.channel, actor: value.actor, personaId: value.personaId,
    requestId: value.requestId, text: value.text };
}
function proposal(value) {
  return value && !Array.isArray(value) && Object.keys(value).sort().join(',') === 'operation,tool'
    && value.tool === 'dsh.readonly' && Object.hasOwn(OPS, value.operation) ? value.operation : null;
}
function create({ currentSource, now = Date.now, ttlMs = 120000 } = {}) {
  if (typeof currentSource !== 'function' || !Number.isFinite(ttlMs) || ttlMs < 1 || ttlMs > 120000) throw Error('invalid_host_adapter');
  const snapshots = new WeakMap(), tickets = new WeakMap(), payloads = new WeakMap(), routed = new WeakSet(), latest = new Map();
  let stopped = false, epoch = 0;
  const current = record => {
    const actual = source(currentSource());
    return !stopped && record.epoch === epoch && now() < record.expires && actual
      && hash(actual) === record.digest && latest.get(record.source.requestId) === record;
  };
  function capture(value) {
    const safe = source(value);
    if (!safe || stopped) return null;
    const actual = source(currentSource());
    if (!actual || hash(actual) !== hash(safe)) return null;
    for (const [key, previous] of latest) if (now() >= previous.expires) latest.delete(key);
    if (latest.size >= 128) latest.delete(latest.keys().next().value);
    const record = { source: Object.freeze(safe), digest: hash(safe), epoch, expires: now() + ttlMs, state: 'captured' };
    const token = Object.freeze({}); snapshots.set(token, record); latest.set(safe.requestId, record); return token;
  }
  function offer(token, modelProposal) {
    const record = snapshots.get(token), operation = proposal(modelProposal);
    if (!record || record.state !== 'captured' || !operation || !current(record)) return null;
    record.state = 'proposed'; record.operation = operation;
    const ticket = Object.freeze({}); tickets.set(ticket, record); return ticket;
  }
  function describe(ticket) {
    const record = tickets.get(ticket);
    return record && record.state === 'proposed' && current(record)
      ? { operation: record.operation, approvalRequired: true, externalProvider: 'api.deepseek.com',
        scope: record.operation === 'qq_process' ? 'QQ.exe 是否存在；不是登录状态' : record.operation==='directory_list'?'原生选择明确目录；本机列举当前层名称/类型（最多100项）；名称不发模型、不读内容、不递归':'原生选择目录；当前层普通文件数；不读内容、不递归' } : null;
  }
  function resolveIntent(payload) {
    const record = payloads.get(payload);
    return record && record.state === 'running' && current(record) ? OPS[record.operation] : null;
  }
  function isRequestValid(payload) {
    const record = payloads.get(payload);
    return !!record && record.state === 'running' && !!current(record);
  }
  async function dispatch(ticket, legacyInvoke) {
    const record = tickets.get(ticket);
    if (!record || record.state !== 'proposed' || !current(record) || typeof legacyInvoke !== 'function') return { ok: false, status: 'rejected' };
    record.state = 'running';
    // The original user text is preserved for approval/receipts, never replaced
    // with a synthetic command. Only this in-memory branded payload is routable.
    const payload = Object.freeze({ text: record.source.text, personaId: record.source.personaId,
      requestId: record.source.requestId, naturalSourceRequired: true });
    payloads.set(payload, record); routed.add(payload);
    try {
      const result = await legacyInvoke(payload);
      if (!current(record)) return { ok: false, status: 'cancelled' };
      if (result?.ok !== true) return { ok: false, status: 'not_completed',...(typeof result?.code==='string'?{code:result.code}:{}) };
      const evidence = verifiedReceipt(result);
      if (!evidence || evidence.operation !== record.operation) return { ok: false, status: 'invalid_receipt' };
      const ids = {};
      for (const key of ['message_id', 'user_message_id']) if (typeof result[key] === 'string' && /^[a-f0-9-]{32,36}$/.test(result[key])) ids[key] = result[key];
      if (typeof result.created_at === 'number' && Number.isFinite(result.created_at) && result.created_at > 0) ids.created_at = result.created_at;
      return { ok: true, status: 'completed', receipt: evidence, result: { ...ids,
        ok: true, text: '本鲸查到了：' + evidence.narrative,
        work_receipt: { executor: 'DSH ACP + 主机只读工具', operation: evidence.operation, facts: evidence.facts,
          events: evidence.progress.items.map(item => item.phase), persisted: false },
        memory_notice: 'trial:readonly' } };
    } catch { return { ok: false, status: 'failed' }; }
    finally { record.state = 'settled'; payloads.delete(payload); }
  }
  function cancel() { epoch++; latest.clear(); }
  function close() { stopped = true; cancel(); }
  return Object.freeze({ capture, offer, describe, resolveIntent, isRequestValid, isRoutedPayload: payload => routed.has(payload), dispatch, cancel, close });
}
module.exports = { create, source, proposal, CAPABILITIES };
