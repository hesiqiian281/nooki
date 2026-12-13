import fs from 'node:fs';
import path from 'node:path';
export const TOOL='whale_read_resource';
export async function install(context,load,home) {
 const task=JSON.parse(fs.readFileSync(path.join(home,'task.json'),'utf8'));
 let used=false;
 await context.plugin((await load('dsh-user-approval')).default,{policy:'ask'});
 context.tools.register({name:TOOL,description:'Request the single approved local read-only observation from the host. No paths or commands accepted.',parameters:{type:'object',properties:{resourceId:{type:'string',enum:[task.resourceId]}},required:['resourceId'],additionalProperties:false},output:{schema:{type:'object'},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},async execute(args,exec){
  exec.signal.throwIfAborted();
  if(used||Date.now()>=task.deadline||Object.keys(args).join(',')!=='resourceId'||args.resourceId!==task.resourceId)throw Error('scope_denied');
  const allowed=await context.approval.request({agent:exec.agent,toolName:TOOL,callId:exec.callId,signal:exec.signal,reason:'Read the one host-approved target once'});
  if(allowed!=='allowed-once')throw Error('permission_denied');
  used=true;
  return await new Promise((resolve,reject)=>{
   const clean=()=>{clearTimeout(timer);process.off('message',receive);exec.signal.removeEventListener('abort',abort);};
   const abort=()=>{clean();reject(Error('cancelled'));};
   const receive=frame=>{if(frame?.kind!=='tool_response'||frame.callId!==exec.callId)return;clean();frame.error?reject(Error('host_tool_failed')):resolve(frame.value);};
   const timer=setTimeout(()=>{clean();reject(Error('tool_timeout'));},10000);
   process.on('message',receive);exec.signal.addEventListener('abort',abort,{once:true});
   process.send({kind:'tool_request',taskId:task.taskId,callId:exec.callId,resourceId:task.resourceId});
  });
 }});
}
