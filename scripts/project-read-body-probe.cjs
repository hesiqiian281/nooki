'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const ROOT=path.resolve(__dirname,'..'),body=require('../desktop/project-read-body-contract'),{createLocalCopyParent}=require('../desktop/project-read-local-parent');
const {createCopyAuditPort}=require('../desktop/project-read-copy-audit-port'),{createSelectedBodyPort}=require('../desktop/project-read-selected-metadata-port');
const {createBodyReview}=require('../desktop/project-read-body-review');
const CASES=['normal','denied','boolean','wrong-digest','cancel-during-consent','source-change','bad-utf8','nul','empty','multi-chunk','file-max','total-max','secret-marker'];
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
async function run(scenario){
  const base=path.join(ROOT,'owned-copy-fixtures');fs.mkdirSync(base,{recursive:true});
  if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw Error('fixture_base_invalid');
  const stage=fs.mkdtempSync(path.join(base,'project-read-r2c2-')),root=path.join(stage,'project');fs.mkdirSync(root);
  let data=Buffer.from('\ufeff自有未知正文：鲸鱼娘🙂\r\n');
  if(scenario==='bad-utf8')data=Buffer.from([0xc3,0x28]);if(scenario==='nul')data=Buffer.from('A\0B');if(scenario==='empty')data=Buffer.alloc(0);
  if(scenario==='multi-chunk')data=Buffer.concat([Buffer.alloc(16383,65),Buffer.from('🙂e\u0301\r\nend')]);
  if(scenario==='file-max'||scenario==='total-max')data=Buffer.alloc(65536,65);if(scenario==='secret-marker')data=Buffer.from('FIXTURE_SECRET:synthetic-only');
  const selected=scenario==='total-max'?['a.js','b.js','c.js','d.js']:['a.js'];for(const f of selected)fs.writeFileSync(path.join(root,f),data,{flag:'wx'});
  fs.writeFileSync(path.join(root,'unselected.txt'),'must never read this file\n',{flag:'wx'});
  const profile=body.createBodyReadProfile({enabled:true}),audit=await createCopyAuditPort({enabled:true,bodyProfile:profile});
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={parent:null,detached:false,processId:1,routingId:2,url:'file:///body-probe.html'};
  contents.mainFrame=frame;contents.isDestroyed=()=>false;window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const recipient={kind:'local-only',revision:'body'},policy={revision:'body',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users','C:\\Windows'],limits:{}};
  let parent,owner,source,decisions=0,output=null,error=null;const checks=[];
  const timeout=setTimeout(()=>{process.stderr.write('own body probe timeout\n');process.exit(4);},12000);
  try{
    parent=createLocalCopyParent({enabled:true,bodyProfile:profile,window,pageURL:frame.url,app,backend,powerMonitor,recipient,policy,
      current:()=>({backend,recipient,policyRevision:'body',enabled:true,locked:false,active:true}),
      chooseSource:async()=>({rootPath:root,relativeFiles:selected}),confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),
      confirmBody:async d=>{decisions++;
        if(scenario==='boolean')return true;if(scenario==='cancel-during-consent')parent.cancel(owner);
        if(scenario==='source-change')fs.utimesSync(root,new Date(),new Date(Date.now()+5000));
        return{accepted:scenario!=='denied',version:body.VERSION,bodyDigest:scenario==='wrong-digest'?'0'.repeat(64):d.bodyDigest};},appendAudit:r=>audit.append(r)});
    audit.bindParent(parent);const d=parent.descriptor(),event={sender:contents,senderFrame:frame};
    owner=await parent.begin(event,{documentRef:d.documentRef,intentVersion:d.intentVersion,operation:d.operation});const expiry=parent.state().expiresAtMs;
    const scope=await parent.selectScope(owner,event);source=createSelectedBodyPort({enabled:true,parent,owner,scope});await source.readMetadata();
    assert.equal(source.state().bodyReads,0);checks.push('metadata-holds-same-source-before-body');
    const review=await createBodyReview({enabled:true,parent,owner,source});assert.equal(review.summary.authorizesBodyRead,false);checks.push('review-is-not-permission');
    try{const grant=await parent.requestBodyConsent(owner,source,review.ticket);output=await source.capture(grant);}catch(e){error=e.code||'body_failed';}
    const success=['normal','empty','multi-chunk','file-max','total-max'].includes(scenario);
    assert.equal(Boolean(output),success);assert.equal(decisions,1);checks.push('single-typed-consent-expected-result');
    if(success){assert.equal(output.length,selected.length);for(const item of output){assert(selected.includes(item.relative));assert(item.bytes.equals(data));assert.equal(item.sha256,hash(data));}
      assert.equal(parent.state().io.readBytes,data.length*selected.length);checks.push('actual-body-bytes-hashes-match-own-fixture');await assert.rejects(source.capture({}));checks.push('no-second-capture');}
    if(['denied','boolean','wrong-digest','cancel-during-consent','source-change'].includes(scenario)){assert.equal(source.state().bodyReads,0);assert.equal(parent.state().io.readBytes,0);checks.push('refusal-cancel-change-zero-body');}
    parent.dispose();await source.close();await parent.settled();await audit.close();
    assert.equal(parent.state().expiresAtMs,expiry);assert.equal(parent.state().modelSlots,0);assert.equal(parent.state().cleanup,'complete');assert.equal(parent.state().finalAuditAcknowledged,true);
    assert.equal(audit.status().terminalVerified,true);assert.equal(audit.status().listeners,0);assert.equal(audit.status().native.ownedHandles,0);assert.equal(audit.status().exitCode,0);
    assert.equal(source.state().exited,true);assert.equal(source.state().exitCode,0);assert.equal(source.state().lastState.ownedHandles,0);assert.equal(source.state().listeners,0);checks.push('original-parent-final-audit-after-actual-exits');
    const ae=audit.evidence(),auditFile=path.join(ROOT,ae.stage,ae.runId+'.jsonl'),journal=fs.readFileSync(auditFile);
    const rows=journal.toString().trim().split('\n').map(x=>JSON.parse(x));assert(rows.every(x=>x.auditVersion==='local-copy-body-audit-v1'));
    assert(!journal.includes(Buffer.from(root)));assert(!journal.includes(Buffer.from('a.js')));assert(!journal.includes(Buffer.from('自有未知正文')));checks.push('new-body-audit-no-source-path-or-text');
    const report={passed:true,scenario,checks,error,bodySucceeded:success,expectedBytes:success?data.length*selected.length:null,actualBody:true,actualAudit:true,
      fakeFrame:true,fakeBackend:true,fakePicker:true,fakeMetadataConsent:true,fakeBodyConsent:true,realUserAcceptance:false,realUserDirectoryRead:false,productionReady:false,
      parent:parent.state(),source:source.state(),audit:audit.status(),auditFile:path.relative(ROOT,auditFile)};
    fs.writeFileSync(path.join(stage,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({stage:path.relative(ROOT,stage),scenario,checks:checks.length,exitCode:0}));
  }catch(e){fs.writeFileSync(path.join(stage,'failure.json'),JSON.stringify({scenario,code:e.code||'probe_failed',message:e.message,stack:e.stack,parent:parent?.state(),source:source?.state(),audit:audit.status()},null,2));throw e;}
  finally{if(parent)parent.dispose();if(source)await source.close();await audit.close();if(parent)await parent.settled();clearTimeout(timeout);}
}
async function main(){const a=process.argv.slice(2);if(a.length===1&&a[0]==='--probe-all'){for(const c of CASES)await run(c);return;}
  if(a.length===2&&a[0]==='--probe'&&CASES.includes(a[1]))return run(a[1]);console.log('disabled: explicit own --probe-all or --probe CASE required');process.exitCode=2;}
main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
