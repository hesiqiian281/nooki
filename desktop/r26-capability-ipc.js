'use strict';
const PID = /^p_[a-f0-9]{8}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const pid=v=>typeof v==='string' && PID.test(v);
const id=v=>typeof v==='string' && ID.test(v);
const STATES = new Set(['pending','shadow','completed','failed','cancelled','expired','unknown']);
const RECEIPT_LEADS = new Set(['嗯，','给你看这边的结果：','这边是这样：']);
function exact(value, keys) { return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k)); }
function capability(value, personaId) {
  if (!value || !STATES.has(value.status) || value.personaId !== personaId || !pid(personaId)) return null;
  const out = {status:value.status,personaId,title:String(value.title || '本地能力').slice(0,80),detail:String(value.detail || '').slice(0,1200)};
  if (['completed','cancelled'].includes(value.status) && RECEIPT_LEADS.has(value.receiptLead)) out.receiptLead=value.receiptLead;
  if (value.status === 'pending') {
    if (!id(value.proposalId) || typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) return null;
    out.proposalId=value.proposalId;out.expiresAt=value.expiresAt;
  }
  if(value.status==='completed' && /^r_[a-f0-9]{24}$/.test(value.reminderSource || '') && Number.isFinite(value.dueAt)){
    out.reminderSource=value.reminderSource;out.dueAt=value.dueAt;
  }
  return out;
}
function registerIpc(ipcMain,deps) {
  const denied=()=>({ok:false,error:'请求无效或回执未确认；未自动重试'});
  ipcMain.handle('app:capability-decision',async(event,payload)=>{
    if (!deps.isTrustedMainFrame(event) || !exact(payload,['proposalId','personaId','decision']) || !pid(payload.personaId) || !id(payload.proposalId) || !['approve','cancel'].includes(payload.decision)) return denied();
    try {
      const local=typeof deps.r26DshDecision==='function' ? await deps.r26DshDecision(payload) : null;
      const result=local===null ? await deps.requestApi('/app/api/capability/decision',{method:'POST',timeoutMs:10000,body:JSON.stringify(payload)}) : local;
      const projected=capability(result?.capability,payload.personaId);
      return result?.ok === true && projected ? {ok:true,capability:projected} : denied();
    } catch {return denied();}
  });
  ipcMain.handle('app:daily-inbox',async(event,personaId)=>{
    if (!deps.isTrustedMainFrame(event) || typeof personaId !== 'string' || !pid(personaId)) return denied();
    try {
      const result=await deps.requestApi('/app/api/daily-inbox?persona_id='+encodeURIComponent(personaId),{timeoutMs:5000});
      if (result?.ok !== true || !Array.isArray(result.items) || result.items.length>100) return denied();
      const items=[];
      for(const item of result.items) {
        if (!id(item?.id) || item.personaId !== personaId || typeof item.text !== 'string' || item.text.length>1200 || typeof item.dueAt !== 'number' || !Number.isFinite(item.dueAt) || item.status !== 'pending') return denied();
        if(item.historyStatus!==undefined && (item.historyStatus!=='recorded' || !/^[a-f0-9]{32}$/.test(item.messageId || '')))return denied();
        items.push({id:item.id,personaId,text:item.text,dueAt:item.dueAt,status:'pending',
          ...(item.historyStatus==='recorded'?{historyStatus:'recorded',messageId:item.messageId}:{})});
      }
      return {ok:true,items};
    } catch {return denied();}
  });
  ipcMain.handle('app:daily-ack',async(event,payload)=>{
    if (!deps.isTrustedMainFrame(event) || !exact(payload,['personaId','id']) || !pid(payload.personaId) || !id(payload.id)) return denied();
    try {
      const r=await deps.requestApi('/app/api/daily-inbox/ack',{method:'POST',timeoutMs:5000,body:JSON.stringify(payload)});
      return r?.ok===true && r.id===payload.id && r.acknowledged===true ? {ok:true,id:r.id,acknowledged:true} : denied();
    } catch {return denied();}
  });
}
module.exports={registerIpc,capability};
