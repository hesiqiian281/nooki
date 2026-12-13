'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),http=require('node:http');
const {spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/companion-ph1/r22-evidence-20261111');
const args=process.argv.slice(2),defaultResources=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r22-b-dsh/bundle/win-unpacked/resources'),engine=args[0]?path.resolve(args[0]):path.join(defaultResources,'engine');
const probeRoot=engine===path.join(root,'engine')?evidence:path.join(path.resolve(engine,'../../../..'),'verification');
fs.mkdirSync(probeRoot,{recursive:true});const stage=fs.mkdtempSync(path.join(probeRoot,'chain-'));
const modules=args[1]?path.resolve(args[1]):path.join(root,'desktop/b-work-trial');
const runtime=args[2]?path.resolve(args[2]):path.join(defaultResources,'b-work-runtime');
const fixtures=args[3]?path.resolve(args[3]):path.join(defaultResources,'work-fixtures');
const {ReadonlyTaskHost}=require(path.join(modules,'task-host.js'));
const {createExecutor}=require(path.join(modules,'model-broker.js'));
const config=JSON.parse(fs.readFileSync(path.join(path.dirname(engine),'b-work-executor.json')));
const profile=path.join(stage,'backend');fs.mkdirSync(profile);
if(engine===path.join(root,'engine')) {
  // Test bootstrap may read these exact frozen public files, never a role/key library.
  // Product package instead carries its own immutable copies.
}
const python=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r21-readonly-work/bundle/win-unpacked/resources/runtime/python.exe');
const env={};for(const key of ['SystemRoot','WINDIR','PATH','ComSpec','PATHEXT'])if(process.env[key])env[key]=process.env[key];
Object.assign(env,{HOME:profile,USERPROFILE:profile,APPDATA:profile,LOCALAPPDATA:profile,TEMP:profile,TMP:profile,PYTHONDONTWRITEBYTECODE:'1'});
const auth=crypto.randomBytes(32).toString('hex');
const child=spawn(python,['-I','-B',path.join(root,'scripts/offline-b-work-server.py'),engine,profile],{cwd:engine,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
let stdout='',stderr='',ready;child.stdout.on('data',b=>{stdout+=b;for(const line of stdout.split('\n'))try{const value=JSON.parse(line);if(value.kind==='ready')ready=value;}catch{}});child.stderr.on('data',b=>{stderr+=b;});
const ended=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
child.stdin.write(JSON.stringify({schema:1,auth,dataRoot:profile})+'\n');
async function request(route,value){return new Promise((resolve,reject)=>{
  const body=value===undefined?null:JSON.stringify(value);const call=http.request({host:'127.0.0.1',port:ready.port,path:route,method:body?'POST':'GET',agent:false,headers:{'x-n1-auth':auth,...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{})}},res=>{let text='';res.on('data',b=>text+=b);res.on('error',reject);res.on('end',()=>{try{const value=JSON.parse(text);res.statusCode===200?resolve(value):reject(Error(value.error));}catch(e){reject(e);}});});call.setTimeout(10000,()=>call.destroy());call.on('error',reject);call.end(body);
});}
async function main(){
  const end=Date.now()+30000;while(!ready){if(child.exitCode!==null)throw Error('offline_backend_exited');if(Date.now()>end)throw Error('offline_backend_timeout');await new Promise(r=>setTimeout(r,60));}
  const state=await request('/state');assert.equal(state.keyReady,false);assert.equal(state.revision,'ph1-r22-b-dsh-controlled');
  await request('/credential',{key:'offline-placeholder-not-a-real-key'});
  const chat=await request('/chat',{text:'今天桌角的光很好看'});assert.equal(chat.rows.at(-1).content,'接住了，这是离线假运输');
  const text='帮我看看样例需求文档，还有哪些地方没明确';
  const route=await request('/chat',{text});assert.equal(route.workProposal.resourceId,'requirements');
  const host=new ReadonlyTaskHost({directory:path.join(stage,'work'),resources:fixtures,confirm:async()=>true,
    executorOptions:{...config,runtime},executorFactory:options=>createExecutor(options,request)});
  const source=host.prepare(text);assert(host.claim(source,text));assert(!host.claim(source,text));
  const id=host.intake(source,text,route.workProposal).taskId;await host.approve(id);await host.idle();
  const work=host.state();assert.equal(work.tasks[0].phase,'completed',JSON.stringify(work.tasks[0].result));
  assert.deepEqual(await host.shutdown(),{managedExecutors:0,managedRunners:0});
  const captures=JSON.parse(fs.readFileSync(path.join(profile,'httpx-payloads.synthetic.json')));assert.equal(captures.length,4);
  assert.equal(captures[0].thinking.type,'enabled');assert.equal(captures[0].reasoning_effort,'max');
  assert(captures.slice(2).every(p=>p.thinking.type==='disabled'&&p.max_tokens===8192));
  assert(!JSON.stringify(captures.slice(2)).includes(state.persona));assert(!JSON.stringify(captures).includes('offline-placeholder-not-a-real-key'));
  await request('/credential',{key:''});child.stdin.end();
  let timer;let exit;try{exit=await Promise.race([ended,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('shutdown_timeout')),10000);})]);}finally{clearTimeout(timer);}
  assert.equal(exit.code,0);
  const result={stage,chatCalls:1,routeCalls:1,dshCalls:2,httpxFakePosts:4,realSupplierCalls:0,realCredentialReads:0,work:work.tasks[0],exit};
  fs.writeFileSync(path.join(stage,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({stage,posts:4,completed:true,exit:0}));
}
main().catch(error=>{fs.writeFileSync(path.join(stage,'failure.json'),JSON.stringify({code:error.message,stack:error.stack}));console.error(error.stack);process.exitCode=1;}).finally(async()=>{if(child.exitCode===null){child.stdin.end();let timer;await Promise.race([ended,new Promise(r=>{timer=setTimeout(r,6000);})]);clearTimeout(timer);if(child.exitCode===null)child.kill();}fs.writeFileSync(path.join(stage,'backend.stdout.log'),stdout);fs.writeFileSync(path.join(stage,'backend.stderr.log'),stderr);});
