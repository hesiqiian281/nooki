'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const { create } = require('./r37-background');
const pid='p_12345678';
function fixture() {
  let current={personaId:pid,epoch:1,busy:false}, visible=false,focus=false,locked=false;
  const log=[],seen=[],notices=[];let failSave=false;
  const w={isDestroyed:()=>false,isVisible:()=>visible,isFocused:()=>focus,isMinimized:()=>!visible,
    restore(){log.push('restore');},show(){visible=true;log.push('show');},focus(){focus=true;log.push('focus');},
    webContents:{send:(...v)=>log.push(v)},flashFrame:()=>log.push('flash')};
  const f={current,seen,log,notices,w, change(v){current={...current,...v};},front(){focus=visible=true;},lock(){locked=true;},failSave(){failSave=true;},
    inbox:{ok:true,items:[]},pending:{ok:true,items:[]},prefs:{},tick:0};
  f.service=create({window:()=>w,ready:()=>true,locked:()=>locked,view:{current:()=>current},
    preferences:()=>({...f.prefs,r37NotificationSeen:seen}),remember:key=>{if(failSave)throw Error();seen.push(key);log.push('persist');},
    notifier:{notify:v=>{notices.push(v);log.push('notice');return true;},dismiss(){}},every:()=>({unref(){}}),clear(){},
    postView:async v=>{log.push(v);return {ok:true};},tick:async()=>{f.tick++;},request:async(route,options)=>{
      log.push(route);if(route.includes('daily-inbox?'))return f.inbox;
      if(route.includes('daily-inbox/ack'))return {ok:true,id:JSON.parse(options.body).id,acknowledged:true};
      if(route.includes('proactive/pending'))return f.pending;
      return {ok:true,status:'presented',historyStatus:{status:'recorded'}};
    }});return f;
}
test('one complete multi-part reply, private default and persisted dedup',()=>{
  const f=fixture(),r={ok:true,message_id:'a'.repeat(32),text:'first\ncode\nlast',reply_parts:['first','code','last']};
  assert.equal(f.service.reply(pid,'request',r),true);assert.equal(f.notices.length,1);
  assert(!f.notices[0].body.includes('code'));assert(f.log.indexOf('persist')<f.log.indexOf('notice'));
  assert.equal(f.service.reply(pid,'request',r),false);
});
test('history failure or missing durable message never notifies',()=>{
  const f=fixture();for(const result of [{ok:true,text:'x'},{ok:false,message_id:'a'.repeat(32)},{ok:true,message_id:'a'.repeat(32),history_warning:'pending'}])f.service.reply(pid,'r',result);
  assert.equal(f.notices.length,0);
});
test('foreground/category suppresses; explicit preview and click locate exact role',()=>{
  const f=fixture();f.front();assert.equal(f.service.notify({category:'reply',personaId:pid,id:'front',recorded:true}),false);
  const g=fixture();g.prefs.r37Notify_reply=false;g.service.notify({category:'reply',personaId:pid,id:'off',recorded:true});assert.equal(g.notices.length,0);
  g.prefs.r37NotifyPreview=true;g.service.notify({category:'reminder',personaId:pid,id:'due',text:'synthetic',recorded:true});assert.equal(g.notices[0].body,'synthetic');
  g.notices[0].onActivate();assert(g.log.some(v=>Array.isArray(v)&&v[1].personaId===pid&&v[1].kind==='activate'));
});
test('hidden heartbeat consumes only recorded reminder; ACK before notification',async()=>{
  const f=fixture();f.inbox.items=[{personaId:pid,id:'due',status:'pending',historyStatus:'recorded',messageId:'b'.repeat(32),text:'synthetic'},
    {personaId:pid,id:'unsafe',status:'pending',text:'uncommitted'}];
  await f.service.pulse();assert.equal(f.notices.length,1);assert(f.log.some(v=>v?.visible===false));
  assert(f.log.indexOf('/app/api/daily-inbox/ack')<f.log.indexOf('notice'));
});
test('native activity and lock suppress generation, role change stops stale consumption',async()=>{
  const f=fixture();f.change({busy:true});await f.service.pulse();assert.equal(f.tick,0);
  const g=fixture();g.lock();await g.service.pulse();assert.equal(g.tick,0);
});
test('notification storage failure fails closed; exit prevents polling/click',async()=>{
  const f=fixture();f.failSave();assert.equal(f.service.notify({category:'reply',personaId:pid,id:'x',recorded:true}),false);
  f.service.stop();await f.service.pulse();assert.equal(f.log.length,0);
});
test('proactive notification requires original durable ACK receipt',async()=>{
  const f=fixture();f.pending.items=[{event_id:'abc',text:'synthetic',status:'queued'}];await f.service.pulse();assert.equal(f.notices.length,1);assert.equal(f.notices[0].title,'鲸鱼娘来接话了');
});
