'use strict';
// Explicit own-disk fixture probe only; no ordinary app, real picker or model.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{EventEmitter}=require('node:events'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..'),wire=require('../desktop/local-code-channel');
const {createLocalCopyParent}=require('../desktop/project-read-local-parent');
const {createSelectedMetadataPort}=require('../desktop/project-read-selected-metadata-port');
const CASES=['normal','missing','hardlink','large','cancel-before-start','policy-before-start','normal-repeat'];
async function run(scenario) {
  const base=path.join(ROOT,'owned-copy-fixtures');fs.mkdirSync(base,{recursive:true});
  if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw Error('fixture_base_invalid');
  const stage=fs.mkdtempSync(path.join(base,'project-read-r2a-')),root=path.join(stage,'project');fs.mkdirSync(root);
  fs.mkdirSync(path.join(root,'src'));const selected='src/a.js',file=path.join(root,'src','a.js');
  if(scenario!=='missing')fs.writeFileSync(file,scenario==='large'?Buffer.alloc(65537,65):Buffer.from('metadata only: 鲸鱼娘🙂\n'),{flag:'wx'});
  fs.writeFileSync(path.join(root,'unselected.txt'),'synthetic omitted file\n',{flag:'wx'});
  if(scenario==='hardlink')fs.linkSync(file,path.join(root,'alias.js'));
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={processId:3,routingId:4,parent:null,detached:false,url:'file:///r2-own-probe.html'};
  contents.mainFrame=frame;contents.isDestroyed=()=>false;window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const recipient={kind:'local-only',revision:'r2'},policy={revision:'r2',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users','C:\\Windows'],limits:{}};
  const context={backend,recipient,policyRevision:'r2',enabled:true,locked:false,active:true};const rows=[],checks=[];
  const parent=createLocalCopyParent({enabled:true,window,pageURL:frame.url,backend,recipient,policy,app,powerMonitor,current:()=>context,
    chooseSource:async()=>({rootPath:root,relativeFiles:[selected]}),
    confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),
    appendAudit:async r=>{rows.push(r);return{version:'local-copy-parent-ack-v1',runId:r.runId,sequence:r.sequence,digest:crypto.createHash('sha256').update(wire.encode(r)).digest('hex')};}});
  let port=null,owner=null,result=null,failure=null;
  const watchdog=setTimeout(()=>{process.stderr.write('own probe timeout\n');process.exit(4);},12000);
  try {
    const d=parent.descriptor(),event={sender:contents,senderFrame:frame};
    owner=await parent.begin(event,{intentVersion:d.intentVersion,operation:d.operation,documentRef:d.documentRef});
    const expires=parent.state(owner).expiresAtMs,scope=await parent.selectScope(owner,event);
    port=createSelectedMetadataPort({enabled:true,parent,owner,scope});
    if(scenario==='cancel-before-start')parent.cancel(owner);
    if(scenario==='policy-before-start')context.policyRevision='changed';
    try{result=await port.readMetadata();}catch(e){failure=e.code;}
    const expected=['normal','normal-repeat'].includes(scenario);
    assert.equal(Boolean(result),expected);checks.push('expected-result-or-fixed-rejection');
    assert.equal(parent.state(owner).expiresAtMs,expires);assert.equal(parent.state(owner).modelSlots,0);checks.push('same-original-expiry-zero-model');
    assert.equal(parent.state(owner).io.readBytes,0);assert.equal(parent.state(owner).io.readCalls,0);checks.push('zero-body-read');
    if(expected){assert.equal(result.manifest.files.length,1);assert.equal(result.manifest.files[0].relative,selected);
      assert.equal(result.manifest.files[0].byteCount,Buffer.byteLength('metadata only: 鲸鱼娘🙂\n'));checks.push('actual-size-selected-file-only');}
    await assert.rejects(port.readMetadata(),/request_replayed/);checks.push('no-retry');
    if(scenario==='cancel-before-start'||scenario==='policy-before-start'){
      assert.equal(port.state().attempted,true);assert.equal(port.state().started,false);assert.equal(port.state().exited,false);assert.equal(parent.state(owner).actionsUsed,1);checks.push('revocation-before-spawn-no-native-work');
    }else{
      assert.equal(port.state().exited,true);assert.equal(port.state().exitCode,0);assert.equal(port.state().closeAcknowledged,true);
      assert.equal(port.state().cleanup,'complete');assert.equal(parent.state(owner).actionsUsed,2);checks.push('actual-child-close-plus-zero-handle-ack');
    }
    parent.dispose();await parent.settled();assert.equal(parent.state().cleanup,'complete');assert.equal(parent.state().finalAuditAcknowledged,true);
    assert.equal(parent.state().stepPending,false);checks.push('original-parent-final-settled');
    assert(!JSON.stringify(rows).includes(root));assert(!JSON.stringify(rows).includes(selected));checks.push('audit-does-not-contain-source-paths');
    const report={scenario,passed:true,checks,failure,actualNative:['normal','normal-repeat','missing','hardlink','large'].includes(scenario),
      fakeFrame:true,fakeBackend:true,fakePicker:true,fakeConsent:true,fakeAudit:true,realUserDirectoryRead:false,
      resultSummary:result?{files:result.manifest.files.length,selectedBytes:result.manifest.selectedBytes}:null,
      parent:parent.state(),port:port.state(),productionReady:false};
    fs.writeFileSync(path.join(stage,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify({stage:path.relative(ROOT,stage),scenario,checks:checks.length,exitCode:0}));
  }catch(e){parent.dispose();if(port)await port.close();await parent.settled();fs.writeFileSync(path.join(stage,'failure.json'),JSON.stringify({scenario,code:e.code||e.message,parent:parent.state(),port:port?.state()})+'\n');throw e;}
  finally{clearTimeout(watchdog);}
}
async function main(){const args=process.argv.slice(2);if(args.length===1&&args[0]==='--probe-all'){for(const c of CASES)await run(c);return;}
  if(args.length===2&&args[0]==='--probe'&&CASES.includes(args[1])){await run(args[1]);return;}
  console.log('disabled: explicit own-disk --probe CASE or --probe-all required');process.exitCode=2;}
main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
