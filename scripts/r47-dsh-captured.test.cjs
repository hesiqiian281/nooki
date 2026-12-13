'use strict';
// Test fixture compiled next to the frozen R47 modules by the strict runner.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const captures=JSON.parse(fs.readFileSync(process.env.R47_SYNTHETIC_CAPTURE,'utf8'));
const own=path.dirname(process.env.R47_SYNTHETIC_CAPTURE),target=path.join(own,'selected');
fs.mkdirSync(target);fs.writeFileSync(path.join(target,'合成文件.txt'),'owned fixture; body must not be read');fs.mkdirSync(path.join(target,'合成子目录'));
const legacy=require('./r24-readonly-task'),natural=require('./r26-dsh-chat-bridge');
function fixture(capture){
 const trace=[],forwarded=[];let reads=0;
 class FakeExecutor{
  constructor(options){this.options=options;}
  async run(task,resource,permit){trace.push('fake-executor');assert(permit.check());assert(!JSON.stringify({task,resource}).includes(target));return{facts:await this.options.executeTool({permit,signal:{aborted:false}})};}
  async close(){trace.push('fake-close');}
 }
 const persona=capture.input.persona_id;
 const bridge=natural.create({currentPersonaId:()=>persona,legacyIntent:legacy.intent,createLegacy:adapters=>legacy.create({
  mainWindow:{isDestroyed:()=>false,isVisible:()=>true},systemScreenLocked:false,
  dialog:{async showOpenDialog(){trace.push('native-select');return{canceled:false,filePaths:[target]};},async showMessageBox(){trace.push('native-approve');return{response:1};}},
  readonlyDshOptions:{modelCall(){throw Error('real model forbidden');},async forTask(id,kind,deadline,payload){trace.push('broker');
   assert.deepEqual(Object.keys(payload).sort(),['naturalSourceRequired','personaId','r28ProgressHandle','requestId','text']);
   assert.equal(payload.r28ProgressHandle,undefined); // no fake progress owner installed
   assert.equal(payload.text,capture.input.text);assert.equal(payload.requestId,capture.input.request_id);assert.equal(payload.naturalSourceRequired,true);
   forwarded.push({...payload});return{modelCall(){throw Error('real model forbidden');},dispose:async facts=>{trace.push('settle');assert.deepEqual(Object.keys(facts),kind==='qq'?['running']:['count']);return{closed:true};}};
  }}},{...adapters,ReadonlyBridge:FakeExecutor,qq:async()=>{reads++;return true;},
   fs:{lstatSync:fs.lstatSync,realpathSync:fs.realpathSync,promises:{opendir:fs.promises.opendir},readFileSync(){throw Error('file body forbidden');}}})});
 return{bridge,trace,forwarded,reads:()=>reads};
}
for(const capture of captures){
 const kind=capture.result.dsh_proposal?.kind||'plain-chat';
 test('actual Python capture -> original R47 natural bridge -> original limited entry: '+kind,async()=>{
  const f=fixture(capture);assert(f.bridge.setCurrent(capture.input));
  const offered=f.bridge.observe(capture.input,capture.result);assert.equal(f.trace.length,0);
  if(kind==='plain-chat'){assert.equal(offered.capability,undefined);assert.equal(f.reads(),0);await f.bridge.close();return;}
  assert.equal(offered.capability.status,'pending');
  const decision={proposalId:offered.capability.proposalId,personaId:capture.input.persona_id,decision:'approve'};
  const done=await f.bridge.decide(decision);assert.equal(done.capability.status,'completed',JSON.stringify(done));
  assert.equal(f.trace.filter(s=>s==='native-approve').length,1);assert.equal(f.trace.filter(s=>s==='fake-executor').length,1);
  assert.equal(f.trace.filter(s=>s==='native-select').length,kind==='qq_process'?0:1);assert.equal(f.reads(),kind==='qq_process'?1:0);
  assert.equal(f.forwarded.length,1);assert(!JSON.stringify(f.forwarded).includes('messages'));
  assert.equal((await f.bridge.decide(decision)).capability.status,'expired');assert.equal(f.forwarded.length,1);
  fs.writeFileSync(path.join(own,kind+'-flow.json'),JSON.stringify({scope:'synthetic_captured_reply_fake_executor',trace:f.trace,forwarded:f.forwarded,result:done}));
  await f.bridge.close();
 });
}
