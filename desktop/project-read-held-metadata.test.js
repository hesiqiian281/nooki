'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{EventEmitter}=require('node:events');
const childAPI=require('node:child_process'),wire=require('./local-code-channel'),{createLocalCopyParent}=require('./project-read-local-parent');
const hash=x=>crypto.createHash('sha256').update(wire.encode(x)).digest('hex');
function loaded(t,mode='normal'){
  const child=new EventEmitter();child.pid=1234;child.stdin=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
  let binding=null,exited=false,closed=false,verifyCalls=0,onVerify=null;const ops=[];
  child.kill=()=>{if(!exited){exited=true;queueMicrotask(()=>child.emit('close',null,'SIGTERM'));}};
  child.stdin.end=()=>{child.stdin.writableEnded=true;if(!exited){exited=true;queueMicrotask(()=>child.emit('close',0,null));}};
  child.stdin.write=(bytes,callback)=>{const r=wire.decode(Buffer.from(bytes).subarray(0,-1));if(r.cancel)return true;
    ops.push(r.op);if(r.op==='seed')binding=r.scope;if(r.op==='close')closed=true;if(r.op==='verify')verifyCalls++;
    const result=['prepare','verify'].includes(r.op)?{rootIdentity:{volumeId:'1',fileId:'root',generation:'1'},
      files:[{relative:'a.js',byteCount:r.op==='verify'&&mode==='changed'?26:25,identity:{volumeId:'1',fileId:'file',generation:'1'}}],selectionComplete:true}:null;
    const state={readBytes:0,readCalls:0,physicalReadUpperBound:0,readBytesUnknown:false,openAttempts:ops.includes('prepare')?3:0,
      nativeMetadataCalls:ops.includes('prepare')?6+verifyCalls*3:0,ownedHandles:closed?0:ops.includes('prepare')?3:0,
      cleanup:closed?'complete':'pending',metadataOnly:true,productionReady:false};
    const reply={version:r.version,nonce:r.nonce,requestId:r.requestId,sequence:r.sequence,pid:child.pid,runId:binding.runId,
      scopeDigest:binding.scopeDigest,ok:true,code:r.op==='seed'?'selected_seed':r.op==='prepare'?'selected_metadata':r.op==='verify'?'selected_metadata_verified':'selected_closed',result,state};
    if(r.op==='verify')onVerify?.();
    queueMicrotask(()=>{callback?.(null);if(r.op==='verify'&&mode==='lost-verify')return;child.stdout.emit('data',Buffer.concat([wire.encode(reply),Buffer.from('\n')]));});return true;};
  t.mock.method(childAPI,'spawn',()=>child);
  const sourceFile=require.resolve('./project-read-selected-metadata-port'),reviewFile=require.resolve('./project-read-body-review');
  delete require.cache[sourceFile];delete require.cache[reviewFile];const portAPI=require(sourceFile),reviews=require(reviewFile);
  return{portAPI,reviews,ops,onVerify:fn=>{onVerify=fn;}};
}
async function setup(t,f){
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={parent:null,detached:false,processId:2,routingId:4,url:'file:///held-unit.html'};
  contents.mainFrame=frame;contents.isDestroyed=()=>false;window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const recipient={kind:'local-only',revision:'r2c'},policy={revision:'r2c',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users'],limits:{}};
  const current={backend,recipient,policyRevision:'r2c',enabled:true,locked:false,active:true},rows=[];
  const parent=createLocalCopyParent({enabled:true,window,pageURL:frame.url,app,backend,powerMonitor,recipient,policy,current:()=>current,
    chooseSource:async()=>({rootPath:'D:\\NeverOpenedHeldUnit',relativeFiles:['a.js']}),
    confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),
    appendAudit:async r=>{rows.push(r);return{version:'local-copy-parent-ack-v1',runId:r.runId,sequence:r.sequence,digest:hash(r)};}});
  const event={sender:contents,senderFrame:frame},d=parent.descriptor();
  const owner=await parent.begin(event,{documentRef:d.documentRef,intentVersion:d.intentVersion,operation:d.operation});
  const scope=await parent.selectScope(owner,event),source=f.portAPI.createHeldMetadataPort({enabled:true,parent,owner,scope});
  t.after(async()=>{parent.dispose();await source.close();await parent.settled();});
  return{parent,owner,source,current,rows};
}
test('R2C1 default-off held source and review do not touch host getters',async t=>{
  const f=loaded(t);assert.equal(f.portAPI.createHeldMetadataPort({enabled:false,get parent(){throw Error();}}),null);
  assert.equal(await f.reviews.createBodyReview({enabled:false,get source(){throw Error();}}),null);assert.deepEqual(f.ops,[]);
});
test('R2C1 holds same child and revalidates under the original ledger without reopening',async t=>{
  const f=loaded(t),h=await setup(t,f),end=h.parent.state(h.owner).expiresAtMs;
  const m=await h.source.readMetadata();assert.equal(m.manifest.selectedBytes,25);
  assert.equal(h.source.state().exited,false);assert.equal(h.source.state().heldMetadata,true);assert.equal(h.parent.state().cleanup,'pending');
  await h.source.revalidateMetadata();await h.source.revalidateMetadata();assert.equal(h.parent.state().actionsUsed,4);
  assert.deepEqual(f.ops,['seed','prepare','verify','verify']);assert.equal(h.parent.state().io.openAttempts,3);
  assert.equal(h.parent.state().expiresAtMs,end);assert.equal(h.parent.state().io.readBytes,0);
});
test('R2C1 body review is once-only precondition and cannot dispatch or authorize body',async t=>{
  const f=loaded(t),h=await setup(t,f);await h.source.readMetadata();const r=await f.reviews.createBodyReview({enabled:true,...h,source:h.source}).catch(()=>null);
  assert.equal(r,null); // extra host keys cannot cross the narrow contract
  const made=await f.reviews.createBodyReview({enabled:true,parent:h.parent,owner:h.owner,source:h.source});
  assert.equal(made.summary.authorizesBodyRead,false);assert.equal(made.summary.modelForwardingAllowed,false);
  assert(!JSON.stringify(made.summary).includes('a.js'));assert(!JSON.stringify(made.summary).includes('NeverOpened'));
  const taken=await f.reviews.takeBodyReview({ticket:made.ticket,parent:h.parent,owner:h.owner,source:h.source});
  assert.equal(taken.reviewDigest,made.summary.reviewDigest);assert.equal(h.parent.state().actionsUsed,4);
  assert.equal(f.reviews.approve,undefined);assert.equal(h.source.capture,undefined);assert.equal(h.source.authorize,undefined);
  await assert.rejects(f.reviews.takeBodyReview({ticket:made.ticket,parent:h.parent,owner:h.owner,source:h.source}));
  await assert.rejects(f.reviews.createBodyReview({enabled:true,parent:h.parent,owner:h.owner,source:h.source}));
});
for(const field of ['approved','path','expiresAtMs','model','bodyGrant'])test('R2C1 authority field refused before verify: '+field,async t=>{
  const f=loaded(t),h=await setup(t,f);await h.source.readMetadata();const count=h.parent.state().actionsUsed;
  await assert.rejects(f.reviews.createBodyReview({enabled:true,parent:h.parent,owner:h.owner,source:h.source,[field]:true}));assert.equal(h.parent.state().actionsUsed,count);
});
test('R2C1 copied owner/source/review cannot be exchanged',async t=>{
  const f=loaded(t),h=await setup(t,f);await h.source.readMetadata();
  for(const v of [{parent:{...h.parent},owner:h.owner,source:h.source},{parent:h.parent,owner:{},source:h.source},{parent:h.parent,owner:h.owner,source:{...h.source}}])
    await assert.rejects(f.reviews.createBodyReview({enabled:true,...v}));
  const made=await f.reviews.createBodyReview({enabled:true,parent:h.parent,owner:h.owner,source:h.source});
  await assert.rejects(f.reviews.takeBodyReview({ticket:{...made.ticket},parent:h.parent,owner:h.owner,source:h.source}));
});
test('R2C1 changed metadata revokes source and withholds review without repeat preparation',async t=>{
  const f=loaded(t,'changed'),h=await setup(t,f);await h.source.readMetadata();
  await assert.rejects(f.reviews.createBodyReview({enabled:true,parent:h.parent,owner:h.owner,source:h.source}),/identity_changed/);
  await h.parent.settled();assert.equal(h.source.state().exited,true);assert.equal(h.parent.state().io.readBytes,0);
  assert.equal(f.ops.filter(x=>x==='prepare').length,1);assert.equal(h.source.state().heldMetadata,false);
});
test('R2C1 cancellation automatically closes an idle held worker and retires original resources',async t=>{
  const f=loaded(t),h=await setup(t,f);await h.source.readMetadata();h.parent.cancel(h.owner);await h.parent.settled();
  assert.equal(h.source.state().exited,true);assert.equal(h.source.state().closeAcknowledged,true);assert.equal(h.parent.state().cleanup,'complete');
  await assert.rejects(f.reviews.createBodyReview({enabled:true,parent:h.parent,owner:h.owner,source:h.source}));
});
test('R2C1 a review cannot survive explicit source close',async t=>{
  const f=loaded(t),h=await setup(t,f);await h.source.readMetadata();const made=await f.reviews.createBodyReview({enabled:true,parent:h.parent,owner:h.owner,source:h.source});
  await h.source.close();await assert.rejects(f.reviews.takeBodyReview({ticket:made.ticket,parent:h.parent,owner:h.owner,source:h.source}));
});
test('R2C1 original policy changes burn review without another verification action',async t=>{
  const f=loaded(t),h=await setup(t,f);await h.source.readMetadata();const made=await f.reviews.createBodyReview({enabled:true,parent:h.parent,owner:h.owner,source:h.source});
  const used=h.parent.state().actionsUsed;h.current.policyRevision='changed';
  await assert.rejects(f.reviews.takeBodyReview({ticket:made.ticket,parent:h.parent,owner:h.owner,source:h.source}));await h.parent.settled();
  assert.equal(h.parent.state().actionsUsed,used);assert.equal(h.parent.state().reason,'policy_changed');assert.equal(h.source.state().exited,true);
});
test('R2C1 in-flight cancellation drains the actual pending reply before close',async t=>{
  const f=loaded(t),h=await setup(t,f);await h.source.readMetadata();f.onVerify(()=>h.parent.cancel(h.owner));
  await assert.rejects(h.source.revalidateMetadata());await h.parent.settled();assert.equal(h.source.state().forced,false);
  assert.equal(h.source.state().exited,true);assert.equal(h.source.state().closeAcknowledged,true);assert.equal(h.parent.state().cleanup,'complete');
  assert.equal(h.parent.state().actionsUsed,3);assert.equal(h.parent.state().io.readCalls,0);
});
test('R2C1 lost verify reply has bounded cancellation and cannot become clean',async t=>{
  const f=loaded(t,'lost-verify'),h=await setup(t,f);await h.source.readMetadata();f.onVerify(()=>h.parent.cancel(h.owner));
  await assert.rejects(h.source.revalidateMetadata());await h.parent.settled();assert.equal(h.source.state().forced,true);
  assert.equal(h.source.state().exited,true);assert.equal(h.parent.state().cleanup,'unknown');assert.equal(h.parent.state().io.physicalReadUpperBound,524288);
});
test('R2C1 original action cap rejects further verification without renewing a parent',async t=>{
  const f=loaded(t),h=await setup(t,f);await h.source.readMetadata();
  for(let i=0;i<28;i++)await h.source.revalidateMetadata();assert.equal(h.parent.state().actionsUsed,30);
  await assert.rejects(h.source.revalidateMetadata(),/limit_exhausted/);await h.parent.settled();
  assert.equal(h.source.state().exited,true);assert.equal(h.parent.state().actionsUsed,30);assert.equal(h.parent.state().io.readCalls,0);
});
