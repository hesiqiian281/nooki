'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert'),{spawn}=require('child_process');
const root=path.resolve(__dirname,'..'),{ReadonlyBridge}=require('../desktop/dsh-readonly-bridge'),{createReasoningBroker}=require('../desktop/dsh-readonly-bridge/reasoning-broker'),{postLoopback,createLifecycle}=require('../desktop/full-trial-model-lifecycle');
async function main(){
 const directory=path.join(root,'.runtime-cache/real-broker-dsh-fake-'+crypto.randomUUID());fs.mkdirSync(directory);
 const token=crypto.randomBytes(32).toString('hex'),taskId=crypto.randomBytes(16).toString('hex'),life=createLifecycle();
 const python=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r21-readonly-work/bundle/win-unpacked/resources/runtime/python.exe');
 const child=spawn(python,['-B',path.join(__dirname,'full-trial-broker-fixture.py')],{cwd:root,env:{SystemRoot:process.env.SystemRoot,PYTHONIOENCODING:'utf-8'},windowsHide:true,stdio:['pipe','pipe','pipe']});life.attach(child);
 let port;const ready=new Promise((resolve,reject)=>{let buf='';const timer=setTimeout(()=>reject(Error('ready_timeout')),15000);child.stdout.on('data',b=>{buf+=b;const line=buf.split('\n')[0];try{const v=JSON.parse(line);if(v.kind==='ready'){port=v.port;clearTimeout(timer);resolve();}}catch{}});child.once('exit',()=>{clearTimeout(timer);reject(Error('broker_exit'));});child.stderr.on('data',b=>process.stderr.write(b));});
 child.stdin.write(JSON.stringify({schema:1,approved:true,dataRoot:path.join(directory,'broker'),auth:token,permit:{approval_id:taskId,calls:2,ceiling_cny:10,expires_at:Date.now()/1000+120,provider:'https://api.deepseek.com',model:'deepseek-flash'}})+'\n');
 let replay;
 try{await ready;await postLoopback(port,'/credential',token,{key:'fixture-never-real'});replay=createReasoningBroker({taskId,sessionId:'fixture-session',transport:p=>life.track(()=>postLoopback(port,'/work/model',token,{payload:p}))});
 const config=JSON.parse(fs.readFileSync(path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r22-b-dsh/bundle/win-unpacked/resources/b-work-executor.json'),'utf8'));let reads=0;
 const home=path.join(directory,'dsh');const e=new ReadonlyBridge({...config,node:'D:\\chengku2\\node\\node.exe',home,resources:home,runtime:path.join(root,'desktop/dsh-readonly-bridge/runtime'),executeTool:async()=>{reads++;return{running:true};},modelCall:replay.modelCall});
 const result=await e.run({id:taskId,deadline:Date.now()+45000,operation:'qq_process'},{id:'synthetic_target'},{check:()=>true});assert.equal(reads,1);assert.equal(result.facts.running,true);assert.equal(e.closed,true);
 const ledger=JSON.parse(fs.readFileSync(path.join(directory,'broker/ledger.json'),'utf8'));assert.equal(ledger.rows.length,2);assert(ledger.rows.every(r=>r.status==='settled'));assert(!JSON.stringify(ledger).includes('fixture-private'));console.log(JSON.stringify({actualPythonBroker:true,actualDsh:true,fakeOfficialHTTP:true,toolReads:reads,settled:ledger.rows.length,directory}));
 }finally{replay?.close();await life.close();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
