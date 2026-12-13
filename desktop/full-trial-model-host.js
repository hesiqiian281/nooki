'use strict';
const crypto=require('node:crypto'),path=require('node:path'),fs=require('node:fs');
const {spawn}=require('node:child_process');
const {createLifecycle,postLoopback}=require('./full-trial-model-lifecycle');
function create(deps, io={spawn,post:postLoopback}) {
 let child,port,token,busy=false,stopped=false;const history=[];const historyRows=[];
 const lifecycle=createLifecycle();let expiry=0;
 async function request(route,body){if(!port||stopped||Date.now()>=expiry)throw Error('broker_not_ready');return lifecycle.track(async()=>{const value=await (io.post||postLoopback)(port,route,token,body);if(stopped||Date.now()>=expiry)throw Error('late_broker_response');return value;});} async function configure(event,value){
  if(!deps.isTrustedMainFrame(event)||process.env.WHALE_FULL_WORKBENCH_TRIAL!=='1')return {ok:false,error:'配置来源无效'};
  if(child||busy)return {ok:false,error:'已有试用会话，请退出后重新配置'};
  if(typeof value?.key!=='string'||!value.key.trim()||value.key.length>4096)return {ok:false,error:'请输入本次专用 key'};
  const calls=Number(value.calls),budget=Number(value.budget);
  if(!Number.isInteger(calls)||calls<1||calls>100||!Number.isFinite(budget)||budget<=0||budget>100)return {ok:false,error:'次数须为1–100，预算须大于0且不超过100元'};
  busy=true;
  try{
   const win=deps.mainWindow;
   const answer=await deps.dialog.showMessageBox(win,{type:'question',title:'批准官方 DeepSeek 试用调用',message:`最多 ${calls} 次请求，共享总预算 ¥${budget}，有效1小时`,detail:'每次保守预留约2.897152元，并非实际单条费用；成功按usage结算释放差额，失败或未知保留预留，余额不足单次预留会拒绝。https://api.deepseek.com · deepseek-flash · MAX思考 · 每次最多100000整体输出token · 单并发 · 零自动重试。发送本试用窗口的聊天、N1+B人设和独立历史；批准的DSH任务只发送任务及只读结果。费用失败保留风险额度；这是客户端条件上限，不是账单保证。key仅内存保存，退出删除。思考内容仅用于模型内部工具续接，不显示、不落盘。',buttons:['取消','批准本次试用'],defaultId:0,cancelId:0});
   if(answer.response!==1||win.isDestroyed()||deps.mainWindow!==win)return {ok:false,error:'已取消，未启动模型会话'};
   if(stopped)throw Error('closed'); expiry=Date.now()+3590000;token=crypto.randomBytes(32).toString('hex');const id=crypto.randomUUID();
   const root=path.join(deps.appDataDir,'model-brokers');fs.mkdirSync(root,{recursive:true});
   const env={};for(const key of ['SystemRoot','WINDIR','PATH'])if(process.env[key])env[key]=process.env[key];env.PYTHONIOENCODING='utf-8';
   const python=deps.resolvePython();if(!python?.command)throw Error('python_missing');child=io.spawn(python.command,[...(python.args||[]),'-B',path.join(__dirname,'..','engine','full_trial_broker_server.py')],{cwd:path.join(__dirname,'..','engine'),env,windowsHide:true,stdio:['pipe','pipe','pipe']});
   lifecycle.attach(child);const ready=new Promise((resolve,reject)=>{let buffer='';const timer=setTimeout(()=>reject(Error('broker_start_timeout')),15000);child.once('error',()=>{clearTimeout(timer);reject(Error('broker_start_failed'));});child.once('exit',()=>{stopped=true;clearTimeout(timer);reject(Error('broker_closed'));});child.stdout.on('data',data=>{buffer+=data.toString();if(buffer.length>8192){clearTimeout(timer);reject(Error('broker_output_limit'));return;}for(const line of buffer.split('\n').slice(0,-1)){try{const frame=JSON.parse(line);if(frame.kind==='ready'&&Number.isInteger(frame.port)&&frame.port>0&&frame.port<65536){port=frame.port;clearTimeout(timer);resolve();}}catch{}}});child.stderr.resume();});
   child.stdin.write(JSON.stringify({schema:1,approved:true,dataRoot:path.join(root,id),auth:token,permit:{approval_id:id,calls,ceiling_cny:budget,expires_at:expiry/1000,provider:'https://api.deepseek.com',model:'deepseek-flash'}})+'\n');
   await ready;if(stopped)throw Error('closed');await request('/credential',{key:value.key});value.key='';return {ok:true};
  }catch{stopped=true;try{await lifecycle.close();}catch{return {ok:false,cleanup_uncertain:true,error:'模型会话配置失败，回收尚未确认；请不要重新启动或重复请求，先等待核对。'};}return {ok:false,error:'模型会话配置未完成，未发送聊天请求。请退出重试。'};}finally{if(value)value.key='';busy=false;}
 }
 async function chat(payload){if(busy)return {ok:false,error:'上一请求尚未结束'};if(!port||stopped)return {ok:false,error:'请先在试用模型配置中输入专用 key 并批准预算'};if(payload.attachments?.length||payload.attachmentIds?.length||payload.quoteId)return {ok:false,error:'本批模型验收仅支持纯文本'};busy=true;try{const response=await request('/chat',{payload:{model:'deepseek-flash',thinking:{type:'enabled'},reasoning_effort:'max',max_tokens:100000,messages:[{role:'system',content:deps.persona},...history,{role:'user',content:payload.text}]}});const text=response.message?.content;if(typeof text!=='string'||!text)throw Error('empty');const ts=Date.now()/1000,userId=crypto.randomUUID(),answerId=crypto.randomUUID();history.push({role:'user',content:payload.text},{role:'assistant',content:text});historyRows.push({role:'user',content:payload.text,ts,message_id:userId},{role:'assistant',content:text,ts,message_id:answerId});if(historyRows.length>24)historyRows.splice(0,historyRows.length-24);if(history.length>24)history.splice(0,history.length-24);return {ok:true,text,created_at:ts,user_message_id:userId,message_id:answerId};}catch{return {ok:false,error:'官方模型调用未完成；未自动重试。'};}finally{busy=false;}}
 return {configure,chat,history:()=>({ok:true,messages:structuredClone(historyRows),persona_id:'p_b0230001',memory_persisted:false}),work:payload=>request('/work/model',{payload}),close:()=>{stopped=true;history.length=0;historyRows.length=0;token='';return lifecycle.close();},ready:()=>Boolean(port&&!stopped)};
}
module.exports={create};
