'use strict';
// Explicit standalone source entry. Never loaded by package.main or the QQ app.
const fs=require('node:fs'),path=require('node:path');
const {classifyBodyUIClose}=require('../desktop/project-read-close-evidence');
const {R3_CASES,expectedR3Exit}=require('../desktop/project-read-r3-probe-contract');
const ROOT=path.resolve(__dirname,'..'),CASES=['normal','metadata-denied','body-denied','late-body-cancel','source-change','navigation','window-close','renderer-crash','stale-ref','idle-start','close-idle','audit-failure','audit-start-cancel'];
const args=process.argv.slice(2);
if(!process.versions.electron){
  const {launchBodyUI,launchR3BodyUI}=require('./lib/project-read-body-launch.cjs');
  let selected=null;if(args.length===1&&args[0]==='--probe-all')selected=CASES;else if(args.length===2&&args[0]==='--probe'&&CASES.includes(args[1]))selected=[args[1]];else if(args.length===1&&args[0]==='--interactive')selected=['interactive'];
  const r3=args[0]==='--r3-probe-all'||args[0]==='--r3-probe';
  if(args.length===1&&args[0]==='--r3-probe-all')selected=R3_CASES;
  if(args.length===2&&args[0]==='--r3-probe'&&R3_CASES.includes(args[1]))selected=[args[1]];
  if(!selected){console.log('disabled: explicit fixed own --probe-all/--probe/--interactive or --r3-probe-all/--r3-probe required');process.exitCode=2;}
  else(async()=>{for(const scenario of selected){const result=await (r3?launchR3BodyUI:launchBodyUI)({scenario});if(selected.length===1)process.exitCode=result.exitCode;}})().catch(e=>{console.error(e.message);process.exitCode=1;});
}else{
  const {app,BrowserWindow,ipcMain,session,powerMonitor,dialog}=require('electron'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{pathToFileURL}=require('node:url');
  const {createBodyReadUI}=require('../desktop/project-read-body-ui'),{createNativeCopyConfirmations}=require('../desktop/project-read-native-consent');
  const {createCopyAuditPort}=require('../desktop/project-read-copy-audit-port');
  const r3=args[0]==='--owned-r3-body-ui';
  if(app.isPackaged||args.length!==5||!['--owned-body-ui','--owned-r3-body-ui'].includes(args[0])||args[1]!=='--case'||!(r3?R3_CASES:[...CASES,'interactive','hold-for-owner-death']).includes(args[2])||args[3]!=='--stage'
    ||r3&&['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE','ELECTRON_OVERRIDE_DIST_PATH'].some(k=>Boolean(process.env[k])))app.exit(2);
  else{
    const scenario=args[2],probe=scenario!=='interactive',stage=path.resolve(args[4]),name=path.basename(stage),checks=[],samples=[],consoleErrors=[];
    assert.equal(path.dirname(stage),path.join(ROOT,'.runtime-cache'));assert(/^project-read-r2c4-[A-Za-z0-9]+$/.test(name));assert.equal(fs.realpathSync(stage),stage);
    app.setPath('userData',path.join(stage,'profile'));app.setPath('sessionData',path.join(stage,'session'));app.setPath('crashDumps',path.join(stage,'crash'));app.setAppLogsPath(path.join(stage,'logs'));
    for(const flag of ['disable-background-networking','disable-component-update','disable-domain-reliability'])app.commandLine.appendSwitch(flag);app.commandLine.appendSwitch('disable-features','MediaRouter');
    app.on('window-all-closed',()=>{});let window,foreign,host,closing=null,focuses=0,networkAllowed=0,networkDenied=0,consents=0,sourceConsents=0,pickerCalls=0,bodyRelease=null,bodyEntered=null;
    const bodyReady=new Promise(r=>{bodyEntered=r;});let auditStartEntered,auditStartRelease;
    let sourceEntered,sourceRelease=null,originalExpiry=null;const sourceReady=new Promise(r=>{sourceEntered=r;});
    const auditStartReady=new Promise(r=>{auditStartEntered=r;});
    let sampleSequence=0,samplePending=null,sampleTail=Promise.resolve();
    let stopRequested=false, hostReady=false, ownerDisconnected=false;
    process.on('disconnect',()=>{ownerDisconnected=true;stopRequested=true;samplePending?.reject(Error('owner_disconnected'));samplePending=null;if(hostReady)void finish('launch_owner_disconnected',Error('owner_disconnected'));});
    process.on('message',ack=>{
      if(ack&&Object.keys(ack).length===1&&ack.event==='owned-stop'){
        stopRequested=true;if(hostReady)void finish('launch_owner_stopped');return;
      }
      if(ownerDisconnected)return;
      try{if(!samplePending||!ack||Object.keys(ack).length!==2||ack.sequence!==samplePending.sequence||ack.ok!==true)throw Error();samplePending.resolve();samplePending=null;}catch{stopRequested=true;if(hostReady)void finish('metrics_protocol_failed',Error('metrics_protocol_failed'));}
    });
    function sample(label){const next=sampleTail.then(()=>takeSample(label));sampleTail=next.catch(()=>{});return next;}
    async function takeSample(label){const rows=app.getAppMetrics().map(r=>({pid:r.pid,type:r.type,memory:r.memory}));samples.push({label,atMs:Date.now(),node:process.memoryUsage(),ownedAppProcesses:rows});
      if(ownerDisconnected)return;
      let extraPids=[];
      if(r3&&host){const snapshot=host.inspect();extraPids=[snapshot.source,snapshot.audit].filter(s=>s&&!s.exited&&Number.isSafeInteger(s.pid)).map(s=>s.pid);}
      if(scenario==='hold-for-owner-death'&&label==='metadata-complete'){
        const state=host.inspect();extraPids=[state.source?.pid,state.audit?.pid];
        if(extraPids.some(p=>!Number.isSafeInteger(p)))throw Error('native_pid_missing');
        fs.writeFileSync(path.join(stage,'owner-checkpoint.json'),JSON.stringify({source:state.source,audit:state.audit,parent:state.parent,nativePids:extraPids,finalEvidence:false}),{flag:'wx'});
      }
      await new Promise((resolve,reject)=>{const sequence=++sampleSequence,timer=setTimeout(()=>reject(Error('metrics_witness_timeout')),4500);
        samplePending={sequence,resolve:()=>{clearTimeout(timer);resolve();},reject:error=>{clearTimeout(timer);reject(error);}};process.stdout.write(JSON.stringify({event:'owned-metrics',sequence,label,pids:[...rows.map(r=>r.pid),...extraPids]})+'\n');});}
    const watchdog=setTimeout(()=>{void finish('watchdog',Error('own_ui_watchdog'));},probe?20000:130000);
    async function finish(termination,error=null){
      if(closing)return closing;
      closing=(async()=>{
        try{await sample('before-close');}catch(e){error=error||e;}const before=host?.inspect();if(bodyRelease){bodyRelease();bodyRelease=null;}if(sourceRelease){sourceRelease();sourceRelease=null;}
        await host?.close();await sample('native-resources-closed');const after=host?.inspect();
        const closeVerdict=classifyBodyUIClose(after);
        if(probe&&after){
          if(scenario==='source-death'){assert.equal(closeVerdict.exitCode,3);assert.equal(closeVerdict.evidenceComplete,false);assert.equal(after.source.exited,true);assert.equal(after.source.listeners,0);}
          else if(scenario==='audit-failure'){assert.equal(closeVerdict.exitCode,3);assert.equal(closeVerdict.evidenceComplete,false);assert.equal(after.audit.exitCode,0);assert.equal(after.audit.native.ownedHandles,0);}
          else if(scenario==='close-idle'){assert.equal(closeVerdict.taskOutcome,'not_started');assert.equal(after.audit.started,false);}
          else{assert.equal(after.parent.cleanup,'complete');assert.equal(after.parent.finalAuditAcknowledged,true);assert.equal(after.audit.terminalVerified,true);assert.equal(after.audit.exitCode,0);assert.equal(after.audit.native.ownedHandles,0);}
          assert.equal(after.handlers,0);assert.equal(after.listeners,0);if(after.source&&scenario!=='source-death'){assert.equal(after.source.exitCode,0);assert.equal(after.source.listeners,0);assert.equal(after.source.lastState.ownedHandles,0);}checks.push('actual-source-audit-exit-and-ipc-removal');
          if(r3){assert.equal(after.sourceAdmission.closed,true);assert.equal(after.sourceAdmission.cleanup,'complete');assert.equal(after.sourceAdmission.pendingJobs,0);
            assert.equal(after.parent.maxActions,30);assert.equal(after.parent.modelSlots,0);if(originalExpiry!==null)assert.equal(after.parent.expiresAtMs,originalExpiry);
            assert.equal(closeVerdict.exitCode,expectedR3Exit(scenario));checks.push('r3-gate-settled-original-close-classification');
            const ae=after.auditEvidence;if(ae){const journal=fs.readFileSync(path.join(ROOT,ae.stage,ae.runId+'.jsonl'),'utf8');
              assert(!journal.includes('project-read-r3c-owned-'));assert(!journal.includes('a.js'));assert(!journal.includes('鲸鱼娘'));checks.push('actual-audit-no-source-path-filename-or-body');}}
        }
        for(const w of [foreign,window])if(w&&!w.isDestroyed())w.destroy();await sample('own-windows-destroyed');
        if(probe){assert.equal(focuses,0);assert.equal(networkAllowed,0);checks.push('no-focus-user-input-or-network');}
        const forbidden=['desktop/main.js','desktop/backend-bridge.js'].filter(p=>require.cache[path.join(ROOT,p)]);if(r3){assert.deepEqual(forbidden,[]);checks.push('no-business-main-or-real-backend-loaded');}
        const report={passed:!error&&closeVerdict.exitCode===0,probeChecksPassed:probe&&!error,closeVerdict,scenario,termination,checks,consents,sourceConsents,pickerCalls,focuses,networkAllowed,networkDenied,consoleErrors,before,after,samples,
          sourceMode:r3?'r3-owned-copy':'legacy-fixed-copy',actualR3Gate:r3,businessModulesLoaded:forbidden,
          actualElectronMainFrame:true,actualWindowsBody:r3?after.parent.io.readBytes>0:scenario==='normal'||scenario==='stale-ref',actualWindowsAudit:true,fakeBackend:true,fakePicker:true,fakeDialogs:probe,nativeDialogsWired:true,
          interactivePresentationRequested:!probe,realUserAcceptance:false,realUserDirectoryRead:false,productionReady:false,allElectronProcessExitsVerified:false};
        fs.writeFileSync(path.join(stage,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});clearTimeout(watchdog);app.exit(error?1:closeVerdict.exitCode);
      })().catch(e=>{fs.writeFileSync(path.join(stage,'cleanup-failure.json'),JSON.stringify({message:e.message,stack:e.stack,host:host?.inspect(),samples},null,2));clearTimeout(watchdog);app.exit(3);});return closing;
    }
    app.whenReady().then(async()=>{
      await sample('app-ready');const page=path.join(ROOT,'ui/project-read-body-diagnostic.html'),url=pathToFileURL(page).href;
      const allowed=new Set(['ui/project-read-body-diagnostic.html','ui/project-read-body-diagnostic.js','ui/project-read-owned.css'].map(p=>pathToFileURL(path.join(ROOT,p)).href));
      const ses=session.fromPartition('r2c4-'+name);ses.webRequest.onBeforeRequest((d,cb)=>{const allow=allowed.has(d.url);if(/^https?:/.test(d.url)){if(allow)networkAllowed++;else networkDenied++;}cb({cancel:!allow});});
      ses.setPermissionCheckHandler(()=>false);ses.setPermissionRequestHandler((_w,_p,cb)=>cb(false));ses.setDevicePermissionHandler(()=>false);ses.setDisplayMediaRequestHandler((_r,cb)=>cb({}));ses.on('will-download',e=>e.preventDefault());
      window=new BrowserWindow({show:false,opacity:probe?0:1,focusable:!probe,skipTaskbar:probe,width:1000,height:850,
        webPreferences:{session:ses,preload:path.join(ROOT,'desktop/project-read-owned-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false,spellcheck:false,backgroundThrottling:false}});
      window.setMenu(null);window.on('focus',()=>{focuses++;});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-attach-webview',e=>e.preventDefault());
      window.webContents.on('console-message',(...a)=>{const d=a[1];if(typeof d==='object'?d.level==='error':Number(d)>=3)consoleErrors.push(typeof d==='object'?d.message:a[2]);});
      window.on('close',e=>{if(!closing&&!probe){e.preventDefault();void finish('window_closed');}});
      await window.loadFile(page);if(probe)window.showInactive();else{window.center();window.show();}
      assert(window.isVisible());if(probe)assert.equal(window.isFocusable(),false);await sample('page-loaded');
      const base=path.join(ROOT,'owned-copy-fixtures');fs.mkdirSync(base,{recursive:true});if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw Error('fixture_base_invalid');
      const root=fs.mkdtempSync(path.join(base,r3?'project-read-r3c-owned-':'project-read-r2c4-')),data='// 自有正文：鲸鱼娘🙂\r\n// <img src=x onerror="window.bad=1">\n';fs.writeFileSync(path.join(root,'a.js'),data,{flag:'wx'});fs.writeFileSync(path.join(root,'unselected.txt'),'never exposed\n',{flag:'wx'});
      const notesData=r3?'独立自有副本 '+require('node:crypto').randomBytes(12).toString('hex')+'\n':null;
      if(r3)fs.writeFileSync(path.join(root,'notes.txt'),notesData,{flag:'wx'});
      const fakeDialog={showMessageBox:async(_w,options)=>{
        assert.equal(options.defaultId,0);assert.equal(options.cancelId,0);assert(options.signal);assert(options.detail.includes(root));
        if(options.title==='本次副本来源范围'){
          sourceConsents++;assert.equal(consents,0);assert.equal(pickerCalls,0);assert.equal(host.state().source,null);
          assert.equal(host.state().parent.actionsUsed,1);assert.equal(host.state().parent.io.readBytes,0);
          if(scenario==='source-approval-error')throw Error('fixed-private-source-error');
          if(scenario==='late-source-approval-cancel'){sourceEntered();await new Promise(r=>{sourceRelease=r;});}
          return {response:scenario==='source-approval-denied'?0:1,checkboxChecked:false};
        }
        consents++;
        if(consents===2&&scenario==='late-body-cancel'){bodyEntered();await new Promise(r=>{bodyRelease=r;});}
        return {response:(consents===1&&scenario==='metadata-denied'||consents===2&&scenario==='body-denied')?0:1,checkboxChecked:false};}};
      let confirmations=createNativeCopyConfirmations({enabled:true,window,dialog:probe?fakeDialog:dialog});
      const backend=new EventEmitter(),recipient={kind:'local-only',revision:'ui'},policy={revision:'ui',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users','C:\\Windows'],limits:{}};
      const candidateModule=r3?require('../desktop/project-read-source-candidate'):null;
      const revision={candidateRevision:candidateModule?.VERSION||'r3c-owned',policyRevision:'ui',recipientRevision:'ui',enabled:true};let sourceGate,candidate;
      if(r3){policy.deniedRoots=require('../desktop/project-read-source-policy').freezeSourceProtection({enabled:true,projectRoot:ROOT,homeRoot:app.getPath('home'),systemRoot:process.env.SystemRoot,
        profileRoots:[app.getPath('userData'),app.getPath('sessionData')]});
        candidate=candidateModule.createSourceCandidate({enabled:true,isPackaged:app.isPackaged,window,deniedRoots:policy.deniedRoots,currentRevision:revision,
          maximumScope:{rootPath:root,relativeFiles:['a.js','notes.txt'],candidateRevision:candidateModule.VERSION,policyRevision:'ui',recipientRevision:'ui'},
          dialog:{showMessageBox:fakeDialog.showMessageBox,showOpenDialog:async(w,options)=>{
            pickerCalls++;assert.equal(sourceConsents,1);assert.equal(consents,0);
            assert.equal(w,window);assert.equal(options.defaultPath,root);assert.deepEqual(options.properties,['openDirectory','dontAddToRecent']);
            if(scenario==='late-source-cancel'){sourceEntered();await new Promise(r=>{sourceRelease=r;});}
            if(scenario==='source-revision-change')revision.candidateRevision='changed';
            return{canceled:scenario==='source-cancel',filePaths:scenario==='source-cancel'?[]:[scenario==='source-root-mismatch'?path.join(base,'not-opened-mismatch'):root]};}}});
        sourceGate=candidate.sourceGate;confirmations={confirmMetadata:candidate.confirmMetadata,confirmBody:candidate.confirmBody};
        const description=candidate.describe();assert.equal(description.version,candidateModule.VERSION);assert.equal(description.modelSlots,0);
        assert.equal(description.realRootAuthorized,false);assert.equal(description.selectedFiles,2);checks.push('r3d-dormant-native-port-assembly-own-fixture-only');
      }
      const current=()=>({backend,recipient,policyRevision:'ui',enabled:true,locked:false,active:true});
      host=await createBodyReadUI({enabled:true,window,pageURL:url,ipcMain,app,powerMonitor,backend,recipient,policy,current:r3?candidate.guardCurrent(current):current,
        ...(r3?{sourceGate}:{chooseSource:async()=>({rootPath:root,relativeFiles:['a.js']})}),...confirmations,
        ...(probe&&['audit-failure','audit-start-cancel'].includes(scenario)?{auditFactory:async options=>{
          if(scenario==='audit-start-cancel'){auditStartEntered();await new Promise(r=>{auditStartRelease=r;});}
          const port=await createCopyAuditPort(options);return scenario==='audit-failure'?{...port,append:async r=>{const ack=await port.append(r);if(r.stage==='accepted')throw Error('fixed lost original ACK');return ack;}}:port;
        }}:{})});
      hostReady=true;
      if(stopRequested){await finish('launch_owner_stopped');return;}
      if(!probe)return;
      const js=s=>window.webContents.executeJavaScript(s),documentRef=host.state().documentRef;
      const action=(op,a={})=>js(`window.ownedProjectRead.action(${JSON.stringify(documentRef)},${JSON.stringify(op)},${JSON.stringify(a)})`);
      async function until(predicate){const end=Date.now()+4000;while(!await predicate()){if(Date.now()>end)throw Error('own_condition_timeout');await new Promise(r=>setTimeout(r,15));}}
      assert.equal(await js('typeof require'),'undefined');assert.equal(await js('typeof process'),'undefined');checks.push('actual-sandboxed-body-page');
      foreign=new BrowserWindow({show:false,focusable:false,skipTaskbar:true,webPreferences:{session:ses,preload:path.join(ROOT,'desktop/project-read-owned-preload.cjs'),sandbox:true,nodeIntegration:false,contextIsolation:true}});
      await foreign.loadFile(page);await sample('foreign-own-frame-loaded');assert.equal((await foreign.webContents.executeJavaScript('window.ownedProjectRead.state()')).ok,false);foreign.destroy();checks.push('foreign-actual-frame-denied');
      if(scenario==='close-idle'){assert.equal(host.state().parent.expiresAtMs,null);assert.equal(host.state().audit.started,false);checks.push('untouched-window-no-task-or-audit');await finish('probe_complete');return;}
      if(scenario==='idle-start'){await new Promise(r=>setTimeout(r,6200));assert.equal(host.state().parent.expiresAtMs,null);assert.equal(host.state().audit.started,false);checks.push('idle-over-five-seconds-no-task-or-audit');}
      if(['late-source-cancel','late-source-approval-cancel'].includes(scenario)){
        const running=action('begin');await sourceReady;const expiry=host.state().parent.expiresAtMs,cancelling=action('cancel');await until(()=>host.state().parent.reason==='cancelled');
        assert.equal(host.state().sourceAdmission.cleanup,'pending');assert.equal(host.state().parent.cleanup,'pending');sourceRelease();sourceRelease=null;
        assert.equal((await running).ok,false);await cancelling;assert.equal(consents,0);assert.equal(host.state().parent.io.readBytes,0);assert.equal(host.state().parent.expiresAtMs,expiry);
        assert.equal(sourceConsents,1);assert.equal(pickerCalls,scenario==='late-source-cancel'?1:0);
        checks.push('late-source-result-retained-until-settle-no-metadata-no-renewal');await finish('probe_complete');return;
      }
      if(scenario==='audit-start-cancel'){
        const pending=action('begin');await auditStartReady;const cancelling=action('cancel');await until(()=>host.state().parent.reason==='cancelled');assert.equal(host.state().parent.cleanup,'pending');
        auditStartRelease();assert.equal((await pending).ok,false);await cancelling;assert.equal(consents,0);assert.equal(host.state().parent.io.readBytes,0);checks.push('cancel-during-audit-start-zero-source-no-new-budget');await finish('probe_complete');return;
      }
      const began=await action('begin');originalExpiry=host.state().parent.expiresAtMs;await sample('metadata-complete');
      if(scenario==='hold-for-owner-death')return;
      if(['source-root-mismatch','source-cancel','source-revision-change','source-approval-denied','source-approval-error'].includes(scenario)){
        assert.equal(began.ok,false);assert.equal(consents,0);assert.equal(host.state().source,null);assert.equal(host.state().parent.io.readBytes,0);
        assert.equal(sourceConsents,1);assert.equal(pickerCalls,scenario.startsWith('source-approval-')?0:1);
        const code=({'source-root-mismatch':'root_mismatch','source-cancel':'selection_cancelled','source-revision-change':'revision_changed',
          'source-approval-denied':'source_not_approved','source-approval-error':'source_confirmation_failed'})[scenario];assert.equal(host.state().sourceFailure.code,code);
        await until(async()=>await js('document.getElementById("status").textContent.includes('+JSON.stringify(host.state().sourceFailure.message)+')'));
        await new Promise(r=>setTimeout(r,350));assert(await js('document.getElementById("status").textContent.includes('+JSON.stringify(host.state().sourceFailure.message)+')'));checks.push('source-rejection-zero-body-specific-message-survives-poll');
      }else if(scenario==='audit-failure'){assert.equal(began.ok,false);assert.equal(host.state().parent.reason,'audit_failed');assert.equal(host.state().parent.io.readBytes,0);checks.push('real-audit-failure-must-exit-nonzero');}
      else if(scenario==='metadata-denied'){assert.equal(began.ok,false);assert.equal(host.state().parent.io.readBytes,0);assert.equal(consents,1);checks.push('metadata-denial-zero-body');}
      else{
        assert(began.ok);assert.equal(host.state().phase,'awaiting_body');assert.equal(host.state().parent.io.readBytes,0);checks.push('metadata-before-body-confirmation');
        if(scenario==='candidate-before-body'){
          revision.candidateRevision='changed';assert.equal((await action('confirm')).ok,false);assert.equal(consents,1);
          assert.equal(host.state().parent.reason,'disabled');assert.equal(host.state().parent.io.readBytes,0);assert.equal(host.state().view,null);
          checks.push('candidate-change-before-body-no-second-dialog-or-read');
        }else if(scenario==='source-death'){
          const pid=host.inspect().source.pid;assert(Number.isSafeInteger(pid));await sample('own-worker-before-kill');process.kill(pid);
          await until(()=>host.inspect().source.exited);assert.equal((await action('confirm')).ok,false);assert.equal(host.state().view,null);assert.equal(host.state().parent.io.readBytes,0);checks.push('own-source-process-death-no-body-uncertain-close-retained');
        }else if(scenario==='late-body-cancel'){
          const pending=action('confirm');await bodyReady;assert.equal((await action('confirm')).code,'busy');const stop=action('cancel');await until(()=>host.state().parent.reason==='cancelled');assert.equal(host.state().parent.cleanup,'pending');
          bodyRelease();bodyRelease=null;assert.equal((await pending).ok,false);await stop;assert.equal(host.state().parent.io.readBytes,0);checks.push('late-yes-and-busy-cannot-read');
        }else if(scenario==='navigation'){await window.webContents.loadFile(page);assert.equal(host.state().parent.reason,'document_changed');assert.equal((await action('begin')).ok,false);checks.push('same-url-reload-no-new-budget');}
        else if(scenario==='window-close'){window.destroy();assert.equal(host.state().parent.reason,'owner_gone');checks.push('own-window-close-retires-held-source');}
        else if(scenario==='renderer-crash'){window.webContents.forcefullyCrashRenderer();await until(()=>host.state().parent.reason==='owner_gone');checks.push('actual-own-renderer-crash-revokes-source');}
        else{
          if(scenario==='source-change')fs.utimesSync(root,new Date(),new Date(Date.now()+5000));
          const confirmed=await action('confirm');await sample('body-stage-settled');
          if(['body-denied','source-change'].includes(scenario)){assert.equal(confirmed.ok,false);assert.equal(host.state().parent.io.readBytes,0);checks.push('denial-or-source-change-zero-body');}
          else{
            assert(confirmed.ok);assert.equal(consents,2);await until(()=>host.state().view!==null);
            if(scenario==='candidate-after-capture'){
              const old=host.state(),ref=old.view.rootDirRef,used=old.parent.actionsUsed,bytes=old.parent.io.readBytes;
              revision.recipientRevision='changed';assert.equal((await action('list',{dirRef:ref,pageSize:8,cursor:null})).ok,false);
              const stopped=host.state();assert.equal(stopped.parent.reason,'disabled');assert.equal(stopped.view,null);
              assert.equal(stopped.parent.io.readBytes,bytes);assert.equal(stopped.parent.actionsUsed,used);assert.equal(consents,2);
              checks.push('candidate-change-after-capture-no-view-republication-or-new-budget');await finish('probe_complete');return;
            }
            const rootRef=host.state().view.rootDirRef,l=await action('list',{dirRef:rootRef,pageSize:8,cursor:null});assert(l.result.ok);const file=l.result.result.entries[0];assert.equal(file.name,'a.js');
            if(r3){assert.deepEqual(l.result.result.entries.map(e=>e.name),['a.js','notes.txt']);const notes=await action('read',{fileRef:l.result.result.entries[1].ref,offset:0,maxBytes:4096});
              assert.equal(notes.result.result.text,notesData);assert.equal(host.state().parent.io.readBytes,Buffer.byteLength(data)+Buffer.byteLength(notesData));checks.push('two-exact-files-unknown-notes-no-unselected-file');}
            if(scenario==='stale-ref'){const invalid=await action('read',{fileRef:'f'.repeat(48),offset:0,maxBytes:4096});assert.equal(invalid.result.code,'ref_invalid');checks.push('stale-ref-no-content');}
            const r=await action('read',{fileRef:file.ref,offset:0,maxBytes:4096});assert.equal(r.result.result.text,data);assert.equal(host.state().parent.modelSlots,0);checks.push('real-body-result-after-two-consents');
            if(scenario==='budget-exhausted'){
              const expiry=host.state().parent.expiresAtMs;while(host.state().parent.actionsUsed<30)assert.equal((await action('list',{dirRef:rootRef,pageSize:8,cursor:null})).result.ok,true);
              const exhausted=await action('list',{dirRef:rootRef,pageSize:8,cursor:null});assert.equal(exhausted.ok,false);assert.equal(host.state().parent.reason,'limit_exhausted');
              assert.equal(host.state().parent.actionsUsed,30);assert.equal(host.state().parent.expiresAtMs,expiry);assert.equal(host.state().parent.modelSlots,0);checks.push('actual-original-thirty-action-budget-no-renewal');await finish('probe_complete');return;
            }
            // Exercise actual renderer controls, literal display and persistent errors.
            await until(async()=>!(await js('document.getElementById("root").disabled')));await js('document.getElementById("root").click()');
            await until(async()=>await js('document.querySelectorAll("#entries button").length==='+JSON.stringify(r3?2:1)));await js('document.querySelector("#entries button").click()');
            await until(async()=>await js('document.getElementById("text").textContent.includes("鲸鱼娘")'));assert.equal(await js('document.querySelector("#text img")===null && window.bad===undefined'),true);checks.push('actual-dom-text-no-html-execution');
            await js('document.getElementById("query").value="";document.getElementById("search").click()');await until(async()=>await js('document.getElementById("status").textContent.includes("arguments_invalid")'));
            await new Promise(r=>setTimeout(r,350));assert(await js('document.getElementById("status").textContent.includes("arguments_invalid")'));checks.push('query-failure-survives-state-poll');
            await js('document.getElementById("clear").click()');await until(()=>host.state().phase==='stopped');assert.equal(await js('document.getElementById("text").textContent'), '');checks.push('actual-clear-removes-body-and-retires-parent');
          }
        }
      }
      if(scenario!=='renderer-crash')assert.equal(consoleErrors.length,0);await sample('scenario-ended');await finish('probe_complete');
    }).catch(async e=>{fs.writeFileSync(path.join(stage,'failure.json'),JSON.stringify({code:e.code||'probe_failed',message:e.message,stack:e.stack,host:host?.inspect(),consoleErrors,samples},null,2));await finish('probe_failed',e);});
  }
}
