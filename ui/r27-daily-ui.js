(function(root){
'use strict';
const PID=/^p_[a-f0-9]{8}$/,ID=/^[A-Za-z0-9_-]{1,128}$/,ASSET=/^[A-Za-z0-9_-]{1,80}$/;
function create(document,host,options={}) {
  const executionState=options.executionState===true;
  const now=options.now || (()=>Date.now()/1000),visible=options.isVisible || (()=>document.visibilityState==='visible');
  const source=options.stickerSource || root.WhaleDesktopStickerView?.source;
  let previewSequence=0;
  let persona='',generation=0,enabled=false,epoch=null,ready=false,configBusy=false,runtimeAuthorized=false,sharedOwner=false;
  const stickers=new Map(),revoked=new Set(),cards=new Set(),seen=new Set(),controls=new Set(),blockedEpochs=new Map(),overviews=new Set();
  const node=(tag,value='')=>{const e=document.createElement(tag);e.textContent=value;return e;};
  const reasons={disabled:'共用主动开关关闭',quiet_hours:'当前在共用静默时段',resting:'角色正在休息',chatting:'当前正在聊天或处理任务',recent_chat:'任一端刚聊过，等待共用空闲时间',inflight:'已有一次主动事件正在处理',cooldown:'距离上次判断尚未达到共用间隔',daily_limit:'今天已达到共用次数',event_capacity:'事件记录已满，未继续调用',no_destination:'桌面未在场，QQ也没有可用授权连接',ready:'条件允许；下次检查仍可判断不发',closed:'服务正在关闭',schedule_busy:'本人QQ作息为忙碌时段',global_budget:'当前模型全局预算已用完',model_not_configured:'当前模型尚未配置',not_authorized:'本人同角色绑定尚未确认'};
  function decisionText(d){
    if(!d || !reasons[d.reason])return '尚无本次主机判定，点击刷新判定；不代表已经发送。';
    const qq={online:'已连接',disconnected:'断线',disabled:'外发总开关关闭',not_authorized:'未授权名单'};
    const desk={present:'在场',stale:'观察已过期或角色不同',hidden:'窗口隐藏',unfocused:'窗口未聚焦或锁屏状态未确认',busy:'忙碌'};
    const last={generating:'生成中',queued:'等待桌面入史',sending:'等待QQ回执',declined:'本次判断不发',discarded:'条件变化已丢弃',unknown:'结果未知，不会重发',expired:'已过期',delivered:'QQ已确认发送（不代表已读）',presented:'桌面已入史（不代表已读）'};
    return '主机判定 '+new Date(d.checkedAt*1000).toLocaleString()+'：'+reasons[d.reason]+'。桌面：'+(desk[d.desktopState]||'未知')+'；QQ：'+(qq[d.qqState]||'未知')+'。今天已计 '+d.todayCount+' 次。'+(d.lastEvent?'最近事件：'+(last[d.lastEvent.status]||'未知')+'。':'尚无主动事件。');
  }
  function remove(e){if(typeof e.remove==='function')e.remove();else e.replaceChildren();}
  function clearCards(){for(const c of cards)remove(c);cards.clear();}
  function paint(note=''){for(const c of controls){c.pace.hidden=!sharedOwner;if(sharedOwner)c.limitation.textContent='与本人同角色QQ共用一次事件；当前模型与全局预算生效，QQ仍需原外发授权。';c.toggle.checked=enabled;c.toggle.disabled=configBusy || !PID.test(persona);
    c.status.textContent=note || (sharedOwner?(enabled?'共用主动消息已开启；在场桌面优先，否则仅原授权QQ；回执不代表已读':'共用主动消息已关闭'):executionState && enabled && !runtimeAuthorized?'主动偏好已保留；本次付费执行未授权，不会自动调用':enabled && ready?'已启用，仅显示主机合法候选':'主动消息关闭或尚未确认');
    if(c.session){c.session.hidden=sharedOwner;c.session.disabled=configBusy || !enabled || runtimeAuthorized || !PID.test(persona);}
  }}
  function setPersona(pid){
    if(pid===persona)return;
    if(persona && Number.isSafeInteger(epoch)){blockedEpochs.set(persona,epoch);if(typeof host.proactiveActivity==='function'){const oldPersona=persona;Promise.resolve().then(()=>host.proactiveActivity(oldPersona)).then(()=>{if(persona===oldPersona)return refreshSettings();}).catch(()=>{});}}
    generation++;persona=typeof pid==='string' && PID.test(pid)?pid:'';ready=false;enabled=false;epoch=null;configBusy=false;runtimeAuthorized=false;sharedOwner=false;
    for(const item of stickers.values())if(item.image)remove(item.image);stickers.clear();clearCards();for(const c of controls){c.catalog.replaceChildren();c.preview.replaceChildren();c.resourceStatus.textContent='当前角色本地资源，点击查看';c.testResult.textContent='';}for(const view of overviews){view.list.replaceChildren();view.include.checked=false;view.status.textContent='当前角色只读提醒总览，点击刷新';}paint();
  }
  function validSettings(value,pid){return value?.ok===true && value.settings?.personaId===pid && typeof value.settings.enabled==='boolean'
    && (!executionState || typeof value.settings.runtimeAuthorized==='boolean') && Number.isSafeInteger(value.settings.epoch) && value.settings.epoch>=0;}
  async function refreshSettings(){
    const pid=persona,g=generation;if(!PID.test(pid))return false;
    try{const r=await host.getProactiveSettings(pid);if(g!==generation || persona!==pid || !validSettings(r,pid))return false;
      enabled=r.settings.enabled;runtimeAuthorized=r.settings.runtimeAuthorized===true;sharedOwner=r.settings.sharedOwner===true;epoch=r.settings.epoch;
      if(sharedOwner && r.settings.commonPolicy)for(const c of controls)for(const [k,input]of Object.entries(c.fields))input.value=String(r.settings.commonPolicy[k]/(['cooldown','idle'].includes(k)?60:1));
      for(const c of controls)c.decision.textContent=sharedOwner?decisionText(r.settings.diagnostics):'';
      ready=epoch>(blockedEpochs.get(pid) ?? -1);paint();return ready;
    }catch{return false;}
  }
  async function configure(value,policy){
    if(configBusy || typeof value!=='boolean' || !PID.test(persona))return false;
    const pid=persona,g=++generation;if(Number.isSafeInteger(epoch))blockedEpochs.set(pid,epoch);configBusy=true;ready=false;enabled=false;clearCards();paint('等待主机设置回执');
    try{const r=await host.configureProactive({personaId:pid,enabled:value,...(policy?{policy}:{})});
      if(g!==generation || persona!==pid)return false;
      if(!validSettings(r,pid) || r.settings.enabled!==value || r.settings.epoch<=(blockedEpochs.get(pid) ?? -1)){paint('设置结果未确认，主动候选已暂停');return false;}
      epoch=r.settings.epoch;enabled=value;runtimeAuthorized=r.settings.runtimeAuthorized===true;sharedOwner=r.settings.sharedOwner===true;ready=true;return true;
    }catch{return false;}
    finally{if(g===generation){configBusy=false;if(executionState)await refreshSettings();paint();}}
  }
  function localActivity(){
    generation++;if(Number.isSafeInteger(epoch))blockedEpochs.set(persona,epoch);ready=false;clearCards();paint('聊天活动后等待主机重新确认');
  }
  async function activity(){
    const pid=persona,g=++generation;if(Number.isSafeInteger(epoch))blockedEpochs.set(pid,epoch);ready=false;clearCards();paint('聊天活动后等待主机重新确认');
    if(!PID.test(pid))return false;
    try{const r=await host.proactiveActivity(pid);if(g!==generation || persona!==pid || !validSettings(r,pid))return false;
      epoch=r.settings.epoch;enabled=r.settings.enabled;runtimeAuthorized=r.settings.runtimeAuthorized===true;sharedOwner=r.settings.sharedOwner===true;ready=epoch>(blockedEpochs.get(pid) ?? -1);paint();return ready;
    }catch{return false;}
  }
  function mountSettings(container,settings={}){
    const box=node('section'),title=node('strong','主动消息（本人同角色 QQ 与桌面共用）'),label=node('label','允许主机在空闲时呈现主动消息'),toggle=node('input'),status=node('p');box.id='proactive-settings';toggle.type='checkbox';toggle.checked=false;
    const limitation=node('p',executionState?'主动消息需单独批准付费范围；重开不会自动恢复调用。仅当前角色和桌面，不发送QQ。':'尚未接模型自动内容生成；这里只呈现主机合法候选，不发送 QQ。');
    const testButton=node('button','本地链路自测（非自动发言）'),testResult=node('p');testButton.type='button';
    const resources=node('div'),resourceStatus=node('p','本地资源预览不是角色自动发言'),catalog=node('div'),preview=node('div');
    const listButton=node('button','查看本地资源'),importButton=node('button','导入一张本地图片');listButton.type=importButton.type='button';let resourceBusy=false;
    resources.append(resourceStatus,listButton,importButton,catalog,preview);if(settings.hideResources===true){resources.hidden=true;listButton.disabled=importButton.disabled=true;}
    label.append(toggle);box.append(title,label,status,limitation,testButton,testResult,resources);
    const decision=node('p'),refreshDecision=node('button','刷新判定（不调用模型、不发送）');refreshDecision.type='button';
    refreshDecision.addEventListener('click',()=>{void refreshSettings();});box.append(decision,refreshDecision);
    let session=null;if(executionState){session=node('button','批准本次主动生成范围');session.type='button';session.addEventListener('click',()=>{if(!session.disabled)void configure(true);});box.append(session);}
    const pace=node('details'),paceTitle=node('summary','主动消息节奏'),paceStatus=node('p');
    const fields={};pace.append(paceTitle);
    for(const [key,title,defaultValue,min,max]of [['max_per_day','每天最多',2,1,24],['cooldown','间隔（分钟）',180,180,10080],['idle','聊天后安静（分钟）',30,30,10080],['quiet_start','静默起始小时',22,0,23],['quiet_end','静默结束小时',8,0,23]]){
      const label=node('label',title),input=node('input');input.type='number';input.min=min;input.max=max;input.value=String(defaultValue);fields[key]=input;label.append(input);pace.append(label);
    }
    const savePace=node('button','保存节奏');savePace.type='button';pace.append(savePace,paceStatus);box.append(pace);
    savePace.addEventListener('click',async()=>{
      const chosen=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,Number(v.value)]));
      chosen.cooldown*=60;chosen.idle*=60;
      paceStatus.textContent=await configure(enabled,chosen)?'已保存到共用主动设置；不改变QQ外发授权。':'设置未确认，请检查范围后刷新。';
    });
    pace.hidden=true;
    container.append(box);controls.add({box,toggle,status,limitation,resources,catalog,preview,resourceStatus,testResult,session,pace,fields,decision});
    async function showAsset(assetId,pid,g){if(g!==generation || pid!==persona)return;preview.replaceChildren();const image=await renderSticker(preview,{asset_id:assetId,personaId:pid,messageId:'resource_preview_'+(++previewSequence)});if(g===generation && pid===persona)resourceStatus.textContent=image ? (assetId==='whale_app_icon'?'内置应用图标预览，不是角色表情包':'已显示本地图片资源'):'资源未能安全显示';}
    listButton.addEventListener('click',async()=>{if(resourceBusy || !PID.test(persona))return;const pid=persona,g=generation;resourceBusy=true;listButton.disabled=importButton.disabled=true;catalog.replaceChildren();
      try{const r=await host.getStickerCatalog(pid);if(g!==generation || pid!==persona)return;if(r?.ok!==true || !Array.isArray(r.items)){resourceStatus.textContent='资源列表读取失败';return;}
        for(const item of r.items.slice(0,256)){if(typeof item.asset_id!=='string' || !ASSET.test(item.asset_id))continue;const button=node('button',String(item.label || item.asset_id).slice(0,80));button.type='button';button.addEventListener('click',()=>{void showAsset(item.asset_id,pid,g);});catalog.append(button);}
      }catch{if(g===generation)resourceStatus.textContent='资源列表读取失败';}finally{resourceBusy=false;listButton.disabled=importButton.disabled=false;}
    });
    importButton.addEventListener('click',async()=>{if(resourceBusy || !PID.test(persona))return;const pid=persona,g=generation;resourceBusy=true;listButton.disabled=importButton.disabled=true;
      try{const r=await host.importSticker(pid);if(g!==generation || pid!==persona)return;if(r?.cancelled===true){resourceStatus.textContent='已取消导入';return;}if(r?.ok!==true || typeof r.asset_id!=='string' || !ASSET.test(r.asset_id)){resourceStatus.textContent='导入结果未确认，不自动重试';return;}await showAsset(r.asset_id,pid,g);
      }catch{if(g===generation)resourceStatus.textContent='导入结果未确认，不自动重试';}finally{resourceBusy=false;listButton.disabled=importButton.disabled=false;}
    });
    testButton.addEventListener('click',async()=>{if(testButton.disabled || !PID.test(persona))return;const pid=persona,g=generation;testButton.disabled=true;testResult.textContent='本地自测中，不生成主动消息';try{const r=await host.previewProactive(pid);if(g!==generation || persona!==pid)return;testResult.textContent=r?.ok===true && r.kind==='local_test' && typeof r.text==='string'?'自测预览（非主动发言）：'+r.text.slice(0,500):'自测结果未确认';}catch{if(g===generation)testResult.textContent='自测结果未确认';}finally{testButton.disabled=false;}});
    toggle.addEventListener('change',()=>{const requested=toggle.checked;toggle.checked=enabled;void configure(requested);});paint();return box;
  }
  function mountReminderOverview(container){
    const box=node('section'),title=node('strong','提醒管理'),include=node('input'),label=node('label','同时查看本人绑定的 QQ 私聊提醒（旧任务未分配角色）'),refresh=node('button','刷新提醒记录'),status=node('p','桌面与 QQ 保留原存储；桌面可修改/取消，旧 QQ 只读，不改变送达权限。'),list=node('div');box.id='reminder-management';box.className='settings-card';include.type='checkbox';include.checked=false;refresh.type='button';label.append(include);box.append(title,label,refresh,status,list);if(container.prepend)container.prepend(box);else container.append(box);const view={box,include,status,list,target:null,refresh:null};overviews.add(view);let busy=false;
    const refreshRecords=async()=>{if(busy||!PID.test(persona))return;const pid=persona,g=generation,legacy=include.checked===true;busy=true;refresh.disabled=true;list.replaceChildren();
      try{const r=await host.reminderOverview({personaId:pid,includeLegacyQq:legacy});if(g!==generation||pid!==persona)return;if(r?.ok!==true||!r.overview){status.textContent='记录读取未确认，不表示没有提醒';return;}
        const o=r.overview,sourceLabels={available:'可读',failed:'读取失败',unavailable:'未提供',not_requested:'勾选上方可查看本人绑定的私聊任务',not_linked:'未绑定，未读取',binding_changed:'绑定已变化'},stateLabels={scheduled:'已登记',queued:'等待呈现',presented:'已呈现（不代表已读）',accepted:'已接收（不代表已读）',sending:'呈现处理中',acknowledged:'记录为已确认',cancelled:'已取消',expired:'已过期',failed:'失败',disabled:'已停用',legacy_fired_marker:'旧记录标为已触发，未核验送达',unknown:'状态未知'};status.textContent='桌面：'+(sourceLabels[o.status?.desktop]||'未知')+'；旧 QQ：'+(sourceLabels[o.status?.legacy_qq]||'未知')+'。关闭应用不能本机提醒；记录不等于已读。';
        if(!o.desktop?.length && (!legacy||!o.legacy_qq?.length))list.append(node('p','本次范围内暂无提醒记录。'));
       for(const [name,rows]of [['桌面当前角色',o.desktop],['旧 QQ 私聊（未分配角色）',legacy?o.legacy_qq:[]]])for(const item of (Array.isArray(rows)?rows:[]).slice(0,20)){const line=node('p',name+' · '+String(item.text||'').slice(0,240)+' · '+(stateLabels[item.status]||'状态未知')+(item.when?' · '+item.when:Number.isFinite(item.due_at)?' · '+new Date(item.due_at*1000).toLocaleString():''));list.append(line);
         if(name==='桌面当前角色' && ['scheduled','queued'].includes(item.status) && typeof item.id==='string' && ASSET.test(item.id)){
          const cancel=node('button','取消待执行提醒');cancel.type='button';line.append(cancel);
           const edit=node('button','修改');edit.type='button';if(/^[a-f0-9]{32}$/.test(item.revision || ''))line.append(edit);let editing=false;
           edit.addEventListener('click',()=>{
            if(editing||g!==generation||pid!==persona)return;
            if(!/^[a-f0-9]{32}$/.test(item.revision || '')){status.textContent='修改所需回执未确认，请刷新；没有另建提醒';return;}
            editing=true;const form=node('div'),when=node('input'),content=node('input'),save=node('button','保存修改'),back=node('button','收起修改'),note=node('p');
            when.type=content.type='text';when.maxLength=80;content.maxLength=500;
            when.value='';when.placeholder='例如：五分钟后 / 明天15:00';content.value=item.textLimited?'':item.text;save.type=back.type='button';
            if(item.textLimited)note.textContent='原事项包含隐藏或截断内容；修改时请重新填写完整事项。';
            const timeLabel=node('label','新时间'),textLabel=node('label','提醒事项');timeLabel.append(when);textLabel.append(content);form.append(timeLabel,textLabel,save,back,note);line.append(form);
            back.addEventListener('click',()=>{form.remove();editing=false;});
            save.addEventListener('click',async()=>{if(save.disabled||g!==generation||pid!==persona)return;save.disabled=back.disabled=true;
              try{const result=await host.reminderEdit({personaId:pid,source:item.id,when:when.value.trim(),text:content.value.trim(),revision:item.revision});
                if(g!==generation||pid!==persona)return;
                note.textContent=result?.ok===true&&result.status==='updated'?'修改已保存。':result?.ok===true&&result.status==='not_current'?'该任务已变化或开始呈现，请刷新核对。':'修改结果未确认，请刷新核对；没有另建或自动重试。';
              }catch{if(g===generation&&pid===persona)note.textContent='修改结果未确认，请刷新核对；没有自动重试。';}
            });when.focus?.();
           });
          cancel.addEventListener('click',async()=>{if(cancel.disabled||g!==generation||pid!==persona)return;cancel.disabled=true;
           try{const response=await host.reminderCancel({personaId:pid,source:item.id});if(g!==generation||pid!==persona)return;
            if(response?.cancelled===true){cancel.textContent='已保留提醒';return;}
            cancel.textContent=response?.ok===true&&response.status==='cancelled'?'已取消后续投递':response?.ok===true&&response.status==='not_found'?'未找到待执行项，请刷新核对':'取消结果未确认，请刷新核对';
           }catch{if(g===generation)cancel.textContent='取消结果未确认，请刷新核对';}
          });
           if(view.target?.source===item.id){line.className='r33-reminder-target';line.scrollIntoView?.({block:'nearest'});if(view.target.action==='edit')edit.click?.();else cancel.focus?.();}
         }
       }
      }catch{if(g===generation)status.textContent='记录读取未确认，不表示没有提醒';}finally{busy=false;refresh.disabled=false;}
     };view.refresh=refreshRecords;refresh.addEventListener('click',refreshRecords);include.addEventListener('change',refreshRecords);return box;
  }
  function openReminders(source='',action=''){
    for(const view of overviews){view.target={source,action};view.box.scrollIntoView?.({block:'start'});void view.refresh();}
  }
  async function renderSticker(container,{asset_id:assetId,personaId,messageId}){
    if(personaId!==persona || !PID.test(personaId) || typeof assetId!=='string' || !ASSET.test(assetId) || typeof messageId!=='string' || !ID.test(messageId) || typeof source!=='function')return null;
    const key=personaId+':'+messageId,g=generation;if(revoked.has(key) || stickers.has(key))return null;
    const record={image:null};stickers.set(key,record);
    try{const payload=await host.loadSticker({personaId,assetId});
      if(g!==generation || personaId!==persona || revoked.has(key) || stickers.get(key)!==record || container.isConnected===false)return null;
      const src=source(payload,assetId),image=node('img');image.alt=assetId==='whale_app_icon'?'内置图标预览':'本地表情资源';image.width=160;image.loading='lazy';image.src=src;record.image=image;
      image.addEventListener('error',()=>{remove(image);if(stickers.get(key)===record)stickers.delete(key);});container.append(image);return image;
    }catch{if(stickers.get(key)===record)stickers.delete(key);return null;}
  }
  function recall(messageId,pid=persona){if(typeof messageId!=='string' || !ID.test(messageId) || typeof pid!=='string' || !PID.test(pid))return;const key=pid+':'+messageId;revoked.add(key);const record=stickers.get(key);if(record?.image)remove(record.image);stickers.delete(key);}
  async function presentProactive(container,candidate){
    const c=candidate,pid=persona,g=generation;
    if(!ready || !enabled || executionState && !runtimeAuthorized && !sharedOwner || visible()!==true || c?.personaId!==pid || c.epoch!==epoch || c.status!=='queued' || typeof c.event_id!=='string' || !ID.test(c.event_id) || typeof c.text!=='string' || !c.text.trim() || c.text.length>280 || /[\u0000-\u0008\u000b-\u001f]/.test(c.text) || !Number.isFinite(c.expires) || c.expires<=now() || container.isConnected===false)return {status:'rejected'};
    const key=pid+':'+c.event_id;if(seen.has(key) || seen.size>=512)return {status:'duplicate_or_capacity'};
    const card=node('section'),content=node('p',c.text),receipt=node('small','主动消息已呈现，等待主机回执');card.append(content,receipt);container.append(card);cards.add(card);seen.add(key);
    try{const r=await host.ackProactive({personaId:pid,eventId:c.event_id});
      if(g!==generation || pid!==persona || !cards.has(card))return {status:'stale'};
      if(r?.ok===true && r.eventId===c.event_id && r.status==='presented'){
        receipt.textContent='主机已确认呈现（不代表已读）';
        if(r.historyStatus==='recorded' && typeof options.onPresented==='function' && options.onPresented({personaId:pid,messageId:c.event_id,text:c.text})===true){cards.delete(card);remove(card);}
        return {status:'presented'};
      }
      receipt.textContent='呈现回执未确认，不自动重复显示';return {status:'unconfirmed'};
    }catch{if(g===generation && cards.has(card))receipt.textContent='呈现回执未确认，不自动重复显示';return {status:'unconfirmed'};}
  }
  let polling=false;
  async function pollProactive(container){
    const pid=persona,g=generation;if(polling || !ready || !enabled || executionState && !runtimeAuthorized && !sharedOwner || visible()!==true)return {status:'inactive'};polling=true;
    try{const r=await host.pendingProactive(pid);if(g!==generation || pid!==persona || visible()!==true)return {status:'stale'};if(r?.ok!==true || !Array.isArray(r.items))return {status:'unconfirmed'};
      for(const item of r.items.slice(0,20)){const result=await presentProactive(container,item);if(!['rejected','duplicate_or_capacity'].includes(result.status))return result;}return {status:'empty'};
    }catch{return {status:'unconfirmed'};}finally{polling=false;}
  }
  function state(){return {personaId:persona,enabled,ready,epoch,...(executionState?{runtimeAuthorized}: {})};}
  return {setPersona,refreshSettings,configure,activity,localActivity,mountSettings,mountReminderOverview,openReminders,renderSticker,recall,presentProactive,pollProactive,state};
}
if(typeof module==='object' && module.exports)module.exports={create};else root.WhaleR27DailyUI={create};
})(typeof window==='object'?window:globalThis);
