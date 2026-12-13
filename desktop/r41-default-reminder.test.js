'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const base=path.resolve(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r41-default-reminder/stage/app');
const view=require(path.join(base,'desktop/r28-host-view')),native=require(path.join(base,'desktop/r37-native-consent'));
const {settings}=require(path.join(base,'desktop/r27-daily-ipc'));
const pid='p_12345678';
function fixture(){view.select(pid);const calls=[],dialogs=[];let visible=true;
 const win={isDestroyed:()=>false,isVisible:()=>visible,isMinimized:()=>false};
 const d={mainWindow:win,isTrustedMainFrame:e=>e===1,dialog:{showMessageBox:async(_w,o)=>{dialogs.push(o);return{response:1};}},
 requestApi:async(route,options)=>{calls.push({route,body:JSON.parse(options.body)});return{ok:true};}};
 return{d,calls,dialogs,hide(){visible=false;}};
}
test('retired receipt permission never displays a dialog or writes an authorization',async()=>{
 for(const enabled of [true,false]){const f=fixture();assert.equal((await native.configure(f.d,1,{personaId:pid,enabled},'receipt')).ok,false);assert.equal(f.calls.length,0);assert.equal(f.dialogs.length,0);}
});
test('proactive retains its original paid native confirmation and bounds',async()=>{
 const f=fixture();assert.equal((await native.configure(f.d,1,{personaId:pid,enabled:true})).ok,true);
 assert.equal(f.dialogs.length,1);assert(f.dialogs[0].detail.includes('24小时'));assert(f.dialogs[0].detail.includes('2次'));
 assert.deepEqual(f.calls.map(x=>x.route),['/app/api/r28/view','/app/api/r28/proactive/config']);
 const denied=fixture();denied.hide();assert.equal((await native.configure(denied.d,1,{personaId:pid,enabled:true})).ok,false);assert.equal(denied.calls.length,0);
});
test('status projects only finite counters for exactly the requested persona',()=>{
 const voice={mode:'automatic',processOnly:true,entered:4,providerStarted:3,httpStarted:2,completed:1,lastReason:'timeout',secret:'must not cross IPC'};
 const raw={ok:true,personaId:pid,policy:{enabled:false,epoch:1},generation:{runtime_permit:false},reminderNarration:voice};
 const value=settings(raw,pid);assert.equal(value.ok,true);assert.equal(value.settings.reminderNarration.httpStarted,2);assert(!JSON.stringify(value).includes('secret'));
 assert.equal(settings(raw,'p_87654321').ok,false);
 for(const bad of [{...voice,lastReason:'raw private error'},{...voice,httpStarted:-1},{...voice,entered:Infinity}])assert(!settings({...raw,reminderNarration:bad},pid).settings.reminderNarration);
});
test('settings show automatic behavior and one read-only status entry, no old quota controls',()=>{
 const code=fs.readFileSync(path.join(base,'ui/app.js'),'utf8');
 assert(code.includes('核对提醒表达状态'));assert(code.includes('默认交当前角色与现有模型表达'));
 for(const text of ['r40-maxCalls','r40-budgetMicros','r40-hours','授权本次自然回执'])assert(!code.includes(text),text);
 assert(code.includes('getProactiveSettings(pid)'));assert(!code.includes('configureReceiptNarration('));
});
test('existing notification preview and frozen-body dedup remain intact',()=>{
 const {create}=require(path.join(base,'desktop/r37-background'));const seen=[],notices=[];
 const host=create({window:()=>({isFocused:()=>false,isVisible:()=>false}),preferences:()=>({r37NotifyPreview:true,r37NotificationSeen:seen}),remember:key=>seen.push(key),notifier:{notify:v=>{notices.push(v);return true;}}});
 const event={category:'reminder',personaId:pid,id:'a'.repeat(64),text:'合成提醒完整原文',recorded:true};
 assert.equal(host.notify(event),true);assert.equal(notices[0].body,event.text);assert.equal(host.notify(event),false);
});
