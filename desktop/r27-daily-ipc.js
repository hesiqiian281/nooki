'use strict';
const path=require('node:path'),fs=require('node:fs');
const PID=/^p_[a-f0-9]{8}$/,ID=/^[A-Za-z0-9_-]{1,128}$/,ASSET=/^[A-Za-z0-9_-]{1,80}$/;
const valid=(value,re)=>typeof value==='string' && re.test(value);
const exact=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k));
const error=()=>({ok:false,error:'本地操作未确认；未自动重试'});
function reminderStatus(raw){
 const reasons=new Set(["reply_json","reply_duplicate_key","reply_keys","reply_unconfirmed_due","reply_response_shape","reply_finish","reply_tools","reply_content","reply_sensitive_echo","reply_registered_type","reply_registered_length","reply_registered_controls","reply_registered_slots","reply_registered_characters","reply_registered_claim","reply_registered_promise","reply_due_type","reply_due_length","reply_due_controls","reply_due_slots","reply_due_characters","reply_due_claim","reply_due_promise",'none','entered','provider_started','http_started','complete','cached_expression','provider_unavailable','model_not_configured','global_disabled','global_budget','item_changed','identity_changed','source_changed','configuration_changed','event_inflight','event_already_attempted','timeout','revoked','client_failure','reply_invalid','usage_unknown','shutdown','fallback','group_unchanged']);
 if(raw?.mode!=='automatic'||raw.processOnly!==true||!reasons.has(raw.lastReason)||!['entered','providerStarted','httpStarted','completed'].every(k=>Number.isSafeInteger(raw[k])&&raw[k]>=0))return null;
 return {mode:'automatic',processOnly:true,entered:raw.entered,providerStarted:raw.providerStarted,httpStarted:raw.httpStarted,completed:raw.completed,lastReason:raw.lastReason};
}
function diagnosticStatus(v){
 const reasons=new Set(['not_authorized','disabled','quiet_hours','resting','chatting','recent_chat','inflight','cooldown','daily_limit','event_capacity','no_destination','ready','closed','schedule_busy','global_budget','model_not_configured']);
 if(!v||!reasons.has(v.reason)||!Number.isFinite(v.checkedAt)||v.checkedAt<0
  ||!['disabled','not_authorized','online','disconnected'].includes(v.qqState)
  ||!['stale','hidden','unfocused','busy','present'].includes(v.desktopState)
  ||!Number.isSafeInteger(v.todayCount)||v.todayCount<0||!Number.isFinite(v.nextAt))return null;
 const last=v.lastEvent;
 if(last && (!['generating','queued','sending','declined','discarded','unknown','expired','delivered','presented'].includes(last.status)
  ||!['desktop','qq_private'].includes(last.destination)||!Number.isFinite(last.created)))return null;
 return {reason:v.reason,checkedAt:v.checkedAt,nextAt:v.nextAt,todayCount:v.todayCount,qqState:v.qqState,desktopState:v.desktopState,
  lastEvent:last?{status:last.status,destination:last.destination,created:last.created}:null};
}
function settings(raw,pid){const p=raw?.policy,voice=reminderStatus(raw?.reminderNarration),diagnostics=diagnosticStatus(p?.diagnostics);return raw?.ok===true && raw.personaId===pid && p && typeof p.enabled==='boolean' && Number.isSafeInteger(p.epoch) && p.epoch>=0 ? {ok:true,settings:{personaId:pid,enabled:p.enabled,epoch:p.epoch,runtimeAuthorized:raw.generation?.runtime_permit===true,sharedOwner:p.sharedOwner===true,...(p.sharedOwner===true?{commonPolicy:Object.fromEntries(['quiet_start','quiet_end','cooldown','idle','max_per_day'].map(k=>[k,p[k]]))}:{}),...(diagnostics?{diagnostics}:{}),...(voice?{reminderNarration:voice}:{})}}:error();}
function registerIpc(ipcMain,deps){
 const io=deps.fs || fs,dialog=deps.dialog;
 const trusted=e=>deps.isTrustedMainFrame(e);
 const get=(route,pid,more='')=>deps.requestApi('/app/api/r27/'+route+'?persona_id='+encodeURIComponent(pid)+more,{timeoutMs:10000});
 const post=(route,body)=>deps.requestApi('/app/api/r27/'+route,{method:'POST',body:JSON.stringify(body),timeoutMs:10000});
 const native=async(method,opts)=>deps.mainWindow && !deps.mainWindow.isDestroyed()?dialog[method](deps.mainWindow,opts):dialog[method](opts);
 let importing=false;
 ipcMain.handle('r27:state',async(e,pid)=>{if(!trusted(e)||!valid(pid,PID))return error();try{return settings(await get('proactive/state',pid),pid);}catch{return error();}});
 ipcMain.handle('r27:config',async(e,p)=>{const r=await require('./r37-native-consent').configure(deps,e,p);return r?.ok===true?settings(r,p.personaId):r;});
 ipcMain.handle('r37:receipt-config',(e,p)=>require('./r37-native-consent').configure(deps,e,p,'receipt'));
 ipcMain.handle('r27:activity',async(e,pid)=>{if(!trusted(e)||!valid(pid,PID))return error();try{return settings(await post('proactive/activity',{personaId:pid}),pid);}catch{return error();}});
 ipcMain.handle('r27:pending',async(e,pid)=>{if(!trusted(e)||!valid(pid,PID))return error();try{
  const r=await get('proactive/pending',pid);if(r?.ok!==true || !Array.isArray(r.items)||r.items.length>20)return error();const items=[];
  for(const c of r.items){if(!valid(c?.event_id,ID)||!Number.isSafeInteger(c.epoch)||c.epoch<0||typeof c.text!=='string'||c.text.length>280||!Number.isFinite(c.expires)||c.status!=='queued')return error();items.push({personaId:pid,event_id:c.event_id,epoch:c.epoch,text:c.text,expires:c.expires,status:'queued'});}return {ok:true,items};
 }catch{return error();}});
 ipcMain.handle('r27:ack',async(e,p)=>{if(!trusted(e)||!exact(p,['personaId','eventId'])||!valid(p.personaId,PID)||!valid(p.eventId,ID))return error();try{
  const r=await post('proactive/ack',p);return r?.ok===true && r.eventId===p.eventId && ['presented','cancelled','expired'].includes(r.status)?{ok:true,eventId:r.eventId,status:r.status,...((r.historyStatus==='recorded'||r.historyStatus?.status==='recorded')?{historyStatus:'recorded'}:{})}:error();
 }catch{return error();}});
 ipcMain.handle('r27:reminders',async(e,p)=>{
  if(!trusted(e)||!exact(p,['personaId','includeLegacyQq'])||!valid(p.personaId,PID)||typeof p.includeLegacyQq!=='boolean')return error();
  try{const r=await get('reminders',p.personaId,'&include_legacy_qq='+(p.includeLegacyQq?'1':'0'));const o=r?.overview;
   const statuses=new Set(['available','unavailable','not_requested','not_linked','failed','binding_changed']);
   if(r?.ok!==true||o?.schema!==1||!statuses.has(o.status?.desktop)||!statuses.has(o.status?.legacy_qq)||!Array.isArray(o.desktop)||!Array.isArray(o.legacy_qq)||o.desktop.length>20||o.legacy_qq.length>20||(!p.includeLegacyQq&&o.legacy_qq.length))return error();
   const result={schema:1,desktop:[],legacy_qq:[],status:{desktop:o.status.desktop,legacy_qq:o.status.legacy_qq}};
   for(const [key,rows]of [['desktop',o.desktop],['legacy_qq',o.legacy_qq]])for(const row of rows){
    if(!valid(row?.id,ASSET)||typeof row.text!=='string'||row.text.length>240||typeof row.status!=='string'||row.status.length>40)return error();
    if(key==='desktop'){if(row.origin!=='desktop'||row.persona_id!==p.personaId||row.role_assignment!=='current'||row.delivery_claim!=='local_record_only'||!(row.due_at===null||typeof row.due_at==='number'&&Number.isFinite(row.due_at)))return error();result.desktop.push({id:row.id,text:row.text,status:row.status,due_at:row.due_at,origin:'desktop',...(row.text_limited===true?{textLimited:true}:{}),...(/^[a-f0-9]{32}$/.test(row.revision || '')?{revision:row.revision}:{})});}
    else{if(row.origin!=='legacy_qq_private'||row.persona_id!==null||row.role_assignment!=='unassigned_legacy'||row.delivery_claim!=='legacy_record_only_not_verified_delivery'||typeof row.when!=='string'||row.when.length>20)return error();result.legacy_qq.push({id:row.id,text:row.text,status:row.status,when:row.when,origin:'legacy_qq_private'});}
   }return{ok:true,overview:result};
  }catch{return error();}
 });
 ipcMain.handle('r27:reminder-edit',async(e,p)=>{
  if(!trusted(e)||!exact(p,['personaId','source','when','text','revision'])||!valid(p.personaId,PID)||!valid(p.source,ASSET)
    ||typeof p.when!=='string'||!p.when.trim()||p.when.length>80||typeof p.text!=='string'||!p.text.trim()||p.text.length>500
    ||typeof p.revision!=='string'||!/^[a-f0-9]{32}$/.test(p.revision))return error();
  try{const r=await post('reminders/edit',p);return r?.ok===true&&['updated','not_current'].includes(r.status)?{ok:true,status:r.status}:error();}catch{return error();}
 });
 ipcMain.handle('r27:reminder-cancel',async(e,p)=>{
  if(!trusted(e)||!exact(p,['personaId','source'])||!valid(p.personaId,PID)||!valid(p.source,ASSET))return error();
  try{
   const snapshot=await get('reminders',p.personaId,'&include_legacy_qq=0');
   const rows=snapshot?.overview?.desktop;
   if(snapshot?.ok!==true||!Array.isArray(rows)||rows.length>20)return error();
   const row=rows.find(r=>r?.id===p.source && r.origin==='desktop' && r.persona_id===p.personaId && r.role_assignment==='current' && ['scheduled','queued'].includes(r.status));
   if(!row||typeof row.text!=='string'||row.text.length>240||!trusted(e))return error();
   const answer=await native('showMessageBox',{type:'question',buttons:['保留提醒','取消待执行提醒'],defaultId:0,cancelId:0,title:'取消本地提醒',message:'取消指定角色这条待执行的桌面提醒？',detail:'目标角色：'+p.personaId+'\n'+row.text+'\n此确认固定指向上述角色；即使窗口切换角色，目标也不会改变。仅阻止后续投递，不会撤回已经显示的消息，也不修改 QQ 提醒。'});
   if(answer.response!==1)return{ok:false,cancelled:true};if(!trusted(e))return error();
   const r=await post('reminders/cancel',p);return r?.ok===true&&['cancelled','not_found'].includes(r.status)?{ok:true,status:r.status}:error();
  }catch{return error();}
 });
 ipcMain.handle('r27:preview',async(e,pid)=>{if(!trusted(e)||!valid(pid,PID))return error();try{const r=await post('proactive/preview',{personaId:pid});return r?.ok===true&&r.kind==='local_test'&&typeof r.text==='string'&&r.text.length<=500?{ok:true,kind:'local_test',text:r.text}:error();}catch{return error();}});
 ipcMain.handle('r27:assets',async(e,pid)=>{if(!trusted(e)||!valid(pid,PID))return error();try{const r=await get('stickers',pid);if(r?.ok!==true||!Array.isArray(r.items)||r.items.length>256)return error();const items=[];for(const a of r.items){if(!valid(a?.asset_id,ASSET)||typeof a.label!=='string'||a.label.length>80)return error();items.push({asset_id:a.asset_id,label:a.label});}return{ok:true,items};}catch{return error();}});
 ipcMain.handle('r27:asset',async(e,p)=>{if(!trusted(e)||!exact(p,['personaId','assetId'])||!valid(p.personaId,PID)||!valid(p.assetId,ASSET))return error();try{
  const r=await get('sticker',p.personaId,'&asset_id='+encodeURIComponent(p.assetId));if(r?.asset_id!==p.assetId||!['image/png','image/jpeg','image/gif','image/webp'].includes(r.mime)||typeof r.base64!=='string'||!r.base64.length||r.base64.length>5592408||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(r.base64))return error();return {asset_id:r.asset_id,mime:r.mime,base64:r.base64};
 }catch{return error();}});
 ipcMain.handle('r27:import',async(e,pid)=>{
  if(!trusted(e)||!valid(pid,PID)||importing)return error();importing=true;let fd;
  try{
   const chosen=await native('showOpenDialog',{title:'选择一张本地表情图片',buttonLabel:'选择本地图片',properties:['openFile'],filters:[{name:'栅格图片',extensions:['png','jpg','jpeg','gif','webp']}]});
   if(chosen.canceled)return{ok:false,cancelled:true};if(!trusted(e)||!Array.isArray(chosen.filePaths)||chosen.filePaths.length!==1)return error();
   const file=chosen.filePaths[0];if(typeof file!=='string'||!path.isAbsolute(file)||!['.png','.jpg','.jpeg','.gif','.webp'].includes(path.extname(file).toLowerCase()))return error();
   const before=io.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.size<1||before.size>4194304)return error();
   const canonical=io.realpathSync(file);
   const confirm=await native('showMessageBox',{type:'question',buttons:['取消','导入本地副本'],defaultId:0,cancelId:0,title:'确认本地表情导入',message:'将这张图片复制到当前角色的本地表情资源库？',detail:'仅保存在本机；不发送 QQ，不上传外部服务。不保留原文件名或路径。'});
   if(confirm.response!==1)return{ok:false,cancelled:true};if(!trusted(e))return error();
   const after=io.lstatSync(file);if(!after.isFile()||after.isSymbolicLink()||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ino!==before.ino||after.dev!==before.dev||io.realpathSync(file)!==canonical)return error();
   fd=io.openSync(canonical,'r');const stat=io.fstatSync(fd);if(!stat.isFile()||stat.size!==before.size||stat.ino!==before.ino||stat.dev!==before.dev)return error();
   const bytes=io.readFileSync(fd);const final=io.fstatSync(fd);if(bytes.length!==before.size||final.size!==before.size||final.mtimeMs!==before.mtimeMs)return error();
   const png=bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));const jpeg=bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;const gif=bytes.length>=6&&/^GIF8[79]a$/.test(bytes.subarray(0,6).toString('ascii'));const webp=bytes.length>=12&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP';
   if(!(png||jpeg||gif||webp)||!trusted(e))return error();
   const r=await post('sticker/import',{personaId:pid,base64:bytes.toString('base64')});return r?.ok===true&&valid(r.asset_id,ASSET)?{ok:true,asset_id:r.asset_id}:error();
  }catch{return error();}finally{if(fd!==undefined)try{io.closeSync(fd);}catch{}importing=false;}
 });
}
module.exports={registerIpc,settings};
