'use strict';
const {DshAcpExecutor}=require('./acp-executor');
const {createHash}=require('node:crypto');
class ReadonlyBridge extends DshAcpExecutor {
 constructor(options){
  super(options);this.executeTool=options.executeTool;this.toolUsed=false;this.toolPromises=new Set();this.toolAbort=new AbortController();this.cleanupUncertain=false;
  this._closed=this.closed;Object.defineProperty(this,'closed',{get:()=>this._closed&&!this.toolPromises.size&&!this.cleanupUncertain,set:v=>{this._closed=v;}});
 }
 _toolFrame(frame){
  if(frame?.kind!=='tool_request')return Promise.resolve();
  const pending=this._execute(frame);this.toolPromises.add(pending);
  pending.finally(()=>this.toolPromises.delete(pending)).catch(()=>{});return pending;
 }
 async _execute(frame){
  let response={kind:'tool_response',callId:frame.callId,error:'not_authorized'};
  try{
   const task=this.task,resource=this.resource,permit=this.permit;
   if(this.toolUsed||this.cancelled||this.hostClosing||!permit.check()||Date.now()>=task.deadline||frame.taskId!==task.id||frame.resourceId!==resource.id||!this.usedGrants.has(frame.callId)||Object.keys(frame).sort().join(',')!=='callId,kind,resourceId,taskId')throw Error('not_authorized');
   this.toolUsed=true;
   const facts=await this.executeTool({taskId:task.id,targetId:resource.id,operation:task.operation,permit,signal:this.toolAbort.signal});
   if(!permit.check()||this.cancelled||this.hostClosing||Date.now()>=task.deadline)throw Error('cancelled');
   if(task.operation==='qq_process'&&(Object.keys(facts).join(',')!=='running'||typeof facts.running!=='boolean'))throw Error('bad_facts');
   if(task.operation==='directory_count'&&(Object.keys(facts).join(',')!=='count'||!Number.isSafeInteger(facts.count)||facts.count<0||facts.count>10000))throw Error('bad_facts');
   const content=JSON.stringify({operation:task.operation,...facts});
   this.toolReceipt={resourceId:resource.id,sha256:createHash('sha256').update(content).digest('hex'),content};
   response={kind:'tool_response',callId:frame.callId,value:this.toolReceipt};
  }catch{}
  if(this.child?.connected&&!this.cancelled&&!this.hostClosing)this.child.send(response,()=>{});
 }
 async run(task,resource,permit){
  if(this.task||!['qq_process','directory_count'].includes(task.operation)||!Number.isFinite(task.deadline)||task.deadline<=Date.now()||typeof resource.id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(resource.id)||typeof this.executeTool!=='function'||typeof this.modelCall!=='function')throw Error('bridge_contract');
  task={...task,resourceId:resource.id};const running=super.run(task,resource,permit);
  this.child?.on('message',frame=>{void this._toolFrame(frame);});
  const result=await running;
  if(result.cancelled)return result;
  if(!this.toolReceipt||!result.receipt||JSON.stringify(result.receipt)!==JSON.stringify(this.toolReceipt))throw Error('unverified_tool_result');
  return {...result,facts:JSON.parse(this.toolReceipt.content),supplierValidated:false};
 }
 cancel(reason){this.toolAbort.abort();return super.cancel(reason);}
 close(){
  if(this.hostClosePromise)return this.hostClosePromise;
  this.hostClosing=true;this.toolAbort.abort();
  this.hostClosePromise=(async()=>{
   let processError;try{await super.close();}catch(e){processError=e;}
   let timer;try{await Promise.race([Promise.allSettled([...this.toolPromises]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('host_tool_cleanup_uncertain')),10000);})]);}
   catch(e){this.cleanupUncertain=true;throw e;}finally{clearTimeout(timer);}
   if(processError)throw processError;
  })();return this.hostClosePromise;
 }
}
module.exports={ReadonlyBridge};
