'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert');
const {ReadonlyBridge}=require('../desktop/dsh-readonly-bridge');
const root=path.resolve(__dirname,'..');
async function main(operation){
 const config=JSON.parse(fs.readFileSync(path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r22-b-dsh/bundle/win-unpacked/resources/b-work-executor.json'),'utf8'));
 const home=path.join(root,'.runtime-cache/dsh-narrow-offline-'+crypto.randomUUID());
 let calls=0,reads=0;
 const target='opaque_qq_1',id=crypto.randomBytes(16).toString('hex');
 const e=new ReadonlyBridge({...config,node:'D:\\chengku2\\node\\node.exe',home,resources:home,runtime:path.join(root,'desktop/dsh-readonly-bridge/runtime'),executeTool:async()=>{reads++;return operation==='qq_process'?{running:true}:{count:7};},modelCall:async()=>{calls++;return {message:calls===1?{content:'',tool_calls:[{id:'call_1',type:'function',function:{name:'whale_read_resource',arguments:JSON.stringify({resourceId:target})}}]}:{content:JSON.stringify({schema:1,taskId:id,status:'completed',summary:'QQ running'})},finish:calls===1?'tool_calls':'stop',usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}};}});
 const result=await e.run({id,deadline:Date.now()+45000,operation},{id:target,file:path.join(home,'opaque-target'),sha256:'unused'}, {check:()=>true});
 assert.equal(reads,1);assert.equal(calls,2);assert.deepEqual(result.facts,operation==='qq_process'?{operation,running:true}:{operation,count:7});assert.equal(e.closed,true);
 console.log(JSON.stringify({actualDsh:true,fakeModel:true,syntheticTool:true,calls,reads,closed:e.closed,home}));
}
main('qq_process').then(()=>main('directory_count')).catch(e=>{console.error(e.stack,e.diagnostic);process.exitCode=1;});
