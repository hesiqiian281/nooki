'use strict';
// Explicit R1 offline verification only, never a user-root or ordinary app entry.
const path=require('node:path'),fs=require('node:fs');
const ROOT=path.resolve(__dirname,'..'),CASES=['normal','selection-cancel','consent-denied','late','resource','audit-failed'];
const args=process.argv.slice(2);
if(!process.versions.electron) {
  const {spawn}=require('node:child_process');
  async function launch(scenario) {
    const base=path.join(ROOT,'.runtime-cache');fs.mkdirSync(base,{recursive:true});
    if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw Error('cache_invalid');
    const stage=fs.mkdtempSync(path.join(base,'project-read-r1-parent-'));for(const p of ['profile','session','crash','logs','temp'])fs.mkdirSync(path.join(stage,p));
    const result=await new Promise(resolve=>{
      const child=spawn(path.join(ROOT,'node_modules/electron/dist/electron.exe'),[__filename,'--owned-r1-parent','--case',scenario,'--stage',stage],
        {cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot,TEMP:path.join(stage,'temp'),TMP:path.join(stage,'temp')}});
      let stderr=0;child.stdout.on('data',()=>{});child.stderr.on('data',b=>{stderr+=b.length;});
      const timer=setTimeout(()=>child.kill(),20000);child.on('error',()=>{});child.on('close',(code,signal)=>{clearTimeout(timer);resolve({code:code??2,signal,stderr});});
    });
    const report=JSON.parse(fs.readFileSync(path.join(stage,'report.json'),'utf8'));
    if(result.code!==0||!report.passed)throw Error('probe_failed:'+path.basename(stage));
    fs.writeFileSync(path.join(stage,'launcher.json'),JSON.stringify({...result,actualChildClose:true})+'\n',{flag:'wx'});
    process.stdout.write(JSON.stringify({scenario,stage:path.relative(ROOT,stage),checks:report.checks.length,exitCode:result.code})+'\n');
  }
  const selected=args.length===1&&args[0]==='--probe-all'?CASES:args[0]==='--probe'&&args.length===2&&CASES.includes(args[1])?[args[1]]:null;
  if(!selected){process.stderr.write('默认关闭；仅支持 --probe-all 或 --probe <normal|selection-cancel|consent-denied|late|resource|audit-failed>。\n');process.exitCode=2;}
  else(async()=>{for(const c of selected)await launch(c);})().catch(e=>{process.stderr.write(e.message+'\n');process.exitCode=1;});
} else {
  const {app,BrowserWindow,ipcMain,powerMonitor,session}=require('electron');
  const assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),crypto=require('node:crypto'),{pathToFileURL}=require('node:url');
  const {createLocalCopyParent}=require('../desktop/project-read-local-parent'),wire=require('../desktop/local-code-channel');
  if(app.isPackaged||args.length!==5||args[0]!=='--owned-r1-parent'||args[1]!=='--case'||!CASES.includes(args[2])||args[3]!=='--stage')app.exit(2);
  else {
    const scenario=args[2],stage=path.resolve(args[4]),name=path.basename(stage);
    assert.equal(path.dirname(stage),path.join(ROOT,'.runtime-cache'));assert(/^project-read-r1-parent-[A-Za-z0-9]+$/.test(name));assert.equal(fs.realpathSync(stage),stage);
    app.setPath('userData',path.join(stage,'profile'));app.setPath('sessionData',path.join(stage,'session'));app.setPath('crashDumps',path.join(stage,'crash'));app.setAppLogsPath(path.join(stage,'logs'));
    app.commandLine.appendSwitch('disable-background-networking');app.commandLine.appendSwitch('disable-component-update');app.on('window-all-closed',()=>{});
    let api,window,foreign,owner,scope,done=false,focuses=0,networkAllowed=0,choiceCalls=0,consents=0;
    const rows=[],checks=[];let enter,release,resourceRelease;
    const entered=new Promise(resolve=>{enter=resolve;}),late=new Promise(resolve=>{release=resolve;});
    const page=path.join(ROOT,'ui/project-read-local-parent-probe.html'),url=pathToFileURL(page).href;
    async function cleanup() {
      if(api)api.dispose();release({cancelled:true});resourceRelease?.({closed:true});await api?.settled();
      for(const w of [foreign,window])if(w&&!w.isDestroyed())w.destroy();
      ipcMain.removeHandler('project-read-owned:state');ipcMain.removeHandler('project-read-owned:action');
    }
    const timeout=setTimeout(()=>{if(!done){fs.writeFileSync(path.join(stage,'timeout.txt'),'probe timeout\n');app.exit(3);}},15000);
    app.whenReady().then(async()=>{
      const ses=session.fromPartition('r1-owned-'+name);ses.webRequest.onBeforeRequest((d,cb)=>{const ok=d.url===url;if(ok&&/^https?:/.test(d.url))networkAllowed++;cb({cancel:!ok});});
      ses.setPermissionCheckHandler(()=>false);ses.setPermissionRequestHandler((_w,_p,cb)=>cb(false));ses.on('will-download',e=>e.preventDefault());
      window=new BrowserWindow({show:false,opacity:0,focusable:false,skipTaskbar:true,width:300,height:160,
        webPreferences:{session:ses,preload:path.join(ROOT,'desktop/project-read-owned-preload.cjs'),sandbox:true,nodeIntegration:false,contextIsolation:true,devTools:false,spellcheck:false}});
      window.on('focus',()=>focuses++);window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      await window.loadFile(page);window.showInactive();assert.equal(window.getOpacity(),0);assert.equal(window.isFocusable(),false);assert.equal(window.isVisible(),true);
      const backend=new EventEmitter(),recipient={kind:'local-only',revision:'r1-local'},policy={revision:'r1',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users','C:\\Windows'],limits:{}};
      const context={backend,recipient,policyRevision:'r1',enabled:true,locked:false,active:true};
      const options={enabled:true,window,pageURL:url,backend,recipient,policy,app,powerMonitor,current:()=>context,
        chooseSource:async()=>{choiceCalls++;if(scenario==='selection-cancel')return{cancelled:true};if(scenario==='late'){enter();return late;}return{rootPath:'D:\\R1SyntheticCopy',relativeFiles:['src/a.js']};},
        confirmMetadata:async d=>{consents++;return{accepted:scenario!=='consent-denied',contractVersion:d.contractVersion,scopeDigest:d.scopeDigest};},
        appendAudit:async r=>{rows.push(r);return{version:'local-copy-parent-ack-v1',runId:r.runId,sequence:r.sequence,
          digest:scenario==='audit-failed'?'0'.repeat(64):crypto.createHash('sha256').update(wire.encode(r)).digest('hex')};}};
      api=createLocalCopyParent(options);
      const auth=e=>e.sender===window.webContents&&e.senderFrame===window.webContents.mainFrame;
      ipcMain.handle('project-read-owned:state',e=>auth(e)?{ok:true,descriptor:api.descriptor(),state:api.state()}:{ok:false,code:'document_changed'});
      ipcMain.handle('project-read-owned:action',async(e,r)=>{
        if(!auth(e)||!wire.exact(r,['documentRef','operation','arguments'])||r.documentRef!==api.descriptor().documentRef||!wire.exact(r.arguments,[]))return{ok:false,code:'arguments_invalid'};
        try {
          if(r.operation==='begin')owner=await api.begin(e,{intentVersion:api.descriptor().intentVersion,operation:'read-local-copy',documentRef:r.documentRef});
          else if(r.operation==='select')scope=await api.selectScope(owner,e);
          else if(r.operation==='stop')api.cancel(owner);
          else if(r.operation==='consume') {
            const handoff=api.consumeMetadataScope(owner,scope);assert.equal(handoff.readBodyAllowed,false);assert.equal(handoff.modelSlots,0);assert.equal(handoff.expiresAtMs,api.state(owner).expiresAtMs);
          } else if(r.operation==='metadata') {
            const step=await api.reserveAction(owner,'metadata');await api.settleAction(owner,step,{readBytes:0,physicalReadUpperBound:0,readCalls:0,openAttempts:1,readBytesUnknown:false});
          } else return{ok:false,code:'operation_denied'};
          return{ok:true,state:api.state()};
        } catch(e){return{ok:false,code:e.code||'host_failed',state:api.state()};}
      });
      const js=s=>window.webContents.executeJavaScript(s),descriptor=api.descriptor();
      const action=(op,args={})=>js(`window.ownedProjectRead.action(${JSON.stringify(descriptor.documentRef)},${JSON.stringify(op)},${JSON.stringify(args)})`);
      assert.equal(await js('typeof require'),'undefined');assert.equal(await js('typeof process'),'undefined');checks.push('actual-sandbox-frame-no-node');
      foreign=new BrowserWindow({show:false,focusable:false,skipTaskbar:true,webPreferences:{session:ses,preload:path.join(ROOT,'desktop/project-read-owned-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
      await foreign.loadFile(page);const f=await foreign.webContents.executeJavaScript(`window.ownedProjectRead.action(${JSON.stringify(descriptor.documentRef)},'begin',{})`);
      assert.equal(f.ok,false);assert.equal(rows.length,0);foreign.destroy();checks.push('actual-foreign-same-url-cannot-admit');
      assert.equal((await action('begin',{approved:true})).ok,false);assert.equal(rows.length,0);checks.push('renderer-cannot-mint-parent-or-scope');
      const begun=await action('begin');
      if(scenario==='audit-failed') {assert.equal(begun.ok,false);assert.equal(begun.code,'audit_failed');assert.equal(choiceCalls,0);checks.push('bad-ack-prevents-owner-and-picker');}
      else {
        assert.equal(begun.ok,true);assert.equal(begun.state.modelSlots,0);assert.equal(begun.state.actionsUsed,0);checks.push('actual-frame-original-parent-zero-model');
        if(scenario==='resource') {
          const completion=new Promise(resolve=>{resourceRelease=resolve;});api.retainResource(owner,'native',completion);api.dispose();
          assert.equal(api.state().cleanup,'pending');assert.throws(()=>createLocalCopyParent(options),/host_busy/);checks.push('pending-resource-retains-main-slot');
          resourceRelease({closed:true});await api.settled();checks.push('actual-promise-completion-before-slot-release');
        } else if(scenario==='late') {
          const p=action('select');await entered;await action('stop');assert.equal(api.state().cleanup,'pending');
          release({rootPath:'D:\\R1SyntheticCopy',relativeFiles:['src/a.js']});assert.equal((await p).ok,false);await api.settled();
          assert.equal(consents,0);assert.equal(scope,undefined);checks.push('late-selection-burned-no-native-scope');
        } else {
          const selected=await action('select');
          if(scenario==='normal') {
            assert.equal(selected.ok,true);assert.equal((await action('consume')).ok,true);assert.equal((await action('metadata')).ok,true);
            assert.equal(api.state().actionsUsed,2);assert.equal(api.state().io.readBytes,0);checks.push('private-once-metadata-scope-same-original-ledger');
          } else {assert.equal(selected.ok,false);assert.equal(api.state().io.readBytes,0);assert.equal(scope,undefined);checks.push('cancelled-selection-or-metadata-consent-zero-body');}
        }
      }
      assert.equal(focuses,0);assert.equal(networkAllowed,0);assert(!JSON.stringify(rows).includes('R1SyntheticCopy'));
      await cleanup();const state=api.state();
      assert.equal(state.cleanup,scenario==='audit-failed'?'failed':'complete');assert.equal(state.pendingJobs,0);assert.equal(state.stepPending,false);
      checks.push('same-parent-audit-terminal-and-settled-promises');
      fs.writeFileSync(path.join(stage,'report.json'),JSON.stringify({passed:true,scenario,checks,state,focuses,networkAllowed,
        transparentNonFocusableOwnWindow:true,actualMainFrame:true,fakeBackend:true,fakePicker:true,fakeMetadataConsent:true,fakeAudit:true,fakeResourceProof:scenario==='resource',
        fakeMetadataIO:true,realUserAcceptance:false,nativeReaderAttached:false,realUserDirectoryRead:false,ordinaryMainLoaded:false},null,2)+'\n');
      done=true;clearTimeout(timeout);app.exit(0);
    }).catch(async e=>{fs.writeFileSync(path.join(stage,'failure.txt'),e.stack||String(e));await cleanup();done=true;clearTimeout(timeout);app.exit(1);});
  }
}
