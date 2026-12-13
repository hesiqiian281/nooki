'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const stage = path.resolve(__dirname, '../.runtime-cache/companion-ph1/candidate-ph1-r33-daily-experience/stage/app');
const A = 'p_12345678', ID = 'u_' + 'a'.repeat(32), GEN = '1'.repeat(32);
class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.isConnected = true; this.textContent = ''; }
  append(...items) { for (const item of items) { item.parent = this; this.children.push(item); } }
  replaceChildren(...items) { for (const c of this.children) c.isConnected = false; this.children = []; this.append(...items); }
  addEventListener(k, fn) { this.events[k] = fn; }
  setAttribute(k, v) { this[k] = v; }
  remove() { this.isConnected = false; if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  contains(other) { return this === other || this.children.some(c => c.contains(other)); }
  focus() { this.focused = true; }
}
const flatten = e => [e,...e.children.flatMap(flatten)], flush = () => new Promise(r => setImmediate(r));
test('selected original image closes picker and returns focus without sending', async () => {
  const document = { createElement: t => new Element(t), addEventListener() {}, visibilityState: 'visible' };
  const api = { r28View: async () => ({ok:true,personaId:A,visible:true,chatting:false,viewEpoch:1}),
    loadSticker: async () => ({asset_id:ID,mime:'image/png',base64:'YWJj'}),
    galleryState: async () => ({ok:true,personaId:A,authorized:true,generation:GEN,source:'managed'}),
    galleryCatalog: async () => ({ok:true,personaId:A,authorized:true,generation:GEN,source:'managed',status:'ready',items:[{asset_id:ID,label:'合成'}],total:1,limit:64,more:false,nextOffset:null}) };
  let queued=0,focused=0;
  const ui=require(path.join(stage,'ui/r29-gallery-ui')).create(document,api,{getPersona:()=>A,isVisible:()=>true,
    stickerSource:()=> 'data:image/png;base64,YWJj', queueImage:async()=>{queued++;return true;},focusInput:()=>focused++});
  ui.setPersona(A); const button=new Element('button'),panel=new Element('section');ui.mount(button,panel);
  button.events.click();await flush();await flush();
  await flatten(panel).find(e=>e.className==='r29-gallery-choice').events.click();
  assert.equal(queued,1);assert.equal(panel.hidden,true);assert.equal(focused,1);
});
test('gallery uses defined theme variables and larger thumbnails', () => {
  const css=fs.readFileSync(path.join(stage,'ui/r29-gallery.css'),'utf8');
  assert(!/var\(--surface[,)]/.test(css));assert(!/height:\s*58px/.test(css));
});
test('reply delivery exposes completion only after all text, cancellation never presents sticker', async () => {
  const tasks=[];const delivery=require(path.join(stage,'ui/chat-delivery')).createDelivery({schedule:fn=>{tasks.push(fn);return tasks.length;},clear(){}});
  const row={isConnected:true},bubbles=[{textContent:'一'},{textContent:'二'}],actions={};
  const control=delivery.present(row,bubbles,actions);assert(control.finished instanceof Promise);
  let state='waiting';control.finished.then(value=>{state=value?'finished':'cancelled';});await flush();assert.equal(state,'waiting');
  tasks.shift()();await flush();assert.equal(state,'finished');
  const cancelled=delivery.present(row,bubbles,actions);cancelled.cancel();assert.equal(await cancelled.finished,false);
});
test('actual reminder callback appends durable ordinary message instead of toast', () => {
  const source=fs.readFileSync(path.join(stage,'ui/app.js'),'utf8');
  const start=source.indexOf('const r26ReminderPoller ='),end=source.indexOf("window.addEventListener('beforeunload'",start);
  const handler=source.slice(start,end);assert.match(handler,/appendMessage\(/);assert.match(handler,/historyStatus/);assert(!handler.includes('showToast'));
});
test('sticker decode failure is explicit and never blocks the following message',async()=>{
  const document={createElement:t=>new Element(t),visibilityState:'visible'};const timers=new Map();let seq=0;
  const api={r28View:async()=>({ok:true,personaId:A,visible:true,viewEpoch:1}),loadSticker:async()=>({asset_id:ID,mime:'image/png',base64:'YWJj'})};
  const ui=require(path.join(stage,'ui/r28-daily-ui')).create(document,api,{getPersona:()=>A,isVisible:()=>true,stickerSource:()=> 'data:image/png;base64,YWJj',schedule:fn=>{timers.set(++seq,fn);return seq;},clear:id=>timers.delete(id)});
  ui.setPersona(A);const first=new Element('div');
  assert.equal(await ui.renderSticker(first,{personaId:A,messageId:'a'.repeat(32),asset_id:ID}),true);
  first.children.find(e=>e.tag==='img').events.error();
  assert.match(first.children.find(e=>e.tag==='small').textContent,/未能显示/);assert.equal(timers.size,0);
  const next=new Element('div');assert.equal(await ui.renderSticker(next,{personaId:A,messageId:'b'.repeat(32),asset_id:ID}),true);
  next.children.find(e=>e.tag==='img').events.load();assert.equal(next.children.find(e=>e.tag==='small').textContent,'');assert.equal(timers.size,0);
});
test('sticker timeout and role switch clear only their own pending media',async()=>{
  let pid=A,complete;const tasks=[];
  const document={createElement:t=>new Element(t),visibilityState:'visible'};
  const api={r28View:async()=>({ok:true,personaId:pid,visible:true,viewEpoch:1}),loadSticker:()=>new Promise(r=>{complete=r;})};
  const ui=require(path.join(stage,'ui/r28-daily-ui')).create(document,api,{getPersona:()=>pid,isVisible:()=>true,stickerSource:()=> 'data:image/png;base64,YWJj',schedule:fn=>{tasks.push(fn);return tasks.length;},clear(){}});
  ui.setPersona(A);const box=new Element('div');const pending=ui.renderSticker(box,{personaId:A,messageId:'c'.repeat(32),asset_id:ID});await flush();
  pid='p_87654321';ui.setPersona(pid);complete({asset_id:ID,mime:'image/png',base64:'YWJj'});assert.equal(await pending,false);assert.equal(box.children.length,0);
  pid=A;ui.setPersona(A);api.loadSticker=async()=>({asset_id:ID,mime:'image/png',base64:'YWJj'});
  const second=new Element('div');await ui.renderSticker(second,{personaId:A,messageId:'d'.repeat(32),asset_id:ID});tasks.at(-1)();
  assert.match(second.children.find(e=>e.tag==='small').textContent,/未能显示/);
});
test('durable reminder projection reaches onPresent, is idempotent and cannot ACK a failed render',async()=>{
  const document={createElement:t=>new Element(t)};const item={id:'e'.repeat(64),personaId:A,text:'提醒：合成喝水',dueAt:1,status:'pending',messageId:'f'.repeat(32),historyStatus:'recorded'};
  let acks=0,presented=0;const api={dailyInbox:async()=>({ok:true,items:[item]}),dailyAck:async p=>{acks++;return{ok:true,id:p.id,acknowledged:true};}};
  const ui=require(path.join(stage,'ui/r26-capabilities')).create(document,api,{currentPersona:()=>A,setInterval:()=>1,clearInterval(){}});
  const poller=ui.startReminderPolling({getPersona:()=>A,isVisible:()=>true,onPresent:value=>{assert.equal(value.messageId,item.messageId);assert.equal(value.historyStatus,'recorded');presented++;return true;}});
  await flush();await poller.poll();assert.equal(acks,1);assert.equal(presented,1);poller.stop();
  const fail=ui.startReminderPolling({getPersona:()=>A,isVisible:()=>true,onPresent:()=>false});await flush();fail.stop();assert.equal(acks,1);
});
test('completed receipt cancellation double click makes one explicit operation',async()=>{
  let calls=0,finish;const document={createElement:t=>new Element(t)};
  const ui=require(path.join(stage,'ui/r26-capabilities')).create(document,{reminderCancel:()=>{calls++;return new Promise(r=>{finish=r;});}},{currentPersona:()=>A});
  const row=new Element('article');const box=ui.render(row,{status:'completed',personaId:A,reminderSource:'r_'+'a'.repeat(24),detail:'合成真实回执'},A);
  const cancel=box.children.find(e=>e.textContent==='取消');const pending=cancel.events.click();cancel.events.click();assert.equal(calls,1);
  finish({ok:true,status:'cancelled'});await pending;assert.match(box.children[0].textContent,/已取消/);
});
test('edit IPC accepts exact current task fields and rejects authority extras without retry',async()=>{
  const handlers=new Map(),posts=[];let trusted=true;
  require(path.join(stage,'desktop/r27-daily-ipc')).registerIpc({handle:(k,fn)=>handlers.set(k,fn)},
    {isTrustedMainFrame:()=>trusted,dialog:{},requestApi:async(route,options)=>{posts.push({route,body:JSON.parse(options.body)});return{ok:true,status:'updated'};}});
  const edit=handlers.get('r27:reminder-edit'),value={personaId:A,source:'r_'+'a'.repeat(24),when:'五分钟后',text:'合成事项',revision:'b'.repeat(32)};
  for(const bad of [{...value,confirmed:true},{...value,when:''},{...value,revision:'bad'},{...value,personaId:'x'}])assert.equal((await edit({},bad)).ok,false);
  assert.equal(posts.length,0);assert.equal((await edit({},value)).status,'updated');assert.equal(posts.length,1);
  trusted=false;assert.equal((await edit({},value)).ok,false);assert.equal(posts.length,1);
});
