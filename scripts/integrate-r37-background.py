"""Narrow, reproducible R36 -> R37 native background/notification integration."""
from pathlib import Path
import shutil
ROOT=Path(__file__).resolve().parents[1]
C=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background'
APP=C/'stage/app'; ENGINE=C/'bundle/win-unpacked/resources/engine'
def edit(path,old,new):
    text=path.read_text(encoding='utf-8');assert text.count(old)==1,(str(path),old[:80]);path.write_text(text.replace(old,new),encoding='utf-8')
for name in ('r37-background.js','r37-native-consent.js'):shutil.copyfile(ROOT/'desktop'/name,APP/'desktop'/name)
p=APP/'desktop/main.js'
edit(p,'dialog, protocol, session, nativeImage }','dialog, protocol, session, nativeImage, Notification }')
edit(p,'    BASE_URL, MAX_INLINE_VIDEO_BYTES, ATTACHMENT_LIMITS, CHAT_SEND_TIMEOUT_MS, dialog, crypto, fs, path,','''    BASE_URL, MAX_INLINE_VIDEO_BYTES, ATTACHMENT_LIMITS, CHAT_SEND_TIMEOUT_MS, dialog, crypto, fs, path,
    Notification,
    get preferences() { return preferences; },
    get systemScreenLocked() { return systemScreenLocked; },
    r37Remember(key) { preferences = writePreferences(preferencesPath, { ...preferences,
      r37NotificationSeen: [...(preferences.r37NotificationSeen || []), key].slice(-256) }, screen.getAllDisplays()); },''')
p=APP/'desktop/ipc-chat.js'
edit(p,"  const observedWindows = new WeakSet();",'''  const r37Background = require('./r37-background').create({
    window:()=>deps.mainWindow, ready:()=>deps.backendReady, locked:()=>deps.systemScreenLocked,
    view:hostView, preferences:()=>deps.preferences || {}, remember:key=>deps.r37Remember(key),
    notifier:require('./computer-notify').createComputerNotifier({Notification:deps.Notification,log:deps.log}),
    request:(route,options)=>deps.requestApi(route,{timeoutMs:10000,...options}),
    postView:body=>deps.requestApi('/app/api/r28/view',{method:'POST',timeoutMs:10000,
      headers:{'x-dsh-host-token':require('./r24-host-secret').token},body:JSON.stringify({...body,chatting:body.chatting || deps.systemScreenLocked===true})}),
    tick:personaId=>deps.requestApi('/app/api/r28/proactive/tick',{method:'POST',timeoutMs:130000,
      headers:{'x-dsh-host-token':require('./r24-host-secret').token},body:JSON.stringify({personaId})}),
    every:setInterval,clear:clearInterval,
  });
  r37Background.start();deps.app.on?.('will-quit',()=>r37Background.stop());
  const observedWindows = new WeakSet();''')
edit(p,'    return dshBridge.observe(dshContext, chatResult);',"    r37Background.reply(personaId,dshContext.request_id,chatResult);\n    return dshBridge.observe(dshContext, chatResult);")
p=APP/'desktop/preferences.js'
edit(p,"  theme: 'deepsea',","  r37Notify_reply: true, r37Notify_reminder: true, r37Notify_proactive: true, r37NotifyPreview: false, r37NotificationSeen: Object.freeze([]),\n  theme: 'deepsea',")
edit(p,"    theme: raw.theme === 'light'", "    r37Notify_reply: raw.r37Notify_reply !== false, r37Notify_reminder: raw.r37Notify_reminder !== false,\n    r37Notify_proactive: raw.r37Notify_proactive !== false, r37NotifyPreview: raw.r37NotifyPreview === true,\n    r37NotificationSeen: Array.isArray(raw.r37NotificationSeen) ? [...new Set(raw.r37NotificationSeen.filter(x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x)))].slice(-256) : [],\n    theme: raw.theme === 'light'")
p=APP/'desktop/ipc-app.js'
edit(p,'{ ...value,\n        computerAssistV2Enabled:', '{ ...value,\n        r37NotificationSeen: deps.preferences.r37NotificationSeen,\n        computerAssistV2Enabled:')
p=APP/'desktop/r27-daily-ipc.js';text=p.read_text(encoding='utf-8');start=text.index(" ipcMain.handle('r27:config'");end=text.index(" ipcMain.handle('r27:activity'",start)
text=text[:start]+" ipcMain.handle('r27:config',async(e,p)=>{const r=await require('./r37-native-consent').configure(deps,e,p);return r?.ok===true?settings(r,p.personaId):r;});\n ipcMain.handle('r37:receipt-config',(e,p)=>require('./r37-native-consent').configure(deps,e,p,'receipt'));\n"+text[end:];p.write_text(text,encoding='utf-8')
p=APP/'desktop/preload.js'
edit(p,"  r28View: personaId",'''  configureReceiptNarration: value => ipcRenderer.invoke('r37:receipt-config', value),
  onDailyDelivery: callback => {
    if(typeof callback!=='function')return()=>{};
    const listener=(_event,value)=>{if(value && /^p_[a-f0-9]{8}$/.test(value.personaId||'') && ['activate','history'].includes(value.kind))callback(Object.freeze({personaId:value.personaId,kind:value.kind}));};
    ipcRenderer.on('r37:delivery',listener);return()=>ipcRenderer.removeListener('r37:delivery',listener);
  },
  r28View: personaId''')
p=APP/'ui/app.js'
edit(p,'const r26ReminderPoller = window.WhaleCapabilities?.startReminderPolling({','const r26ReminderPoller = null && window.WhaleCapabilities?.startReminderPolling({')
edit(p,"const r27LocalPoll = setInterval(() => { if (document.visibilityState === 'visible') {","const r27LocalPoll = setInterval(() => { if (false) {")
edit(p,"  $('ui-theme').value = payload.preferences.theme || 'deepsea';", "  $('ui-theme').value = payload.preferences.theme || 'deepsea';\n  for(const key of ['r37Notify_reply','r37Notify_reminder','r37Notify_proactive','r37NotifyPreview'])if($(key))$(key).checked=key==='r37NotifyPreview'?payload.preferences[key]===true:payload.preferences[key]!==false;")
edit(p,"      theme: $('ui-theme').value,", "      ...Object.fromEntries(['r37Notify_reply','r37Notify_reminder','r37Notify_proactive','r37NotifyPreview'].map(key=>[key,$(key)?.checked===true])),\n      theme: $('ui-theme').value,")
text=p.read_text(encoding='utf-8');text+='''
// Native host owns background delivery; renderer only reloads committed history.
let r37PendingRole='', r37HistoryDirty=false;
const r37Notice=document.createElement('p');r37Notice.hidden=true;$('chat-mode').parentElement?.append(r37Notice);
window.whaleApp.onDailyDelivery?.(value=>{
  if(value.kind==='activate'){r37PendingRole=value.personaId;setPage('chat');}
  if(value.personaId===state.personaId)r37HistoryDirty=true;
});
const r37UiSync=setInterval(async()=>{
  if(document.visibilityState!=='visible'||state.busy||state.uploading||state.relationBusy||state.attachments.length||state.attachmentDeletions||state.chatBurst?.state().count)return;
  if(r37PendingRole){
    if($('chat-input').value.trim()){r37Notice.hidden=false;r37Notice.textContent='通知指向另一角色；请先保留或发送当前草稿，再自动打开。';return;}
    const pid=r37PendingRole;r37PendingRole='';r37Notice.hidden=true;
    if(pid!==state.personaId)await selectPersona(pid);else r37HistoryDirty=true;
  }
  if(r37HistoryDirty){r37HistoryDirty=false;await loadHistory();}
},1000);
window.addEventListener('beforeunload',()=>clearInterval(r37UiSync));
const r37Settings=document.createElement('section');r37Settings.className='settings-card';
const r37Title=document.createElement('h3');r37Title.textContent='后台消息与系统通知';r37Settings.append(r37Title);
for(const [key,label]of [['r37Notify_reply','普通回复通知'],['r37Notify_reminder','到期提醒通知'],['r37Notify_proactive','主动消息通知'],['r37NotifyPreview','通知中显示正文（可能被旁人看到）']]){
  const line=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.id=key;
  input.checked=key==='r37NotifyPreview'?state.preferences?.[key]===true:state.preferences?.[key]!==false;line.append(input,document.createTextNode(label));r37Settings.append(line,document.createElement('br'));
}
const r37Note=document.createElement('p');r37Note.textContent='使用本页“保存设置”。前台不弹通知；通知不代表已读。最小化/托盘可接收，完全退出后不能运行。主动内容仍需另行确认本次许可。';r37Settings.append(r37Note);
const r37Voice=document.createElement('button'),r37VoiceOff=document.createElement('button'),r37VoiceStatus=document.createElement('p');
r37Voice.type=r37VoiceOff.type='button';r37Voice.className=r37VoiceOff.className='text-button';r37Voice.textContent='授权本次自然回执';r37VoiceOff.textContent='关闭本次自然回执';
for(const [button,enabled]of [[r37Voice,true],[r37VoiceOff,false]])button.addEventListener('click',async()=>{
  if(state.busy)return;r37Voice.disabled=r37VoiceOff.disabled=true;
  try{const result=await window.whaleApp.configureReceiptNarration({personaId:state.personaId,enabled});r37VoiceStatus.textContent=result?.ok===true?(enabled?'本次许可已确认；仅有界可信回执，重启不恢复。':'本次自然回执已关闭。'):'未获得许可，没有新增调用。';}
  catch{r37VoiceStatus.textContent='许可未确认，没有新增调用。';}finally{r37Voice.disabled=r37VoiceOff.disabled=false;}
});r37Settings.append(r37Voice,r37VoiceOff,r37VoiceStatus);$('page-settings').append(r37Settings);
''';p.write_text(text,encoding='utf-8')
p=ENGINE/'core/r28_runtime.py'
edit(p,"sleeping,not v['visible'] or v['chatting'] or self.clock()-v['seen']>VIEW_TTL and not leased)","sleeping,v['chatting'] or self.clock()-v['seen']>VIEW_TTL and not leased)")
edit(p,"reason='task_start' if chatting or not visible else 'task_end',busy_for=45 if chatting or not visible else 0)","reason='task_start' if chatting else 'task_end',busy_for=45 if chatting else 0)")
edit(p,"and v['visible'] and not v['chatting'] and self.generator._capture(p,permit) is not None)","and not v['chatting'] and self.generator._capture(p,permit) is not None)")
edit(p,"if host.view['personaId']!=pid or not host.view['visible']:raise ValueError('not_current_visible')", "if host.view['personaId']!=pid or action!='tick' and not host.view['visible']:raise ValueError('not_current_visible')")
print('R37 native host background, original preferences and renderer refresh integrated')

p=ENGINE/'core/r28_runtime.py'
edit(p,"p=r27_daily_host.principal(identity);policy=self.proactive.status(p);state=self.generator.status(p)","p=r27_daily_host.principal(identity);policy=self.proactive.status(p);state=self.generator.status(p)\n        actual=self.permits.get(p.key(),(None,None))[0]\n        try:state['runtime_permit']=self.generator._permit(p,actual,self.generator._live(p),self.clock())\n        except Exception:state['runtime_permit']=False")
p=APP/'desktop/r27-daily-ipc.js'
edit(p,'enabled:p.enabled,epoch:p.epoch','enabled:p.enabled,epoch:p.epoch,runtimeAuthorized:raw.generation?.runtime_permit===true')

p=APP/'ui/app.js';text=p.read_text(encoding='utf-8')
start=text.index('const r26ReminderPoller = null && ');end=text.index("window.addEventListener('beforeunload', () => r26ReminderPoller?.stop());",start)
text=text[:start]+"// R37: the native main process owns inbox polling, including tray/background.\nconst r26ReminderPoller = null;\n"+text[end:]
start=text.index("const r27LocalPoll = setInterval(() => { if (false)");end=text.index("window.addEventListener('beforeunload', () => { clearInterval(r27LocalPoll)",start)
text=text[:start]+"const r27LocalPoll = null; // R37 main process owns generation heartbeat and presentation.\n"+text[end:];p.write_text(text,encoding='utf-8')
