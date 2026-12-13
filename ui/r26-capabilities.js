(function(root){
'use strict';
const PID=/^p_[a-f0-9]{8}$/,ID=/^[A-Za-z0-9_-]{1,128}$/;
const RECEIPT_LEADS=new Set(['嗯，','给你看这边的结果：','这边是这样：']);
function create(document,api,options={}) {
  const mounted=new Set();
  const inboxes=new Set();
  const pollers=new Set();
  let generation=0;
  const now=options.now || (()=>Date.now()/1000);
  const alive=(node,pid)=>node.isConnected !== false && !node.isCapabilityStale && (!options.currentPersona || options.currentPersona()===pid);
  const text=(tag,value)=>{const el=document.createElement(tag);el.textContent=value;return el;};
  function render(row,c,pid) {
    if(!row || !c || !PID.test(pid) || c.personaId!==pid || !['pending','shadow','completed','failed','cancelled','expired','unknown'].includes(c.status)) return null;
    const box=text('section','');box.className='r26-capability';mounted.add(box);
    if(c.status==='completed' && /^r_[a-f0-9]{24}$/.test(c.reminderSource || '')){
      if(options.compactReminders===true){
        mounted.delete(box);
        row.dataset.reminderSource=c.reminderSource;row.dataset.reminderPersona=pid;
        const menu=text('button','⋯');menu.type='button';menu.className='text-button';menu.title='提醒选项：修改、取消、详情（也可右键消息）';menu.setAttribute?.('aria-label',menu.title);
        let waiting=false;
        menu.addEventListener('click',async()=>{if(waiting||!alive(row,pid))return;waiting=true;
          try{const action=await api.chatContextMenu({text:String(c.detail||'').slice(0,16000),quote:false,reminder:true});
            if(alive(row,pid)&&['reminder-edit','reminder-cancel','reminder-details'].includes(action))
              root.dispatchEvent?.(new root.CustomEvent('whale-open-reminders',{detail:{personaId:pid,source:c.reminderSource,action:action.slice(9)}}));
          }catch{menu.title='选项未打开，请用聊天顶部的提醒入口。';}finally{waiting=false;}});
        (row.querySelector?.('.message-actions')||row).append(menu);return menu;
      }
      const receipt=text('span','本机提醒已登记'),edit=text('button','修改'),cancel=text('button','取消');
      edit.type=cancel.type='button';box.append(receipt,edit,cancel);row.append(box);
      const open=action=>{if(!alive(box,pid))return;const detail={personaId:pid,source:c.reminderSource,action};
        if(typeof options.openReminders==='function')options.openReminders(detail);
        else if(typeof root.CustomEvent==='function')root.dispatchEvent?.(new root.CustomEvent('whale-open-reminders',{detail}));};
      edit.addEventListener('click',()=>open('edit'));
      cancel.addEventListener('click',async()=>{if(cancel.disabled||!alive(box,pid))return;cancel.disabled=edit.disabled=true;
        try{const result=await api.reminderCancel({personaId:pid,source:c.reminderSource});if(!alive(box,pid))return;
          receipt.textContent=result?.ok===true&&result.status==='cancelled'?'后续提醒已取消':result?.cancelled===true?'提醒已保留':'取消结果未确认，请到提醒管理核对';
        }catch{if(alive(box,pid))receipt.textContent='取消结果未确认，请到提醒管理核对；没有自动重试';}
      });return box;
    }
    const title=text('strong',String(c.title || '本地能力').slice(0,80));
    const detail=text('p',''),lead=text('span',''),hardDetail=text('span',String(c.detail || '').slice(0,1200));
    const setLead=value=>{lead.textContent=['completed','cancelled'].includes(value.status)&&RECEIPT_LEADS.has(value.receiptLead)?value.receiptLead:'';};
    setLead(c);detail.append(lead,hardDetail);
    const labels={pending:'待确认，尚未执行',shadow:'影子提案，未执行',completed:'主机已确认完成',failed:'未确认完成',cancelled:'已取消',expired:'已过期',unknown:'执行结果不确定，可能已生效；请核对，勿重复提交'};
    const status=text('p',labels[c.status]);box.append(title,detail,status);row.append(box);
    if(c.status!=='pending')return box;
    if(!ID.test(c.proposalId || '') || !Number.isFinite(c.expiresAt) || c.expiresAt<=now()) {status.textContent='已过期，未执行';return box;}
    let closed=false,busy=false;
    const approve=text('button','确认执行'),cancel=text('button','取消');approve.type=cancel.type='button';box.append(approve,cancel);
    async function decide(decision) {
      if(closed || busy)return;
      if(!alive(box,pid) || now()>=c.expiresAt){closed=true;approve.disabled=cancel.disabled=true;status.textContent='会话已变化或提案过期，未执行';return;}
      busy=true;approve.disabled=cancel.disabled=true;status.textContent='等待主机回执';
      try {
        const r=await api.capabilityDecision({proposalId:c.proposalId,personaId:pid,decision});
        if(!alive(box,pid))return;
        const next=r?.capability;
        if(r?.ok!==true || !next || next.personaId!==pid || !['completed','failed','cancelled','expired','shadow','unknown'].includes(next.status)) {status.textContent='结果未确认，请核对状态；未自动重试';return;}
        status.textContent=labels[next.status];setLead(next);hardDetail.textContent=String(next.detail || '').slice(0,1200);
      } catch {if(alive(box,pid))status.textContent='结果未确认，请核对状态；未自动重试';}
      finally {busy=false;closed=true;}
    }
    approve.addEventListener('click',()=>decide('approve'));cancel.addEventListener('click',()=>decide('cancel'));
    return box;
  }
  function mountInbox(container,getPersona) {
    const box=text('section',''),refresh=text('button','查看到期提醒'),status=text('p','仅手动查看本地提醒，不会发送 QQ'),list=text('div','');
    inboxes.add({box,list,status});refresh.type='button';box.append(refresh,status,list);container.append(box);let busy=false;
    refresh.addEventListener('click',async()=>{
      const pid=getPersona(),epoch=generation;if(busy || !PID.test(pid) || !alive(box,pid))return;
      busy=true;refresh.disabled=true;list.replaceChildren();status.textContent='读取中';
      try {
        const r=await api.dailyInbox(pid);if(generation!==epoch || getPersona()!==pid || !alive(box,pid))return;
        if(r?.ok!==true || !Array.isArray(r.items)){status.textContent='读取失败；未确认提醒状态';return;}
        status.textContent=r.items.length ? '以下是本地待确认提醒' : '当前没有待确认提醒';
        for(const item of r.items) {
          if(item.personaId!==pid || !ID.test(item.id || '') || item.status!=='pending')continue;
          const line=text('div',''),body=text('p',String(item.text || '').slice(0,1200)),ack=text('button','我已看到');ack.type='button';line.append(body,ack);list.append(line);let done=false;
          ack.addEventListener('click',async()=>{if(done || ack.disabled || generation!==epoch || getPersona()!==pid || !alive(box,pid))return;ack.disabled=true;
            try {const result=await api.dailyAck({personaId:pid,id:item.id});if(generation!==epoch || getPersona()!==pid)return;
              done=true;ack.textContent=result?.ok===true && result.id===item.id && result.acknowledged===true ? '已确认' : '未确认，请刷新核对';
            }catch{if(generation===epoch && getPersona()===pid){done=true;ack.textContent='未确认，请刷新核对';}}
          });
        }
      }catch{if(generation===epoch && getPersona()===pid)status.textContent='读取失败；未确认提醒状态';}
      finally{busy=false;refresh.disabled=false;}
    });return box;
  }
  // Explicit candidate-only opt-in. ACK means rendered by the host UI, not read.
  function startReminderPolling({getPersona,isVisible,onPresent,intervalMs=20000}) {
    if(typeof getPersona!=='function' || typeof isVisible!=='function' || typeof onPresent!=='function')throw new TypeError('polling_callbacks_required');
    const every=options.setInterval || setInterval,clear=options.clearInterval || clearInterval;
    const delay=Number.isFinite(intervalMs)?Math.max(1000,Math.min(300000,intervalMs)):20000;
    const seen=new Map();let stopped=false,busy=false,timer,lastError='';
    const current=(pid,epoch)=>!stopped && generation===epoch && getPersona()===pid && isVisible()===true;
    async function poll() {
      const pid=getPersona(),epoch=generation;
      if(stopped || busy || typeof pid!=='string' || !PID.test(pid) || isVisible()!==true)return;
      busy=true;
      try {
        const result=await api.dailyInbox(pid);
        if(!current(pid,epoch))return;
        if(result?.ok!==true || !Array.isArray(result.items)){lastError='inbox_unconfirmed';return;}
        let newPresentations=0;const attempted=new Set();
        for(const item of result.items.slice(0,100)) {
          if(!current(pid,epoch))return;
          if(item?.personaId!==pid || typeof item.id!=='string' || !ID.test(item.id) || item.status!=='pending' || typeof item.text!=='string' || item.text.length>1200)continue;
          const key=pid+':'+item.id;
          if(attempted.has(key))continue;attempted.add(key);
          let record=seen.get(key);
          if(record?.acknowledged)continue;
          if(!record?.presented) {
            if(newPresentations>=(item.historyStatus==='recorded'?20:1))continue;
            if(seen.size>=512 && !seen.has(key)){lastError='presentation_capacity';continue;}
            const presented=await onPresent({id:item.id,personaId:pid,text:item.text,dueAt:item.dueAt,
              ...(item.historyStatus==='recorded'?{historyStatus:'recorded',messageId:item.messageId}:{})});
            if(presented!==true){lastError='presentation_unconfirmed';continue;}
            record={presented:true,acknowledged:false};seen.set(key,record);newPresentations++;
          }
          // A switch/hide/stop during presentation must never ACK for an old view.
          if(!current(pid,epoch))return;
          try {
            const ack=await api.dailyAck({personaId:pid,id:item.id});
            if(ack?.ok===true && ack.id===item.id && ack.acknowledged===true){record.acknowledged=true;lastError='';}
            else lastError='ack_unconfirmed';
          } catch {lastError='ack_unconfirmed';}
        }
      } catch {lastError='inbox_unconfirmed';}
      finally {busy=false;}
    }
    const control={poll,stop(){stopped=true;clear(timer);pollers.delete(control);},
      state(){return {running:!stopped,inflight:busy,presented:seen.size,acknowledged:[...seen.values()].filter(v=>v.acknowledged).length,lastError};}};
    timer=every(()=>{void poll();},delay);pollers.add(control);void poll();return control;
  }
  function stopReminderPolling(){for(const poller of [...pollers])poller.stop();}
  function invalidate() {generation++;for(const box of mounted){box.replaceChildren(text('p','会话已切换，请在当前会话重新查看'));box.isCapabilityStale=true;}mounted.clear();for(const inbox of inboxes){inbox.list.replaceChildren();inbox.status.textContent='会话已切换，请查看当前角色的到期提醒';}}
  function setPersonaResolver(resolver) {if(typeof resolver==='function')options.currentPersona=resolver;}
  return {render,mountInbox,invalidate,setPersonaResolver,startReminderPolling,stopReminderPolling};
}
if(typeof module==='object' && module.exports)module.exports={create};
if(root.document)root.WhaleCapabilities=create(root.document,root.whaleApp || {},{compactReminders:root.document.documentElement?.dataset?.sharedSettings==='true'});
})(typeof window==='object'?window:globalThis);
