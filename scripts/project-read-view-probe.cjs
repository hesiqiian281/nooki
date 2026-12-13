'use strict';
// Owned files + actual Windows reader/audit only. Frame and both consents are fakes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const ROOT=path.resolve(__dirname,'..'),views=require('../desktop/project-read-view-contract'),{createLocalCopyParent}=require('../desktop/project-read-local-parent');
const {createCopyAuditPort}=require('../desktop/project-read-copy-audit-port'),{createSelectedBodyPort}=require('../desktop/project-read-selected-metadata-port');
const {createBodyReview}=require('../desktop/project-read-body-review'),{createCapturedScope}=require('../desktop/project-read-captured-view'),scope=require('../desktop/local-code-scope');
const CASES=['normal','empty','max','bad-ref','cursor','cancel','navigation','policy','budget','audit-loss'];
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
async function run(scenario){
  const base=path.join(ROOT,'owned-copy-fixtures');fs.mkdirSync(base,{recursive:true});
  if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw Error('fixture_base_invalid');
  const stage=fs.mkdtempSync(path.join(base,'project-read-r2c3-')),root=path.join(stage,'project');fs.mkdirSync(root);
  const data=scenario==='max'?Buffer.alloc(65536,65):scenario==='empty'?Buffer.alloc(0):scenario==='cursor'?Buffer.from('A.A.A.A.'):Buffer.from('\ufeff自有鲸鱼娘🙂\r\nsecond line\n');
  const files=scenario==='max'?['a.js','b.js','c.js','d.js']:['src/a.js'];if(files[0].includes('/'))fs.mkdirSync(path.join(root,'src'));
  for(const file of files)fs.writeFileSync(path.join(root,file),data,{flag:'wx'});fs.writeFileSync(path.join(root,'unselected.txt'),'never exposed\n',{flag:'wx'});
  const profile=views.createBodyViewProfile({enabled:true}),bodyProfile=views.bodyProfile(profile),audit=await createCopyAuditPort({enabled:true,bodyProfile,viewProfile:profile});
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={parent:null,detached:false,processId:1,routingId:2,url:'file:///view-probe.html'};
  contents.mainFrame=frame;contents.isDestroyed=()=>false;window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const recipient={kind:'local-only',revision:'view'},policy={revision:'view',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users','C:\\Windows'],limits:{}};
  const context={backend,recipient,policyRevision:'view',enabled:true,locked:false,active:true};
  fs.writeFileSync(path.join(stage,'started.json'),JSON.stringify({scenario,ownerPid:process.pid})+'\n',{flag:'wx'});
  let parent,source,view,checks=[],readFailure=null;const timeout=setTimeout(()=>{
    fs.writeFileSync(path.join(stage,'watchdog.json'),JSON.stringify({scenario,parent:parent?.state(),source:source?.state(),audit:audit.status()},null,2));
    console.error('owned-view-probe-watchdog');process.exit(4);},15000);
  try{
    parent=createLocalCopyParent({enabled:true,bodyProfile,viewProfile:profile,window,pageURL:frame.url,app,backend,powerMonitor,recipient,policy,current:()=>context,
      chooseSource:async()=>({rootPath:root,relativeFiles:files}),confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),
      confirmBody:async d=>({accepted:true,version:d.version,bodyDigest:d.bodyDigest}),appendAudit:async r=>{const ack=await audit.append(r);
        if(scenario==='audit-loss'&&r.operation==='view_read'&&r.stage==='settled')throw Error('owned synthetic late ACK loss');return ack;}});
    audit.bindParent(parent);const event={sender:contents,senderFrame:frame},d=parent.descriptor();
    const owner=await parent.begin(event,{intentVersion:d.intentVersion,operation:d.operation,documentRef:d.documentRef}),expiry=parent.state(owner).expiresAtMs;
    const selected=await parent.selectScope(owner,event);source=createSelectedBodyPort({enabled:true,parent,owner,scope:selected});
    await source.readMetadata();const review=await createBodyReview({enabled:true,parent,owner,source}),grant=await parent.requestBodyConsent(owner,source,review.ticket);
    const captured=await source.capture(grant);assert.equal(captured.length,files.length);assert.equal(source.state().exitCode,0);assert.equal(source.state().listeners,0);checks.push('actual-reader-exit-before-view');
    view=createCapturedScope({enabled:true,parent,owner,capture:captured});const desc=view.describe(),io={...parent.state(owner).io};
    const request=(operation,args)=>({version:scope.VERSION,binding:desc.binding,requestId:crypto.randomBytes(24).toString('hex'),operation,arguments:args});
    const listing=()=>request('list',{dirRef:desc.rootDirRef,pageSize:64,cursor:null});
    if(['cancel','navigation','policy'].includes(scenario)){
      if(scenario==='cancel')parent.cancel(owner);else if(scenario==='navigation')contents.emit('did-start-navigation',{},'file:///gone',false,true);else context.policyRevision='changed';
      const denied=await view.execute(listing());assert.equal(denied.ok,false);assert.equal(view.status().closed,true);checks.push('revocation-destroys-access');
    }else if(scenario==='budget'){
      for(let i=0;i<24;i++)assert((await view.execute(listing())).ok);assert.equal((await view.execute(listing())).ok,false);
      assert.equal(parent.state(owner).reason,'limit_exhausted');assert.equal(parent.state(owner).actionsUsed,30);checks.push('same-original-30-actions');
    }else{
      const listed=await view.execute(listing());assert(listed.ok);assert(!JSON.stringify(listed).includes('unselected'));let file=listed.result.entries[0];
      if(file.kind==='directory'){const nested=await view.execute(request('list',{dirRef:file.ref,pageSize:64,cursor:null}));assert(nested.ok);file=nested.result.entries[0];}
      if(scenario==='bad-ref'){const bad=await view.execute(request('read',{fileRef:'f'.repeat(48),offset:0,maxBytes:16}));assert.equal(bad.code,'ref_invalid');assert(!bad.result);checks.push('unknown-ref-no-body');}
      const r=await view.execute(request('read',{fileRef:file.ref,offset:0,maxBytes:16384}));
      if(scenario==='audit-loss'){assert.equal(r.ok,false);assert(!r.result);assert.equal(parent.state(owner).reason,'audit_failed');readFailure=r.code;checks.push('lost-ack-withholds-memory-result');}
      else{
        assert(r.ok);assert.equal(r.delivery,'captured-local-only');assert.equal(r.result.text,data.subarray(0,r.result.endOffset).toString('utf8'));assert.equal(r.result.sha256,hash(data));checks.push('actual-capture-ref-bytes-hash');
        const query=scenario==='cursor'?'.':scenario==='max'?'A':'鲸鱼娘',q={dirRef:desc.rootDirRef,query,maxMatches:1,cursor:null};
        const searched=await view.execute(request('search',q));assert(searched.ok);assert.equal(searched.result.matches.length,scenario==='empty'?0:1);checks.push('bounded-literal-search');
        if(scenario==='cursor'){const cursor=searched.result.nextCursor;assert(cursor);const again=await view.execute(request('search',{...q,cursor}));assert(again.ok);assert.equal((await view.execute(request('search',{...q,cursor}))).code,'cursor_invalid');checks.push('cursor-once');}
      }
    }
    assert.deepEqual(parent.state(owner).io,io);assert.equal(parent.state(owner).expiresAtMs,expiry);assert.equal(parent.state(owner).modelSlots,0);checks.push('same-original-deadline-io-model0');
    await view.close();await source.close();await parent.settled();await audit.close();
    assert.equal(source.state().exited,true);assert.equal(source.state().cleanup,'complete');assert.equal(audit.status().exitCode,0);assert.equal(audit.status().listeners,0);
    assert.equal(audit.status().native.ownedHandles,0);assert.equal(parent.state(owner).cleanup,scenario==='audit-loss'?'failed':'complete');
    assert.equal(audit.status().terminalVerified,scenario!=='audit-loss');assert.equal(view.status().closed,true);checks.push('actual-native-audit-and-source-exit');
    const auditFile=path.join(ROOT,audit.evidence().stage,audit.evidence().runId+'.jsonl'),auditBytes=fs.readFileSync(auditFile);
    const rows=auditBytes.toString('utf8').trim().split('\n').map(line=>JSON.parse(line));assert(rows.every(r=>r.auditVersion===views.AUDIT&&r.record.version===views.RECORD));
    assert(!auditBytes.includes(Buffer.from('鲸鱼娘')));assert(!auditBytes.includes(Buffer.from('src/a.js')));checks.push('new-profile-private-audit');
    const report={scenario,checks,readFailure,actualWindowsBody:true,actualWindowsAudit:true,fakeFrame:true,fakeBackend:true,fakePicker:true,fakeMetadataConsent:true,fakeBodyConsent:true,
      realUserAcceptance:false,realUserDirectoryRead:false,productionReady:false,parent:parent.state(owner),source:source.state(),audit:audit.status(),view:view.status(),
      resources:{nodeMemory:process.memoryUsage(),nodeUsage:process.resourceUsage()},auditFile:path.relative(ROOT,auditFile),auditSha256:hash(auditBytes)};
    fs.writeFileSync(path.join(stage,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({scenario,stage:path.relative(ROOT,stage),checks:checks.length,exitCode:0}));
  }catch(e){fs.writeFileSync(path.join(stage,'failure.json'),JSON.stringify({scenario,code:e.code||'probe_failed',message:e.message,stack:e.stack,parent:parent?.state(),source:source?.state(),audit:audit.status()},null,2));throw e;}
  finally{parent?.dispose();if(source)await source.close();if(parent)await parent.settled();await audit.close();clearTimeout(timeout);}
}
async function main(){const a=process.argv.slice(2);if(a.length===1&&a[0]==='--probe-all'){for(const c of CASES)await run(c);return;}
  if(a.length===2&&a[0]==='--probe'&&CASES.includes(a[1]))return run(a[1]);
  if(a.length===2&&a[0]==='--cycles'&&a[1]==='5'){for(let i=0;i<5;i++)await run('normal');return;}
  console.log('disabled: explicit own --probe-all, --probe CASE or --cycles 5 required');process.exitCode=2;}
main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
