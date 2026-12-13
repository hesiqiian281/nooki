'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),stage=process.env.R46_APP_SOURCE||path.join(root,'.runtime-cache/r46-shared-proactive-dsh-20261114/stage-source'),pid='p_12345678';
const source=n=>fs.readFileSync(path.join(stage,n),'utf8');
class El{
 constructor(tag){this.tag=tag;this.children=[];this.events={};this.isConnected=true;this.hidden=false;}
 append(...a){for(const n of a){n.parent=this;this.children.push(n);}}
 replaceChildren(...a){this.children=[];this.append(...a);}
 addEventListener(n,f){this.events[n]=f;}
 remove(){this.isConnected=false;}
}
test('actual shared settings show host quiet, disconnect and last declined event without generating',async()=>{
 const doc={createElement:t=>new El(t),visibilityState:'visible'};let reads=0;
 const d={reason:'quiet_hours',checkedAt:10000,nextAt:12000,todayCount:1,qqState:'disconnected',desktopState:'unfocused',lastEvent:{status:'declined',destination:'qq_private',created:9500}};
 const host={getProactiveSettings:async()=>{reads++;return{ok:true,settings:{personaId:pid,enabled:true,epoch:1,runtimeAuthorized:false,sharedOwner:true,commonPolicy:{max_per_day:2,cooldown:10800,idle:1800,quiet_start:22,quiet_end:8},diagnostics:d}};}};
 const ui=require(path.join(stage,'ui/r27-daily-ui')).create(doc,host,{executionState:true});ui.setPersona(pid);const box=ui.mountSettings(new El('root'),{hideResources:true});await ui.refreshSettings();
 const paragraphs=box.children.filter(e=>e.tag==='p').map(e=>e.textContent).join('\n');assert.match(paragraphs,/共用静默时段/);assert.match(paragraphs,/断线/);assert.match(paragraphs,/本次判断不发/);assert.equal(reads,1);
 const refresh=box.children.find(e=>e.tag==='button'&&e.textContent.includes('刷新判定'));await refresh.events.click();await Promise.resolve();assert.equal(reads,2);
});
test('preload independently bounds names and strips host paths and model fields',()=>{
 const src=source('desktop/preload.js'),start=src.indexOf('const R28_WORK_PHASES'),end=src.indexOf('contextBridge.exposeInMainWorld');
 assert(!src.includes("require('./dsh-directory-facts')"),'sandbox preload has no unsupported local module require');
 const c={require:n=>{assert.equal(n,'./dsh-directory-facts');return require(path.join(stage,'desktop/dsh-directory-facts'));}};
 vm.runInNewContext(src.slice(start,end)+'\nthis.project=r28WorkProgress;',c);
 const row={id:'11111111-1111-1111-1111-111111111111',personaId:pid,requestId:'owned',operation:'directory_list',status:'completed',calls:2,events:[],result:{verified:true,facts:{count:1,total:1,entries:[{name:'<script>.txt',kind:'file'}],truncated:false}},path:'private',reasoning:'private'};
 const result=c.project(row);assert(result);assert.equal(result.result.facts.entries[0].name,'<script>.txt');assert(!JSON.stringify(result).includes('private'));
 row.result.facts.entries[0].name='..\\secret';assert.equal(c.project(row),null);
});
test('public task UI renders local file names as text and explicitly labels excerpts',()=>{
 const doc={createElement:t=>new El(t)},container=new El('root');const ui=require(path.join(stage,'ui/r28-work-progress-ui')).create(doc,{}, {persona:()=>pid,container:()=>container});
 ui.render({id:'11111111-1111-1111-1111-111111111111',personaId:pid,operation:'directory_list',status:'completed',calls:2,events:[],result:{verified:true,narrative:'仅本机结果',facts:{entries:[{name:'<script>alert(1)</script>',kind:'file'}],truncated:true}}});
 const detail=container.children[0].children.find(e=>e.tag==='details'),body=detail.children[1];assert.equal(detail.open,true);
 assert(body.children.some(e=>e.textContent.includes('节选')));const list=body.children.find(e=>e.tag==='ul');assert.equal(list.children[0].textContent,'<script>alert(1)</script> [文件]');assert.equal(list.children[0].innerHTML,undefined);
});
test('diagnostics cross the existing IPC only as finite host metadata',()=>{
 const {settings}=require(path.join(stage,'desktop/r27-daily-ipc'));const raw={ok:true,personaId:pid,policy:{enabled:true,epoch:1,sharedOwner:true,diagnostics:{reason:'quiet_hours',checkedAt:10,nextAt:12,todayCount:0,qqState:'disconnected',desktopState:'hidden',lastEvent:null,apiKey:'private'}}};
 assert(!JSON.stringify(settings(raw,pid)).includes('private'));assert.equal(settings(raw,pid).settings.diagnostics.reason,'quiet_hours');raw.policy.diagnostics.reason='model generated explanation';assert.equal(settings(raw,pid).settings.diagnostics,undefined);
});
test('all changed JS and actual legacy console inline scripts parse',()=>{
 const files=['desktop/r24-readonly-task.js','desktop/r24-work-host.js','desktop/r26-dsh-router.js','desktop/r26-dsh-chat-bridge.js','desktop/r26-dsh-result.js','desktop/r28-work-progress.js','desktop/preload.js','desktop/r27-daily-ipc.js','desktop/dsh-directory-facts.js','desktop/dsh-directory-list.js','desktop/dsh-readonly-errors.js','ui/r27-daily-ui.js','ui/r28-work-progress-ui.js','ui/app.js'];
 for(const n of files)new vm.Script(source(n),{filename:n});
 const html=fs.readFileSync(process.env.R46_ENGINE_SOURCE?path.join(process.env.R46_ENGINE_SOURCE,'webadmin/index.html'):path.join(stage,'engine/webadmin/index.html'),'utf8');
 for(const [i,m]of [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].entries())new vm.Script(m[1],{filename:'console-inline-'+i});
 assert(html.includes('whale-open-proactive'));assert(source('ui/app.js').includes("setPage('settings')"));
});
