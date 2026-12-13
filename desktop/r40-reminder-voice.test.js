'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const base=path.resolve(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r40-reminder-voice/stage/app');
const view=require(path.join(base,'desktop/r28-host-view')),native=require(path.join(base,'desktop/r37-native-consent'));
const pid='p_12345678',limits={maxCalls:2,budgetMicros:4220000,hours:4};
function fixture(){view.select(pid);const calls=[],dialogs=[];let visible=true;
 const win={isDestroyed:()=>false,isVisible:()=>visible,isMinimized:()=>false};
 const d={mainWindow:win,isTrustedMainFrame:e=>e===1,dialog:{showMessageBox:async(_w,o)=>{dialogs.push(o);return{response:1};}},
  requestApi:async(route,options)=>{calls.push({route,body:JSON.parse(options.body)});return{ok:true};}};
 return{d,calls,dialogs,hide(){visible=false;}};
}
test('same native consent carries the selected bounded quota, never an implicit old permit',async()=>{
 const f=fixture();const r=await native.configure(f.d,1,{personaId:pid,enabled:true,limits},'receipt');
 assert.equal(r.ok,true);assert.equal(f.dialogs.length,1);
 for(const s of ['4 小时','2 次','4.220000','到点不新增调用','思考关闭','旧实验授权'])assert(f.dialogs[0].detail.includes(s),s);
 assert.deepEqual(f.calls.map(x=>x.route),['/app/api/r28/view','/app/api/r28/receipt/config']);
 assert.deepEqual(f.calls[1].body,{personaId:pid,enabled:true,limits});
});
test('invalid amounts, counts, time and extra fields refuse before dialog or backend',async()=>{
 for(const bad of [{...limits,maxCalls:3},{...limits,maxCalls:true},{...limits,budgetMicros:1},{...limits,budgetMicros:4220001},{...limits,hours:25},{...limits,approved:true}]){
  const f=fixture();assert.notEqual((await native.configure(f.d,1,{personaId:pid,enabled:true,limits:bad},'receipt')).ok,true);assert.equal(f.calls.length,0);assert.equal(f.dialogs.length,0);
 }
});
test('untrusted, hidden, declined or switched role never produces a receipt permit',async()=>{
 for(const what of ['untrusted','hidden','declined','switched','extra']){const f=fixture();let event=1;const body={personaId:pid,enabled:true,limits};
  if(what==='untrusted')event=0;if(what==='hidden')f.hide();if(what==='extra')body.approved=true;
  if(what==='declined')f.d.dialog.showMessageBox=async()=>({response:0});
  if(what==='switched')f.d.dialog.showMessageBox=async()=>{view.select('p_87654321');return{response:1};};
  assert.notEqual((await native.configure(f.d,event,body,'receipt')).ok,true);assert.equal(f.calls.length,0,what);
 }
});
test('disable does not ask to spend; proactive scope is unchanged and has no receipt limits',async()=>{
 const off=fixture();assert.equal((await native.configure(off.d,1,{personaId:pid,enabled:false,limits},'receipt')).ok,true);assert.equal(off.dialogs.length,0);
 const proactive=fixture();assert.equal((await native.configure(proactive.d,1,{personaId:pid,enabled:true},'proactive')).ok,true);
 assert.equal(proactive.calls[1].route,'/app/api/r28/proactive/config');assert.deepEqual(proactive.calls[1].body,{personaId:pid,enabled:true});
});
test('actual background notification previews the original frozen body and deduplicates it',async()=>{
 const {create}=require(path.join(base,'desktop/r37-background'));
 const seen=[],notices=[],prefs={r37NotifyPreview:true,r37NotificationSeen:seen};
 const host=create({window:()=>({isFocused:()=>false,isVisible:()=>false}),preferences:()=>prefs,
  remember:key=>seen.push(key),notifier:{notify:value=>{notices.push(value);return true;}}});
 const text='到约好的时间了：\n合成提醒原文、日期与限制。';const event={category:'reminder',personaId:pid,id:'a'.repeat(64),text,recorded:true};
 assert.equal(host.notify(event),true);assert.equal(notices[0].body,text);
 assert.equal(host.notify(event),false);assert.equal(notices.length,1);
 assert.equal(host.notify({...event,id:'b'.repeat(64),recorded:false}),false);
});
test('original capability IPC keeps natural text and hard unknown status separate',()=>{
 const {capability}=require(path.join(base,'desktop/r26-capability-ipc'));
 const value=capability({status:'unknown',personaId:pid,title:'本机提醒',detail:'创建结果未确认，可能已经生效。<img src=x>',receiptLead:'已经成功'},pid);
 assert.equal(value.status,'unknown');assert.equal(value.detail,'创建结果未确认，可能已经生效。<img src=x>');assert(!Object.hasOwn(value,'receiptLead'));
});
test('busy primary chat does not suppress due inbox ACK or notification; proactive still waits',async()=>{
 const {create}=require(path.join(base,'desktop/r37-background'));const routes=[],notices=[],events=[],seen=[];
 const current={personaId:pid,epoch:1,busy:true},body='合成到点正文；主回复仍在生成。';
 const host=create({ready:()=>true,view:{current:()=>current},window:()=>({isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false,isFocused:()=>true,webContents:{send:(...args)=>events.push(args)}}),
  postView:async()=>({ok:true}),preferences:()=>({r37NotifyPreview:true,r37NotificationSeen:seen}),remember:key=>seen.push(key),notifier:{notify:v=>{notices.push(v);return true;}},
  request:async(route)=>{routes.push(route);if(route.includes('daily-inbox?'))return{ok:true,items:[{personaId:pid,id:'owned-due',messageId:'d'.repeat(32),historyStatus:'recorded',status:'pending',text:body}]};if(route.endsWith('/ack'))return{ok:true,id:'owned-due',acknowledged:true};throw Error('proactive must remain suppressed');}});
 await host.pulse();assert.equal(routes.length,2);assert.equal(notices.length,1);assert.equal(notices[0].body,body);assert.equal(events.length,1);
});
