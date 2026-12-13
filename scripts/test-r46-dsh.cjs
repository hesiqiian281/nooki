'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),stage=path.join(root,'.runtime-cache/r46-shared-proactive-dsh-20261114/stage-source');
const base=process.env.R46_APP_SOURCE||stage,desktop=path.join(base,'desktop');
for(const name of ['spawn','exec','execFile','execSync','execFileSync','spawnSync'])require('node:child_process')[name]=()=>{throw Error('test forbids real process');};
const legacy=require(path.join(desktop,'r24-readonly-task'));
const facts=require(path.join(desktop,'dsh-directory-facts'));
const pid='p_12345678';
const own=fs.mkdtempSync(path.join(root,'.runtime-cache/r46-shared-proactive-dsh-20261114/','directory-owned-'));
const target=path.join(own,'selected');fs.mkdirSync(target);fs.writeFileSync(path.join(target,'作业.txt'),'owned synthetic content; never read');fs.mkdirSync(path.join(target,'子目录'));
let serial=0;
function harness({approve=true,selected=target,bridgeError,modelFault=false,swap,locked=false,valid=()=>true}={}){
 const trace=[],wire=[],events=[];
 const progress=require(path.join(desktop,'r28-work-progress')).create({currentPersona:()=>pid,onEvent:e=>events.push(e)});
 class FakeBridge{
  constructor(o){this.o=o;}
  async run(task,resource,permit){wire.push({task,resource});if(bridgeError)throw Error(bridgeError);if(modelFault){try{await this.o.modelCall({});}catch{throw Error('dsh_rpc_error');}}const read=await this.o.executeTool({permit,signal:{aborted:false}});assert.deepEqual(Object.keys(read),['count']);assert(!JSON.stringify(read).includes('作业'));return{facts:read};}
  async close(){}
 }
 const task=legacy.create({mainWindow:{isDestroyed:()=>false,isVisible:()=>true},systemScreenLocked:locked,r28WorkProgress:progress,
  dialog:{async showOpenDialog(){trace.push('select');return{canceled:!selected,filePaths:selected?[selected]:[]};},async showMessageBox(w,o){trace.push('approve');assert(o.message.includes(selected));assert(o.detail.includes('名称仅显示于当前本机结果'));if(swap)swap();return{response:approve?1:0};}},
  readonlyDshOptions:{modelCall(){throw Error('real model forbidden');},async forTask(id,kind,_deadline,_payload){trace.push('broker');assert.equal(kind,'list');return{modelCall(){throw Error(modelFault?'dsh_model_failed':'real model forbidden');},dispose:async f=>{trace.push('settle');assert(!f||Object.keys(f).every(k=>k==='count'));return{closed:true,text:'检查完成：仅持久化数量'};}};}}},
  {fs:{lstatSync:fs.lstatSync,realpathSync:fs.realpathSync,promises:{opendir:fs.promises.opendir},readFileSync(){throw Error('test forbids file bodies');}},ReadonlyBridge:FakeBridge,isRequestValid:valid,qq:()=>{throw Error('QQ forbidden');}});
 return{task,wire,trace,events,input:{text:'列出 E 盘作业文件夹内容',personaId:pid,requestId:'list-'+(++serial)}};
}
test('current-layer listing uses the native selected folder and count-only DSH wire; progress retains bounded local names',async()=>{
 const h=harness(),r=await h.task(h.input);assert.equal(r.ok,true,JSON.stringify(r));
 assert.equal(r.work_receipt.operation,'directory_list');assert.equal(r.work_receipt.facts.total,2);assert.equal(r.work_receipt.facts.count,1);
 assert.deepEqual(r.work_receipt.facts.entries.map(e=>e.name),['作业.txt','子目录']);
 assert.equal(h.wire[0].task.operation,'directory_count');assert(!JSON.stringify(h.wire).includes(target));
 assert.equal(h.events.at(-1).status,'completed');assert.equal(h.events.at(-1).result.facts.entries.length,2);
 assert(!r.text.includes('作业.txt'));assert.deepEqual(h.trace,['select','approve','broker','settle']);await h.task.close();
});
test('cancelled picker or native denial performs zero broker/model/tool work',async()=>{
 for(const opts of [{selected:null},{approve:false}]){const h=harness(opts),r=await h.task(h.input);assert.equal(r.ok,false);assert.equal(h.wire.length,0);assert(!h.trace.includes('broker'));await h.task.close();}
});
test('a changed directory identity after approval cannot produce success',async()=>{
 const t=path.join(own,'swapped');fs.mkdirSync(t);const h=harness({selected:t,swap(){fs.renameSync(t,t+'-old');fs.mkdirSync(t);}});
 const r=await h.task(h.input);assert.equal(r.ok,false);assert.equal(r.code,'directory_changed');assert(h.events.every(e=>e.status!=='completed'));await h.task.close();
});
test('listing never recurses or reads bytes, and explicitly reports truncation',async()=>{
 const t=path.join(own,'large');fs.mkdirSync(t);for(let i=0;i<102;i++)fs.writeFileSync(path.join(t,'file-'+i+'.txt'),'synthetic');
 const h=harness({selected:t}),r=await h.task(h.input);assert.equal(r.ok,true);assert.equal(r.work_receipt.facts.entries.length,100);assert.equal(r.work_receipt.facts.total,102);assert.equal(r.work_receipt.facts.truncated,true);await h.task.close();
});
test('directory facts reject injection paths, duplicates, unknown fields and unbound counts',()=>{
 const valid={count:1,total:1,entries:[{name:'<img onerror=bad>.txt',kind:'file'}],truncated:false};assert(facts.safeFacts(valid));
 for(const v of [{...valid,path:target},{...valid,count:2},{...valid,truncated:true},{...valid,entries:[{name:'..\\secret',kind:'file'}]},{...valid,entries:[{name:'file',kind:'command'}]},{...valid,total:2,entries:[{name:'A',kind:'file'},{name:'a',kind:'file'}]}])assert.equal(facts.safeFacts(v),null);
});
test('DSH runtime, model failure and directory failure retain different finite explanations',async()=>{
 for(const code of ['dsh_version_changed','dsh_runtime_pin_changed','dsh_spawn_failed','dsh_timeout','dsh_model_failed']){
  const h=harness({bridgeError:code}),r=await h.task(h.input);assert.equal(r.ok,false);assert.equal(r.code,code);assert(!r.error.includes('目录是否'));assert(h.events.every(e=>e.status!=='completed'));await h.task.close();
 }
});
test('natural proposals accept only directory_list kind and never accept a path or command',()=>{
 const router=require(path.join(desktop,'r26-dsh-router'));
 assert.equal(router.proposal({tool:'dsh.readonly',operation:'directory_list'}),'directory_list');
 for(const value of [{tool:'dsh.readonly',operation:'directory_list',path:target},{tool:'dsh.readonly',operation:'shell'},{tool:'dsh.readonly',operation:'directory_list',command:'dir'}])assert.equal(router.proposal(value),null);
 assert.equal(legacy.intent('不要列出文件夹内容'),null);assert.equal(legacy.intent('他说列出文件夹内容'),null);
});
test('expired original request fails before picker and approval',async()=>{
 const h=harness({valid:()=>false}),r=await h.task(h.input);assert.equal(r.ok,false);assert.equal(h.trace.length,0);assert.equal(h.wire.length,0);await h.task.close();
});
test('receipt and preload only publish verified local listing facts',()=>{
 const result=require(path.join(desktop,'r26-dsh-result'));
 assert.equal(result.receipt({ok:true,work_receipt:{executor:'DSH ACP + 主机只读工具',operation:'directory_list',facts:{count:1,total:1,entries:[{name:'a.txt',kind:'file'}],truncated:false},events:['approved','read_completed','completed']}}).facts.count,1);
 assert.equal(result.receipt({ok:true,work_receipt:{executor:'DSH ACP + 主机只读工具',operation:'directory_list',facts:{count:1},events:['approved','read_completed','completed']}}),null);
});
test('locked or unknown desktop state cannot even open the directory picker',async()=>{
 for(const locked of [true,null]){const h=harness({locked}),r=await h.task(h.input);assert.equal(r.ok,false);assert.deepEqual(h.trace,[]);await h.task.close();}
});
test('a failed model broker keeps its cause even when ACP reports a generic error',async()=>{
 const h=harness({modelFault:true}),r=await h.task(h.input);assert.equal(r.ok,false);assert.equal(r.code,'dsh_model_failed');assert.match(r.error,/模型请求失败/);await h.task.close();
});
test('actual existing work-host adapter binds directory_list grant but persists only count facts',async()=>{
 const vm=require('node:vm'),module={exports:{}},sent=[];
 const runtimeDesktop=fs.existsSync(path.join(desktop,'r24-dsh-runtime.json'))?desktop:path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r45-startup-log/stage/app/desktop');
 vm.runInNewContext(fs.readFileSync(path.join(desktop,'r24-work-host.js'),'utf8'),{module,__dirname:runtimeDesktop,require:n=>{
  if(n==='./r24-readonly-task')return{create:deps=>deps.readonlyDshOptions};
  if(n==='./r24-host-secret')return{token:'owned-secret'};
  if(n==='./dsh-readonly-bridge/reasoning-broker')return{createReasoningBroker:()=>({modelCall(){throw Error('no real model');},close(){}})};
  if(n==='node:fs'||n==='node:path')return require(n);throw Error(n);
 }});
 const options=module.exports.create({appDataDir:own,async requestApi(url,opts){const body=JSON.parse(opts.body);sent.push({url,body});return url.endsWith('/begin')?{ok:true,token:'owned-grant'}:{closed:true};}});
 const session=await options.forTask('a'.repeat(32),'list',Date.now()+10000,{personaId:pid,text:'列出文件夹内容',requestId:'owned-list'});await session.dispose({count:1});
 assert.equal(sent[0].body.operation,'directory_list');assert.equal(sent[0].body.target_id,'approved_directory');assert.deepEqual(sent[1].body.facts,{count:1});assert(!JSON.stringify(sent).includes('作业.txt'));
});
