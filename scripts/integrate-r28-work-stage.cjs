'use strict';
// Only the unfinished R28 candidate is mutable. No application is started.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),app=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/stage/app');
function edit(name,changes){const f=path.join(app,name);let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');for(const [before,after]of changes){assert.equal(s.split(before).length,2,'unique anchor '+name+': '+before.slice(0,70));s=s.replace(before,after);}fs.writeFileSync(f,s);}
assert(!fs.existsSync(path.resolve(app,'../../manifest.json')),'sealed candidate');
for(const f of ['desktop/r28-host-view.js','desktop/r28-work-progress.js','ui/r28-work-progress-ui.js'])fs.copyFileSync(path.join(root,f),path.join(app,f));
edit('desktop/ipc-chat.js',[
 ["  let currentPersonaId = '';",`  let currentPersonaId = '';
  const hostView = require('./r28-host-view');
  const workProgress = require('./r28-work-progress').create({currentPersona:()=>hostView.current().personaId,
    onEvent:value=>{const win=deps.mainWindow;if(win && !win.isDestroyed())win.webContents.send('r28:work-progress',value);}});
  const observedWindows = new WeakSet();
  async function syncHostView() {
    const win=deps.mainWindow,view=hostView.current();
    if(!/^p_[a-f0-9]{8}$/.test(view.personaId))return;
    if(win && !observedWindows.has(win)){
      observedWindows.add(win);
      for(const name of ['hide','minimize','closed'])win.on?.(name,()=>{hostView.touch();void syncHostView();});
    }
    try{return await deps.requestApi('/app/api/r28/view',{method:'POST',timeoutMs:10000,
      headers:{'x-dsh-host-token':require('./r24-host-secret').token},body:JSON.stringify({personaId:view.personaId,
        viewEpoch:view.epoch,visible:!!win && !win.isDestroyed() && win.isVisible()===true,chatting:view.busy})});}catch{return {ok:false};}
  }
  function beginHostWork(pid){const end=hostView.begin(pid);void syncHostView();return()=>{end();void syncHostView();};}
  const workDeps=Object.create(deps);
  Object.defineProperties(workDeps,{r28WorkProgress:{value:workProgress},r28BeginActivity:{value:beginHostWork}});
  require('./r28-daily-ipc').registerIpc(ipcMain,deps);`],
 ["createLegacy: adapters => require('./r24-work-host').create(deps, adapters)","createLegacy: adapters => require('./r24-work-host').create(workDeps, adapters)"],
 ["    if (currentPersonaId !== id) { currentPersonaId = id; await dshBridge.invalidate(); }","    if (currentPersonaId !== id) {\n      currentPersonaId = id; hostView.select(id);\n      await Promise.all([dshBridge.invalidate(),readonlyWork.cancel()]);\n    }"],
 ["    return deps.requestApi(`/app/api/history?persona_id=${encodeURIComponent(id)}&mode=${encodeURIComponent(mode)}`);","    hostView.select(id); await syncHostView();\n    return deps.requestApi(`/app/api/history?persona_id=${encodeURIComponent(id)}&mode=${encodeURIComponent(mode)}`);"],
 ["    currentPersonaId = personaId;\n    await dshBridge.invalidate();","    currentPersonaId = personaId;\n    hostView.select(personaId);\n    const finishHostActivity=beginHostWork(personaId);\n    try {\n    await syncHostView();\n    await dshBridge.invalidate();"],
 ["    return dshBridge.observe(dshContext, chatResult);","    return dshBridge.observe(dshContext, chatResult);\n    } finally { finishHostActivity(); }"],
]);
edit('desktop/r24-readonly-task.js',[
 ["    const currentGeneration = generation;","    const currentGeneration = generation;\n    const progress=deps.r28WorkProgress;\n    const handle=progress?.begin({personaId:payload.personaId,requestId:payload.requestId,operation:kind==='qq'?'qq_process':'directory_count'});\n    const finishActivity=deps.r28BeginActivity?.(payload.personaId);\n    let approvedForProgress=false,bridgeStarted=false,progressCompleted=false;"],
 ["      const bridgeOptions = deps.readonlyDshOptions;","      approvedForProgress=true;progress?.advance(handle,'approved');\n      const bridgeOptions = deps.readonlyDshOptions;"],
 ["      const { ReadonlyBridge } = require('./dsh-readonly-bridge');","      const ReadonlyBridge = adapters.ReadonlyBridge || require('./dsh-readonly-bridge').ReadonlyBridge;"],
 ["      const taskId = crypto.randomUUID();","      const taskId = handle?.id || crypto.randomUUID();"],
 ["await bridgeOptions.forTask(taskId, kind, deadline, payload)","await bridgeOptions.forTask(taskId, kind, deadline, {...payload,r28ProgressHandle:handle})"],
 ["const bridge = new ReadonlyBridge({ ...options, modelCall: options.modelCall, executeTool });","const bridge = new ReadonlyBridge({ ...options, modelCall: options.modelCall, executeTool, onProgress:event=>{\n        const phase=({executor_started:'starting',reading:'reading',read_completed:'read_completed'})[event?.phase];\n        if(phase)progress?.advance(handle,phase);\n      } });"],
 ["      try { result = await bridge.run(","      try { bridgeStarted=true; result = await bridge.run("],
 ["      return { ok: true, text: saved?.text || text,","      const completed = { ok: true, text: saved?.text || text,"],
 ["memory_notice: 'trial:readonly' };","memory_notice: 'trial:readonly' };\n      if(handle && !progress.complete(handle,completed))throw Error('public_receipt_mismatch');\n      progressCompleted=true;return completed;"],
 ["    finally { busy = false; }","    finally { if(handle && !progressCompleted)progress.advance(handle,bridgeStarted?'unknown':approvedForProgress?'failed':'cancelled');finishActivity?.();busy = false; }"],
]);
edit('desktop/r24-work-host.js',[
 ["transport:async payload=>{const raw=await post('model',{token:grant.token,payload});if(raw?.error)throw Error('dsh_model_failed');return raw;}","transport:async payload=>{deps.r28WorkProgress?.advance(input.r28ProgressHandle,'model_request');const raw=await post('model',{token:grant.token,payload});if(raw?.error)throw Error('dsh_model_failed');deps.r28WorkProgress?.advance(input.r28ProgressHandle,'model_returned');return raw;}"],
]);
edit('ui/r26-capabilities.js',[
 ["const status=text('p',labels[c.status]);box.append(title,detail,status);row.append(box);",`const status=text('p',labels[c.status]);
    if(typeof c.proposalId==='string' && c.proposalId.startsWith('dsh-')){
      const folded=text('details',''),summary=text('summary','查看工作范围与结果');folded.open=false;folded.append(summary,detail);box.append(title,status,folded);
    }else box.append(title,detail,status);
    row.append(box);`],
]);
console.log(JSON.stringify({stage:app,workProgress:'actual-bridge-and-broker-events',applicationsStarted:0}));
