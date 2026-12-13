'use strict';
// Extend the owned R32/R31 real renderer+preload+IPC probe, not the live app.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'probe-r32-chat.cjs');let source=fs.readFileSync(original,'utf8');
source=source.replaceAll('candidate-ph1-r32-chat-repairs','candidate-ph1-r33-daily-experience').replaceAll('r32-chat-repairs-20261112','r33-daily-experience-20261112').replaceAll('ui-r32','ui-r33').replaceAll('R32 owned UI','R33 owned UI');
const once=(a,b)=>{assert.equal(source.split(a).length,2,a.slice(0,90));source=source.replace(a,b);};
once('  const fakeChats = [], galleryQueries = [];',`  const fakeChats = [], galleryQueries = [];
  let dueReady=false,reminderAcks=0,editCalls=0;
  const dueItem={id:'e'.repeat(64),personaId:A,text:'提醒：合成喝水',dueAt:1700000004,status:'pending',messageId:'f'.repeat(32),historyStatus:'recorded'};`);
once("  const until = async (code, message) => {",`  for(const name of ['app:capability-decision','app:daily-inbox','app:daily-ack']){ipcMain.removeHandler(name);registered.delete(name);}
  require(path.join(appRoot,'desktop/r26-capability-ipc')).registerIpc({handle},deps);
  deps.dialog.showMessageBox=async()=>({response:1}); // Owned fake native decision only.
  const originalRequest=deps.requestApi;
  deps.requestApi=async(route,options)=>{
    if(route.startsWith('/app/api/daily-inbox?')){
      calls.push({route});
      if(dueReady && !historyRows.some(row=>row.message_id===dueItem.messageId))historyRows.push({role:'assistant',content:dueItem.text,message_id:dueItem.messageId,ts:dueItem.dueAt});
      return {ok:true,items:dueReady?[dueItem]:[]};
    }
    if(route==='/app/api/daily-inbox/ack'){calls.push({route});reminderAcks++;dueReady=false;return {ok:true,id:dueItem.id,acknowledged:true};}
    if(route.startsWith('/app/api/r27/reminders?')){
      const legacy=new URL('http://synthetic'+route).searchParams.get('include_legacy_qq')==='1';calls.push({route});
      return {ok:true,overview:{schema:1,desktop:[{id:'r_'+'1'.repeat(24),text:'合成桌面事项',status:'scheduled',due_at:1900000000,
        origin:'desktop',persona_id:A,role_assignment:'current',delivery_claim:'local_record_only',revision:'2'.repeat(32)}],
        legacy_qq:legacy?[{id:'old-qq-one',text:'合成QQ事项',status:'scheduled',when:'2030-01-01T12:00',origin:'legacy_qq_private',persona_id:null,role_assignment:'unassigned_legacy',delivery_claim:'legacy_record_only_not_verified_delivery'}]:[],
        status:{desktop:'available',legacy_qq:legacy?'available':'not_requested'}}};
    }
    if(route==='/app/api/r27/reminders/edit'){calls.push({route});editCalls++;return {ok:true,status:'updated'};}
    if(route==='/app/api/r27/reminders/cancel'){calls.push({route});return {ok:true,status:'cancelled'};}
    if(route.startsWith('/app/api/r27/sticker?') && route.includes(ID(99)))return {asset_id:ID(99),mime:'image/png',base64:'YWJj'};
    const result=await originalRequest(route,options);
    if(route==='/app/api/chat' && result.ok){result.text='合成文字第一段。\\n\\n合成文字第二段。';result.reply_parts=['合成文字第一段。','合成文字第二段。'];result.sticker_id=ID(0);
      Object.assign(historyRows.at(-1),{content:result.text,reply_parts:result.reply_parts,sticker_id:result.sticker_id});}
    return result;
  };
  const until = async (code, message) => {`);
once('layout.width <= 450','layout.width <= 570');
once("      await capture('synthetic-gallery.png');",`      const themes=[];
      for(const theme of ['dark','light']){
        await evaluate("document.documentElement.dataset.theme='"+theme+"'");
        const colors=await evaluate("(() => { const p=document.getElementById('chat-gallery');return {background:getComputedStyle(p).backgroundColor,text:getComputedStyle(p).color,thumbnail:document.querySelector('.r29-gallery-choice img').getBoundingClientRect().height};})()");
        assert(colors.thumbnail>=84);assert.notEqual(colors.background,colors.text);themes.push({theme,...colors});
        await capture('synthetic-gallery-'+theme+'.png');
      }
      await evaluate("Array.from(document.querySelectorAll('#chat-gallery button')).find(b=>b.textContent==='放大预览').click();document.querySelector('.r29-gallery-choice').click()");
      await until("document.querySelector('.r33-gallery-preview img')?.naturalWidth>0",'preview did not decode');
      await capture('synthetic-gallery-preview.png');
      await evaluate("Array.from(document.querySelectorAll('.r33-gallery-preview button')).find(b=>b.textContent==='返回列表').click();Array.from(document.querySelectorAll('#chat-gallery button')).find(b=>b.textContent==='恢复点选').click()");
      await capture('synthetic-gallery.png');`);
once("      await evaluate(\"document.querySelector('.r29-gallery-header button').click()\");",`      assert.equal(await evaluate("document.getElementById('chat-gallery').hidden"),true);
      assert.equal(await evaluate("document.activeElement.id"),'chat-input');`);
once("      await capture('synthetic-three-submissions.png');",`      assert.equal(await evaluate("document.querySelector('.r28-message-sticker img')===null"),true,'sticker must wait for the second text bubble');
      await until("Array.from(document.querySelectorAll('.message.assistant')).at(-1).querySelectorAll('.bubble:not([hidden])').length===2 && document.querySelector('.r28-message-sticker img')?.naturalWidth>0",'ordered text+sticker did not finish');
      await capture('synthetic-three-submissions.png');`);
once("      assert.deepEqual(errors, []); assert.deepEqual(diagnostics, []);",`      await evaluate("(() => {const g=state.historyGeneration;appendMessage('assistant','合成先前第一段。'+String.fromCharCode(10,10)+'合成先前第二段。',1700000003,'9'.repeat(32),null,[],{replyParts:['合成先前第一段。','合成先前第二段。'],stickerId:'"+ID(0)+"',animate:true,current:()=>state.historyGeneration===g});window.whaleChatDelivery.flushAll();state.historyGeneration++;})()");
      await until("document.querySelector('[data-message-id=\\\"'+'9'.repeat(32)+'\\\"] .r28-message-sticker img')?.naturalWidth>0",'new send generation stranded an already committed sticker');
      dueReady=true;
      await evaluate('r26ReminderPoller.poll()');
      assert.equal(await evaluate("document.querySelectorAll('[data-message-id=\\\"'+'f'.repeat(32)+'\\\"]').length"),1);
      assert.equal(reminderAcks,1);await evaluate('r26ReminderPoller.poll()');assert.equal(reminderAcks,1);
      await capture('synthetic-reminder-chat.png');
      await evaluate('loadHistory()');assert.equal(await evaluate("document.querySelectorAll('[data-message-id=\\\"'+'f'.repeat(32)+'\\\"]').length"),1);
      await evaluate("appendMessage('assistant','合成图片失败后的文字仍可继续',1700000005,'d'.repeat(32),null,[],{stickerId:'"+ID(99)+"'})");
      await until("Array.from(document.querySelectorAll('.r33-sticker-status')).some(n=>n.textContent.includes('未能显示'))",'failed image had no visible outcome');
      await evaluate("Array.from(document.querySelectorAll('.r33-sticker-status')).find(n=>n.textContent.includes('未能显示')).scrollIntoView({block:'center'})");
      await capture('synthetic-sticker-failure.png');
      await evaluate("document.getElementById('open-reminder-management').click()");
      await until("document.getElementById('reminder-management').textContent.includes('合成桌面事项')",'desktop overview missing');
      await evaluate("document.querySelector('#reminder-management input[type=checkbox]').click()");
      await until("document.getElementById('reminder-management').textContent.includes('合成QQ事项')",'bound QQ overview missing');
      await evaluate("Array.from(document.querySelectorAll('#reminder-management button')).find(b=>b.textContent==='修改').click()");
      await evaluate("(() => {const box=document.getElementById('reminder-management'),inputs=box.querySelectorAll('input[type=text]');inputs[0].value='五分钟后';inputs[1].value='合成修改事项';const save=Array.from(box.querySelectorAll('button')).find(b=>b.textContent==='保存修改');save.click();save.click();})()");
      await until("document.getElementById('reminder-management').textContent.includes('修改已保存')",'edit receipt missing');assert.equal(editCalls,1);
      const titleVisible="(() => {const panel=document.getElementById('reminder-management'),title=panel.querySelector('strong'),r=title.getBoundingClientRect(),page=document.getElementById('page-settings').getBoundingClientRect();return r.top>=Math.max(0,page.top) && r.bottom<=Math.min(innerHeight,page.bottom) && panel.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()";
      await until(titleVisible,'management title did not become visible after page transition');
      const managerGeometry=await evaluate("(() => {const panel=document.getElementById('reminder-management'),r=panel.getBoundingClientRect(),t=panel.querySelector('strong').getBoundingClientRect(),page=document.getElementById('page-settings');return {top:r.top,bottom:r.bottom,width:r.width,height:r.height,titleTop:t.top,titleBottom:t.bottom,pageTop:page.getBoundingClientRect().top,pageScroll:page.scrollTop,documentScroll:document.scrollingElement.scrollTop,innerHeight};})()");
      fs.writeFileSync(path.join(profile,'manager-geometry.json'),JSON.stringify(managerGeometry,null,2));
      await capture('synthetic-manager-before-assert.png');
      assert.equal(await evaluate(titleVisible),true,'management title must be visible and unobscured in its actual scrollport');
      await capture('synthetic-reminder-management.png');
      window.webContents.reload();await until("document.querySelectorAll('[data-message-id=\\\"'+'f'.repeat(32)+'\\\"]').length===1",'durable reminder did not reload');
      await capture('synthetic-reminder-reload.png');
      assert.deepEqual(errors, []); assert.deepEqual(diagnostics, []);`);
once('        hiddenOwnedWindow: true, syntheticVisibility: true, realApiCalls: 0,','        themes,reminderAcks,editCalls,orderedSticker:true,failedStickerExplicit:true,reminderReloaded:true,hiddenOwnedWindow: true, syntheticVisibility: true, realApiCalls: 0,');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
