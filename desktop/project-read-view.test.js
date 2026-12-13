'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{EventEmitter}=require('node:events');
const childAPI=require('node:child_process'),wire=require('./local-code-channel'),parents=require('./project-read-local-parent');
const view=require('./project-read-view-contract'),scopeAPI=require('./local-code-scope');
const capturedAPI=require('./project-read-captured-view');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
async function setup(t,{data=Buffer.from('\ufeff鲸鱼娘🙂\r\nconst a = 1;\n'),auditHook,auditResource=false}={}){
  const child=new EventEmitter();child.pid=2346;child.stdin=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
  let binding=null,closed=false,exited=false,captured=false,queries=0;const requests=[];
  child.kill=()=>{if(!exited){exited=true;queueMicrotask(()=>child.emit('close',null,'SIGTERM'));}};
  child.stdin.end=()=>{if(!exited){exited=true;queueMicrotask(()=>child.emit('close',0,null));}};
  const sorted=x=>Array.isArray(x)?x.map(sorted):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,sorted(x[k])])):x;
  child.stdin.write=(bytes,cb)=>{const r=wire.decode(Buffer.from(bytes).subarray(0,-1));if(r.cancel)return true;requests.push(r);
    if(r.op==='seed')binding=r.scope;if(r.op==='verify')queries++;if(r.op==='capture')captured=true;if(r.op==='close')closed=true;
    const result=r.op==='prepare'||r.op==='verify'?{rootIdentity:{volumeId:'1',fileId:'root',generation:'1'},files:[{relative:'a.js',byteCount:data.length,identity:{volumeId:'1',fileId:'file',generation:'1'}}],selectionComplete:true}
      :r.op==='authorize'?{approvalRef:'a'.repeat(48)}:r.op==='capture'?[{relative:'a.js',data:data.toString('base64'),sha256:hash(data)}]:null;
    const state={readBytes:captured?data.length:0,readCalls:captured?Math.ceil(data.length/16384):0,physicalReadUpperBound:captured?data.length:0,readBytesUnknown:false,
      openAttempts:requests.some(x=>x.op==='prepare')?captured?4:3:0,nativeMetadataCalls:requests.some(x=>x.op==='prepare')?6+queries*3:0,
      ownedHandles:closed||captured?0:requests.some(x=>x.op==='prepare')?3:0,cleanup:closed||captured?'complete':'pending',metadataOnly:false,productionReady:false};
    const response={version:r.version,nonce:r.nonce,requestId:r.requestId,sequence:r.sequence,pid:child.pid,runId:binding.runId,scopeDigest:binding.scopeDigest,ok:true,
      code:({seed:'selected_seed',prepare:'selected_metadata',verify:'selected_metadata_verified',authorize:'body_authorized',capture:'selected_body',close:'selected_closed'})[r.op],result,state};
    queueMicrotask(()=>{cb?.(null);child.stdout.emit('data',Buffer.from(JSON.stringify(sorted(response))+'\n'));});return true;};
  t.mock.method(childAPI,'spawn',()=>child);
  const src=require.resolve('./project-read-selected-metadata-port'),rev=require.resolve('./project-read-body-review');delete require.cache[src];delete require.cache[rev];
  const sourceAPI=require(src),reviewAPI=require(rev);
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={parent:null,detached:false,processId:2,routingId:3,url:'file:///view-unit.html'};contents.mainFrame=frame;contents.isDestroyed=()=>false;
  window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const profile=view.createBodyViewProfile({enabled:true}),bodyProfile=view.bodyProfile(profile),recipient={kind:'local-only',revision:'view'},policy={revision:'view',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users'],limits:{}};
  const context={backend,recipient,policyRevision:'view',enabled:true,locked:false,active:true},rows=[];
  let parent,auditCloseCount=0,resolveAudit;const auditDone=new Promise(r=>{resolveAudit=r;});
  parent=parents.createLocalCopyParent({enabled:true,bodyProfile,viewProfile:profile,confirmBody:async d=>({accepted:true,version:'selected-copy-body-v1',bodyDigest:d.bodyDigest}),window,pageURL:frame.url,app,backend,powerMonitor,recipient,policy,current:()=>context,
    chooseSource:async()=>({rootPath:'D:\\NeverOpenedViewUnit',relativeFiles:['a.js']}),confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),
    appendAudit:async r=>{rows.push(r);if(auditResource&&r.stage==='accepted')parent.retainAuditForRecord(r,auditDone,async()=>{auditCloseCount++;resolveAudit({closed:true});});
      await auditHook?.(r);return{version:'local-copy-parent-ack-v1',runId:r.runId,sequence:r.sequence,digest:hash(wire.encode(r))};}});
  const event={sender:contents,senderFrame:frame},d=parent.descriptor(),owner=await parent.begin(event,{documentRef:d.documentRef,intentVersion:d.intentVersion,operation:d.operation});
  const scope=await parent.selectScope(owner,event),source=sourceAPI.createSelectedBodyPort({enabled:true,parent,owner,scope});
  t.after(async()=>{parent.dispose();await source.close();await parent.settled();});
  await source.readMetadata();const review=await reviewAPI.createBodyReview({enabled:true,parent,owner,source});
  const grant=await parent.requestBodyConsent(owner,source,review.ticket),capture=await source.capture(grant);
  return {parent,owner,source,capture,rows,requests,context,contents,data,auditCloseCount:()=>auditCloseCount,create:()=>capturedAPI.createCapturedScope({enabled:true,parent,owner,capture})};
}
const request=(scope,operation,args,requestId=crypto.randomBytes(24).toString('hex'))=>({version:scopeAPI.VERSION,binding:scope.describe().binding,requestId,operation,arguments:args});
const listRequest=s=>request(s,'list',{dirRef:s.describe().rootDirRef,pageSize:1,cursor:null});
test('C3 view and captured scope are off before inspecting host ports',()=>{
  assert.equal(view.createBodyViewProfile(),null);assert.equal(capturedAPI.createCapturedScope(),null);
  assert.throws(()=>view.createBodyViewProfile({enabled:true,approved:true}));
  const p=view.createBodyViewProfile({enabled:true});assert(!view.isBodyViewProfile({...p}));assert.throws(()=>view.bodyProfile({...p}));
  assert.throws(()=>capturedAPI.createCapturedScope({enabled:true,parent:{},owner:{},capture:[]}));
});
test('C3 captured bytes reuse snapshot list/read/search under original parent ledger',async t=>{
  const h=await setup(t),expiry=h.parent.state().expiresAtMs,io=h.parent.state().io,s=h.create(),d=s.describe();
  assert.equal(d.source,'selected-copy-capture-only');assert.equal(h.parent.state().actionsUsed,6);
  const list=await s.execute(listRequest(s));assert(list.ok);const file=list.result.entries[0];
  const read=await s.execute(request(s,'read',{fileRef:file.ref,offset:0,maxBytes:16384}));assert.equal(read.result.text,h.data.toString());assert.equal(read.delivery,'captured-local-only');
  const search=await s.execute(request(s,'search',{dirRef:d.rootDirRef,query:'鲸鱼娘',maxMatches:1,cursor:null}));assert.equal(search.result.matches[0].startByte,3);
  assert.equal(h.parent.state().actionsUsed,9);assert.equal(h.parent.state().expiresAtMs,expiry);assert.deepEqual(h.parent.state().io,io);
  assert.equal(h.requests.filter(r=>r.op==='capture').length,1);assert.equal(h.rows.every(r=>r.version===view.RECORD),true);
  assert(!JSON.stringify(h.rows).includes('鲸鱼娘'));assert(!JSON.stringify(h.rows).includes('NeverOpened'));
  await s.close();assert.equal(s.status().closed,true);assert.equal(s.status().parent.finalAuditAcknowledged,true);
});
test('C3 caller byte mutation cannot alter the separately retained captured receipt',async t=>{
  const h=await setup(t),expected=Buffer.from(h.data);h.capture[0].bytes.fill(65);const s=h.create();
  const l=await s.execute(listRequest(s)),r=await s.execute(request(s,'read',{fileRef:l.result.entries[0].ref,offset:0,maxBytes:16384}));assert.equal(r.result.text,expected.toString());await s.close();
});
test('C3 copied capture is rejected and cannot be used to obtain a snapshot',async t=>{
  const h=await setup(t);assert.throws(()=>capturedAPI.createCapturedScope({enabled:true,parent:h.parent,owner:h.owner,capture:[...h.capture]}));
  assert.equal(h.parent.state().reason,'source_unavailable');assert.throws(()=>h.create());
});
test('C3 snapshot claim is one-shot; a second claim revokes the original view',async t=>{
  const h=await setup(t),s=h.create();assert.throws(()=>h.create());assert.equal(s.status().closed,true);assert.equal((await s.execute({})).ok,false);
});
test('C3 stale refs, UTF8 boundaries and request replay never disclose bytes',async t=>{
  const h=await setup(t),s=h.create(),l=await s.execute(listRequest(s)),ref=l.result.entries[0].ref;
  const r=request(s,'read',{fileRef:ref,offset:4,maxBytes:1});assert.equal((await s.execute(r)).code,'chunk_boundary');assert.equal((await s.execute(r)).code,'request_replayed');
  assert.equal((await s.execute(request(s,'read',{fileRef:'f'.repeat(48),offset:0,maxBytes:10}))).code,'ref_invalid');
  const bad=listRequest(s);bad.binding.generation++;assert.equal((await s.execute(bad)).code,'request_invalid');await s.close();
});
test('C3 literal search cursor is bound to the exact query and consumed once',async t=>{
  const h=await setup(t,{data:Buffer.from('A.A.A.A.')}),s=h.create(),root=s.describe().rootDirRef;
  const q={dirRef:root,query:'.',maxMatches:1,cursor:null},a=await s.execute(request(s,'search',q));assert.equal(a.result.matches[0].match,'.');assert(a.result.nextCursor);
  assert.equal((await s.execute(request(s,'search',{...q,query:'A',cursor:a.result.nextCursor}))).code,'cursor_invalid');
  const b=await s.execute(request(s,'search',{...q,cursor:a.result.nextCursor}));assert(b.ok);assert.equal((await s.execute(request(s,'search',{...q,cursor:a.result.nextCursor}))).code,'cursor_invalid');await s.close();
});
test('C3 every view action consumes the original 30 action allowance without new native reads',async t=>{
  const h=await setup(t),s=h.create(),r=listRequest(s);for(let i=0;i<24;i++)assert((await s.execute({...r,requestId:crypto.randomBytes(24).toString('hex')})).ok);
  const result=await s.execute({...r,requestId:crypto.randomBytes(24).toString('hex')});assert.equal(result.ok,false);assert.equal(h.parent.state().reason,'limit_exhausted');
  assert.equal(h.parent.state().actionsUsed,30);assert.equal(h.requests.filter(r=>r.op==='capture').length,1);await s.close();
});
test('C3 failed settled audit withholds an already computed memory read',async t=>{
  const h=await setup(t,{auditHook:r=>{if(r.operation==='view_read'&&r.stage==='settled')throw Error('fixed ACK loss');}}),s=h.create(),l=await s.execute(listRequest(s));
  const result=await s.execute(request(s,'read',{fileRef:l.result.entries[0].ref,offset:0,maxBytes:100}));assert.equal(result.ok,false);assert(!Object.hasOwn(result,'result'));
  assert.equal(h.parent.state().cleanup,'failed');assert.equal(s.status().closed,true);
});
test('C3 lost audit acknowledgement closes registered audit resource without terminal cycle',async t=>{
  const h=await setup(t,{auditResource:true,auditHook:r=>{if(r.operation==='view_read'&&r.stage==='settled')throw Error('fixed ACK loss');}}),s=h.create(),l=await s.execute(listRequest(s));
  const result=await s.execute(request(s,'read',{fileRef:l.result.entries[0].ref,offset:0,maxBytes:100}));assert.equal(result.ok,false);
  const final=await Promise.race([h.parent.settled(),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('audit cleanup cycle')),300);timer.unref();})]);
  assert.equal(h.auditCloseCount(),1);assert.equal(final.cleanup,'failed');assert.equal(final.pendingJobs,0);assert.equal(final.finalAuditAcknowledged,false);await s.close();
});
test('C3 cancel while reservation audit waits rejects late result and parallel query',async t=>{
  let entered,release;const ready=new Promise(r=>{entered=r;});const h=await setup(t,{auditHook:r=>{if(r.operation==='view_read'&&r.stage==='reserved'){entered();return new Promise(r=>{release=r;});}}});
  const s=h.create(),l=await s.execute(listRequest(s)),r=request(s,'read',{fileRef:l.result.entries[0].ref,offset:0,maxBytes:100});
  const pending=s.execute(r);await ready;assert.equal((await s.execute(r)).code,'busy');h.parent.cancel(h.owner);release();
  const result=await pending;assert.equal(result.ok,false);assert.equal(h.parent.state().reason,'cancelled');assert.equal(s.status().closed,true);await s.close();
});
for(const change of ['policy','navigation'])test('C3 '+change+' after capture destroys local snapshot access',async t=>{
  const h=await setup(t),s=h.create(),r=listRequest(s);if(change==='policy')h.context.policyRevision='changed';else h.contents.emit('did-start-navigation',{},'file:///other',false,true);
  assert.equal((await s.execute(r)).ok,false);assert.equal(s.status().closed,true);await s.close();
});
