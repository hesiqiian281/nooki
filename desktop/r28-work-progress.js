'use strict';
const crypto = require('node:crypto');
const {receipt} = require('./r26-dsh-result');
const PID=/^p_[a-f0-9]{8}$/,RID=/^[A-Za-z0-9_-]{1,100}$/;
const PHASES=new Set(['awaiting_approval','approved','starting','model_request','model_returned','reading','read_completed','completed','cancelled','failed','unknown']);
const END=new Set(['completed','cancelled','failed','unknown']);
function create({currentPersona,onEvent=()=>{},now=Date.now}={}) {
  if(typeof currentPersona!=='function')throw Error('host_view_required');
  const permits=new WeakMap(),records=new Map();
  const project=row=>Object.freeze({id:row.id,personaId:row.personaId,requestId:row.requestId,
    operation:row.operation,status:row.status,calls:row.calls,collapsed:true,
    events:row.events.map(e=>({...e})),...(row.result?{result:{...row.result,facts:{...row.result.facts}}}:{})});
  function publish(row){onEvent(project(row));}
  function begin(source) {
    if(!source||!PID.test(source.personaId||'')||!RID.test(source.requestId||'')
        ||!['qq_process','directory_count','directory_list'].includes(source.operation)||currentPersona()!==source.personaId)return null;
    if(records.size>=128)for(const [id,row]of records){if(END.has(row.status)){records.delete(id);break;}}
    if(records.size>=128)return null;
    const row={id:crypto.randomUUID(),personaId:source.personaId,requestId:source.requestId,
      operation:source.operation,status:'awaiting_approval',calls:0,events:[{phase:'awaiting_approval',at:now()}]};
    const handle=Object.freeze({id:row.id});permits.set(handle,row);records.set(row.id,row);publish(row);return handle;
  }
  function advance(handle,phase) {
    const row=permits.get(handle);if(!row||END.has(row.status)||!PHASES.has(phase)||phase==='completed')return false;
    if(currentPersona()!==row.personaId){row.status='cancelled';row.events.push({phase:'cancelled',at:now()});publish(row);return false;}
    if(phase==='model_request'){if(row.calls>=2)return false;row.calls++;}
    row.status=phase;row.events.push({phase,at:now()});row.events=row.events.slice(-20);publish(row);return true;
  }
  function complete(handle,result) {
    const row=permits.get(handle),safe=receipt(result);
    if(!row||END.has(row.status)||currentPersona()!==row.personaId||!safe||safe.operation!==row.operation)return false;
    row.status='completed';row.result={facts:{...safe.facts},narrative:'本鲸查到了：'+safe.narrative,verified:true};
    row.events.push({phase:'completed',at:now()});publish(row);return true;
  }
  return Object.freeze({begin,advance,complete,list:pid=>PID.test(pid||'')?[...records.values()].filter(r=>r.personaId===pid).map(project):[]});
}
module.exports={create,PHASES};
