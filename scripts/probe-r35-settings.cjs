'use strict';
// Reuse R34 hidden renderer/preload/IPC; original console is served entirely
// by in-session owned interception. No socket, user backend or real QQ exists.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'probe-r34-reply.cjs');let wrapper=fs.readFileSync(original,'utf8');
wrapper=wrapper.replaceAll('candidate-ph1-r34-reply-protocol','candidate-ph1-r35-shared-settings').replaceAll('r34-reply-protocol-20261113','r35-shared-settings-20261113').replaceAll("'ui-r34'","'ui-r35'");
function settings(){
 const once=(a,b)=>{assert.equal(source.split(a).length,2,a.slice(0,100));source=source.replace(a,b);};
 // Hidden normal windows can return a stale subframe surface even after DOM
 // and rAF readiness. Use Electron's owned offscreen compositor for captures.
 once('preload: fixturePreload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,',
      'preload: fixturePreload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true,');
 // Chromium layout uses 1/64 CSS px; GPU/offscreen float serialization can
 // differ below that unit. Still require exactly the same layout-unit height.
 once('assert.equal(layout.messageHeight, height);',"assert.equal(Math.round(layout.messageHeight*64),Math.round(height*64),'gallery must preserve chat layout-unit height');");
 once('  const diagnosticChats=[];',`  const diagnosticChats=[],settingsChats=[],consolePosts=[],consoleRequests=[];let sharedSettingSaves=0;
  const REMINDER='r_'+'a'.repeat(24);
  const consoleState={ok:true,core:{fields:[],values:{},providers:[],keys:{}},status:{memes:{},behavior:{}},
    panels:[{feature:'reminder',title:'提醒',enabled:true,settings:[],state:{}},{feature:'relation',title:'关系养成',enabled:true,settings:[],state:{}}],
    personas:[{id:A,name:'合成角色',text:'合成身份',card:{}}],persona_current:A,persona_names:['合成角色'],persona_active:'合成角色',
    scopes:[],relation:[],relation_modes:{},relation_init:{},
    reminders:[{id:REMINDER,scope:'desktop:local-user:persona:'+A,persona_id:A,delivery_channel:'desktop',text:'合成待改本机事项',kind:'once',at:'2030-01-01T12:00',enabled:true,store:'reminders',revision:'a'.repeat(32)},
      {id:'r_'+'b'.repeat(24),scope:'desktop:local-user:persona:'+A,persona_id:A,text:'合成旧SQL事项',kind:'once',at:'2030-01-01T12:01',enabled:true,store:'legacy_desktop',revision:'b'.repeat(32)},
      {id:'r_old_qq',scope:'private:12345678',text:'合成QQ事项',kind:'daily',time:'23:00',enabled:true,store:'reminders',revision:'c'.repeat(32)}],
    shared_settings:[{persona_id:A,name:'合成角色',settings:{status:'different',desktop_mode:'hybrid',qq_mode:'companion',desktop_enabled:true,qq_enabled:false,revision:'d'.repeat(32),configured:false,value_state:'separate_values_preserved'}}]};`);
 once("    if(route==='/app/api/chat' && JSON.parse(options.body).text==='合成格式错误检查'){",`    if(route==='/app/api/chat' && JSON.parse(options.body).text==='合成共享提醒'){
      settingsChats.push(JSON.parse(options.body));const messageId='6'.repeat(32),userId='5'.repeat(32);
      historyRows.push({role:'user',content:'合成共享提醒',message_id:userId,ts:1700000012},{role:'assistant',content:'合成登记回执。',message_id:messageId,ts:1700000013,reminder:{source:REMINDER,personaId:A}});
      return {ok:true,text:'合成登记回执。',message_id:messageId,user_message_id:userId,created_at:1700000013,capability:{status:'completed',personaId:A,reminderSource:REMINDER,detail:'合成真实创建回执',dueAt:1900000000}};
    }
    if(route==='/app/api/chat' && JSON.parse(options.body).text==='合成格式错误检查'){`);
 once("      window.webContents.session.webRequest.onBeforeRequest((details, callback) => {",`      const ownedOrigin='http://127.0.0.1:18298';
      const engine=path.join(candidate,'bundle/win-unpacked/resources/engine');
      const installed=window.webContents.session.protocol.interceptBufferProtocol('http',(request,respond)=>{
        const url=new URL(request.url);consoleRequests.push({url:request.url,method:request.method});
        if(url.origin!==ownedOrigin){respond({error:-10});return;}
        if(url.pathname==='/console'){
          const html=fs.readFileSync(path.join(engine,'webadmin/index.html'),'utf8');
          const observation="<script>window.r35ConsoleErrors=[];addEventListener('error',e=>r35ConsoleErrors.push(String(e.message)));addEventListener('unhandledrejection',e=>r35ConsoleErrors.push(String(e.reason&&e.reason.stack||e.reason)));</script>";
          respond({mimeType:'text/html',data:Buffer.from(html.replace('<head>','<head>'+observation))});return;}
        if(url.pathname.startsWith('/console/desktop/assets/')){const name=url.pathname.split('/').pop();
          if(!['tokens.css','console-theme.css'].includes(name)){respond({error:-10});return;}
          respond({mimeType:'text/css',data:fs.readFileSync(path.join(engine,'webadmin/desktop',name))});return;}
        let value={ok:false,error:'Owned fixture route unavailable'};
        if(url.pathname==='/console/api/admin/status')value={ok:true,authed:true,setup_required:false};
        if(url.pathname==='/console/api/state')value=consoleState;
        if(request.method==='POST' && ['/console/api/reminder','/console/api/relation'].includes(url.pathname)){
          const raw=Buffer.concat((request.uploadData||[]).map(item=>item.bytes||Buffer.alloc(0))).toString('utf8');
          const body=JSON.parse(raw);consolePosts.push({path:url.pathname,body});
          if(url.pathname.endsWith('/reminder')){editCalls++;value={ok:true,status:'updated'};const row=consoleState.reminders.find(r=>r.id===body.id&&r.store===body.store);if(row&&body.action==='update'){row.text=body.text;row.at=body.when.at;}}
          else{sharedSettingSaves++;value={ok:true,status:'updated'};consoleState.shared_settings[0].settings={...consoleState.shared_settings[0].settings,status:'shared',configured:true,desktop_mode:body.mode,qq_mode:body.mode,desktop_enabled:body.enabled,qq_enabled:body.enabled};}
        }
        respond({mimeType:'application/json',data:Buffer.from(JSON.stringify(value))});
      });assert.equal(installed,true,'synthetic interception must precede all HTTP');
      ipcMain.removeHandler('app:state');registered.delete('app:state');
      handle('app:state',()=>({backendReady:ready,baseUrl:ownedOrigin,dailyPreview:true,packaged:true,version:'synthetic-R35',runtimeStatusExportEnabled:false}));
      ipcMain.removeHandler('chat:context-menu');registered.delete('chat:context-menu');
      require(path.join(appRoot,'desktop/chat-context-menu')).registerChatMenu({handle},{isTrustedMainFrame:deps.isTrustedMainFrame,clipboard:{writeText(){throw Error('clipboard not used');}},window:()=>({isDestroyed:()=>!window||window.isDestroyed(),isVisible:()=>true}),
        Menu:{buildFromTemplate(items){return{popup(options){items.find(i=>i.label==='修改提醒').click();options.callback();}};}}});
      window.webContents.session.webRequest.onBeforeRequest((details, callback) => {`);
 once("        const deny = !/^(?:file|data|blob|about|devtools):/.test(details.url);","        const deny = !/^(?:file|data|blob|about|devtools):/.test(details.url) && !details.url.startsWith(ownedOrigin+'/');");
 const start=source.indexOf('      await evaluate("document.getElementById(\'open-reminder-management\').click()');
 const end=source.indexOf('      assert.equal(await evaluate("document.querySelectorAll(\'.reply-protocol-diagnostic\')',start);
 assert(start>0&&end>start);
 source=source.slice(0,start)+`      assert.equal(await evaluate("document.getElementById('reminder-management')===null"),true,'no second manager in settings');
      await evaluate("state.baseUrl='http://127.0.0.1:18298';document.getElementById('chat-input').value='合成共享提醒';submitChatInput();state.chatBurst.flush()");
      await until("!state.busy && document.querySelector('[data-reminder-source] button.text-button[aria-label]')!==null",'compact reminder options missing');
      assert.equal(settingsChats.length,1);assert.equal(await evaluate("document.querySelectorAll('.r26-capability').length"),0);
      await evaluate("document.querySelector('[data-reminder-source] button.text-button[aria-label]').scrollIntoView({block:'center'})");
      await until("(() => {const b=document.querySelector('[data-reminder-source] button.text-button[aria-label]'),r=b.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===b;})()",'compact menu must be visibly reachable');
      await until("document.querySelector('[data-reminder-source]').getAnimations({subtree:true}).every(a=>!a.pending&&a.playState!=='running')",'receipt animation must finish before visual review');
      await capture('synthetic-compact-reminder.png');
      await evaluate("document.querySelector('[data-reminder-source] button.text-button[aria-label]').click()");
      await until("state.page==='console' && document.getElementById('console-frame').src.includes('#tab-f_reminder')",'right click did not use original manager');
      let consoleFrame;
      for(let attempt=0;attempt<60;attempt++){
        consoleFrame=window.webContents.mainFrame.frames.find(f=>f.url.startsWith(ownedOrigin+'/console?'));
        if(consoleFrame && await consoleFrame.executeJavaScript("Array.from(document.querySelectorAll('#sec-f_reminder input[type=text]')).some(n=>n.value==='合成QQ事项')"))break;
        await delay(50);
      }
      assert(consoleFrame);assert.equal(await consoleFrame.executeJavaScript("Array.from(document.querySelectorAll('#sec-f_reminder input[type=text]')).some(n=>n.value==='合成旧SQL事项')"),true);
      const untilConsole=async(code,note)=>{for(let n=0;n<60;n++){if(await consoleFrame.executeJavaScript(code))return;await delay(50);}
        const geometry=await consoleFrame.executeJavaScript("(() => {const b=Array.from(document.querySelectorAll('#sec-f_reminder .vrow button')).find(b=>b.textContent==='保存'),r=b?.getBoundingClientRect(),hit=r&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2),ancestors=[];for(let n=b;n&&ancestors.length<15;n=n.parentElement){const c=getComputedStyle(n);ancestors.push({tag:n.tagName,id:n.id,classes:n.className,scrollTop:n.scrollTop,clientHeight:n.clientHeight,scrollHeight:n.scrollHeight,overflow:c.overflowY,zoom:c.zoom,transform:c.transform});}return {errors:window.r35ConsoleErrors,hash:location.hash,ready:document.readyState,refreshing:_refreshing,scrollY,rootScroll:document.scrollingElement.scrollTop,ancestors,viewport:{width:innerWidth,height:innerHeight},rect:r&&{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},hit:hit&&{tag:hit.tagName,classes:hit.className,text:hit.textContent.slice(0,80)},sectionStyle:getComputedStyle(document.getElementById('sec-f_reminder')).display,sectionClass:document.getElementById('sec-f_reminder').className};})()");
        geometry.outer=await evaluate("(() => {const f=document.getElementById('console-frame'),r=f.getBoundingClientRect();return {baseUrl:state.baseUrl,page:state.page,hidden:f.hidden,display:getComputedStyle(f).display,rect:{top:r.top,bottom:r.bottom,height:r.height},frames:document.querySelectorAll('iframe').length};})()");
        fs.writeFileSync(path.join(profile,'console-control-geometry.json'),JSON.stringify(geometry,null,2));await capture('synthetic-manager-control-failure.png');
        throw Error(note+': '+JSON.stringify(geometry));};
      const managerSave="Array.from(document.querySelectorAll('#sec-f_reminder .vrow')).find(r=>r.querySelector('input[type=text]')?.value==='合成待改本机事项').querySelector('button')";
      await untilConsole("!_refreshing && _pendingActions===0 && document.getElementById('sec-f_reminder').classList.contains('active')",'original console must finish initial render before scrolling');
      await capture('synthetic-original-manager-before-scroll.png');
      await consoleFrame.executeJavaScript("(() => {const r=("+managerSave+").getBoundingClientRect();window.scrollTo({top:scrollY+r.bottom-innerHeight+16,behavior:'instant'});})()");
      await untilConsole("(() => {const b="+managerSave+",r=b.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()",'original manager Save must be visible and unobscured');
      await consoleFrame.executeJavaScript("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      await capture('synthetic-original-reminder-manager.png');
      await consoleFrame.executeJavaScript("(() => {const row=Array.from(document.querySelectorAll('#sec-f_reminder .vrow')).find(r=>r.textContent.includes('合成待改本机事项')||r.querySelector('input[type=text]')?.value==='合成待改本机事项');row.querySelector('input[type=text]').value='合成修改保存';const b=Array.from(row.querySelectorAll('button')).find(b=>b.textContent==='保存');b.click();b.click();})()");
      for(let attempt=0;attempt<30&&editCalls<1;attempt++)await delay(50);assert.equal(editCalls,1);
      assert.equal(consolePosts[0].body.store,'reminders');assert.equal(consolePosts[0].body.id,REMINDER);
      await untilConsole("!_refreshing && _pendingActions===0 && Array.from(document.querySelectorAll('#sec-f_reminder input[type=text]')).some(n=>n.value==='合成修改保存')",'original manager save did not refresh');
      await consoleFrame.executeJavaScript("show('f_relation');document.getElementById('sec-f_relation').scrollIntoView({block:'start'})");
      const sharedSave="Array.from(document.querySelectorAll('#sec-f_relation button')).find(b=>b.textContent==='保存双方设置')";
      await capture('synthetic-shared-settings-before-scroll.png');
      await untilConsole("(() => {for(let n="+sharedSave+";n;n=n.parentElement){const c=getComputedStyle(n);if(Number(c.opacity)<0.99||c.visibility!=='visible')return false;}return document.getElementById('sec-f_relation').getAnimations({subtree:true}).every(a=>!a.pending&&a.playState!=='running');})()",'shared settings animations must finish before visual review');
      await consoleFrame.executeJavaScript("(() => {const r=("+sharedSave+").getBoundingClientRect();window.scrollTo({top:scrollY+r.bottom-innerHeight+16,behavior:'instant'});})()");
      await untilConsole("(() => {const b="+sharedSave+",r=b.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()",'shared settings Save must be visible and unobscured');
      await consoleFrame.executeJavaScript("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      await capture('synthetic-shared-role-settings.png');
      await consoleFrame.executeJavaScript("(() => {const b=Array.from(document.querySelectorAll('#sec-f_relation button')).find(b=>b.textContent==='保存双方设置');b.click();b.click();})()");
      for(let attempt=0;attempt<30&&sharedSettingSaves<1;attempt++)await delay(50);assert.equal(sharedSettingSaves,1);
      assert.equal(consolePosts.at(-1).body.action,'shared_save');assert.equal(consolePosts.at(-1).body.persona_id,A);assert(!('affection' in consolePosts.at(-1).body));
      await evaluate("setPage('chat');loadHistory()");
      assert.equal(await evaluate("document.querySelectorAll('[data-reminder-source]').length"),1,'history restores exact reminder source');
      window.webContents.reload();await until("document.querySelectorAll('[data-reminder-source]').length===1",'compact reminder did not restore after reload');
      await capture('synthetic-shared-reminder-reload.png');
`+source.slice(end);
 once('        diagnosticChats,safeDiagnostic,diagnosticLayout,','        settingsChats,consolePosts,consoleRequests,sharedSettingSaves,originalManagerOnly:true,compactReminder:true,visibleControlsHitTested:true,animationsSettledBeforeReview:true,diagnosticChats,safeDiagnostic,diagnosticLayout,');
}
const marker="wrapper=wrapper.replace(anchor,'('+extend.toString()+')();\\n'+anchor);";assert.equal(wrapper.split(marker).length,2);
wrapper=wrapper.replace(marker,"wrapper=wrapper.replace(anchor,'('+extend.toString()+')();\\n'+"+JSON.stringify('('+settings.toString()+')();\n')+"+anchor);");
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(wrapper,original);
