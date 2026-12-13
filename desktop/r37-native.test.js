'use strict';
const { test }=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const base=path.resolve(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background/stage/app');
const view=require(path.join(base,'desktop/r28-host-view')),native=require(path.join(base,'desktop/r37-native-consent'));
const pid='p_12345678';
function fixture(){view.select(pid);let visible=true;const calls=[];
 const win={isDestroyed:()=>false,isVisible:()=>visible,isMinimized:()=>false};
 const d={mainWindow:win,isTrustedMainFrame:e=>e===1,dialog:{showMessageBox:async()=>({response:1})},
 requestApi:async(route,options)=>{calls.push({route,body:JSON.parse(options.body)});return {ok:true};}};
 return{d,calls,hide(){visible=false;}};
}
test('receipt and proactive get separate explicit native confirmation and route',async()=>{
 for(const kind of ['receipt','proactive']){const f=fixture();let dialogs=0;f.d.dialog.showMessageBox=async(_w,o)=>{dialogs++;assert(o.detail.includes('共用原账本'));assert(o.detail.includes('2次'));return{response:1};};
 assert.equal((await native.configure(f.d,1,{personaId:pid,enabled:true},kind)).ok,true);assert.equal(dialogs,1);
 assert.equal(f.calls[1].route,'/app/api/r28/'+(kind==='receipt'?'receipt/config':'proactive/config'));}
});
test('hidden/untrusted/extra field/cancelled/stale role never sends authorization',async()=>{
 for(const how of ['hide','untrusted','extra','cancel','switch']){const f=fixture();let event=1,body={personaId:pid,enabled:true};
 if(how==='hide')f.hide();if(how==='untrusted')event=0;if(how==='extra')body.approved=true;
 if(how==='cancel')f.d.dialog.showMessageBox=async()=>({response:0});
 if(how==='switch')f.d.dialog.showMessageBox=async()=>{view.select('p_87654321');return{response:1};};
 assert.notEqual((await native.configure(f.d,event,body,'receipt')).ok,true,how);assert.equal(f.calls.length,0,how);}
});
test('sticker presented IPC validates trusted current visible role and exact opaque IDs',async()=>{
 const handlers=new Map(),calls=[];let visible=true;
 require(path.join(base,'desktop/r28-daily-ipc')).registerIpc({handle:(n,f)=>handlers.set(n,f)},{hostToken:'synthetic-host',view:{current:()=>({personaId:pid,epoch:1,busy:false})},mainWindow:{isDestroyed:()=>false,isVisible:()=>visible},isTrustedMainFrame:e=>e===1,requestApi:async(route,opt)=>{calls.push(route);return{ok:true};}});
 const ack=handlers.get('r37:sticker-presented'),value={personaId:pid,assetId:'u_'+'1'.repeat(32),messageId:'2'.repeat(32)};
 for(const [e,v]of [[0,value],[1,{...value,path:'fake'}],[1,{...value,personaId:'p_87654321'}],[1,{...value,messageId:'bad'}]])assert.equal((await ack(e,v)).ok,false);
 visible=false;assert.equal((await ack(1,value)).ok,false);visible=true;assert.equal((await ack(1,value)).ok,true);assert.deepEqual(calls,['/app/api/gallery/seen']);
});
