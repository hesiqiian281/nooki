'use strict';
const crypto = require('node:crypto');
const { create: createRouter, source: safeSource } = require('./r26-dsh-router');
const OPS = new Set(['qq_process', 'directory_count', 'directory_list']);
function create({ createLegacy, currentPersonaId, legacyIntent, now = Date.now } = {}) {
  if (typeof createLegacy !== 'function' || typeof currentPersonaId !== 'function' || typeof legacyIntent !== 'function') throw Error('host_adapters_required');
  let current = null, snapshot = null, active = false, stopped = false, cleanup = Promise.resolve(), cleanupUncertain = false;
  const pending = new Map(), summaries = new Map();
  const getCurrent = () => current && currentPersonaId() === current.personaId ? current : null;
  const router = createRouter({ currentSource: getCurrent, now });
  const adapters = Object.freeze({
    resolveIntent: p => router.isRoutedPayload(p) ? router.resolveIntent(p) : legacyIntent(p?.text),
    isRequestValid: p => !router.isRoutedPayload(p) || router.isRequestValid(p),
  });
  const legacy = createLegacy(adapters);
  if (typeof legacy !== 'function' || typeof legacy.cancel !== 'function' || typeof legacy.close !== 'function') throw Error('legacy_lifecycle_required');
  function retire() {
    router.cancel(); pending.clear(); snapshot = null;
    if (active) cleanup = cleanup.then(() => legacy.cancel()).catch(() => { cleanupUncertain = true; });
  }
  function setCurrent(payload) {
    retire();
    const candidate = safeSource({channel:'desktop',actor:'local-user',personaId:payload?.persona_id,
      requestId:payload?.request_id,text:payload?.text,quoteId:payload?.quoteId,
      attachments:payload?.attachments,attachmentIds:payload?.attachmentIds,userParts:payload?.userParts});
    current = stopped ? null : candidate;
    snapshot = current ? router.capture(current) : null;
    return !!snapshot;
  }
  function matches(payload) {
    return current && getCurrent() && payload?.text === current.text
      && payload?.persona_id === current.personaId && payload?.request_id === current.requestId;
  }
  function observe(payload, result) {
    // Even malformed/late proposals are removed: no model-generated approval UI.
    if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
    const { dsh_proposal: proposed, ...normal } = result;
    if (!proposed) return normal;
    if (!matches(payload) || !snapshot || stopped || cleanupUncertain || result.ok !== true
        || typeof proposed !== 'object' || Array.isArray(proposed)
        || Object.keys(proposed).join(',') !== 'kind' || !OPS.has(proposed.kind)) return normal;
    const ticket = router.offer(snapshot, {tool:'dsh.readonly',operation:proposed.kind});
    snapshot = null;
    const description = ticket && router.describe(ticket);
    if (!description) return normal;
    const id = 'dsh-' + crypto.randomUUID();
    pending.set(id, {ticket,personaId:current.personaId,expires:now()+120000});
    return {...normal, capability: {proposalId:id,personaId:current.personaId,title:'电脑检查',
      detail:description.scope,status:'pending',expiresAt:(now()+120000)/1000}};
  }
  function recognizes(id) { return typeof id === 'string' && /^dsh-[0-9a-f-]{36}$/.test(id); }
  async function decide(input) {
    if (!input || !recognizes(input.proposalId)) return null;
    const item = pending.get(input.proposalId);
    const fail = (status, attempted = false) => ({ok:true,capability:{proposalId:input.proposalId,personaId:item?.personaId || '',
      title:'电脑检查',status,expiresAt:item ? item.expires/1000 : 0,
      detail:status === 'cancelled' ? (attempted ? '已取消后续处理；此前可能已发生读取或API调用及费用，先核对记录，不要重复提交。' : '已取消，没有发起检查。') : status === 'unknown' ? '未取得可靠完成回执，可能已发生读取或API调用及费用；先核对记录，不要重复提交。' : '这次操作票据已失效；请先查看已有结果，不要直接重复提交。'}});
    if (!item) return fail('expired');
    pending.delete(input.proposalId);
    if (input.decision === 'cancel') { router.cancel(); return fail('cancelled'); }
    if (input.decision !== 'approve') return fail('unknown');
    await cleanup;
    if (stopped || cleanupUncertain || now() >= item.expires || !getCurrent()
        || input.personaId !== item.personaId || currentPersonaId() !== item.personaId) return fail('expired');
    active = true;
    try {
      const result = await router.dispatch(item.ticket, legacy);
      if (!result.ok) {
        const denied=fail(({cancelled:'cancelled',rejected:'expired',failed:'unknown',invalid_receipt:'unknown',not_completed:'unknown'})[result.status] || 'unknown', result.status !== 'rejected');
        const message=require('./dsh-readonly-errors').MESSAGES[result.code];
        if(message)denied.capability.detail=message;
        return denied;
      }
      if (summaries.size >= 128) summaries.delete(summaries.keys().next().value);
      summaries.set(input.proposalId, Object.freeze({summaryContext:result.receipt.summaryContext,progress:result.receipt.progress,expires:item.expires}));
      return {ok:true,capability:{proposalId:input.proposalId,personaId:item.personaId,title:'电脑检查',
        status:'completed',detail:result.result.text,expiresAt:item.expires/1000}};
    } finally { active = false; }
  }
  function takeSummary(id) { const value=summaries.get(id); summaries.delete(id); return value && now()<value.expires ? value : null; }
  async function invalidate() { retire(); summaries.clear(); current=null; await cleanup; if (cleanupUncertain) throw Error('dsh_cleanup_uncertain'); }
  async function close() { stopped=true; await invalidate(); router.close(); await legacy.close(); }
  return Object.freeze({setCurrent,observe,decide,recognizes,invalidate,close,adapters,handleLegacy:legacy,takeSummary});
}
module.exports={create};
