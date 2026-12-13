'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),crypto=require('node:crypto');
const {createLocalCopyParent,isLocalCopyParent}=require('./project-read-local-parent');
const {createSelectedMetadataPort}=require('./project-read-selected-metadata-port');
const wire=require('./local-code-channel');
const childAPI=require('node:child_process');
function host(t) {
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={processId:2,routingId:3,url:'file:///r2-unit.html',parent:null,detached:false};
  contents.mainFrame=frame;contents.isDestroyed=()=>false;window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const recipient={kind:'local-only',revision:'r2'},policy={revision:'r2',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users'],limits:{}};
  const parent=createLocalCopyParent({enabled:true,app,backend,powerMonitor,window,pageURL:frame.url,recipient,policy,
    current:()=>({backend,recipient,policyRevision:'r2',enabled:true,locked:false,active:true}),
    chooseSource:async()=>({rootPath:'D:\\NeverOpenedUnit',relativeFiles:['a.js']}),
    confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),
    appendAudit:async r=>({version:'local-copy-parent-ack-v1',runId:r.runId,sequence:r.sequence,digest:crypto.createHash('sha256').update(wire.encode(r)).digest('hex')})});
  const event={sender:contents,senderFrame:frame};
  t.after(async()=>{parent.dispose();await parent.settled();});
  return{parent,event,begin:async()=>{const d=parent.descriptor();return parent.begin(event,{intentVersion:d.intentVersion,operation:d.operation,documentRef:d.documentRef});}};
}
test('R2 defaults off before accessing main or installing a native resource',()=>{
  assert.equal(createSelectedMetadataPort(),null);
  assert.equal(createSelectedMetadataPort({enabled:false,get parent(){throw Error();}}),null);
  assert.throws(()=>createSelectedMetadataPort({enabled:'yes'}),/configuration_invalid/);
});
for(const parent of [{},true,{consumeMetadataScope:()=>({})},{descriptor:()=>({intentVersion:'selected-copy-read-intent-v1'})}])
  test('R2 copied or ForTest-shaped parent cannot issue a selected source '+JSON.stringify(parent),()=>{
    assert.equal(isLocalCopyParent(parent),false);assert.throws(()=>createSelectedMetadataPort({enabled:true,parent,owner:{},scope:{}}),/parent_invalid/);
  });
test('R2 genuine main parent is branded but a JSON copy is not',async t=>{
  const h=host(t);assert.equal(isLocalCopyParent(h.parent),true);assert.equal(isLocalCopyParent({...h.parent}),false);
  assert.equal(isLocalCopyParent(null),false);
});
for(const field of ['rootPath','python','approved','limits','expiresAtMs','spawn','model','binding'])
  test('R2 arbitrary host/renderer authority field is rejected before scope consumption: '+field,async t=>{
    const h=host(t),owner=await h.begin(),scope=await h.parent.selectScope(owner,h.event);
    assert.throws(()=>createSelectedMetadataPort({enabled:true,parent:h.parent,owner,scope,[field]:true}),/parent_invalid/);
    assert.equal(h.parent.state(owner).metadataScopeConsumed,false);
  });
test('R2 closing unstarted actual port burns scope, spawns no child and settles original resource',async t=>{
  const h=host(t),owner=await h.begin(),scope=await h.parent.selectScope(owner,h.event);
  const port=createSelectedMetadataPort({enabled:true,parent:h.parent,owner,scope});
  assert.equal(h.parent.state(owner).metadataScopeConsumed,true);assert.equal(port.state().started,false);
  await port.close();assert.equal(port.state().exited,false);assert.equal(port.state().cleanup,'complete');
  await assert.rejects(port.readMetadata(),/request_replayed/);
  h.parent.dispose();await h.parent.settled();assert.equal(h.parent.state().cleanup,'complete');assert.equal(h.parent.state().actionsUsed,1);
});
test('R2 foreign owner fails before creating process or native resource',async t=>{
  const h=host(t),owner=await h.begin(),scope=await h.parent.selectScope(owner,h.event);
  assert.throws(()=>createSelectedMetadataPort({enabled:true,parent:h.parent,owner:{},scope}),/owner_invalid/);
  assert.equal(h.parent.state(owner).metadataScopeConsumed,false);
});
test('R2 cancellation before source transport cannot turn old scope into a fresh budget',async t=>{
  const h=host(t),owner=await h.begin(),scope=await h.parent.selectScope(owner,h.event);h.parent.cancel(owner);
  assert.throws(()=>createSelectedMetadataPort({enabled:true,parent:h.parent,owner,scope}));
  assert.equal(h.parent.state(owner).actionsUsed,1);await assert.rejects(h.begin(),/parent_retired/);
});
function fakeTransport(t,h,mode='normal') {
  const child=new EventEmitter();child.pid=9876;child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.stdin=new EventEmitter();
  let binding=null,exited=false,releaseClose=null;const ops=[];
  const actualClose=()=>{if(!exited){exited=true;child.emit('close',0,null);}};
  const snapshot=()=>({readBytes:0,readCalls:0,physicalReadUpperBound:0,readBytesUnknown:false,
    openAttempts:ops.includes('prepare')?3:0,nativeMetadataCalls:ops.includes('prepare')?3:0,ownedHandles:0,
    cleanup:ops.includes('close')?'complete':'pending',metadataOnly:true,productionReady:false});
  child.kill=()=>{if(!exited){exited=true;queueMicrotask(()=>child.emit('close',null,'SIGTERM'));}return true;};
  child.stdin.end=()=>{child.stdin.writableEnded=true;};
  child.stdin.write=(bytes,callback)=>{
    const req=wire.decode(Buffer.from(bytes).subarray(0,-1));if(req.cancel)return true;
    ops.push(req.op);if(req.op==='seed')binding=req.scope;
    const response={version:req.version,nonce:req.nonce,requestId:req.requestId,sequence:req.sequence,pid:child.pid,
      runId:binding.runId,scopeDigest:binding.scopeDigest,ok:true,
      code:req.op==='seed'?'selected_seed':req.op==='prepare'?'selected_metadata':'selected_closed',result:null,state:snapshot()};
    if(req.op==='prepare')response.result={rootIdentity:{volumeId:'1',fileId:'root',generation:'root'},
      files:[{relative:'a.js',byteCount:25,identity:{volumeId:'1',fileId:'file',generation:'file'}}],selectionComplete:true};
    if(req.op==='seed'){
      if(mode==='wrong-nonce')response.nonce='a'.repeat(48);
      if(mode==='wrong-run')response.runId='a'.repeat(48);
      if(mode==='wrong-pid')response.pid=123;
      if(mode==='wrong-sequence')response.sequence=2;
      if(mode==='wrong-scope')response.scopeDigest='a'.repeat(64);
      if(mode==='extra-field')response.approved=true;
      if(mode==='body-count')response.state.readBytes=1;
    }
    if(req.op==='prepare'&&mode==='content-in-metadata')response.result.content='not allowed';
    if(req.op==='prepare'&&mode==='cancel-in-flight')h.parent.dispose('cancelled');
    queueMicrotask(()=>{
      callback?.(null);
      if(req.op==='close'&&mode==='lost-close-ack'){actualClose();return;}
      child.stdout.emit('data',Buffer.concat([wire.encode(response),Buffer.from('\n')]));
      if(req.op==='close'){
        if(mode==='hold-actual-exit')releaseClose=actualClose;else actualClose();
      }
    });return true;
  };
  const spawnMock=t.mock.method(childAPI,'spawn',()=>child),file=require.resolve('./project-read-selected-metadata-port');
  delete require.cache[file];const fresh=require(file).createSelectedMetadataPort;delete require.cache[file];
  t.after(()=>spawnMock.mock.restore());
  return{fresh,ops,release:()=>releaseClose?.(),hasClose:()=>Boolean(releaseClose)};
}
async function makePort(h,fresh){const owner=await h.begin(),scope=await h.parent.selectScope(owner,h.event);
  return {owner,port:fresh({enabled:true,parent:h.parent,owner,scope})};}
test('R2 fake transport settles same original action and native completion without exposing source to audit',async t=>{
  const h=host(t),f=fakeTransport(t,h),{owner,port}=await makePort(h,f.fresh);
  const result=await port.readMetadata();assert.equal(result.manifest.selectedBytes,25);assert.deepEqual(f.ops,['seed','prepare','close']);
  assert.equal(h.parent.state(owner).actionsUsed,2);assert.equal(port.state().closeAcknowledged,true);assert.equal(port.state().exited,true);
});
for(const mode of ['wrong-nonce','wrong-run','wrong-pid','wrong-sequence','wrong-scope','extra-field','body-count'])
  test('R2 private reply corruption rejects and retains unknown physical bound: '+mode,async t=>{
    const h=host(t),f=fakeTransport(t,h,mode),{owner,port}=await makePort(h,f.fresh);
    await assert.rejects(port.readMetadata());await h.parent.settled();
    assert.equal(port.state().error,'reply_invalid');assert.equal(h.parent.state(owner).io.readBytesUnknown,true);
    assert.equal(h.parent.state(owner).io.physicalReadUpperBound,524288);assert.equal(h.parent.state(owner).cleanup,'unknown');
    assert.deepEqual(f.ops,['seed']);
  });
test('R2 metadata content fields cannot become a published manifest',async t=>{
  const h=host(t),f=fakeTransport(t,h,'content-in-metadata'),{owner,port}=await makePort(h,f.fresh);
  await assert.rejects(port.readMetadata(),/metadata_invalid/);await h.parent.settled();assert.equal(h.parent.state(owner).reason,'source_unavailable');
  assert.equal(h.parent.state(owner).io.readBytes,0);assert.equal(port.state().cleanup,'complete');
});
test('R2 actual close without terminal ACK is unknown, not business or cleanup success',async t=>{
  const h=host(t),f=fakeTransport(t,h,'lost-close-ack'),{owner,port}=await makePort(h,f.fresh);
  await assert.rejects(port.readMetadata());h.parent.dispose();await h.parent.settled();
  assert.equal(port.state().exited,true);assert.equal(port.state().closeAcknowledged,false);assert.equal(h.parent.state(owner).cleanup,'unknown');
});
test('R2 close ACK cannot finish a resource before actual child close',async t=>{
  const h=host(t),f=fakeTransport(t,h,'hold-actual-exit'),{owner,port}=await makePort(h,f.fresh);
  const pending=port.readMetadata();while(!f.hasClose())await new Promise(r=>setImmediate(r));
  assert.equal(port.state().closeAcknowledged,true);assert.equal(port.state().exited,false);assert.equal(h.parent.state(owner).cleanup,'pending');
  f.release();assert.equal((await pending).manifest.files.length,1);h.parent.dispose();await h.parent.settled();assert.equal(h.parent.state(owner).cleanup,'complete');
});
test('R2 cancellation with an in-flight reply never publishes metadata or repeats native work',async t=>{
  const h=host(t),f=fakeTransport(t,h,'cancel-in-flight'),{owner,port}=await makePort(h,f.fresh);
  await assert.rejects(port.readMetadata(),/cancelled/);await h.parent.settled();
  assert.equal(h.parent.state(owner).reason,'cancelled');assert.equal(h.parent.state(owner).actionsUsed,2);
  assert.deepEqual(f.ops,['seed','prepare','close']);assert.equal(port.state().exited,true);
});
