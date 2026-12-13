'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{EventEmitter}=require('node:events');
const childAPI=require('node:child_process'),wire=require('./local-code-channel'),parents=require('./project-read-local-parent'),body=require('./project-read-body-contract');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function load(t,data=Buffer.from('own 鲸鱼娘🙂\n'),mode='normal'){
  const child=new EventEmitter();child.pid=2345;child.stdin=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
  let binding=null,closed=false,exited=false,captured=false,queries=0,onCapture=null;const requests=[];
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
    if(r.op==='capture')onCapture?.();
    queueMicrotask(()=>{cb?.(null);if(r.op==='capture'&&mode==='lost-capture')return;child.stdout.emit('data',Buffer.from(JSON.stringify(sorted(response))+'\n'));});return true;};
  t.mock.method(childAPI,'spawn',()=>child);
  const src=require.resolve('./project-read-selected-metadata-port'),rev=require.resolve('./project-read-body-review');delete require.cache[src];delete require.cache[rev];
  return{sourceAPI:require(src),review:require(rev),requests,data,onCapture:fn=>{onCapture=fn;}};
}
async function setup(t,f,decision='yes',limits={}){
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={parent:null,detached:false,processId:2,routingId:3,url:'file:///body-unit.html'};contents.mainFrame=frame;contents.isDestroyed=()=>false;
  window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const profile=body.createBodyReadProfile({enabled:true}),recipient={kind:'local-only',revision:'body'},policy={revision:'body',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users'],limits};
  const context={backend,recipient,policyRevision:'body',enabled:true,locked:false,active:true},rows=[];let parent,called=0;
  parent=parents.createLocalCopyParent({enabled:true,bodyProfile:profile,confirmBody:async d=>{called++;
    if(typeof decision==='function')return decision(d,parent);
    if(decision==='boolean')return true;if(decision==='wrong')return{accepted:true,version:body.VERSION,bodyDigest:'0'.repeat(64)};
    return{accepted:decision!=='no',version:body.VERSION,bodyDigest:d.bodyDigest};},window,pageURL:frame.url,app,backend,powerMonitor,recipient,policy,current:()=>context,
    chooseSource:async()=>({rootPath:'D:\\NeverOpenedBodyUnit',relativeFiles:['a.js']}),confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),
    appendAudit:async r=>{rows.push(r);if(decision==='audit-fail'&&r.operation==='body_capture'&&r.stage==='reserved')throw Error('test audit failure');
      return{version:'local-copy-parent-ack-v1',runId:r.runId,sequence:r.sequence,digest:hash(wire.encode(r))};}});
  const event={sender:contents,senderFrame:frame},d=parent.descriptor(),owner=await parent.begin(event,{documentRef:d.documentRef,intentVersion:d.intentVersion,operation:d.operation});
  const scope=await parent.selectScope(owner,event),source=f.sourceAPI.createSelectedBodyPort({enabled:true,parent,owner,scope});
  t.after(async()=>{parent.dispose();await source.close();await parent.settled();});
  await source.readMetadata();const review=await f.review.createBodyReview({enabled:true,parent,owner,source});
  return{parent,owner,source,review,rows,context,called:()=>called};
}
test('C2 body profile is explicit and opaque; metadata parent remains body-incapable',()=>{
  assert.equal(body.createBodyReadProfile(),null);const p=body.createBodyReadProfile({enabled:true});assert(body.isBodyReadProfile(p));assert(!body.isBodyReadProfile({...p}));
  assert.throws(()=>body.createBodyReadProfile({enabled:true,approved:true}));
});
test('C2 first fixed body profile rejects a reduced original cap instead of raising it',async t=>{
  const f=load(t);await assert.rejects(setup(t,f,'yes',{physicalBytes:32768}),/configuration_invalid/);assert.equal(f.requests.length,0);
});
test('C2 actual parent requires once review and typed consent before body grant consumption',async t=>{
  const f=load(t),h=await setup(t,f),expiry=h.parent.state().expiresAtMs;
  assert.equal(h.parent.state().io.readBytes,0);const grant=await h.parent.requestBodyConsent(h.owner,h.source,h.review.ticket);
  assert.equal(h.called(),1);assert.equal(h.parent.state().bodyGrantConsumed,false);
  const files=await h.source.capture(grant);assert.equal(files[0].bytes.toString(),f.data.toString());assert.equal(h.parent.state().actionsUsed,6);
  assert.equal(h.parent.state().expiresAtMs,expiry);assert.equal(h.parent.state().io.readBytes,f.data.length);assert.equal(h.parent.state().modelSlots,0);
  assert.equal(h.source.state().exited,true);assert.equal(h.source.state().listeners,0);assert.equal(h.rows.every(r=>r.version===body.RECORD),true);
  assert(!JSON.stringify(h.rows).includes('NeverOpened'));assert(!JSON.stringify(h.rows).includes('a.js'));
  await assert.rejects(h.source.capture(grant));
});
for(const decision of ['no','boolean','wrong'])test('C2 denied/forged decision gives zero body reads: '+decision,async t=>{
  const f=load(t),h=await setup(t,f,decision);await assert.rejects(h.parent.requestBodyConsent(h.owner,h.source,h.review.ticket));await h.parent.settled();
  assert.equal(f.requests.some(r=>r.op==='authorize'||r.op==='capture'),false);assert.equal(h.parent.state().io.readBytes,0);assert.equal(h.called(),1);
});
test('C2 copied review cannot become native body consent',async t=>{
  const f=load(t),h=await setup(t,f);await assert.rejects(h.parent.requestBodyConsent(h.owner,h.source,{...h.review.ticket}));await h.parent.settled();assert.equal(h.called(),0);
});
test('C2 copied grant burns original permission without native capture',async t=>{
  const f=load(t),h=await setup(t,f),grant=await h.parent.requestBodyConsent(h.owner,h.source,h.review.ticket);
  await assert.rejects(h.source.capture({...grant}));assert.equal(f.requests.some(r=>r.op==='capture'),false);
});
test('C2 late approval after cancellation cannot grant or read',async t=>{
  let enter,release,detail;const entered=new Promise(r=>{enter=r;});
  const f=load(t),h=await setup(t,f,d=>{detail=d;enter();return new Promise(r=>{release=r;});});
  const request=h.parent.requestBodyConsent(h.owner,h.source,h.review.ticket);await entered;h.parent.cancel(h.owner);
  release({accepted:true,version:body.VERSION,bodyDigest:detail.bodyDigest});await assert.rejects(request);await h.parent.settled();
  assert.equal(h.called(),1);assert.equal(f.requests.some(r=>r.op==='authorize'||r.op==='capture'),false);assert.equal(h.parent.state().reason,'cancelled');
});
test('C2 extended body reply stays bounded and old canonical codec remains 64KiB',async t=>{
  const f=load(t,Buffer.alloc(65536,65)),h=await setup(t,f),g=await h.parent.requestBodyConsent(h.owner,h.source,h.review.ticket);
  const result=await h.source.capture(g);assert.equal(result[0].bytes.length,65536);
  assert.throws(()=>wire.decode(Buffer.from('"'+'a'.repeat(65536)+'"')));assert.throws(()=>body.decodeBodyReply(Buffer.alloc(400001)));
  for(const text of ['{"a":1,"a":1}','{"a":-0}','{"a":1.0}'])assert.throws(()=>body.decodeBodyReply(Buffer.from(text)));
});
test('C2 missing capture reservation audit ACK prevents authorize and ReadFile',async t=>{
  const f=load(t),h=await setup(t,f,'audit-fail'),g=await h.parent.requestBodyConsent(h.owner,h.source,h.review.ticket);
  await assert.rejects(h.source.capture(g));await h.parent.settled();assert.equal(f.requests.some(r=>r.op==='authorize'||r.op==='capture'),false);
  assert.equal(h.parent.state().cleanup,'failed');assert.equal(h.parent.state().io.readBytes,0);
});
test('C2 lost capture reply does not retry and retains full original physical bound',async t=>{
  const f=load(t,Buffer.from('owned lost response'),'lost-capture'),h=await setup(t,f),g=await h.parent.requestBodyConsent(h.owner,h.source,h.review.ticket);
  f.onCapture(()=>h.parent.cancel(h.owner));await assert.rejects(h.source.capture(g));await h.parent.settled();
  assert.equal(f.requests.filter(r=>r.op==='capture').length,1);assert.equal(h.parent.state().io.physicalReadUpperBound,524288);
  assert.equal(h.parent.state().io.readBytesUnknown,true);assert.equal(h.parent.state().cleanup,'unknown');assert.equal(h.parent.state().actionsUsed,6);
});
test('C2 policy changes while native consent waits cannot release a grant',async t=>{
  let enter,release,detail;const entered=new Promise(r=>{enter=r;});
  const f=load(t),h=await setup(t,f,d=>{detail=d;enter();return new Promise(r=>{release=r;});});
  const p=h.parent.requestBodyConsent(h.owner,h.source,h.review.ticket);await entered;h.context.policyRevision='changed';
  release({accepted:true,version:body.VERSION,bodyDigest:detail.bodyDigest});await assert.rejects(p);await h.parent.settled();
  assert.equal(h.parent.state().reason,'policy_changed');assert.equal(f.requests.some(r=>r.op==='authorize'),false);
});
