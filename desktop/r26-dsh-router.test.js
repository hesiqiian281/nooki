'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { create, proposal } = require('./r26-dsh-router');
const { progress, receipt } = require('./r26-dsh-result');
function fixture() {
  let time=100, current={ channel:'desktop',actor:'local-user',personaId:'p_12345678',requestId:'req1',text:'我不确定QQ是不是还在后台 你帮我确认下' };
  const router=create({currentSource:()=>current,now:()=>time,ttlMs:1000});
  const ticket=()=>router.offer(router.capture(current),{tool:'dsh.readonly',operation:'qq_process'});
  const ok={ok:true,text:'UNVERIFIED WORDING',work_receipt:{executor:'DSH ACP + 主机只读工具',operation:'qq_process',facts:{running:true,secret:'never'},events:['approved','read_completed','completed'],reasoning:'hidden'}};
  return {router,ticket,ok,get source(){return current;},change:v=>{current={...current,...v};},expire:()=>{time=1100;}};
}
test('natural proposal does not require trigger phrases; only two operation schemas',()=>{
 const f=fixture(), t=f.ticket();assert.equal(f.router.describe(t).operation,'qq_process');
 for(const p of [{tool:'shell',operation:'qq_process'},{tool:'dsh.readonly',operation:'delete'},{tool:'dsh.readonly',operation:'directory_count',path:'C:\\private'}])assert.equal(proposal(p),null);
});
test('forged or serialized tickets and payloads have no authority',async()=>{
 const f=fixture(),t=f.ticket();assert.equal(f.router.resolveIntent({text:f.source.text}),null);
 assert.equal((await f.router.dispatch({...t},()=>{throw Error('must not call');})).status,'rejected');
});
test('host-bound payload preserves original user text and is consumed once',async()=>{
 const f=fixture(),t=f.ticket();let payload;
 const out=await f.router.dispatch(t,async p=>{payload=p;assert.equal(p.text,f.source.text);assert.equal(f.router.resolveIntent(p),'qq');assert.ok(f.router.isRequestValid(p));return f.ok;});
 assert.equal(out.status,'completed');assert.equal(f.router.resolveIntent(payload),null);assert.ok(f.router.isRoutedPayload(payload));assert.equal(f.router.isRequestValid(payload),false);
 assert.equal((await f.router.dispatch(t,()=>f.ok)).status,'rejected');
 assert.ok(!JSON.stringify(out).includes('secret'));assert.ok(!JSON.stringify(out).includes('UNVERIFIED'));assert.ok(!JSON.stringify(out).includes('hidden'));
});
test('persona, actor, text, request and channel changes invalidate the request',async()=>{
 for(const change of [{personaId:'p_87654321'},{actor:'other'},{text:'changed'},{requestId:'req2'},{channel:'qq'}]){
  const f=fixture(),t=f.ticket();f.change(change);assert.equal((await f.router.dispatch(t,()=>f.ok)).status,'rejected');
 }
});
test('expiry cancellation and close do not execute or accept late success',async()=>{
 const f=fixture(),t=f.ticket();f.expire();assert.equal((await f.router.dispatch(t,()=>f.ok)).status,'rejected');
 const g=fixture(),u=g.ticket();const result=await g.router.dispatch(u,async()=>{g.router.cancel();return g.ok;});assert.equal(result.status,'cancelled');
 const h=fixture();h.router.close();assert.equal(h.router.capture(h.source),null);
});
test('denial errors and unverified completion never become success',async()=>{
 for(const response of [{ok:false},{ok:true},{ok:true,work_receipt:{executor:'other',operation:'qq_process',facts:{running:true},events:['completed']}}]){
  const f=fixture();assert.equal((await f.router.dispatch(f.ticket(),()=>response)).ok,false);
 }
 const f=fixture();assert.deepEqual(await f.router.dispatch(f.ticket(),()=>{throw Error('secret failure');}),{ok:false,status:'failed'});
});
test('different operation evidence cannot satisfy requested operation',async()=>{
 const f=fixture(),result={ok:true,work_receipt:{executor:'DSH ACP + 主机只读工具',operation:'directory_count',facts:{count:3},events:['completed']}};
 assert.equal((await f.router.dispatch(f.ticket(),()=>result)).status,'invalid_receipt');
});
test('progress defaults collapsed and drops reasoning or unknown text',()=>{
 assert.deepEqual(progress(['approved',{reasoning:'private'},'secret token','running']),{collapsed:true,items:[{phase:'approved',label:'已批准'},{phase:'running',label:'正在检查'}]});
});
test('receipt has only bounded verified fact and explicit no-reasoning persistence',()=>{
 const f=fixture(),r=receipt(f.ok);assert.equal(r.persistReasoning,false);assert.equal(r.chatHistory,'final_facts_only');assert.match(r.summaryContext,/不能据此推断已登录/);
 for(const count of [-1,10001,NaN,3.2,'3'])assert.equal(receipt({ok:true,work_receipt:{executor:'DSH ACP + 主机只读工具',operation:'directory_count',facts:{count},events:['completed']}}),null);
});
test('a newly captured same request invalidates stale earlier proposal',async()=>{
 const f=fixture(),a=f.ticket(),b=f.ticket();assert.equal((await f.router.dispatch(a,()=>f.ok)).status,'rejected');assert.equal((await f.router.dispatch(b,()=>f.ok)).status,'completed');
});

test('dispatch matches actual R24 forTask camelCase input contract',async()=>{
 const f=fixture();
 const out=await f.router.dispatch(f.ticket(),async input=>{
  // Exact R24 r24-work-host.js forTask context consumption; no provider call.
  const context={persona_id:input.personaId||'',user_text:input.text,request_id:input.requestId,natural_source_required:input.naturalSourceRequired === true};
  assert.deepEqual(context,{persona_id:f.source.personaId,user_text:f.source.text,request_id:f.source.requestId,natural_source_required:true});
  assert.deepEqual(Object.keys(input).sort(),['naturalSourceRequired','personaId','requestId','text']);
  assert.equal(input.naturalSourceRequired,true);
  assert.ok(Object.isFrozen(input));
  assert.throws(()=>{input.naturalSourceRequired=false;},TypeError);
  return f.ok;
 });
 assert.equal(out.status,'completed');
});
