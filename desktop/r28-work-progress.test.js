'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {create}=require('./r28-work-progress');
const safe=(operation='qq_process',facts={running:true})=>({ok:true,work_receipt:{executor:'DSH ACP + 主机只读工具',operation,facts,events:['approved','read_completed','completed']}});
test('actual host events only, default folded, no thought/raw error projection',()=>{
 const events=[],host=create({currentPersona:()=> 'p_12345678',onEvent:v=>events.push(v),now:()=>10});
 const h=host.begin({personaId:'p_12345678',requestId:'r1',operation:'qq_process',thought:'PRIVATE_THOUGHT_CANARY'});
 assert(h);assert(host.advance(h,'model_request'));assert(host.advance(h,'model_returned'));
 assert(!host.advance(h,'agent_thought_chunk'));assert(!host.advance(h,'completed'));
 assert(host.complete(h,safe()));assert.equal(events.at(-1).status,'completed');assert.equal(events.at(-1).collapsed,true);
 assert.equal(events.at(-1).calls,1);assert(!JSON.stringify(events).includes('PRIVATE_THOUGHT_CANARY'));
 assert.match(events.at(-1).result.narrative,/不能据此推断已登录/);
 assert(!host.advance(h,'reading'));
});
test('forged handles, wrong role and fabricated completion have no effect',()=>{
 let pid='p_12345678';const host=create({currentPersona:()=>pid});
 assert.equal(host.begin({personaId:'p_87654321',requestId:'r',operation:'qq_process'}),null);
 const h=host.begin({personaId:pid,requestId:'r',operation:'directory_count'});
 assert(!host.advance({id:h.id},'approved'));assert(!host.complete(h,safe()));
 assert(!host.complete(h,{ok:true,work_receipt:{operation:'directory_count',facts:{count:6},events:['completed']}}));
 pid='p_87654321';assert(!host.advance(h,'reading'));assert.deepEqual(host.list(pid),[]);
});
test('model call bound, unknown terminal, exact read facts survive narrative',()=>{
 const host=create({currentPersona:()=> 'p_12345678'}),h=host.begin({personaId:'p_12345678',requestId:'r',operation:'directory_count'});
 assert(host.advance(h,'model_request'));assert(host.advance(h,'model_request'));assert(!host.advance(h,'model_request'));
 assert(host.complete(h,safe('directory_count',{count:7})));assert.equal(host.list('p_12345678')[0].result.facts.count,7);
 const h2=host.begin({personaId:'p_12345678',requestId:'r2',operation:'qq_process'});host.advance(h2,'unknown');assert(!host.complete(h2,safe()));
});
