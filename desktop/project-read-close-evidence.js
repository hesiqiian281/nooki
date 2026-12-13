'use strict';
// Diagnostic verdict only, never an authorization or proof reconstructed from JSON.
const CONTROLLED=new Set(['released','cancelled','selection_cancelled','metadata_denied','body_denied','expired','document_changed','owner_gone','hidden','locked','quitting','disabled','policy_changed','recipient_changed','backend_changed','limit_exhausted']);
function classifyBodyUIClose(value){
  const bad=(reason,complete=false)=>Object.freeze({version:'body-ui-close-verdict-v1',evidenceComplete:complete,taskOutcome:complete?'failed':'incomplete',reason,exitCode:complete?1:3,goalVerified:false});
  const p=value?.parent,a=value?.audit,s=value?.source;
  if(value?.sourceAdmission&&(value.sourceAdmission.closed!==true||value.sourceAdmission.pendingJobs!==0||value.sourceAdmission.cleanup!=='complete'))return bad('source_selection_cleanup_unverified');
  if(!p||!a||value.handlers!==0||value.listeners!==0||p.closed!==true||p.pendingJobs!==0||p.stepPending!==false||p.cleanup!=='complete')return bad('parent_cleanup_unverified');
  if(p.expiresAtMs===null&&p.actionsUsed===0&&a.started===false&&a.starting===false&&a.cleanup==='complete'&&s===null)
    return Object.freeze({version:'body-ui-close-verdict-v1',evidenceComplete:true,taskOutcome:'not_started',reason:'no_original_task',exitCode:0,goalVerified:false});
  if(p.finalAuditAcknowledged!==true||a.started!==true||a.exited!==true||a.exitCode!==0||a.failed!==false||a.forced!==false
    ||a.cleanup!=='complete'||a.terminalVerified!==true||a.closeAcknowledged!==true||a.native?.ownedHandles!==0||a.listeners!==0)return bad('audit_close_unverified');
  if(s&&(s.exited!==true||s.exitCode!==0||s.forced!==false||s.error!==null||s.cleanup!=='complete'||s.closeAcknowledged!==true||s.lastState?.ownedHandles!==0||s.listeners!==0))return bad('source_close_unverified');
  if(p.io?.readBytesUnknown!==false)return bad('read_count_unknown');
  if(!CONTROLLED.has(p.reason))return bad('task_failed',true);
  const taskOutcome=['metadata_denied','body_denied'].includes(p.reason)?'user_denied':p.reason==='released'&&p.bodyGrantConsumed===true?'body_captured':p.reason;
  return Object.freeze({version:'body-ui-close-verdict-v1',evidenceComplete:true,taskOutcome,reason:p.reason,exitCode:0,goalVerified:false});
}
module.exports=Object.freeze({classifyBodyUIClose});
