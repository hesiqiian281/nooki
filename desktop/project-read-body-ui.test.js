'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),crypto=require('node:crypto'),childAPI=require('node:child_process');
const wire=require('./local-code-channel'),{createNativeCopyConfirmations}=require('./project-read-native-consent');
const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
async function setup(t,{metadata=true,body=true,auditGate=null,auditFactoryFailure=false,r3=false,pickRoot=null}={}){
  let binding,captured=false,closed=false,exited=false;const data=Buffer.from('自有正文鲸鱼娘🙂\n'),nativeOps=[],rows=[];
  const child=new EventEmitter();child.pid=2347;child.stdin=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
  child.stdin.end=()=>{if(!exited){exited=true;queueMicrotask(()=>child.emit('close',0,null));}};child.kill=()=>{if(!exited){exited=true;queueMicrotask(()=>child.emit('close',null,'SIGTERM'));}};
  child.stdin.write=(bytes,callback)=>{const r=wire.decode(Buffer.from(bytes).subarray(0,-1));if(r.cancel)return true;nativeOps.push(r.op);if(r.op==='seed')binding=r.scope;if(r.op==='capture')captured=true;if(r.op==='close')closed=true;
    const result=['prepare','verify'].includes(r.op)?{rootIdentity:{volumeId:'1',fileId:'root',generation:'1'},files:[{relative:'a.js',byteCount:data.length,identity:{volumeId:'1',fileId:'file',generation:'1'}}],selectionComplete:true}
      :r.op==='authorize'?{approvalRef:'a'.repeat(48)}:r.op==='capture'?[{relative:'a.js',data:data.toString('base64'),sha256:crypto.createHash('sha256').update(data).digest('hex')}]:null;
    const prepared=nativeOps.includes('prepare'),state={readBytes:captured?data.length:0,readCalls:captured?1:0,physicalReadUpperBound:captured?data.length:0,readBytesUnknown:false,openAttempts:prepared?captured?4:3:0,
      nativeMetadataCalls:prepared?8:0,ownedHandles:closed||captured?0:prepared?3:0,cleanup:closed||captured?'complete':'pending',metadataOnly:false,productionReady:false};
    queueMicrotask(()=>{callback?.(null);child.stdout.emit('data',Buffer.from(JSON.stringify(sorted({version:r.version,nonce:r.nonce,requestId:r.requestId,sequence:r.sequence,pid:child.pid,runId:binding.runId,scopeDigest:binding.scopeDigest,ok:true,
      code:({seed:'selected_seed',prepare:'selected_metadata',verify:'selected_metadata_verified',authorize:'body_authorized',capture:'selected_body',close:'selected_closed'})[r.op],result,state}))+'\n'));});return true;};
  t.mock.method(childAPI,'spawn',()=>child);
  for(const file of ['./project-read-selected-metadata-port','./project-read-body-review','./project-read-body-ui'])delete require.cache[require.resolve(file)];
  const {createBodyReadUI,STATE,ACTION}=require('./project-read-body-ui'),handlers=new Map();
  const ipcMain={handle:(name,fn)=>{if(handlers.has(name))throw Error('duplicate');handlers.set(name,fn);},removeHandler:name=>handlers.delete(name)};
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={parent:null,detached:false,processId:2,routingId:3,url:'file:///body-ui-unit.html'};contents.mainFrame=frame;contents.isDestroyed=()=>false;window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const recipient={kind:'local-only',revision:'ui'},policy={revision:'ui',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users'],limits:{}};
  const revision={candidateRevision:'unit-r3',policyRevision:'ui',recipientRevision:'ui',enabled:true};
  const gate=r3?require('./project-read-source-gate').createSourceGate({enabled:true,window,deniedRoots:policy.deniedRoots,currentRevision:revision,
    maximumScope:{rootPath:'D:\\NeverOpenedBodyUIUnit',relativeFiles:['a.js'],candidateRevision:'unit-r3',policyRevision:'ui',recipientRevision:'ui'},
    pickRoot:pickRoot||(async()=>({canceled:false,filePaths:['D:\\NeverOpenedBodyUIUnit']}))}):null;
  let parent,factoryCalls=0;const audit={bindParent:p=>{parent=p;},append:async r=>{rows.push(r);return {version:'local-copy-parent-ack-v1',runId:r.runId,sequence:r.sequence,digest:crypto.createHash('sha256').update(wire.encode(r)).digest('hex')};},close:async()=>{},status:()=>({fake:true}),evidence:()=>null};
  const host=await createBodyReadUI({enabled:true,window,pageURL:frame.url,ipcMain,app,powerMonitor,backend,recipient,policy,current:()=>({backend,recipient,policyRevision:'ui',enabled:true,locked:false,active:true}),
    ...(gate?{sourceGate:gate}:{chooseSource:async()=>({rootPath:'D:\\NeverOpenedBodyUIUnit',relativeFiles:['a.js']})}),auditFactory:async()=>{factoryCalls++;if(auditGate)await auditGate();if(auditFactoryFailure)throw Error('fixed startup failure');return audit;},
    confirmMetadata:async d=>({accepted:metadata,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),confirmBody:async d=>typeof body==='function'?body(d,parent):({accepted:body,version:d.version,bodyDigest:d.bodyDigest})});
  t.after(()=>host.close());const event={sender:contents,senderFrame:frame};
  return {host,gate,revision,contents,frame,event,handlers,rows,nativeOps,data,factoryCalls:()=>factoryCalls,call:(op,args={},e=event)=>handlers.get(ACTION)(e,{documentRef:host.state().documentRef,operation:op,arguments:args}),get:()=>handlers.get(STATE)(event,{})};
}
test('C4 default off never inspects window or dialogs',async()=>{
  const {createBodyReadUI}=require('./project-read-body-ui');assert.equal(await createBodyReadUI(),null);assert.equal(createNativeCopyConfirmations(),null);
  await assert.rejects(createBodyReadUI({enabled:1}));assert.throws(()=>createNativeCopyConfirmations({enabled:true,window:{},dialog:{}}));
});
test('C4 dialogs default to cancel and bind exact metadata/body digests',async()=>{
  const calls=[],signal=new AbortController().signal,window={isDestroyed:()=>false};
  const p=createNativeCopyConfirmations({enabled:true,window,dialog:{showMessageBox:async(w,o)=>{calls.push(o);assert.equal(w,window);return {response:1,checkboxChecked:false};}}});
  const d={signal,expiresAtMs:Date.now()+1000,rootPath:'D:\\Own',relativeFiles:['a.js'],scopeDigest:'a'.repeat(64),contractVersion:'cooperative-local-copy-v1'};
  const m=await p.confirmMetadata(d);assert.deepEqual(m,{accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest});
  const b=await p.confirmBody({...d,version:'selected-copy-body-v1',bodyDigest:'b'.repeat(64),metadataDigest:'c'.repeat(64),manifest:{files:[{relative:'a.js',byteCount:4}],selectedBytes:4}});
  assert.equal(b.bodyDigest,'b'.repeat(64));assert.equal(b.accepted,true);assert.equal(calls.length,2);
  for(const o of calls){assert.equal(o.defaultId,0);assert.equal(o.cancelId,0);assert.equal(o.signal,signal);}
});
test('C4 abort and malformed native decision never become consent',async()=>{
  const controller=new AbortController(),window={isDestroyed:()=>false};let calls=0;
  const p=createNativeCopyConfirmations({enabled:true,window,dialog:{showMessageBox:async()=>{calls++;controller.abort();return {response:1,checkboxChecked:false};}}});
  const d={signal:controller.signal,expiresAtMs:Date.now()+1000,rootPath:'D:\\Own',relativeFiles:['a.js'],scopeDigest:'a'.repeat(64),contractVersion:'cooperative-local-copy-v1'};
  assert.equal((await p.confirmMetadata(d)).accepted,false);assert.equal((await p.confirmMetadata(d)).accepted,false);assert.equal(calls,1);
});
test('C4 main-owned two-stage flow reads no body until separate confirmation',async t=>{
  const h=await setup(t);assert((await h.call('begin')).ok);assert.equal(h.host.state().phase,'awaiting_body');assert.equal(h.host.state().parent.io.readBytes,0);
  assert(!JSON.stringify(h.get()).includes('NeverOpened'));assert.equal((await h.call('confirm',{approved:true})).ok,false);assert(!h.nativeOps.includes('capture'));
  assert((await h.call('confirm')).ok);const root=h.host.state().view.rootDirRef,list=await h.call('list',{dirRef:root,pageSize:8,cursor:null});
  const read=await h.call('read',{fileRef:list.result.result.entries[0].ref,offset:0,maxBytes:4096});assert.equal(read.result.result.text,h.data.toString());
  assert.equal(h.host.state().parent.actionsUsed,8);assert.equal(h.nativeOps.filter(x=>x==='capture').length,1);
  await h.host.close();assert.equal(h.handlers.size,0);assert.equal(h.host.inspect().listeners,0);assert.equal(h.host.state().parent.cleanup,'complete');
});
for(const stage of ['metadata','body'])test('C4 '+stage+' denial closes without body reads',async t=>{
  const h=await setup(t,{[stage]:false}),first=await h.call('begin');
  if(stage==='body'){assert(first.ok);assert.equal((await h.call('confirm')).ok,false);}else assert.equal(first.ok,false);
  assert.equal(h.host.state().parent.io.readBytes,0);assert(!h.nativeOps.includes('capture'));assert.equal(h.host.state().phase,'stopped');
});
test('C4 foreign frame, renderer path and early body confirmation are denied',async t=>{
  const h=await setup(t);assert.equal((await h.call('begin',{}, {...h.event,senderFrame:{...h.frame}})).ok,false);
  assert.equal((await h.call('begin',{rootPath:'D:\\User'})).ok,false);assert.equal((await h.call('confirm')).code,'not_selected');assert.equal(h.rows.length,0);
});
test('C4 cancel has priority over pending body confirmation and late yes cannot read',async t=>{
  let entered,release,detail;const ready=new Promise(r=>{entered=r;});const h=await setup(t,{body:d=>{detail=d;entered();return new Promise(r=>{release=r;});}});
  await h.call('begin');const pending=h.call('confirm');await ready;const cancelling=h.call('cancel');
  assert.equal(h.host.state().parent.reason,'cancelled');assert.equal((await h.call('confirm')).code,'parent_retired');
  release({accepted:true,version:detail.version,bodyDigest:detail.bodyDigest});assert.equal((await pending).ok,false);await cancelling;
  assert(!h.nativeOps.includes('capture'));assert.equal(h.host.state().parent.cleanup,'complete');
});
test('C4 same URL navigation permanently invalidates old document and refs',async t=>{
  const h=await setup(t);await h.call('begin');await h.call('confirm');h.contents.emit('did-start-navigation',{},h.frame.url,false,true);
  assert.equal((await h.call('list',{dirRef:'a'.repeat(48),pageSize:1,cursor:null})).code,'parent_retired');assert.equal(h.host.state().view,null);assert.equal(h.host.state().parent.reason,'document_changed');
});
test('C4 cleared document cannot begin a fresh budget or publish old body',async t=>{
  const h=await setup(t);await h.call('begin');await h.call('confirm');const expiry=h.host.state().parent.expiresAtMs;
  await h.call('clear');assert.equal((await h.call('begin')).code,'parent_retired');assert.equal(h.host.state().view,null);assert.equal(h.host.state().parent.expiresAtMs,expiry);
});
test('C4 idle UI has no audit process, no task deadline and no accepted record',async t=>{
  const h=await setup(t);assert.equal(h.factoryCalls(),0);assert.equal(h.host.state().audit.started,false);assert.equal(h.host.state().parent.expiresAtMs,null);assert.equal(h.rows.length,0);
  await h.host.close();assert.equal(h.factoryCalls(),0);assert.equal(h.host.state().audit.cleanup,'complete');
});
test('C4 audit factory starts once only after original begin, without renewing task',async t=>{
  const h=await setup(t);assert.equal(h.factoryCalls(),0);await h.call('begin');assert.equal(h.factoryCalls(),1);const end=h.host.state().parent.expiresAtMs;
  await h.call('confirm');await h.call('clear');assert.equal(h.factoryCalls(),1);assert.equal(h.host.state().parent.expiresAtMs,end);
});
test('C4 audit start failure remains failure and cannot publish metadata or body',async t=>{
  const h=await setup(t,{auditFactoryFailure:true});const r=await h.call('begin');assert.equal(r.ok,false);assert.equal(h.host.state().parent.reason,'audit_failed');
  assert.equal(h.host.state().audit.cleanup,'unknown');assert.equal(h.factoryCalls(),1);assert.equal(h.nativeOps.length,0);assert.equal(h.host.state().parent.finalAuditAcknowledged,false);
});
test('C4 cancelling while audit starts retains pending work and prevents source/consent',async t=>{
  let entered,release;const ready=new Promise(r=>{entered=r;});const h=await setup(t,{auditGate:()=>{entered();return new Promise(r=>{release=r;});}});
  const running=h.call('begin');await ready;const cancelling=h.call('cancel');assert.equal(h.host.state().parent.cleanup,'pending');
  release();assert.equal((await running).ok,false);await cancelling;assert.equal(h.factoryCalls(),1);assert.equal(h.nativeOps.length,0);assert.equal(h.host.state().parent.io.readBytes,0);
});
test('R3-C branded gate binds original UI owner, captures once, clears and retires without new expiry',async t=>{
  const h=await setup(t,{r3:true});assert.equal(h.host.state().sourceAdmission.bindAttempted,false);
  assert.equal((await h.call('begin')).ok,true);const expiry=h.host.state().parent.expiresAtMs;
  assert.equal(h.gate.status().selectionAttempted,true);assert.equal((await h.call('confirm')).ok,true);
  assert.equal(h.host.state().parent.modelSlots,0);assert(h.host.state().view);
  await h.call('clear');await h.host.close();assert.equal(h.host.state().parent.expiresAtMs,expiry);
  assert.equal(h.gate.status().closed,true);assert.equal(h.gate.status().pendingJobs,0);
  assert.equal(h.host.inspect().handlers,0);assert.equal(h.host.inspect().listeners,0);
  assert.equal((h.nativeOps.filter(x=>x==='capture')).length,1);
});
for(const kind of ['root','cancel','revision'])test('R3-C source failure survives UI polling with bounded explanation: '+kind,async t=>{
  const h=await setup(t,{r3:true,pickRoot:async()=>kind==='cancel'?{canceled:true,filePaths:[]}:{canceled:false,filePaths:[kind==='root'?'D:\\Other':'D:\\NeverOpenedBodyUIUnit']}});
  if(kind==='revision')h.revision.candidateRevision='changed';
  const r=await h.call('begin');assert.equal(r.ok,false);assert.equal(h.nativeOps.length,0);
  const expected=kind==='root'?'root_mismatch':kind==='cancel'?'selection_cancelled':'revision_changed';
  assert.equal(h.host.state().parent.reason,kind==='cancel'?'selection_cancelled':'selection_invalid');
  for(let i=0;i<3;i++){const s=(await h.get()).state;assert.equal(s.sourceFailure.code,expected);assert(!s.sourceFailure.message.includes('Other'));}
  assert.equal(h.host.state().parent.io.readBytes,0);await h.host.close();assert.equal(h.gate.status().cleanup,'complete');
});
test('R3-C foreign JSON gate or simultaneous legacy picker is not an accepted source option',async()=>{
  const {createBodyReadUI}=require('./project-read-body-ui');
  await assert.rejects(createBodyReadUI({enabled:true,sourceGate:{bind(){},chooseSource(){}}}),/configuration_invalid/);
});
