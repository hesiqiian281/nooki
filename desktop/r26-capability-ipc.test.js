'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {registerIpc,capability}=require('./r26-capability-ipc');
const PID='p_12345678';
function setup(response){const calls=[],handlers={};registerIpc({handle:(k,v)=>handlers[k]=v},{isTrustedMainFrame:e=>e===1,requestApi:async(...args)=>{calls.push(args);return typeof response==='function'?response(...args):response;}});return {calls,handlers};}
test('strict trusted-frame request schemas and fixed endpoint',async()=>{
 const {calls,handlers:h}=setup({ok:true,capability:{status:'cancelled',personaId:PID}});
 assert.equal((await h['app:capability-decision'](0,{proposalId:'a',personaId:PID,decision:'approve'})).ok,false);
 assert.equal((await h['app:capability-decision'](1,{proposalId:'a',personaId:PID,decision:'approve',path:'C:/'})).ok,false);
 assert.equal((await h['app:capability-decision'](1,{proposalId:'a',personaId:PID,decision:'cancel'})).ok,true);
 assert.equal(calls.length,1);assert.equal(calls[0][0],'/app/api/capability/decision');assert.equal(calls[0][1].method,'POST');
});
test('capability drops hidden payloads and rejects wrong role',()=>{
 const r=capability({status:'completed',personaId:PID,detail:'done',reasoning:'secret',key:'secret'},PID);assert.equal('reasoning' in r,false);assert.equal('key' in r,false);
 assert.equal(capability({status:'completed',personaId:'p_87654321'},PID),null);
});
test('inbox strict items, no arbitrary routes or cross-role content',async()=>{
 const {calls,handlers:h}=setup({ok:true,items:[{id:'r1',personaId:PID,text:'read',dueAt:1,status:'pending',raw:'secret'}]});
 assert.equal((await h['app:daily-inbox'](1,'../../secret')).ok,false);
 const r=await h['app:daily-inbox'](1,PID);assert.equal(r.ok,true);assert.equal('raw' in r.items[0],false);assert.equal(calls[0][0],'/app/api/daily-inbox?persona_id='+PID);
 const bad=setup({ok:true,items:[{id:'r1',personaId:'p_87654321',text:'private',dueAt:1,status:'pending'}]});assert.equal((await bad.handlers['app:daily-inbox'](1,PID)).ok,false);
});
test('ack requires matched positive business receipt; exceptions sanitized without retry',async()=>{
 const a=setup({ok:true,id:'other',acknowledged:true});assert.equal((await a.handlers['app:daily-ack'](1,{personaId:PID,id:'r1'})).ok,false);
 const b=setup(()=>{throw Error('secret');});const r=await b.handlers['app:daily-ack'](1,{personaId:PID,id:'r1'});assert.equal(r.ok,false);assert.equal(JSON.stringify(r).includes('secret'),false);assert.equal(b.calls.length,1);
});

test('string-shaped arrays cannot pass schema coercion',async()=>{
 const {calls,handlers:h}=setup({ok:true});
 assert.equal((await h['app:capability-decision'](1,{proposalId:['a'],personaId:PID,decision:'approve'})).ok,false);
 assert.equal((await h['app:daily-ack'](1,{personaId:[PID],id:'r1'})).ok,false);
 assert.equal(calls.length,0);
});

test('optional DSH decision runs only after guards and never falls back after error',async()=>{
 const h={};let local=0,network=0;
 registerIpc({handle:(k,v)=>h[k]=v},{isTrustedMainFrame:e=>e===1,r26DshDecision:async()=>{local++;throw Error('uncertain');},requestApi:async()=>{network++;}});
 const p={proposalId:'ticket',personaId:PID,decision:'approve'};
 await h['app:capability-decision'](0,p);assert.equal(local,0);
 assert.equal((await h['app:capability-decision'](1,p)).ok,false);assert.equal(local,1);assert.equal(network,0);
 assert.equal(capability({status:'unknown',personaId:PID},PID).status,'unknown');
});
