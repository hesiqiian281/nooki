'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const app=path.resolve(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/stage/app');
const {create:progressStore}=require('./r28-work-progress');
const pid='p_12345678';
function fixture({cancel=false,fail=false,switched=false,count=false}={}){
 const events=[],requests=[];let current=pid,reads=0,closes=0,active=0,models=0;
 const progress=progressStore({currentPersona:()=>current,onEvent:e=>events.push(e)});
 class Bridge{
  constructor(options){this.o=options;}
  async run(task,target,permit){
   this.o.onProgress({phase:'executor_started',thought:'PRIVATE_THOUGHT'});
   const tools=[{type:'function',function:{name:'read_approved'}}],user={role:'user',content:'SYNTHETIC_REQUEST'};
   const first=await this.o.modelCall({task,messages:[user],tools});
   this.o.onProgress({phase:'reading'});
   const facts=await this.o.executeTool({permit});this.o.onProgress({phase:'read_completed'});
   const second=await this.o.modelCall({task,messages:[user,first.message,{role:'tool',tool_call_id:'tool1',content:JSON.stringify(facts)}],tools});
   assert.equal(second.finish,'stop');return{facts};
  }
  async close(){closes++;}
 }
 const win={isDestroyed:()=>false,isVisible:()=>true};
 const io={lstatSync:()=>({isSymbolicLink:()=>false,isDirectory:()=>true}),realpathSync:x=>x,
  promises:{opendir:async()=>({async *[Symbol.asyncIterator](){yield{isFile:()=>true};yield{isFile:()=>false};yield{isFile:()=>true};},close:async()=>{}})}};
 const deps={mainWindow:win,appDataDir:path.join(app,'synthetic-never-created'),r28WorkProgress:progress,
  r28BeginActivity:()=>{active++;return()=>{active--;};},
  dialog:{showOpenDialog:async()=>({filePaths:['D:\\Synthetic']}),showMessageBox:async()=>({response:cancel?0:1})},
  requestApi:async(url,options)=>{
   const body=JSON.parse(options.body);requests.push({url,body});
   if(url.endsWith('/begin'))return{ok:true,token:'synthetic-grant'};
   if(url.endsWith('/finish'))return{closed:true,text:'本鲸核对了本次只读结果。',message_id:'synthetic_receipt'};
   assert(url.endsWith('/model'));models++;
   assert.equal(body.payload.max_tokens,100000);assert.equal(body.payload.reasoning_effort,'max');
   if(fail)throw Error('SYNTHETIC_HTTP_FAILURE_PRIVATE');
   if(switched)current='p_87654321';
   const m=models===1?{content:null,reasoning_content:'PRIVATE_REASONING_CANARY',tool_calls:[{id:'tool1',type:'function',function:{name:'read_approved',arguments:'{}'}}]}:{content:'仅用主机事实',reasoning_content:'PRIVATE_REASONING_CANARY'};
   return{choices:[{finish_reason:models===1?'tool_calls':'stop',message:m}],usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14}};
  }};
 const invoke=require(path.join(app,'desktop/r24-work-host')).create(deps,{ReadonlyBridge:Bridge,isRequestValid:()=>current===pid,qq:async()=>{reads++;return true;},fs:io});
 return{invoke,events,requests,get reads(){return reads;},get models(){return models;},get closes(){return closes;},get active(){return active;},
  payload:{text:count?'请统计这个目录多少个文件':'请检查QQ是否正在运行',personaId:pid,requestId:'test_1'}};
}
test('staged actual broker and readonly host publish folded truthful two-call progress',async()=>{
 const f=fixture();const result=await f.invoke(f.payload);assert.equal(result.ok,true);assert.equal(f.reads,1);assert.equal(f.models,2);assert.equal(f.closes,1);assert.equal(f.active,0);
 assert.equal(f.events.at(-1).status,'completed');assert.equal(f.events.at(-1).calls,2);assert.equal(f.events.at(-1).collapsed,true);
 assert.equal(f.events.at(-1).result.facts.running,true);assert.match(f.events.at(-1).result.narrative,/不能据此推断已登录/);
 assert(!JSON.stringify(f.events).includes('PRIVATE_'));assert(!JSON.stringify(f.events).includes('SYNTHETIC_REQUEST'));
 assert(f.requests.filter(r=>r.url.endsWith('/model'))[1].body.payload.messages.some(m=>m.reasoning_content==='PRIVATE_REASONING_CANARY'));
 await f.invoke.close();
});
test('directory count only counts current ordinary files and does not export path/names',async()=>{
 const f=fixture({count:true}),r=await f.invoke(f.payload);assert.equal(r.ok,true);assert.equal(r.work_receipt.facts.count,2);
 assert(!JSON.stringify(f.events).includes('D:\\Synthetic'));assert(!JSON.stringify(f.requests).includes('D:\\Synthetic'));await f.invoke.close();
});
test('native rejection remains visible and makes zero model/tool requests',async()=>{
 const f=fixture({cancel:true}),r=await f.invoke(f.payload);assert.equal(r.ok,false);assert.equal(f.requests.length,0);assert.equal(f.reads,0);assert.equal(f.events.at(-1).status,'cancelled');assert.equal(f.active,0);await f.invoke.close();
});
test('model error is unknown with zero retries and cleanup settles',async()=>{
 const f=fixture({fail:true}),r=await f.invoke(f.payload);assert.equal(r.ok,false);assert.equal(f.models,1);assert.equal(f.reads,0);assert.equal(f.events.at(-1).status,'unknown');assert.equal(f.active,0);assert(!JSON.stringify(f.events).includes('PRIVATE'));await f.invoke.close();
});
test('role change never publishes a completed receipt for the new role',async()=>{
 const f=fixture({switched:true}),r=await f.invoke(f.payload);assert.equal(r.ok,false);assert.equal(f.reads,0);assert(f.events.every(e=>e.status!=='completed'));assert.equal(f.events.at(-1).status,'cancelled');await f.invoke.close();
});
class Element{constructor(tag){this.tag=tag;this.children=[];this.events={};}append(...e){this.children.push(...e);}replaceChildren(...e){this.children=e;}addEventListener(n,f){this.events[n]=f;}remove(){this.removed=true;}}
test('public work UI folds details and exposes stop/status without raw reasoning',()=>{
 const doc={createElement:t=>new Element(t)},container=new Element('root');let current=pid;
 const ui=require('../ui/r28-work-progress-ui').create(doc,{cancelReadonlyWork:async()=>({ok:true})},{persona:()=>current,container:()=>container});
 ui.render({id:'12345678-1234-1234-1234-123456789012',personaId:pid,operation:'qq_process',status:'model_request',calls:1,events:[{phase:'reading'},{phase:'agent_thought_chunk',text:'PRIVATE'}]});
 assert.equal(container.children.length,1);const card=container.children[0];assert.equal(card.children[2].tag,'details');assert.equal(card.children[2].open,false);assert.equal(card.children[1].hidden,false);
 assert(!JSON.stringify(container).includes('PRIVATE'));current='p_87654321';ui.render({id:'12345678-1234-1234-1234-123456789012',personaId:pid,operation:'qq_process',status:'completed'});assert.equal(container.children.length,1);ui.clear();assert(card.removed);
});
