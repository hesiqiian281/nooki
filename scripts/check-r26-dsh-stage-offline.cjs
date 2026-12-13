const path=require('node:path'),assert=require('node:assert/strict');
const base=path.resolve('.runtime-cache/companion-ph1/candidate-ph1-r26-natural-capabilities/stage/app/desktop');
const bridgePath=require.resolve(path.join(base,'dsh-readonly-bridge'));
let reads=0,approvals=0,calls=0;
require.cache[bridgePath]={id:bridgePath,filename:bridgePath,loaded:true,exports:{ReadonlyBridge:class{
 constructor(options){this.options=options;}
 async run(task,target,permit){calls++;assert(permit.check());return{facts:await this.options.executeTool({permit,signal:{aborted:false}})};}
 async close(){}
}}};
const legacy=require(path.join(base,'r24-readonly-task'));
const win={isDestroyed:()=>false,isVisible:()=>true};
let persona='p_12345678';
const bridge=require(path.join(base,'r26-dsh-chat-bridge')).create({currentPersonaId:()=>persona,legacyIntent:legacy.intent,
 createLegacy:adapters=>legacy.create({mainWindow:win,dialog:{showMessageBox:async()=>{approvals++;return{response:1};}},readonlyDshOptions:{modelCall:()=>{throw Error('no real model');},forTask:async(id,kind,deadline,input)=>{assert.equal(input.personaId,persona);assert.equal(input.requestId,'real-shape-test');assert.equal(input.naturalSourceRequired,true);return{modelCall:()=>{throw Error('no real model');},dispose:async()=>({closed:true})};}}}, {...adapters,qq:async()=>{reads++;return true;}})});
(async()=>{const input={text:'能确认一下企鹅客户端是否还活着吗',persona_id:persona,request_id:'real-shape-test'};assert(bridge.setCurrent(input));const proposed=bridge.observe(input,{ok:true,text:'请确认',dsh_proposal:{kind:'qq_process'}});assert.equal(proposed.capability.status,'pending');assert.equal(reads,0);const done=await bridge.decide({proposalId:proposed.capability.proposalId,personaId:persona,decision:'approve'});assert.equal(done.capability.status,'completed');assert.equal(approvals,1);assert.equal(reads,1);assert.equal(calls,1);assert.match(done.capability.detail,/不能据此推断/);assert.equal((await bridge.decide({proposalId:proposed.capability.proposalId,personaId:persona,decision:'approve'})).capability.status,'expired');await bridge.close();console.log('actual candidate task adapter + mocked DSH transport passed; real API/QQ/process reads 0');})().catch(e=>{console.error(e);process.exitCode=1;});
