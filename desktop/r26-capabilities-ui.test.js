'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {create}=require('../ui/r26-capabilities');const PID='p_12345678';
class Element{constructor(tag){this.tag=tag;this.children=[];this.events={};this.isConnected=true;this.disabled=false;this.ownText='';}get textContent(){return this.ownText+this.children.map(e=>e.textContent||'').join('');}set textContent(v){this.ownText=String(v);this.children=[];}append(...els){this.children.push(...els);}replaceChildren(...els){this.ownText='';this.children=els;}addEventListener(n,f){this.events[n]=f;}click(){return this.events.click?.();}}
const doc={createElement:t=>new Element(t)};
const pending={status:'pending',personaId:PID,proposalId:'abc',expiresAt:200,title:'提醒',detail:'<script>not html</script>'};
const flush=()=>new Promise(r=>setImmediate(r));
test('single-flight approve/cancel and no false success on transport uncertainty',async()=>{
 let finish,calls=0;const api={capabilityDecision:()=>{calls++;return new Promise(r=>finish=r);}};const ui=create(doc,api,{now:()=>100});const row=new Element('row'),card=ui.render(row,pending,PID);
 card.children[3].click();card.children[3].click();card.children[4].click();assert.equal(calls,1);assert.equal(card.children[1].textContent,pending.detail);
 finish({ok:false});await flush();assert.match(card.children[2].textContent,/未确认/);assert.equal(card.children[3].disabled,true);card.children[3].click();assert.equal(calls,1);
});
test('expiry, detached row and changed persona refuse action',async()=>{
 let calls=0,pid=PID;const ui=create(doc,{capabilityDecision:async()=>{calls++;}},{now:()=>100,currentPersona:()=>pid});
 const row=new Element('row');const expired=ui.render(row,{...pending,expiresAt:99},PID);assert.equal(expired.children.length,3);
 const c=ui.render(row,pending,PID);pid='p_87654321';c.children[3].click();assert.equal(calls,0);
});
test('wrong-owner or unverified response never becomes completed',async()=>{
 const ui=create(doc,{capabilityDecision:async()=>({ok:true,capability:{status:'completed',personaId:'p_87654321'}})},{now:()=>100});const c=ui.render(new Element('row'),pending,PID);c.children[3].click();await flush();assert.match(c.children[2].textContent,/未确认/);
});
test('manual inbox never starts automatically and ack needs exact receipt',async()=>{
 let reads=0,acks=0;const ui=create(doc,{dailyInbox:async()=>{reads++;return{ok:true,items:[{id:'r1',personaId:PID,text:'上课',status:'pending'}]};},dailyAck:async()=>{acks++;return{ok:true,id:'other',acknowledged:true};}});
 const box=ui.mountInbox(new Element('root'),()=>PID);assert.equal(reads,0);box.children[0].click();await flush();assert.equal(reads,1);const ack=box.children[2].children[0].children[1];ack.click();ack.click();await flush();assert.equal(acks,1);assert.match(ack.textContent,/未确认/);
});

test('persona invalidation closes old actions even after returning to same role',()=>{
 let calls=0;const ui=create(doc,{capabilityDecision:async()=>{calls++;}},{now:()=>100});
 const box=ui.render(new Element('root'),pending,PID);const oldButton=box.children[3];ui.invalidate();oldButton.click();assert.equal(calls,0);
});

function pollFixture(api,options={}) {
 let callback,cleared=0;
 const ui=create(doc,api,{setInterval:f=>{callback=f;return 1;},clearInterval:()=>{cleared++;},...options});
 return {ui,tick:()=>callback(),cleared:()=>cleared};
}
const reminder={id:'event_1',personaId:PID,text:'该上课了',dueAt:1,status:'pending'};
test('polling waits for visibility, presents once and ACKs only presentation',async()=>{
 let visible=false,reads=0,presents=0,acks=0;
 const f=pollFixture({dailyInbox:async()=>{reads++;return{ok:true,items:[reminder,reminder]};},dailyAck:async()=>{acks++;return{ok:true,id:reminder.id,acknowledged:true};}});
 const ctl=f.ui.startReminderPolling({getPersona:()=>PID,isVisible:()=>visible,onPresent:()=>{presents++;return true;}});
 await flush();assert.equal(reads,0);visible=true;await ctl.poll();await ctl.poll();assert.equal(presents,1);assert.equal(acks,1);assert.equal(ctl.state().acknowledged,1);ctl.stop();assert.equal(f.cleared(),1);
});
test('polling is single-flight and a switch invalidates late inbox even after switching back',async()=>{
 let resolve,reads=0,presents=0;
 const f=pollFixture({dailyInbox:()=>{reads++;return new Promise(r=>resolve=r);},dailyAck:async()=>{throw Error('should not ack');}});
 const ctl=f.ui.startReminderPolling({getPersona:()=>PID,isVisible:()=>true,onPresent:()=>{presents++;return true;}});
 await ctl.poll();assert.equal(reads,1);f.ui.invalidate();resolve({ok:true,items:[reminder]});await flush();assert.equal(presents,0);ctl.stop();
});
test('ACK uncertainty is not delivered success and later polling never repeats toast',async()=>{
 let presents=0,acks=0;
 const f=pollFixture({dailyInbox:async()=>({ok:true,items:[reminder]}),dailyAck:async()=>{acks++;if(acks===1)throw Error('lost');return{ok:true,id:reminder.id,acknowledged:true};}});
 const ctl=f.ui.startReminderPolling({getPersona:()=>PID,isVisible:()=>true,onPresent:()=>{presents++;return true;}});
 await flush();assert.equal(ctl.state().acknowledged,0);assert.equal(ctl.state().lastError,'ack_unconfirmed');await ctl.poll();assert.equal(presents,1);assert.equal(acks,2);assert.equal(ctl.state().acknowledged,1);ctl.stop();
});
test('hide during presentation prevents ACK; foreground resumes ACK without new toast',async()=>{
 let visible=true,acks=0,presents=0;
 const f=pollFixture({dailyInbox:async()=>({ok:true,items:[reminder]}),dailyAck:async()=>{acks++;return{ok:true,id:reminder.id,acknowledged:true};}});
 const ctl=f.ui.startReminderPolling({getPersona:()=>PID,isVisible:()=>visible,onPresent:()=>{presents++;visible=false;return true;}});
 await flush();assert.equal(acks,0);visible=true;await ctl.poll();assert.equal(presents,1);assert.equal(acks,1);ctl.stop();
});
test('unconfirmed presentation and stopped in-flight result never ACK',async()=>{
 let acks=0;
 const f=pollFixture({dailyInbox:async()=>({ok:true,items:[reminder]}),dailyAck:async()=>{acks++;}});
 const ctl=f.ui.startReminderPolling({getPersona:()=>PID,isVisible:()=>true,onPresent:()=>undefined});await flush();assert.equal(acks,0);assert.equal(ctl.state().lastError,'presentation_unconfirmed');ctl.stop();
 let resolve;const g=pollFixture({dailyInbox:()=>new Promise(r=>resolve=r),dailyAck:async()=>{acks++;}});
 const stopped=g.ui.startReminderPolling({getPersona:()=>PID,isVisible:()=>true,onPresent:()=>true});stopped.stop();resolve({ok:true,items:[reminder]});await flush();assert.equal(acks,0);
});

test('manual inbox survives A to B switch while discarding A late receipt',async()=>{
 let pid=PID,resolveA,reads=[];
 const api={dailyInbox:arg=>{reads.push(arg);return arg===PID ? new Promise(r=>resolveA=r) : Promise.resolve({ok:true,items:[{id:'b1',personaId:pid,text:'B提醒',status:'pending'}]});}};
 const ui=create(doc,api,{currentPersona:()=>pid});const box=ui.mountInbox(new Element('root'),()=>pid);
 box.children[0].click();pid='p_87654321';ui.invalidate();
 resolveA({ok:true,items:[{id:'a1',personaId:PID,text:'A私有提醒',status:'pending'}]});await flush();assert.equal(box.children[2].children.length,0);
 box.children[0].click();await flush();assert.deepEqual(reads,[PID,'p_87654321']);assert.equal(box.children[2].children[0].children[0].textContent,'B提醒');
 ui.invalidate();assert.equal(box.children[2].children.length,0);box.children[0].click();await flush();assert.equal(reads.length,3);
});
