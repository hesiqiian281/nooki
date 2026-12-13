'use strict';
// Actual owned backend process/port, original authenticated APIs, fake model.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),target=path.join(root,'.runtime-cache/companion-ph1/acceptance-r36-isolated-20261113'),evidence=path.join(root,'.runtime-cache/r36-isolated-acceptance-20261113');
const resources=path.join(target,'bundle/win-unpacked/resources'),base=path.join(target,'acceptance-probe-root/appdata/WhaleBuddy-R36-Isolated-Acceptance-20261113/鲸鱼娘工作台'),origin='http://127.0.0.1:18336',PID='p_36aa0001';
const tag=process.argv[2]||'first';assert(/^[a-z0-9-]{1,40}$/.test(tag));
const env={};for(const n of Object.keys(process.env))if(/^(systemroot|windir|path|comspec|pathext|temp|tmp|number_of_processors|processor_architecture|os)$/i.test(n))env[n]=process.env[n];
const token=crypto.randomBytes(32).toString('hex'),hostToken=crypto.randomBytes(32).toString('hex');
Object.assign(env,{HOME:path.join(target,'acceptance-probe-root/home'),USERPROFILE:path.join(target,'acceptance-probe-root/home'),APPDATA:path.join(target,'acceptance-probe-root/appdata'),LOCALAPPDATA:path.join(target,'acceptance-probe-root/local'),
 BOT_DATA_DIR:path.join(base,'data'),BOT_ENV_FILE:path.join(base,'settings/.env'),BOT_LOG_DIR:path.join(base,'logs'),BOT_STICKER_DIR:path.join(base,'stickers'),HOST:'127.0.0.1',PORT:'18336',DESKTOP_APP_MODE:'1',DESKTOP_QQ_ENABLED:'0',DESKTOP_APP_TOKEN:token,R24_DSH_HOST_TOKEN:hostToken,DESKTOP_PARENT_PID:String(process.pid),
 WHALE_ACCEPTANCE_ISOLATED:'offline-replay-only',WHALE_ACCEPTANCE_RUN:'probe',WHALE_R28_UNIFIED:'1',WHALE_SHARED_SETTINGS:'1',WHALE_R29_EXISTING_GALLERY:'1',WHALE_R27_DAILY:'1',WHALE_R26_CAPABILITIES:'1',DESKTOP_MEMORY_INTENT_ENABLED:'1',PYTHONUTF8:'1'});
let child,cookie='',csrf='',phase=0,viewEpoch=0;const log=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function api(route,body,admin=false){const r=await fetch(origin+route,{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{}),...(admin?{cookie,origin,'x-console-csrf':csrf}:{}),'x-dsh-host-token':hostToken},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});const value=await r.json();assert.equal(r.status,200,route+': '+JSON.stringify(value));return value;}
async function start(){phase++;child=spawn(path.join(resources,'runtime/python.exe'),['-X','utf8','-I','-B',path.join(resources,'engine/isolated_acceptance.py')],{cwd:path.join(resources,'engine'),env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',x=>log.push(x.toString()));child.stderr.on('data',x=>log.push(x.toString()));
 for(let i=0;i<90;i++){if(child.exitCode!==null)throw Error('owned_backend_exited_'+child.exitCode);try{const s=await api('/app/api/status');assert.equal(s.qq_enabled,false);return;}catch{}await delay(500);}throw Error('owned_backend_not_ready');}
async function stop(){if(!child||child.exitCode!==null)return;const c=child;c.kill();await new Promise(r=>c.once('exit',r));for(let i=0;i<30;i++){try{await fetch(origin+'/app/api/status',{signal:AbortSignal.timeout(300)});}catch{return;}await delay(100);}throw Error('owned_port_not_released');}
async function login(){const r=await fetch(origin+'/console/api/admin/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({username:'synthetic',password:'LocalTest1234'})});const v=await r.json();assert.equal(v.ok,true,JSON.stringify(v));const cookies=r.headers.getSetCookie().map(x=>x.split(';')[0]);cookie=cookies.join('; ');csrf=decodeURIComponent(cookies.find(x=>x.startsWith('console_csrf=')).slice('console_csrf='.length));}
async function list(){return (await api('/console/api/reminder',{action:'list'},true)).items;}
async function chat(task){await api('/app/api/r28/view',{personaId:PID,viewEpoch:++viewEpoch,visible:true,chatting:false});let v=await api('/app/api/chat',{persona_id:PID,request_id:'isolated-'+crypto.randomUUID(),mode:'hybrid',text:'两分钟提醒我'+task});
 if(v.capability?.status==='pending')v=await api('/app/api/capability/decision',{personaId:PID,proposalId:v.capability.proposalId,decision:'approve'});
 assert.equal(v.capability?.status,'completed',JSON.stringify(v.capability));return v.capability.reminderSource;}
(async()=>{let result;try{
 await start();await login();const before=JSON.stringify(JSON.parse(fs.readFileSync(path.join(base,'data/relation.json'),'utf8')).records);
 let state=(await api('/console/api/relation',{action:'shared_get',persona_id:PID},true)).settings;
 await api('/console/api/relation',{action:'shared_save',persona_id:PID,mode:'hybrid',enabled:false,revision:state.revision},true);
 assert.equal(JSON.stringify(JSON.parse(fs.readFileSync(path.join(base,'data/relation.json'),'utf8')).records),before);
 const cancelled=await chat('核对隔离取消样例');let row=(await list()).find(r=>r.id===cancelled);assert(row);
 await api('/console/api/reminder',{action:'update',id:row.id,store:row.store,revision:row.revision,text:'隔离修改后取消',when:{kind:'once',at:row.at}},true);
 row=(await list()).find(r=>r.id===cancelled);await api('/console/api/reminder',{action:'delete',id:row.id,store:row.store,revision:row.revision},true);
 const due=await chat('核对隔离到期样例');row=(await list()).find(r=>r.id===due);
 let stamp=Math.ceil((Date.now()+3000)/60000)*60000;const d=new Date(stamp),two=n=>String(n).padStart(2,'0');
 const at=d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate())+'T'+two(d.getHours())+':'+two(d.getMinutes());
 await api('/console/api/reminder',{action:'update',id:row.id,store:row.store,revision:row.revision,text:row.text,when:{kind:'once',at}},true);
 console.log(JSON.stringify({phase:'waiting_owned_due',dueAt:at,realApiCalls:0}));
 let items=[];while(Date.now()<stamp+15000){items=(await api('/app/api/daily-inbox?persona_id='+PID)).items;if(items.length)break;await delay(1000);}
 assert.equal(items.length,1);assert.equal(items[0].historyStatus,'recorded');const mid=items[0].messageId;
 assert.equal((await api('/app/api/daily-inbox/ack',{personaId:PID,id:items[0].id})).acknowledged,true);assert.equal((await api('/app/api/daily-inbox?persona_id='+PID)).items.length,0);
 await delay(800);await stop();await start();await login();
 state=(await api('/console/api/relation',{action:'shared_get',persona_id:PID},true)).settings;assert.equal(state.configured,true);assert.equal(state.desktop_mode,'hybrid');assert.equal(state.desktop_enabled,false);
 const history=await api('/app/api/history?persona_id='+PID+'&mode=hybrid');assert.equal(history.messages.filter(r=>r.message_id===mid).length,1);
 assert.equal((await api('/app/api/daily-inbox?persona_id='+PID)).items.length,0);
 result={ok:true,fullBackendStarts:2,sharedSettingsPersisted:true,originalManagerEditCancel:true,realClockDue:true,historyAfterRestartOnce:true,port:18336,realApiCalls:0,realSpentCny:'0',qq:false,stopMethod:'owned child termination; full Electron shutdown checked separately'};
 }catch(e){result={ok:false,error:e.message,phase,realApiCalls:0};process.exitCode=1;}finally{await stop();fs.writeFileSync(path.join(evidence,'owned-backend-'+tag+'.log'),log.join(''),{flag:'wx'});fs.writeFileSync(path.join(evidence,'host-probe-'+tag+'.json'),JSON.stringify(result,null,2),{flag:'wx'});console.log(JSON.stringify(result));}})();
