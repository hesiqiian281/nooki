'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createReasoningBroker}=require('./dsh-readonly-bridge/reasoning-broker');
function create(deps,adapters={}){
 const post=(route,body)=>deps.requestApi('/app/api/dsh-readonly/'+route,{method:'POST',timeoutMs:130000,headers:{'x-dsh-host-token':require('./r24-host-secret').token},body:JSON.stringify(body)});
 const local=Object.create(deps);
 Object.defineProperty(local,'readonlyDshOptions',{get:()=>({modelCall(){throw Error('unbound');},async forTask(taskId,kind,deadline,input){
  const operation=kind==='qq'?'qq_process':kind==='list'?'directory_list':'directory_count',target_id=kind==='qq'?'approved_qq':'approved_directory';
  const grant=await post('begin',{task_id:taskId,operation,target_id,expires_at:deadline/1000,budget_cny:5.8,context:{persona_id:input.personaId||"",user_text:input.text,request_id:input.requestId,natural_source_required:input.naturalSourceRequired === true}});
  if(!grant?.ok||!grant.token)throw Error(grant?.error==='dsh_official_model_not_configured'?'dsh_official_model_not_configured':grant?.error==='source_changed'?'source_changed':'dsh_not_configured');
  const config=JSON.parse(fs.readFileSync(path.join(__dirname,'r24-dsh-runtime.json'),'utf8'));
  const home=path.join(deps.appDataDir,'dsh-readonly',taskId);
  const reasoning=createReasoningBroker({taskId,sessionId:taskId,transport:async payload=>{deps.r28WorkProgress?.advance(input.r28ProgressHandle,'model_request');const raw=await post('model',{token:grant.token,payload});if(raw?.error)throw Error('dsh_model_failed');deps.r28WorkProgress?.advance(input.r28ProgressHandle,'model_returned');return raw;}});
  return {...config,home,resources:home,runtime:path.join(__dirname,'dsh-readonly-bridge/runtime'),modelCall:reasoning.modelCall,dispose:async facts=>{reasoning.close();const result=await post('finish',{token:grant.token,...(facts?{facts:operation==='qq_process'?{running:facts.running}:{count:facts.count}}:{})});if(!result?.closed)throw Error('dsh_finish_uncertain');return result;}};
 }})});
 return require('./r24-readonly-task').create(local,adapters);
}
module.exports={create};
