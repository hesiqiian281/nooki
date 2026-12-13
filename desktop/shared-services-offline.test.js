'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const stage = path.join(root, '.runtime-cache/cross-channel-unify-20261114/stage-source');
function load(rel, modules={}) {
  const module={exports:{}};
  const context={module,exports:module.exports,console,Buffer,setTimeout,clearTimeout,
    require(name) {
      if (Object.hasOwn(modules,name)) return modules[name];
      if(name==='node:crypto')return require(name);
      if(name==='node:path')return require(name);
      if(name==='node:fs')return require(name);
      throw Error('offline module not allowed: '+name);
    }};
  vm.runInNewContext(fs.readFileSync(path.join(stage,rel),'utf8'),context,{filename:rel});
  return module.exports;
}
const pid='p_12345678';
test('background heartbeat uses focus + visibility + non-minimized + known unlocked; slow tick does not block heartbeat',async()=>{
  const {create}=load('desktop/r37-background.js');
  let lock=false,focus=true,visible=true,minimized=false,ticks=0,finish;
  const bodies=[],w={isDestroyed:()=>false,isVisible:()=>visible,isMinimized:()=>minimized,isFocused:()=>focus,
    webContents:{send(){}}};
  const host=create({window:()=>w,ready:()=>true,locked:()=>lock,
    view:{current:()=>({personaId:pid,epoch:1,busy:false})},
    preferences:()=>({r37NotificationSeen:[]}),remember(){},clear(){},notifier:{notify(){},dismiss(){}},
    postView:async body=>{bodies.push(body);return {ok:true};},
    request:async()=>({ok:true,items:[]}),tick:()=>{ticks++;return new Promise(r=>{finish=r;});}});
  await host.pulse();assert.equal(bodies.at(-1).focused,true);
  for (const state of ['blur','hidden','minimized','locked','unknown']) {
    focus=state!=='blur';visible=state!=='hidden';minimized=state==='minimized';lock=state==='unknown'?undefined:state==='locked';
    await host.pulse();assert.equal(bodies.at(-1).focused,false,state);
  }
  assert.equal(ticks,1);assert.equal(bodies.length,6);
  finish();await Promise.resolve();host.stop();
});
test('trusted native view only accepts persona id; renderer cannot spoof focus or lock',async()=>{
  const handlers=new Map();let focused=false,locked=false;const sent=[];
  const {registerIpc}=load('desktop/r28-daily-ipc.js',{'../package.json':{whaleExperienceRevision:'owned-revision'}});
  const w={isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false,isFocused:()=>focused};
  const deps={mainWindow:w,hostToken:'owned-host-secret',view:{current:()=>({personaId:pid,epoch:1,busy:false})},
    isTrustedMainFrame:e=>e==='trusted',get systemScreenLocked(){return locked;},
    requestApi:async(url,opts)=>{sent.push(JSON.parse(opts.body));return {ok:true};}};
  registerIpc({handle:(name,fn)=>handlers.set(name,fn)},deps);
  assert.equal((await handlers.get('r28:view')('trusted',pid)).focused,false);
  focused=true;assert.equal((await handlers.get('r28:view')('trusted',pid)).focused,true);
  locked=true;assert.equal((await handlers.get('r28:view')('trusted',pid)).focused,false);
  const before=sent.length;
  assert.equal((await handlers.get('r28:view')('trusted',{personaId:pid,focused:true})).ok,false);
  assert.equal((await handlers.get('r28:view')('untrusted',pid)).ok,false);
  assert.equal(sent.length,before);
});
test('common owner reuses original switch without old spending permit; unbound retains native dialog; stale/untrusted rejected',async()=>{
  let owner=true,trusted=true,current={personaId:pid,epoch:1,busy:false};const calls=[];let dialogs=0;
  const {configure}=load('desktop/r37-native-consent.js',{'./r28-host-view':{current:()=>current},'./r24-host-secret':{token:'owned-token'}});
  const w={isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false,isFocused:()=>true};
  const deps={mainWindow:w,systemScreenLocked:false,isTrustedMainFrame:()=>trusted,
    dialog:{async showMessageBox(){dialogs++;return {response:1};}},
    async requestApi(url,opts){
      calls.push([url,opts]);if(!opts.body)return {ok:true,personaId:pid,policy:{sharedOwner:owner}};
      return {ok:true};
    }};
  assert.equal((await configure(deps,{}, {personaId:pid,enabled:true})).ok,true);
  assert.equal(dialogs,0);
  assert.equal(JSON.parse(calls[1][1].body).focused,true);
  assert.ok(calls.at(-1)[0].endsWith('/proactive/config'));
  owner=false;await configure(deps,{}, {personaId:pid,enabled:true});assert.equal(dialogs,1);
  trusted=false;const n=calls.length;
  assert.equal((await configure(deps,{}, {personaId:pid,enabled:true})).ok,false);
  assert.equal(calls.length,n);
  trusted=true;assert.equal((await configure(deps,{}, {personaId:pid,enabled:true,sharedOwner:true})).ok,false);
  assert.equal(calls.length,n);
});
test('all changed JS parses without app imports; UI keeps one owner switch',()=>{
  const manifest=JSON.parse(fs.readFileSync(path.join(stage,'../stage-source-manifest.json'),'utf8'));
  for(const rel of Object.keys(manifest.files).filter(x=>x.endsWith('.js')))new vm.Script(fs.readFileSync(path.join(stage,rel),'utf8'),{filename:rel});
  const html=fs.readFileSync(path.join(stage,'engine/webadmin/index.html'),'utf8');
  const blocks=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
  const management=blocks.find(x=>x[1].includes('function buildRelationBox()'));
  assert.ok(management);new vm.Script(management[1],{filename:'existing-relation-management'});
  assert.ok(management[1].includes("operation==='shared_adopt'"));
  assert.ok(management[1].includes('confirmed:true'));
  const src=fs.readFileSync(path.join(stage,'ui/r27-daily-ui.js'),'utf8');
  assert.ok(src.includes('c.session.hidden=sharedOwner'));
});
test('actual shared-owner renderer permits only recorded event and edits original policy',async()=>{
  class El {
    constructor(tag){this.tag=tag;this.children=[];this.events={};this.isConnected=true;}
    append(...items){for(const item of items){item.parent=this;this.children.push(item);}}
    replaceChildren(...items){this.children=[];this.append(...items);}
    addEventListener(name,fn){this.events[name]=fn;}
    remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);}
  }
  const doc={createElement:tag=>new El(tag),visibilityState:'visible'};
  let epoch=1,policy={max_per_day:2,cooldown:10800,idle:1800,quiet_start:22,quiet_end:8};
  const settings=()=>({ok:true,settings:{personaId:pid,enabled:true,epoch,runtimeAuthorized:false,sharedOwner:true,commonPolicy:policy}});
  const submitted=[],presented=[];
  const {create}=load('ui/r27-daily-ui.js');
  const ui=create(doc,{getProactiveSettings:async()=>settings(),
    configureProactive:async value=>{submitted.push(value);policy=value.policy;epoch++;return settings();},
    ackProactive:async({eventId})=>({ok:true,eventId,status:'presented',historyStatus:'recorded'})},
    {executionState:true,now:()=>100,onPresented:item=>{presented.push(item);return true;}});
  ui.setPersona(pid);const box=ui.mountSettings(new El('root'),{hideResources:true});
  await ui.refreshSettings();
  const pace=box.children.find(x=>x.tag==='details'&&x.children[0]?.textContent==='主动消息节奏');
  assert.equal(pace.hidden,false);
  const inputs=pace.children.filter(x=>x.tag==='label').map(x=>x.children[0]);
  assert.equal(inputs[1].value,'180');
  inputs[0].value='3';
  await pace.children.find(x=>x.tag==='button').events.click();
  assert.equal(submitted.length,1);assert.equal(submitted[0].policy.max_per_day,3);
  const item={personaId:pid,event_id:'a'.repeat(32),epoch,text:'完整合成正文',expires:200,status:'queued'};
  assert.equal((await ui.presentProactive(new El('row'),item)).status,'presented');
  assert.equal(presented[0].text,item.text);
  ui.setPersona('p_87654321');
  assert.equal(pace.hidden,true);
});
test('original background entry uses native current role, never renderer owner; approvals unchanged',async()=>{
  const handlers=new Map(),requests=[];let trusted=true;
  const loaded=load('desktop/ipc-napcat-background.js',{'./r28-host-view':{current:()=>({personaId:pid})}});
  const register=loaded.registerNapcatBackgroundIpc;
  register({handle:(name,fn)=>handlers.set(name,fn)},{
    isTrustedMainFrame:()=>trusted,requestApi:async(...args)=>{requests.push(args);return {ok:true};}});
  await handlers.get('background:submit')({}, {prompt:'合成任务',confirmed:true,scopeAcknowledged:true,owner_persona_id:'p_87654321'});
  const body=JSON.parse(requests.at(-1)[1].body);
  assert.equal(body.owner_persona_id,pid);assert.equal(body.confirmed,true);assert.equal(body.scope_acknowledged,true);
  await handlers.get('background:status')({},false);
  assert.ok(requests.at(-1)[0].endsWith('persona_id='+pid));
  const before=requests.length;
  assert.equal((await handlers.get('background:submit')({}, {prompt:'合成任务',confirmed:false,scopeAcknowledged:true})).ok,false);
  trusted=false;assert.equal((await handlers.get('background:status')({},false)).ok,false);
  assert.equal(requests.length,before);
});
