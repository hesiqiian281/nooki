'use strict';
// Narrow, reviewable integration patch. The frozen R27 candidate is never opened.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const project = path.resolve(__dirname, '..');
const stage = path.join(project, '.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/stage/app');
const files = new Map();
function read(name) { const value = fs.readFileSync(path.join(stage, name), 'utf8'); files.set(name, { before: value, after: value.replace(/\r\n/g, '\n') }); return value; }
function replace(name, before, after) {
  const entry = files.get(name) || (read(name), files.get(name));
  if (entry.after.split(before).length !== 2) throw Error('expected_one_anchor:' + name + ':' + before.slice(0, 60));
  entry.after = entry.after.replace(before, after);
}
function copy(name) {
  const source = fs.readFileSync(path.join(project, name), 'utf8'), destination = path.join(stage, name);
  files.set(name, { before: fs.existsSync(destination) ? fs.readFileSync(destination, 'utf8') : null, after: source });
}
const projection = `// R28 work events carry a public allowlist, never raw model reasoning or host paths.
const R28_WORK_PHASES = new Set(['awaiting_approval','approved','starting','model_request','model_returned','reading','read_completed','completed','cancelled','failed','unknown']);
function r28WorkProgress(value) {
  if (!value || !/^p_[a-f0-9]{8}$/.test(value.personaId || '')
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.id || '')
      || !/^[A-Za-z0-9_-]{1,100}$/.test(value.requestId || '')
      || !['qq_process','directory_count'].includes(value.operation) || !R28_WORK_PHASES.has(value.status)
      || !Number.isInteger(value.calls) || value.calls < 0 || value.calls > 2 || !Array.isArray(value.events)
      || value.events.length > 20) return null;
  const events = [];
  for (const event of value.events) {
    if (!R28_WORK_PHASES.has(event?.phase) || !Number.isFinite(event.at) || event.at < 0) return null;
    events.push(Object.freeze({ phase: event.phase, at: event.at }));
  }
  const result = { id: value.id, personaId: value.personaId, requestId: value.requestId,
    operation: value.operation, status: value.status, calls: value.calls, collapsed: true, events: Object.freeze(events) };
  if (value.status === 'completed') {
    const facts = value.result?.facts;
    if (value.result?.verified !== true) return null;
    let safe, narrative;
    if (value.operation === 'qq_process' && typeof facts?.running === 'boolean') {
      safe = { running: facts.running };
      narrative = facts.running ? 'QQ.exe 进程存在。不能据此推断已登录、在线或消息可发。' : '未找到 QQ.exe 进程。其他 QQ 版本未检查。';
    } else if (value.operation === 'directory_count' && Number.isSafeInteger(facts?.count) && facts.count >= 0 && facts.count <= 10000) {
      safe = { count: facts.count };
      narrative = '原生选择目录当前层共有 ' + facts.count + ' 个普通文件。未检查子目录，不包含文件名或内容。';
    } else return null;
    result.result = Object.freeze({ facts: Object.freeze(safe), narrative: '本鲸查到了：' + narrative, verified: true });
  }
  return Object.freeze(result);
}

`;
replace('desktop/preload.js', "contextBridge.exposeInMainWorld('whaleApp', Object.freeze({", projection + "contextBridge.exposeInMainWorld('whaleApp', Object.freeze({\n  r28View: personaId => ipcRenderer.invoke('r28:view', personaId),\n  r28Tick: personaId => ipcRenderer.invoke('r28:tick', personaId),\n  labelSticker: value => ipcRenderer.invoke('r28:label', value),\n  deliveryTarget: personaId => ipcRenderer.invoke('r28:target', personaId),\n  onWorkProgress: callback => {\n    if (typeof callback !== 'function') return () => {};\n    const listener = (_event, value) => { const safe = r28WorkProgress(value); if (safe) callback(safe); };\n    ipcRenderer.on('r28:work-progress', listener);\n    return () => ipcRenderer.removeListener('r28:work-progress', listener);\n  },");
const configHelpers = ` const r28View=deps.view||require('./r28-host-view');
 const r28Token=deps.hostToken===undefined?require('./r24-host-secret').token:deps.hostToken;
 let configuring=false;
 const activeConfig=(e,pid,expected)=>{try{const win=typeof deps.mainWindow==='function'?deps.mainWindow():deps.mainWindow,c=r28View.current();
  if(!trusted(e)||!win||win.isDestroyed()||win.isVisible()!==true||typeof r28Token!=='string'||!r28Token.length||r28Token.length>256||/[\\r\\n]/.test(r28Token)||c?.personaId!==pid||!Number.isSafeInteger(c.epoch)||c.epoch<0||typeof c.busy!=='boolean')return null;
  if(expected&&(c.epoch!==expected.epoch||c.busy!==expected.busy))return null;return{personaId:pid,epoch:c.epoch,busy:c.busy};}catch{return null;}};
 const privatePost=(route,body)=>deps.requestApi('/app/api/r28/'+route,{method:'POST',body:JSON.stringify(body),timeoutMs:10000,headers:{'x-dsh-host-token':r28Token}});
`;
replace('desktop/r27-daily-ipc.js', ' let importing=false;', configHelpers + ' let importing=false;');
const entry = files.get('desktop/r27-daily-ipc.js');
const start = entry.after.indexOf(" ipcMain.handle('r27:config',"), end = entry.after.indexOf(" ipcMain.handle('r27:activity',", start);
if (start < 0 || end < 0) throw Error('config_handler_anchors');
entry.after = entry.after.slice(0, start) + ` ipcMain.handle('r27:config',async(e,p)=>{
  if(!trusted(e)||!exact(p,['personaId','enabled'])||!valid(p.personaId,PID)||typeof p.enabled!=='boolean'||configuring)return error();
  const value={personaId:p.personaId,enabled:p.enabled},snapshot=activeConfig(e,value.personaId);if(!snapshot||(value.enabled&&snapshot.busy))return error();configuring=true;
  try{
   if(value.enabled){const r=await native('showMessageBox',{type:'question',buttons:['取消','批准本次会话启用'],defaultId:0,cancelId:0,title:'R28 角色主动消息授权',message:'允许当前角色在桌面空闲且非静默时间主动生成消息？',detail:'仅使用官方 DeepSeek deepseek-flash，MAX 思考，每次整体输出最多 1200 token；24 小时最多 2 次，总预留人民币 4.22 元（客户端守卫，非供应商硬扣费上限）。\\n输入限本角色本机近期最多 8 条、合计不超过 2000 字；不读取其他角色、长期记忆或私人附件。遵守静默时间与冷却，聊天活动、切角或隐藏窗口会取消旧候选；不向 QQ 发送。\\n本次原生批准仅当前打开会话有效；重开工作台后需要重新批准。设置动作本身不调用模型。'});if(r.response!==1)return{ok:false,cancelled:true};}
   if(!activeConfig(e,value.personaId,snapshot))return error();
   const view=await privatePost('view',{personaId:value.personaId,viewEpoch:snapshot.epoch,visible:true,chatting:snapshot.busy});
   if(view?.ok!==true||!activeConfig(e,value.personaId,snapshot))return error();
   const receipt=await privatePost('proactive/config',value);
   if(!activeConfig(e,value.personaId,snapshot))return error();const result=settings(receipt,value.personaId);
   return result?.ok===true&&result.settings.enabled===value.enabled?result:error();
  }catch{return error();}finally{configuring=false;}
 });
` + entry.after.slice(end);
copy('desktop/r28-daily-ipc.js'); copy('ui/r28-daily-ui.js'); copy('ui/r28-work-progress-ui.js');
replace('ui/index.html', '<script src="r27-daily-ui.js"></script><script src="app.js"></script>', '<script src="r27-daily-ui.js"></script><script src="r28-daily-ui.js"></script><script src="r28-work-progress-ui.js"></script><script src="app.js"></script>');
const html = files.get('ui/index.html');
if (!/<title>[^<]*<\/title>/.test(html.after)) throw Error('title_anchor');
html.after = html.after.replace(/<title>[^<]*<\/title>/, '<title>鲸鱼娘 R28 · 统一日常能力</title>');
replace('ui/r27-daily-ui.js', '尚未接模型自动内容生成；这里只呈现主机合法候选，不发送 QQ。', '默认关闭。需官方模型配置及本次原生批准，受次数与客户端预算守卫限制；不是供应商硬扣费上限。不发送 QQ，重开需重新批准。');
replace('ui/app.js', '  window.whaleR27Daily?.setPersona(id);', '  window.whaleR27Daily?.setPersona(id);\n  window.whaleR28Daily?.setPersona(id);\n  window.whaleR28WorkProgress?.clear();');
replace('ui/app.js', '        clearChatRequest();\n      }\n      return result;', '        clearChatRequest();\n        window.whaleR28Daily?.recall(messageId, personaId);\n      }\n      return result;');
replace('ui/app.js', '  messageList.append(row);\n  if (role === \'assistant\' && options.animate', `  messageList.append(row);
  if (role === 'assistant' && options.stickerId) {
    const sticker = document.createElement('div'); sticker.className = 'r28-message-sticker'; wrap.append(sticker);
    const stickerPersona = state.personaId, stickerGeneration = state.historyGeneration;
    void window.whaleR28Daily?.renderSticker(sticker, { asset_id: options.stickerId,
      personaId: stickerPersona, messageId, current: () => stickerPersona === state.personaId
        && stickerGeneration === state.historyGeneration && row.isConnected
        && (typeof options.current !== 'function' || options.current()) });
  }
  if (role === 'assistant' && options.animate`);
replace('ui/app.js', "  const generation = state.historyGeneration = (state.historyGeneration || 0) + 1;", "  const generation = state.historyGeneration = (state.historyGeneration || 0) + 1;\n  window.whaleR28Daily?.resetMessages();\n  window.whaleR28WorkProgress?.clear();");
replace('ui/app.js', 'webLookup: status.result.web_lookup });', 'webLookup: status.result.web_lookup, stickerId: status.result.sticker_id });');
replace('ui/app.js', 'webLookup: row.web_lookup,', 'webLookup: row.web_lookup, stickerId: row.recalled === true ? null : row.sticker_id,');
replace('ui/app.js', 'webLookup: result.web_lookup,\n        replaceRow:', 'webLookup: result.web_lookup, stickerId: result.sticker_id,\n        replaceRow:');
replace('ui/app.js', "const r27LocalPoll = setInterval(() => { if (!state.busy && document.visibilityState === 'visible') {\n  void window.whaleR27Daily?.pollProactive(document.getElementById('page-settings'));\n}}, 20000);\nwindow.addEventListener('beforeunload', () => { clearInterval(r27LocalPoll); window.whaleR27Daily?.setPersona(''); });", `// R28 generation is opt-in and owned by the trusted main process view.
window.whaleR28Daily = window.WhaleR28Daily?.create(document, window.whaleApp, {
  getPersona: () => state.personaId, isVisible: () => document.visibilityState === 'visible',
});
window.whaleR28Daily?.setPersona(state.personaId);
window.whaleR28Daily?.mountSettings(document.getElementById('page-settings'));
window.whaleR28WorkProgress = window.WhaleR28WorkProgress?.create(document, window.whaleApp, {
  persona: () => state.personaId, container: () => document.getElementById('message-list'),
});
const offR28WorkProgress = window.whaleApp.onWorkProgress?.(value => window.whaleR28WorkProgress?.render(value));
const r27LocalPoll = setInterval(() => { if (document.visibilityState === 'visible') {
  void window.whaleR28Daily?.pulse().then(() => {
    if (!state.busy && document.visibilityState === 'visible') void window.whaleR27Daily?.pollProactive(document.getElementById('page-settings'));
  });
}}, 20000);
window.addEventListener('beforeunload', () => { clearInterval(r27LocalPoll); offR28WorkProgress?.();
  window.whaleR28WorkProgress?.clear(); window.whaleR28Daily?.setPersona(''); window.whaleR27Daily?.setPersona(''); });`);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
if (!process.argv.includes('--apply')) { console.log(JSON.stringify({ dryRun: true, stage, files: [...files.keys()] }, null, 2)); process.exit(0); }
const record = path.join(project, '.runtime-cache/r27-continuation-20261112/sticker/stage-ui-' + Date.now());
fs.mkdirSync(record, { recursive: true });
const manifest = [];
for (const [name, value] of files) {
  if (value.before?.includes('\r\n')) value.after = value.after.replace(/\r?\n/g, '\r\n');
  const destination = path.join(stage, name), backup = path.join(record, 'before', name);
  if (value.before !== null) { fs.mkdirSync(path.dirname(backup), { recursive: true }); fs.writeFileSync(backup, value.before); }
  fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.writeFileSync(destination, value.after);
  manifest.push({ file: name, before: value.before === null ? null : hash(value.before), after: hash(value.after) });
}
fs.writeFileSync(path.join(record, 'manifest.json'), JSON.stringify({ schema: 1, script: 'scripts/integrate-r28-ui-stage.cjs', stage, files: manifest }, null, 2));
console.log(JSON.stringify({ applied: true, record, files: manifest.length }));
