'use strict';
// Reuse the original hidden real-renderer/preload/IPC fixture. No app/profile/QQ.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r31-history.cjs');
let scaffold=fs.readFileSync(original,'utf8').split('app.whenReady().then')[0]
 .replaceAll('candidate-ph1-r31-history-startup','candidate-ph1-r37-natural-background')
 .replaceAll('r31-history-startup-20261112','r37-natural-background-stickers-20261113').replaceAll('ui-r31','ui-r37');
scaffold=scaffold.replace("ipcMain.removeHandler('chat:send');\nipcMain.handle('chat:send', () => { throw Error('chat:send forbidden'); });",'// Actual chat IPC with finite fake transport.');
const at="require(path.join(appRoot, 'desktop/ipc-chat')).registerChatIpc({ handle }, deps);";
if(scaffold.split(at).length!==2)throw Error('scaffold changed');
scaffold=scaffold.replace(at,`const nativeNotices=[],nativeDialogs=[],seen=[];let nativeVisible=true,nativeFocus=false,dialogAnswer=1;
const facade={isDestroyed:()=>!window||window.isDestroyed(),isVisible:()=>nativeVisible,isMinimized:()=>!nativeVisible,isFocused:()=>nativeFocus,
 get webContents(){return window.webContents;},on:(...a)=>window.on(...a),restore(){},show(){nativeVisible=true;},focus(){nativeFocus=true;},flashFrame(){}};
Object.defineProperty(deps,'mainWindow',{get:()=>window?facade:null});
deps.preferences={...DEFAULT_PREFERENCES};deps.r37Remember=key=>{seen.push(key);deps.preferences.r37NotificationSeen=seen.slice();};
deps.Notification=class extends require('node:events').EventEmitter{constructor(options){super();this.options=options;}show(){nativeNotices.push(this);}close(){this.emit('close');}static isSupported(){return true;}};
deps.dialog.showMessageBox=async(_w,options)=>{nativeDialogs.push(options);return{response:dialogAnswer};};
deps.ATTACHMENT_LIMITS={maxAttachments:4,maxImageBytes:20971520,maxImageTotalBytes:41943040};deps.CHAT_SEND_TIMEOUT_MS=5000;
${at}
`);
async function exercise(){
 handle('pet:set-activity',()=>({ok:true})); // Existing dynamic preload channel; no pet process/window.
 const history=[{role:'assistant',content:'合成旧历史\n    原缩进',ts:1700000000,message_id:'a'.repeat(32)}];
 let dueReady=false,dueAck=false;const saves=[],apiCalls=[];
 for(const n of [...registered].filter(n=>n.startsWith('r27:')||n==='r37:receipt-config')){ipcMain.removeHandler(n);registered.delete(n);}
 require(path.join(appRoot,'desktop/r27-daily-ipc')).registerIpc({handle},deps);
 deps.requestApi=async(route,options)=>{
  apiCalls.push(route);if(!ready)return{ok:false};
  if(route==='/app/api/personas')return{ok:true,personas:[{id:A,name:'合成鲸'},{id:B,name:'合成角色B'}]};
  if(route.startsWith('/app/api/history?'))return{ok:true,messages:route.includes(B)?[]:history};
  if(route==='/app/api/r28/view')return{ok:true};
  if(route==='/app/api/r28/receipt/config')return{ok:true,receiptNarration:JSON.parse(options.body).enabled,personaId:A};
  if(route.includes('proactive/state?'))return{ok:true,personaId:A,policy:{enabled:false,epoch:1},generation:{runtime_permit:false}};
  if(route.includes('proactive/pending?'))return{ok:true,items:[]};
  if(route==='/app/api/r28/proactive/tick')return{ok:true,status:'suppressed'};
  if(route.startsWith('/app/api/daily-inbox?')){
   if(!dueReady||dueAck||!route.includes(A))return{ok:true,items:[]};
   if(!history.some(r=>r.message_id==='d'.repeat(32)))history.push({role:'assistant',content:'合成到期提醒，已先入史',ts:1700000050,message_id:'d'.repeat(32)});
   return{ok:true,items:[{personaId:A,id:'owned-due',status:'pending',historyStatus:'recorded',messageId:'d'.repeat(32),text:'合成到期提醒，已先入史',dueAt:1700000050}]};
  }
  if(route==='/app/api/daily-inbox/ack'){dueAck=true;return{ok:true,id:'owned-due',acknowledged:true};}
  if(route==='/app/api/chat'){
   const body=JSON.parse(options.body);history.push({role:'user',content:body.text,ts:1700000001,message_id:'b'.repeat(32)},
    {role:'assistant',content:'合成回复第一段\n\n合成回复第二段',ts:1700000002,message_id:'c'.repeat(32)});
   return{ok:true,text:'合成回复第一段\n\n合成回复第二段',reply_parts:['合成回复第一段','合成回复第二段'],created_at:1700000002,message_id:'c'.repeat(32),user_message_id:'b'.repeat(32)};
  }
  return{ok:false,error:'未实现的合成路由'};
 };
 ipcMain.removeHandler('app:preferences');ipcMain.handle('app:preferences',()=>({ok:true,preferences:deps.preferences}));
 ipcMain.removeHandler('app:save-preferences');ipcMain.handle('app:save-preferences',(_e,v)=>{saves.push(v);deps.preferences={...deps.preferences,...v};return{ok:true,preferences:deps.preferences};});
 const until=async(code,why)=>{for(let i=0;i<160;i++){if(await evaluate(code))return;await delay(120);}throw Error(why);};
 app.whenReady().then(async()=>{let exit=1;const timeout=setTimeout(()=>app.exit(1),38000);
  try{
   window=new BrowserWindow({show:false,width:1100,height:800,webPreferences:{preload:fixturePreload,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
   window.webContents.session.webRequest.onBeforeRequest((details,cb)=>{const deny=!/^(file|data|blob|about|devtools):/.test(details.url);if(deny)blocked.push(new URL(details.url).protocol);cb({cancel:deny});});
   window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',e=>e.preventDefault());
   window.webContents.on('console-message',event=>{if(event.level==='error'||event.level===3)errors.push(event.message);});
   window.webContents.on('preload-error',(_e,_p,e)=>diagnostics.push(e.message));
   await window.loadFile(path.join(appRoot,'ui/index.html'));
   await evaluate("void Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'})");
   ready=true;window.webContents.send('app:backend-state',{ready:true});await evaluate('refreshState()');
   await until("state.personaId==='p_12345678'&&document.querySelectorAll('#message-list>.message').length===1",'initial actual history');
   await evaluate("setPage('settings');document.getElementById('r37NotifyPreview').checked=true;document.getElementById('r37Notify_reply').checked=false;document.getElementById('save-preferences').click()");
   await until("!document.getElementById('save-preferences').disabled",'settings save');
   assert.equal(saves.length,1);assert.equal(saves[0].r37Notify_reply,false);assert.equal(saves[0].r37NotifyPreview,true);
   const voices=()=>"Array.from(document.querySelectorAll('#page-settings button')).find(x=>x.textContent==='授权本次自然回执')";
   await evaluate(voices()+'.click()');await until("document.getElementById('page-settings').textContent.includes('本次许可已确认')",'native receipt approval');
   assert.equal(nativeDialogs.length,1);assert.equal(apiCalls.filter(x=>x.endsWith('/receipt/config')).length,1);
   dialogAnswer=0;await evaluate(voices()+'.click()');await until("document.getElementById('page-settings').textContent.includes('未获得许可')",'cancelled receipt');
   assert.equal(apiCalls.filter(x=>x.endsWith('/receipt/config')).length,1);
   await capture('settings-1100.png');
   deps.preferences={...deps.preferences,r37Notify_reply:true,r37NotifyPreview:false};nativeVisible=false;nativeFocus=false;
   await evaluate("setPage('chat');document.getElementById('chat-input').value='合成普通分享';document.getElementById('chat-input').dispatchEvent(new Event('input'));document.getElementById('chat-form').requestSubmit()");
   await until('!state.busy&&document.querySelectorAll(\'#message-list>.message\').length>=3','actual chat IPC');
   assert.equal(nativeNotices.length,1);assert(!nativeNotices[0].options.body.includes('第二段'));
   await evaluate("selectPersona('p_87654321')");await until("state.personaId==='p_87654321'",'switch B');
   await evaluate("document.getElementById('chat-input').value='保留的合成草稿'");nativeNotices[0].emit('click');
   await delay(1200);assert.equal(await evaluate('state.personaId'),B);assert.equal(await evaluate("document.getElementById('chat-input').value"),'保留的合成草稿');
   await evaluate("document.getElementById('chat-input').value=''");await until("state.personaId==='p_12345678'",'notification role after draft');
   nativeVisible=false;nativeFocus=false;dueReady=true;
   await until("document.getElementById('message-list').textContent.includes('合成到期提醒，已先入史')",'native background inbox/ACK/real preload refresh');
   assert(dueAck);assert.equal(nativeNotices.length,2);assert.equal(history.filter(r=>r.message_id==='d'.repeat(32)).length,1);
   for(const width of [900,1280]){window.setSize(width,760);await evaluate("setPage('settings');document.getElementById('r37Notify_reply').scrollIntoView({block:'center'})");await capture('settings-'+width+'.png');}
   assert.deepEqual(errors,[]);assert.deepEqual(diagnostics,[]);
   const result={ok:true,sealed,actualRenderer:true,actualPreloadBodySha256:crypto.createHash('sha256').update(preload).digest('hex'),actualChatIpc:true,nativeNotificationReplacement:true,
    notifications:nativeNotices.map(x=>x.options),settingsSaves:saves.length,nativeDialogs:nativeDialogs.length,draftPreserved:true,clickedRole:A,backgroundReminderAfterHistory:true,
    errors,diagnostics,blocked,apiCalls,realApiCalls:0,keyReads:0,qqOperations:0,userProfileOpened:false,profile};
   fs.writeFileSync(path.join(profile,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));exit=0;
  }catch(e){console.error(e.stack);fs.writeFileSync(path.join(profile,'failure.json'),JSON.stringify({error:e.message,errors,diagnostics,calls:apiCalls,ipcCalls},null,2));}
  finally{clearTimeout(timeout);window?.destroy();app.exit(exit);}
 });
}
const code=scaffold+'\n('+exercise.toString()+')();';
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
