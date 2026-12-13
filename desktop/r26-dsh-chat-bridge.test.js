'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {create}=require('./r26-dsh-chat-bridge');
function fixture(){
 let persona='p_12345678',calls=0,adapters;
 const legacy=async payload=>{calls++;assert.equal(adapters.resolveIntent(payload),'qq');assert.ok(adapters.isRequestValid(payload));return {ok:true,work_receipt:{executor:'DSH ACP + 主机只读工具',operation:'qq_process',facts:{running:false},events:['approved','read_completed','completed']}};};
 legacy.cancel=async()=>{};legacy.close=async()=>{};
 const bridge=create({currentPersonaId:()=>persona,legacyIntent:()=>null,createLegacy:a=>{adapters=a;return legacy;}});
 const payload={persona_id:persona,request_id:'owned-1',text:'替我确定QQ还在后台吗'};
 const offer=()=>{bridge.setCurrent(payload);return bridge.observe(payload,{ok:true,text:'原正常回复',dsh_proposal:{kind:'qq_process'}});};
 return {bridge,payload,offer,changePersona:()=>{persona='p_87654321';},calls:()=>calls};
}
test('observe is inert and never exposes private ticket object; decide executes once',async()=>{
 const f=fixture(),out=f.offer();assert.equal(f.calls(),0);assert.equal(out.capability.status,'pending');assert.equal(out.dsh_proposal,undefined);
 const input={proposalId:out.capability.proposalId,personaId:f.payload.persona_id,decision:'approve'};
 const done=await f.bridge.decide(input);assert.equal(done.capability.status,'completed');assert.equal(f.calls(),1);assert.equal(done.summaryContext,undefined);assert.equal(done.progress,undefined);assert.equal(f.bridge.takeSummary(input.proposalId).progress.collapsed,true);assert.equal(f.bridge.takeSummary(input.proposalId),null);
 assert.equal((await f.bridge.decide(input)).capability.status,'expired');assert.equal(f.calls(),1);
});
test('late response and missing before-request capture cannot create UI approval',()=>{
 const f=fixture();assert.equal(f.bridge.observe(f.payload,{ok:true,dsh_proposal:{kind:'qq_process'}}).capability,undefined);
 f.bridge.setCurrent(f.payload);f.bridge.setCurrent({...f.payload,request_id:'owned-2'});
 assert.equal(f.bridge.observe(f.payload,{ok:true,dsh_proposal:{kind:'qq_process'}}).capability,undefined);
});
test('persona change and cancellation do not call executor',async()=>{
 const f=fixture(),out=f.offer();f.changePersona();assert.equal((await f.bridge.decide({proposalId:out.capability.proposalId,personaId:f.payload.persona_id,decision:'approve'})).capability.status,'expired');assert.equal(f.calls(),0);
 const g=fixture(),p=g.offer();assert.equal((await g.bridge.decide({proposalId:p.capability.proposalId,personaId:g.payload.persona_id,decision:'cancel'})).capability.status,'cancelled');assert.equal(g.calls(),0);
});
test('extra model args, invalid operation, attachments and malformed failure ignored',()=>{
 for(const proposed of [{kind:'delete'},{kind:'qq_process',path:'C:\\private'}]){const f=fixture();f.bridge.setCurrent(f.payload);assert.equal(f.bridge.observe(f.payload,{ok:true,dsh_proposal:proposed}).capability,undefined);}
 const f=fixture();assert.equal(f.bridge.setCurrent({...f.payload,attachments:['file']}),false);assert.equal(f.bridge.observe(f.payload,{ok:true,dsh_proposal:{kind:'qq_process'}}).capability,undefined);
});
test('unknown namespace returns null; forged namespaced id is expired',async()=>{
 const f=fixture();assert.equal(await f.bridge.decide({proposalId:'reminder-123'}),null);
 assert.equal((await f.bridge.decide({proposalId:'dsh-00000000-0000-0000-0000-000000000000'})).capability.status,'expired');
});
test('closing invalidates pending action without executing',async()=>{
 const f=fixture(),out=f.offer();await f.bridge.close();assert.equal((await f.bridge.decide({proposalId:out.capability.proposalId,personaId:f.payload.persona_id,decision:'approve'})).capability.status,'expired');assert.equal(f.calls(),0);
});

test('frozen capability UI schema and invalid decision is unknown not fake success',async()=>{
 const f=fixture(),out=f.offer();
 assert.deepEqual(Object.keys(out.capability).sort(),['detail','expiresAt','personaId','proposalId','status','title']);
 assert.equal(out.capability.title,'电脑检查');assert.equal(out.capability.personaId,f.payload.persona_id);
 const response=await f.bridge.decide({proposalId:out.capability.proposalId,personaId:f.payload.persona_id,decision:'execute'});
 assert.equal(response.ok,true);assert.equal(response.capability.status,'unknown');assert.equal(f.calls(),0);
});

test('post-dispatch throw invalid evidence and negative receipt are unknown and never invite retry',async()=>{
 for(const mode of ['throw','invalid','negative']){
  let calls=0;
  const legacy=async()=>{calls++;if(mode==='throw')throw Error('after remote call');return mode==='invalid'?{ok:true}:{ok:false};};
  legacy.cancel=async()=>{};legacy.close=async()=>{};
  const persona='p_12345678',bridge=create({createLegacy:()=>legacy,currentPersonaId:()=>persona,legacyIntent:()=>null});
  const payload={persona_id:persona,request_id:'run-'+mode,text:'确认一下QQ情况'};
  bridge.setCurrent(payload);const offered=bridge.observe(payload,{ok:true,dsh_proposal:{kind:'qq_process'}});
  const result=await bridge.decide({proposalId:offered.capability.proposalId,personaId:persona,decision:'approve'});
  assert.equal(calls,1);assert.equal(result.capability.status,'unknown');assert.match(result.capability.detail,/可能已发生.*费用/);assert.match(result.capability.detail,/不要重复提交/);assert.doesNotMatch(result.capability.detail,/重新提出|没有执行/);
 }
});
test('cancellation during in-flight execution does not claim nothing happened',async()=>{
 let release,entered;const started=new Promise(resolve=>{entered=resolve;});
 const legacy=async()=>{entered();await new Promise(resolve=>{release=resolve;});return {ok:false};};
 legacy.cancel=async()=>{release();};legacy.close=async()=>{};
 const persona='p_12345678',bridge=create({createLegacy:()=>legacy,currentPersonaId:()=>persona,legacyIntent:()=>null});
 const payload={persona_id:persona,request_id:'cancel-inflight',text:'确认QQ情况'};
 bridge.setCurrent(payload);const offered=bridge.observe(payload,{ok:true,dsh_proposal:{kind:'qq_process'}});
 const running=bridge.decide({proposalId:offered.capability.proposalId,personaId:persona,decision:'approve'});
 await started;await bridge.invalidate();const result=await running;
 assert.equal(result.capability.status,'cancelled');assert.match(result.capability.detail,/此前可能已发生/);assert.match(result.capability.detail,/不要重复提交/);assert.doesNotMatch(result.capability.detail,/没有执行|没有发起/);
});
