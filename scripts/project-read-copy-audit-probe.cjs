'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{EventEmitter}=require('node:events'),assert=require('node:assert/strict'),{spawn,spawnSync}=require('node:child_process');
const wire=require('../desktop/local-code-channel');
const ROOT=path.resolve(__dirname,'..'),{installedProjectPython}=require('../desktop/project-read-native-port');
const {createCopyAuditPort}=require('../desktop/project-read-copy-audit-port'),{createLocalCopyParent}=require('../desktop/project-read-local-parent');
const {createSelectedMetadataPort}=require('../desktop/project-read-selected-metadata-port');
const NATIVE=['normal','capacity','short-write','flush','readback','close-unknown','collision','root-replace'];
async function eofProtocol(withheld){
  const stage=fs.mkdtempSync(path.join(ROOT,'.runtime-cache','project-copy-audit-eof-')),nonce=crypto.randomBytes(24).toString('hex'),runId=crypto.randomBytes(24).toString('hex');
  const child=spawn(installedProjectPython(),['-I','-S','-B',path.join(ROOT,'scripts/fixtures/project-read-copy-audit-worker.py'),'--private-copy-audit'],
    {cwd:ROOT,windowsHide:true,env:Object.fromEntries(['SystemRoot','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),stdio:['pipe','pipe','pipe']});
  let buffer=Buffer.alloc(0),pending=null,sequence=-1,exited=false,stderrBytes=0;
  const exit=new Promise(resolve=>child.on('close',code=>{exited=true;if(pending){pending.reject(Error('protocol_child_exit'));pending=null;}resolve(code);})),timer=setTimeout(()=>child.kill(),5000);
  child.on('error',()=>{if(pending){pending.reject(Error('protocol_child_error'));pending=null;}});
  child.stdin.on('error',()=>{});child.stderr.on('data',d=>{stderrBytes+=d.length;});
  child.stdout.on('data',d=>{buffer=Buffer.concat([buffer,d]);const at=buffer.indexOf(10);if(at<0)return;
    try{const reply=wire.decode(buffer.subarray(0,at));buffer=buffer.subarray(at+1);const done=pending;pending=null;done.resolve(reply);}catch{if(pending){pending.reject(Error('protocol_reply_invalid'));pending=null;}child.kill();}});
  const rpc=(op,extra={})=>new Promise((resolve,reject)=>{pending={resolve,reject};child.stdin.write(Buffer.concat([wire.encode({version:'local-copy-audit-pipe-v1',nonce,requestId:crypto.randomBytes(24).toString('hex'),sequence:++sequence,op,...extra}),Buffer.from('\n')]));});
  try{
    const ready=await rpc('init',{hostPath:stage,ownerPid:process.pid});assert.equal(ready.code,'ready');
    const raw={version:'local-copy-parent-audit-v1',runId,sequence:1,stage:'accepted',operation:'begin',actionsUsed:0,expiresAtMs:Date.now()+60000,scopeDigest:null,
      io:{readBytes:0,physicalReadUpperBound:0,readCalls:0,openAttempts:0,readBytesUnknown:false}};
    assert.equal((await rpc('append',{record:raw})).code,'committed');assert.equal((await rpc('append',{record:{...raw,sequence:2,stage:'closing',operation:'lifecycle'}})).code,'committed');
    const close=await rpc('close');assert.equal(close.status.ownedHandles,0);assert.equal(close.code,'closed');
    await new Promise(r=>setTimeout(r,100));assert.equal(exited,false);
    if(!withheld)child.stdin.end();const code=await exit;assert.equal(code,withheld?4:0);assert.equal(stderrBytes,0);
    const report={passed:true,scenario:withheld?'eof-withheld':'eof-delayed',checks:['actual-close-ack-zero-handles','no-exit-before-owned-stdin-eof','bounded-exit-classification','no-buffered-reader-shutdown-error'],
      actualChildExit:code,expectedUncertain:withheld,stderrBytes,manualProtocolFixture:true,realUserDirectoryRead:false,productionReady:false};
    fs.writeFileSync(path.join(stage,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({stage:path.relative(ROOT,stage),scenario:report.scenario,checks:4,exitCode:0}));
  }finally{clearTimeout(timer);if(!exited){child.kill();await exit;}}
}
async function joint(scenario){
  const port=await createCopyAuditPort({enabled:true}),base=path.join(ROOT,'owned-copy-fixtures');fs.mkdirSync(base,{recursive:true});
  if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw Error('fixture_base_invalid');
  const stage=fs.mkdtempSync(path.join(base,'project-read-r2b-'));fs.writeFileSync(path.join(stage,'a.js'),'own audit metadata sample\n',{flag:'wx'});
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={parent:null,detached:false,processId:2,routingId:3,url:'file:///own-r2b.html'};
  contents.mainFrame=frame;contents.isDestroyed=()=>false;window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const recipient={kind:'local-only',revision:'r2b'},policy={revision:'r2b',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users','C:\\Windows'],limits:{}};
  let parent,source=null;const checks=[];const timer=setTimeout(()=>{process.stderr.write('own joint timeout\n');process.exit(4);},12000);
  try{
    parent=createLocalCopyParent({enabled:true,window,pageURL:frame.url,backend,recipient,policy,app,powerMonitor,
      current:()=>({backend,recipient,policyRevision:'r2b',enabled:true,locked:false,active:true}),
      chooseSource:async()=>scenario==='selection-cancel'?{cancelled:true}:{rootPath:stage,relativeFiles:['a.js']},
      confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),appendAudit:r=>port.append(r)});
    port.bindParent(parent);const d=parent.descriptor(),event={sender:contents,senderFrame:frame};
    const owner=await parent.begin(event,{documentRef:d.documentRef,intentVersion:d.intentVersion,operation:d.operation});
    const expiry=parent.state(owner).expiresAtMs;
    if(scenario==='selection-cancel')await assert.rejects(parent.selectScope(owner,event),/selection_cancelled/);
    else{const scope=await parent.selectScope(owner,event);
      if(scenario==='cancel-after-select')parent.cancel(owner);
      else{source=createSelectedMetadataPort({enabled:true,parent,owner,scope});const value=await source.readMetadata();assert.equal(value.manifest.files.length,1);checks.push('actual-metadata-read-under-real-audit');}}
    parent.dispose();await parent.settled();await port.close();
    assert.equal(parent.state().expiresAtMs,expiry);assert.equal(parent.state().cleanup,'complete');assert.equal(parent.state().finalAuditAcknowledged,true);checks.push('same-parent-terminal-no-deadlock');
    assert.equal(port.status().terminalVerified,true);assert.equal(port.status().native.ownedHandles,0);assert.equal(port.status().exitCode,0);assert.equal(port.status().exited,true);assert.equal(port.status().listeners,0);checks.push('actual-audit-close-ack-and-child-exit');
    assert.equal(parent.state().io.readBytes,0);assert.equal(parent.state().modelSlots,0);checks.push('zero-source-body-zero-model');
    const evidence=port.evidence(),file=path.join(ROOT,evidence.stage,evidence.runId+'.jsonl'),bytes=fs.readFileSync(file);
    assert.equal(bytes.length,port.status().committedBytes);const rows=bytes.toString().trim().split('\n').map(x=>JSON.parse(x));
    assert.equal(rows.at(-1).record.stage,'closing');assert.equal(rows.length,port.status().records);assert.equal(new Set(rows.map(x=>x.record.runId)).size,1);checks.push('actual-file-terminal-sequence-one-run');
    assert(!bytes.includes(Buffer.from(stage)));assert(!bytes.includes(Buffer.from('a.js')));checks.push('no-source-path-or-body-in-audit');
    if(source){assert.equal(source.state().exited,true);assert.equal(source.state().lastState.ownedHandles,0);checks.push('source-native-exit-before-final-audit');}
    const report={passed:true,scenario,checks,actualAudit:true,actualMetadata:Boolean(source),fakeFrame:true,fakeBackend:true,fakePicker:true,fakeConsent:true,
      audit:port.status(),auditFile:path.relative(ROOT,file),parent:parent.state(),source:source?.state()||null,realUserDirectoryRead:false,productionReady:false};
    fs.writeFileSync(path.join(stage,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify({stage:path.relative(ROOT,stage),scenario:'joint-'+scenario,checks:checks.length,exitCode:0}));
  }catch(e){const failure={scenario,code:e.code||'probe_failed',message:e.message,parent:parent?.state(),audit:port.status(),source:source?.state()||null};
    fs.writeFileSync(path.join(stage,'failure.json'),JSON.stringify(failure,null,2)+'\n',{flag:'wx'});
    console.error(JSON.stringify({stage:path.relative(ROOT,stage),code:e.code,actual:e.actual,expected:e.expected,stack:e.stack}));throw e;
  }finally{if(parent)parent.dispose();if(source)await source.close();await port.close();if(parent)await parent.settled();clearTimeout(timer);}
}
async function main(){const a=process.argv.slice(2);
  if(a.length===1&&a[0]==='--probe-all'){
    for(const scenario of NATIVE){const r=spawnSync(installedProjectPython(),['-I','-S','-B',path.join(ROOT,'scripts/fixtures/project-read-copy-audit-native-probe.py'),'--probe',scenario],
      {cwd:ROOT,windowsHide:true,env:Object.fromEntries(['SystemRoot','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),encoding:'utf8',timeout:12000,maxBuffer:65536});
      if(r.status!==0){process.stderr.write(r.stderr||'own native child failed\n');throw Error('native_probe_failed');}process.stdout.write(r.stdout);}
    await eofProtocol(false);await eofProtocol(true);
    for(const scenario of ['normal','selection-cancel','cancel-after-select'])await joint(scenario);return;
  }
  if(a.length===2&&a[0]==='--joint'&&['normal','selection-cancel','cancel-after-select'].includes(a[1]))return joint(a[1]);
  if(a.length===2&&a[0]==='--eof'&&['delayed','withheld'].includes(a[1]))return eofProtocol(a[1]==='withheld');
  console.log('disabled: explicit --probe-all or --joint CASE required');process.exitCode=2;
}
main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
