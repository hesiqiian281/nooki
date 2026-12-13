'use strict';
const path=require('node:path'),fs=require('node:fs');
const ROOT=path.resolve(__dirname,'..'),CASES=['normal','source-change','cancel','navigate','window-close','busy'];
const args=process.argv.slice(2);
if(!process.versions.electron){
  const {spawn}=require('node:child_process');
  async function launch(scenario){
    const base=path.join(ROOT,'.runtime-cache');fs.mkdirSync(base,{recursive:true});
    if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw Error('cache_invalid');
    const stage=fs.mkdtempSync(path.join(base,'project-read-r2c1-'));for(const p of ['profile','session','logs','crash','temp'])fs.mkdirSync(path.join(stage,p));
    const result=await new Promise(resolve=>{
      const child=spawn(path.join(ROOT,'node_modules/electron/dist/electron.exe'),[__filename,'--owned-held-review','--case',scenario,'--stage',stage],
        {cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot,TEMP:path.join(stage,'temp'),TMP:path.join(stage,'temp')}});
      let stderr=0;child.stdout.on('data',()=>{});child.stderr.on('data',d=>{stderr+=d.length;});
      const timer=setTimeout(()=>child.kill(),20000);child.on('error',()=>{});child.on('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal,stderr,actualChildClose:true});});
    });fs.writeFileSync(path.join(stage,'launcher.json'),JSON.stringify(result)+'\n',{flag:'wx'});
    if(result.code!==0)throw Error('own_probe_failed:'+path.basename(stage));
    const report=JSON.parse(fs.readFileSync(path.join(stage,'report.json'),'utf8'));if(!report.passed)throw Error('report_failed');
    console.log(JSON.stringify({scenario,stage:path.relative(ROOT,stage),checks:report.checks.length,exitCode:result.code}));
  }
  const selected=args.length===1&&args[0]==='--probe-all'?CASES:args.length===2&&args[0]==='--probe'&&CASES.includes(args[1])?[args[1]]:null;
  if(!selected){console.log('disabled: explicit own --probe-all or --probe CASE required');process.exitCode=2;}
  else(async()=>{for(const c of selected)await launch(c);})().catch(e=>{console.error(e.message);process.exitCode=1;});
}else{
  const {app,BrowserWindow,ipcMain,powerMonitor,session}=require('electron');
  const assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{pathToFileURL}=require('node:url');
  const wire=require('../desktop/local-code-channel'),{createLocalCopyParent}=require('../desktop/project-read-local-parent');
  const {createCopyAuditPort}=require('../desktop/project-read-copy-audit-port'),{createHeldMetadataPort}=require('../desktop/project-read-selected-metadata-port');
  const review=require('../desktop/project-read-body-review');
  if(app.isPackaged||args.length!==5||args[0]!=='--owned-held-review'||args[1]!=='--case'||!CASES.includes(args[2])||args[3]!=='--stage')app.exit(2);
  else{
    const scenario=args[2],stage=path.resolve(args[4]),name=path.basename(stage);assert.equal(path.dirname(stage),path.join(ROOT,'.runtime-cache'));
    assert(/^project-read-r2c1-[A-Za-z0-9]+$/.test(name));assert.equal(fs.realpathSync(stage),stage);
    app.setPath('userData',path.join(stage,'profile'));app.setPath('sessionData',path.join(stage,'session'));app.setPath('crashDumps',path.join(stage,'crash'));app.setAppLogsPath(path.join(stage,'logs'));
    app.commandLine.appendSwitch('disable-background-networking');app.commandLine.appendSwitch('disable-component-update');app.on('window-all-closed',()=>{});
    let window,foreign,parent,audit,source,owner,scope,ticket,busy=false,done=false,focuses=0;const checks=[];
    const timeout=setTimeout(()=>{if(!done){fs.writeFileSync(path.join(stage,'timeout.txt'),'own probe timeout\n');app.exit(4);}},15000);
    const cleanup=async()=>{if(parent)parent.dispose();if(source)await source.close();if(parent)await parent.settled();if(audit)await audit.close();
      for(const w of [foreign,window])if(w&&!w.isDestroyed())w.destroy();};
    app.whenReady().then(async()=>{
      const page=path.join(ROOT,'ui/project-read-held-review-probe.html'),url=pathToFileURL(page).href,ses=session.fromPartition('r2c1-'+name);
      ses.webRequest.onBeforeRequest((d,cb)=>cb({cancel:d.url!==url}));ses.setPermissionCheckHandler(()=>false);ses.setPermissionRequestHandler((_w,_p,cb)=>cb(false));ses.on('will-download',e=>e.preventDefault());
      window=new BrowserWindow({show:false,opacity:0,focusable:false,skipTaskbar:true,width:320,height:180,
        webPreferences:{session:ses,preload:path.join(ROOT,'desktop/project-read-owned-preload.cjs'),sandbox:true,nodeIntegration:false,contextIsolation:true,devTools:false,spellcheck:false}});
      window.on('focus',()=>{focuses++;});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      await window.loadFile(page);window.showInactive();assert.equal(window.isVisible(),true);assert.equal(window.isFocusable(),false);
      const base=path.join(ROOT,'owned-copy-fixtures');fs.mkdirSync(base,{recursive:true});
      if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw Error('fixture_base_invalid');
      const root=fs.mkdtempSync(path.join(base,'project-read-r2c1-'));fs.writeFileSync(path.join(root,'a.js'),'自有样例：鲸鱼娘🙂\n',{flag:'wx'});
      audit=await createCopyAuditPort({enabled:true});const backend=new EventEmitter(),recipient={kind:'local-only',revision:'r2c1'},policy={revision:'r2c1',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users','C:\\Windows'],limits:{}};
      parent=createLocalCopyParent({enabled:true,window,pageURL:url,backend,recipient,policy,app,powerMonitor,
        current:()=>({backend,recipient,policyRevision:'r2c1',enabled:true,locked:false,active:true}),
        chooseSource:async()=>({rootPath:root,relativeFiles:['a.js']}),confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),appendAudit:r=>audit.append(r)});
      audit.bindParent(parent);const contents=window.webContents,frame=contents.mainFrame;
      const auth=e=>e.sender===contents&&e.senderFrame===frame&&contents.mainFrame===frame&&frame.url===url;
      const safeState=()=>({parent:parent.state(),source:source?.state()||null,reviewAvailable:Boolean(ticket),bodyReadAvailable:false});
      ipcMain.handle('project-read-owned:state',e=>auth(e)?{ok:true,descriptor:parent.descriptor(),state:safeState()}:{ok:false,code:'document_changed'});
      ipcMain.handle('project-read-owned:action',async(e,r)=>{
        if(!auth(e)||!wire.exact(r,['documentRef','operation','arguments'])||r.documentRef!==parent.descriptor().documentRef||!wire.exact(r.arguments,[]))return{ok:false,code:'arguments_invalid'};
        if(r.operation==='stop'){parent.cancel(owner);await parent.settled();return{ok:true,state:safeState()};}
        if(busy)return{ok:false,code:'busy'};busy=true;
        try{
          if(r.operation==='begin'){const d=parent.descriptor();owner=await parent.begin(e,{documentRef:d.documentRef,intentVersion:d.intentVersion,operation:d.operation});}
          else if(r.operation==='select')scope=await parent.selectScope(owner,e);
          else if(r.operation==='inspect'){source=createHeldMetadataPort({enabled:true,parent,owner,scope});await source.readMetadata();}
          else if(r.operation==='review'){const made=await review.createBodyReview({enabled:true,parent,owner,source});ticket=made.ticket;return{ok:true,summary:made.summary,state:safeState()};}
          else if(r.operation==='take-review'){const owned=ticket;ticket=null;const summary=await review.takeBodyReview({ticket:owned,parent,owner,source});return{ok:true,summary,state:safeState()};}
          else if(r.operation==='verify')await source.revalidateMetadata();else return{ok:false,code:'operation_denied'};
          return{ok:true,state:safeState()};
        }catch(e){return{ok:false,code:e.code||'host_failed',state:safeState()};}finally{busy=false;}
      });
      const d=parent.descriptor(),js=x=>window.webContents.executeJavaScript(x),action=(op,args={})=>js(`window.ownedProjectRead.action(${JSON.stringify(d.documentRef)},${JSON.stringify(op)},${JSON.stringify(args)})`);
      assert.equal(await js('typeof require'),'undefined');assert.equal(await js('typeof process'),'undefined');checks.push('actual-sandbox-frame');
      foreign=new BrowserWindow({show:false,focusable:false,skipTaskbar:true,webPreferences:{session:ses,preload:path.join(ROOT,'desktop/project-read-owned-preload.cjs'),sandbox:true,nodeIntegration:false,contextIsolation:true}});
      await foreign.loadFile(page);assert.equal((await foreign.webContents.executeJavaScript(`window.ownedProjectRead.action(${JSON.stringify(d.documentRef)},'begin',{})`)).ok,false);foreign.destroy();checks.push('foreign-frame-no-parent-or-audit-record');
      assert.equal((await action('begin',{approved:true})).ok,false);assert.equal(audit.status().records,0);assert.equal((await action('begin')).ok,true);
      const expiry=parent.state().expiresAtMs;assert.equal((await action('select')).ok,true);assert.equal((await action('inspect')).ok,true);
      const opens=source.state().lastState.openAttempts,pid=source.state().pid;assert.equal(source.state().exited,false);assert(source.state().lastState.ownedHandles>0);checks.push('actual-same-worker-held-metadata');
      assert.equal((await action('capture')).ok,false);checks.push('no-body-opcode-or-renderer-authority');
      if(scenario==='normal'||scenario==='source-change'){
        const reviewed=await action('review');assert.equal(reviewed.ok,true);assert.equal(reviewed.summary.authorizesBodyRead,false);assert.equal(source.state().pid,pid);assert.equal(source.state().lastState.openAttempts,opens);
        await js(`document.getElementById('result').textContent=${JSON.stringify(JSON.stringify(reviewed.summary))}`);assert(!(await js('document.getElementById("result").textContent')).includes(root));checks.push('read-only-review-display-not-body-permission');
        if(scenario==='source-change'){fs.utimesSync(root,new Date(),new Date(Date.now()+5000));const taken=await action('take-review');assert.equal(taken.ok,false);assert.equal(taken.code,'identity_changed');checks.push('actual-held-metadata-change-withholds-review');}
        else{assert.equal((await action('take-review')).ok,true);assert.equal((await action('take-review')).ok,false);checks.push('once-review-same-original-ledger');}
      }else if(scenario==='cancel'){assert.equal((await action('stop')).ok,true);checks.push('cancel-idle-held-worker-no-expiry-wait');}
      else if(scenario==='navigate'){await contents.loadFile(page);await parent.settled();assert.equal(parent.state().reason,'document_changed');assert.equal((await action('begin')).ok,false);checks.push('navigation-revokes-source-and-old-document');}
      else if(scenario==='window-close'){window.destroy();await parent.settled();checks.push('own-window-close-retires-workers');}
      else if(scenario==='busy'){const results=await Promise.all([action('verify'),action('verify')]);assert.equal(results.filter(r=>r.ok).length,1);assert.equal(results.find(r=>!r.ok).code,'busy');checks.push('parallel-verify-does-not-double-consume');}
      await cleanup();assert.equal(parent.state().expiresAtMs,expiry);assert.equal(parent.state().io.readBytes,0);assert.equal(parent.state().io.readCalls,0);assert.equal(parent.state().modelSlots,0);
      assert.equal(parent.state().cleanup,'complete');assert.equal(parent.state().finalAuditAcknowledged,true);assert.equal(audit.status().terminalVerified,true);assert.equal(audit.status().listeners,0);
      assert.equal(source.state().exited,true);assert.equal(source.state().exitCode,0);assert.equal(source.state().lastState.ownedHandles,0);assert.equal(source.state().listeners,0);checks.push('actual-source-audit-exit-original-final-ack');
      assert.equal(focuses,0);checks.push('no-focus-or-user-input');
      const report={passed:true,scenario,checks,actualMainFrame:true,actualNativeMetadata:true,actualAudit:true,fakeBackend:true,fakePicker:true,fakeMetadataConsent:true,bodyConsentImplemented:false,bodyReadAvailable:false,
        transparentNonFocusableOwnWindow:true,focuses,parent:parent.state(),source:source.state(),audit:audit.status(),auditEvidence:audit.evidence(),realUserAcceptance:false,realUserDirectoryRead:false,productionReady:false};
      fs.writeFileSync(path.join(stage,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});done=true;clearTimeout(timeout);app.exit(0);
    }).catch(async e=>{fs.writeFileSync(path.join(stage,'failure.json'),JSON.stringify({code:e.code||'probe_failed',message:e.message,stack:e.stack,parent:parent?.state(),source:source?.state(),audit:audit?.status()},null,2));
      await cleanup();done=true;clearTimeout(timeout);app.exit(1);});
  }
}
