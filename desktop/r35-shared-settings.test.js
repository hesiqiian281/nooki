'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const stage=path.resolve(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r35-shared-settings/stage/app');
const engine=path.resolve(stage,'../../bundle/win-unpacked/resources/engine');
const A='p_12345678',SOURCE='r_'+'a'.repeat(24);
class Element{constructor(tag){this.tag=tag;this.children=[];this.events={};this.dataset={};this.isConnected=true;this.textContent='';}append(...items){this.children.push(...items);}addEventListener(k,fn){this.events[k]=fn;}setAttribute(k,v){this[k]=v;}querySelector(){return null;}}
test('actual native reminder menu returns navigation actions without executing a task',async()=>{
  const handlers=new Map();let clipboardReads=0,copy=0;
  const Menu={buildFromTemplate(items){assert(items.some(i=>i.label==='修改提醒'));assert(items.some(i=>i.label==='取消提醒'));return{popup(opts){items.find(i=>i.label==='修改提醒').click();opts.callback();}};}};
  require(path.join(stage,'desktop/chat-context-menu')).registerChatMenu({handle:(k,fn)=>handlers.set(k,fn)},
    {isTrustedMainFrame:()=>true,Menu,clipboard:{readText(){clipboardReads++;},writeText(){copy++;}},window:()=>({isDestroyed:()=>false,isVisible:()=>true})});
  assert.equal(await handlers.get('chat:context-menu')({}, {text:'合成提醒',reminder:true}),'reminder-edit');
  assert.equal(clipboardReads,0);assert.equal(copy,0);
});
test('compact receipt has one discoverable menu and no duplicate management card or direct cancel',async()=>{
  let menus=0,cancels=0,finish;
  const document={createElement:t=>new Element(t)},row=new Element('article');
  const ui=require(path.join(stage,'ui/r26-capabilities')).create(document,{chatContextMenu:()=>{menus++;return new Promise(r=>{finish=r;});},reminderCancel:()=>cancels++},{currentPersona:()=>A,compactReminders:true});
  const menu=ui.render(row,{status:'completed',personaId:A,reminderSource:SOURCE,detail:'合成真实回执'},A);
  assert.equal(menu.textContent,'⋯');assert.equal(row.children.length,1);assert.equal(row.dataset.reminderSource,SOURCE);
  const waiting=menu.events.click();menu.events.click();assert.equal(menus,1);finish('');await waiting;
  assert.equal(cancels,0);assert(!row.children.some(x=>x.className==='r26-capability'));
});
test('actual bubble right click forwards only its scoped reminder navigation',async()=>{
  const document={getSelection:()=>null};let sent,chosen;
  const row=new Element('article');row.dataset={messageId:'b'.repeat(32),reminderSource:SOURCE,reminderPersona:A};
  row.classList={contains:()=>false};const bubble={chatText:'合成原文'};row.contains=x=>x===bubble;
  const ui=require(path.join(stage,'ui/chat-interactions')).install({document,currentScope:()=>A+'|hybrid',busy:()=>false,
    api:{chatContextMenu:async p=>{sent=p;return 'reminder-edit';}},reminder:value=>chosen=value});
  ui.bind(row,{role:'assistant',text:'合成原文'});
  await row.events.contextmenu({target:{closest:()=>bubble},preventDefault(){}});
  assert.equal(sent.reminder,true);assert.equal(sent.text,'合成原文');assert.deepEqual(chosen,{personaId:A,source:SOURCE,action:'edit'});
});
test('the shell opens the original authenticated console instead of mounting a second manager',()=>{
  const source=fs.readFileSync(path.join(stage,'ui/app.js'),'utf8');assert(!source.includes('mountReminderOverview('));
  const start=source.indexOf('function openSharedReminders('),end=source.indexOf('const reminderManagerButton=',start);assert(start>0&&end>start);
  const state={baseUrl:'http://127.0.0.1:18298',preferences:{theme:'light'},personaId:A,consoleDirty:false},frame={dataset:{}};let page;
  const open=new Function('state','$','setPage','showToast','URLSearchParams',source.slice(start,end)+'\nreturn openSharedReminders;')(state,()=>frame,p=>page=p,()=>{},URLSearchParams);
  open(SOURCE,'edit');assert.equal(page,'console');const url=new URL(frame.src);assert.equal(url.pathname,'/console');assert.equal(url.hash,'#tab-f_reminder');assert.equal(url.searchParams.get('reminder_id'),SOURCE);
});
test('actual original console inline scripts compile and retain guarded store revisions',()=>{
  const html=fs.readFileSync(path.join(engine,'webadmin/index.html'),'utf8');const scripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];assert(scripts.length>0);
  scripts.forEach((m,i)=>new vm.Script(m[1],{filename:'owned-console-'+i+'.js'}));
  assert(html.includes("store:item.store||'reminders',revision:item.revision"));assert(html.includes("action:'shared_save'"));
});
test('build explicitly enables shared settings but keeps the original profile and fixed port',()=>{
  const source=fs.readFileSync(path.join(stage,'desktop/daily-release.js'),'utf8');
  assert(source.includes("environment.WHALE_SHARED_SETTINGS = '1'"));assert(source.includes('WhaleBuddy-R28-Unified-Daily-20261112'));assert(source.includes('port: 18298'));
});
