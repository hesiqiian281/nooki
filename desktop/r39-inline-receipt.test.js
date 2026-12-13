'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {capability,registerIpc}=require('./r26-capability-ipc'),{create}=require('../ui/r26-capabilities');
const A='p_12345678',B='p_87654321';
class Element{
 constructor(tag){this.tag=tag;this.children=[];this.ownText='';this.events={};this.isConnected=true;this.disabled=false;}
 get textContent(){return this.ownText+this.children.map(e=>e.textContent||'').join('');}
 set textContent(v){this.ownText=String(v);this.children=[];}
 set innerHTML(_){throw Error('HTML injection forbidden');}
 append(...els){this.children.push(...els);}replaceChildren(...els){this.ownText='';this.children=els;}
 addEventListener(n,f){this.events[n]=f;}click(){return this.events.click?.();}
}
const doc={createElement:t=>new Element(t)},flush=()=>new Promise(r=>setImmediate(r));
const pending={status:'pending',personaId:A,proposalId:'owned',expiresAt:200,title:'提醒',detail:'确认后才会保存；不发送QQ。'};
test('finite receipt lead keeps original hard fields and never supplies authorization',()=>{
 for(const status of ['completed','cancelled']){const input={status,personaId:A,title:'主机标题',detail:'原硬字段',receiptLead:'嗯，',confirmed:true,fee:'fake',reasoning:'hidden'};
  const out=capability(input,A);assert.equal(out.receiptLead,'嗯，');assert.equal(out.detail,input.detail);assert.equal(out.status,status);assert.equal(out.confirmed,undefined);assert.equal(out.fee,undefined);assert.equal(out.reasoning,undefined);}
});
test('pending errors expiry and uncertainty never inherit model connector',()=>{
 for(const status of ['pending','failed','expired','unknown']){const input={...pending,status,receiptLead:'嗯，'};const out=capability(input,A);assert(out);assert.equal(out.receiptLead,undefined);assert.equal(out.status,status);assert.equal(out.detail,input.detail);}
});
test('arbitrary free template or hostile markup is discarded by public projection',()=>{
 for(const lead of ['已经成功执行','<img src=x onerror=alert(1)>','嗯，已完成','{{fact}}',{},['嗯，']]){
  const out=capability({status:'completed',personaId:A,detail:'真实主机结果',receiptLead:lead},A);assert.equal(out.receiptLead,undefined);assert.equal(out.detail,'真实主机结果');}
});
test('trusted IPC forwards only fixed route and safe host lead',async()=>{
 const handlers={},calls=[];registerIpc({handle:(n,f)=>handlers[n]=f},{isTrustedMainFrame:e=>e===1,requestApi:async(...a)=>{calls.push(a);return{ok:true,capability:{status:'cancelled',personaId:A,detail:'已取消，没有保存。',receiptLead:'嗯，',key:'not-public'}};}});
 const payload={personaId:A,proposalId:'owned',decision:'cancel'};
 assert.equal((await handlers['app:capability-decision'](0,payload)).ok,false);assert.equal(calls.length,0);
 const out=await handlers['app:capability-decision'](1,payload);assert.equal(out.capability.receiptLead,'嗯，');assert.equal(out.capability.key,undefined);assert.equal(calls.length,1);assert.equal(calls[0][0],'/app/api/capability/decision');
});
test('renderer keeps connector and hard detail in separate text nodes',()=>{
 const card=create(doc,{}).render(new Element('row'),{status:'cancelled',personaId:A,title:'主机标题',detail:'已取消，没有保存。',receiptLead:'嗯，'},A);
 assert.equal(card.children[1].children[0].textContent,'嗯，');assert.equal(card.children[1].children[1].textContent,'已取消，没有保存。');assert.equal(card.children[2].textContent,'已取消');
});
test('real decision component updates connector after positive original cancellation receipt',async()=>{
 let calls=0;const ui=create(doc,{capabilityDecision:async()=>{calls++;return{ok:true,capability:{status:'cancelled',personaId:A,detail:'已取消，没有保存。',receiptLead:'这边是这样：'}};}},{now:()=>100});
 const card=ui.render(new Element('row'),pending,A);assert.equal(card.children[1].children[0].textContent,'');await card.children[4].click();await flush();
 assert.equal(calls,1);assert.equal(card.children[1].textContent,'这边是这样：已取消，没有保存。');assert.equal(card.children[2].textContent,'已取消');card.children[3].click();assert.equal(calls,1);
});
test('unknown result remains precise and cannot be softened into success',async()=>{
 const hard='操作或回执可能已经发生；没有自动重试。';const ui=create(doc,{capabilityDecision:async()=>({ok:true,capability:{status:'unknown',personaId:A,detail:hard,receiptLead:'嗯，'}})},{now:()=>100});
 const card=ui.render(new Element('row'),pending,A);await card.children[3].click();await flush();assert.equal(card.children[1].textContent,hard);assert.equal(card.children[1].children[0].textContent,'');assert.match(card.children[2].textContent,/不确定，可能已生效/);
});
test('wrong role or late decision never introduces another role connector',async()=>{
 let finish,role=A;const ui=create(doc,{capabilityDecision:()=>new Promise(r=>finish=r)},{now:()=>100,currentPersona:()=>role});
 const card=ui.render(new Element('row'),pending,A);card.children[3].click();role=B;finish({ok:true,capability:{status:'completed',personaId:A,detail:'旧结果',receiptLead:'嗯，'}});await flush();assert.equal(card.children[1].textContent,pending.detail);assert.equal(card.children[1].children[0].textContent,'');
});
