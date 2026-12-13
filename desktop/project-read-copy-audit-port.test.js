'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),crypto=require('node:crypto'),childAPI=require('node:child_process');
const wire=require('./local-code-channel'),parents=require('./project-read-local-parent');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
function fakePort(t,mode='normal') {
  const child=new EventEmitter();child.pid=54321;child.stdin=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
  let data=Buffer.alloc(0),count=0,terminal=false,closed=false,exitDone=false,release=null;const requests=[];
  const finish=()=>{if(!exitDone){exitDone=true;queueMicrotask(()=>child.emit('close',0,null));}};
  child.kill=()=>{if(!exitDone){exitDone=true;queueMicrotask(()=>child.emit('close',null,'SIGTERM'));}return true;};
  child.stdin.end=()=>{child.stdin.writableEnded=true;if(mode==='hold-close')release=finish;else finish();};
  child.stdin.write=(bytes,callback)=>{
    const req=wire.decode(Buffer.from(bytes).subarray(0,-1));requests.push(req.op);let ack=null;
    if(req.op==='append'){
      data=Buffer.concat([data,wire.encode({auditVersion:'local-copy-audit-v1',previousHash:hash(data),record:req.record}),Buffer.from('\n')]);count++;
      terminal=req.record.stage==='closing';ack={version:'local-copy-parent-ack-v1',runId:req.record.runId,sequence:req.record.sequence,digest:hash(wire.encode(req.record))};
      if(mode==='wrong-ack')ack.digest='0'.repeat(64);
    }
    if(req.op==='close')closed=true;
    const state={records:count,committedBytes:data.length,sha256:hash(data),failed:false,closed,terminal,ownedHandles:closed?0:count?2:1,
      cleanup:closed?'complete':'pending',capacity:94208,productionReady:false};
    const response={version:req.version,nonce:req.nonce,requestId:req.requestId,sequence:req.sequence,pid:child.pid,ok:true,
      code:req.op==='init'?'ready':req.op==='append'?'committed':'closed',ack,status:state};
    if(mode==='wrong-pid'&&req.op==='append')response.pid=1;
    if(mode==='wrong-count'&&req.op==='append')response.status.committedBytes--;
    if(mode==='wrong-hash'&&req.op==='append')response.status.sha256='0'.repeat(64);
    if(mode==='extra-status'&&req.op==='append')response.status.rootPath='never accepted';
    queueMicrotask(()=>{callback?.(null);
      if(mode==='lost-append-ack'&&req.op==='append')return;
      if(mode==='lost-close-ack'&&req.op==='close'){finish();return;}
      child.stdout.emit('data',Buffer.concat([wire.encode(response),Buffer.from('\n')]));
    });return true;
  };
  const stub=t.mock.method(childAPI,'spawn',()=>child),file=require.resolve('./project-read-copy-audit-port');delete require.cache[file];
  const make=require(file).createCopyAuditPort;delete require.cache[file];t.after(()=>stub.mock.restore());
  return{make,requests,data:()=>data,release:()=>release?.(),closeHeld:()=>Boolean(release)};
}
function mainParent(t,port) {
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),window=new EventEmitter(),contents=new EventEmitter();
  const frame={parent:null,detached:false,processId:1,routingId:2,url:'file:///own-copy-audit.html'};
  contents.mainFrame=frame;contents.isDestroyed=()=>false;window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const recipient={kind:'local-only',revision:'r2b'},policy={revision:'r2b',contractVersion:'cooperative-local-copy-v1',deniedRoots:['C:\\Users'],limits:{}};
  const minted=[];const parent=parents.createLocalCopyParent({enabled:true,app,backend,powerMonitor,window,pageURL:frame.url,recipient,policy,
    current:()=>({backend,recipient,policyRevision:'r2b',enabled:true,locked:false,active:true}),
    chooseSource:async()=>({rootPath:'D:\\NeverOpenedAuditUnit',relativeFiles:['a.js']}),
    confirmMetadata:async d=>({accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest}),appendAudit:r=>{minted.push(r);return port.append(r);}});
  port.bindParent(parent);const event={sender:contents,senderFrame:frame},d=parent.descriptor();
  t.after(async()=>{parent.dispose();await port.close();await parent.settled();});
  return{parent,event,minted,begin:()=>parent.begin(event,{documentRef:d.documentRef,intentVersion:d.intentVersion,operation:d.operation})};
}
test('R2B defaults off before any path/runtime/spawn lookup',async t=>{
  const f=fakePort(t);assert.equal(await f.make(),null);
  assert.equal(await f.make({enabled:false,get parent(){throw Error();}}),null);assert.deepEqual(f.requests,[]);
  await assert.rejects(f.make({enabled:true,hostPath:'D:\\caller'}),/copy_audit_failed/);
});
test('R2B copied/old parent cannot bind; ownerless port has explicit real cleanup',async t=>{
  const f=fakePort(t),p=await f.make({enabled:true});
  assert.throws(()=>p.bindParent({}),/copy_audit_failed/);await p.close();assert.equal(p.status().cleanup,'complete');
  assert.equal(p.status().terminalVerified,false);assert.equal(p.status().registered,false);
});
test('R2B branded original records produce matching ACK and terminal-before-process-exit ordering',async t=>{
  const f=fakePort(t),p=await f.make({enabled:true}),h=mainParent(t,p),owner=await h.begin();
  const scope=await h.parent.selectScope(owner,h.event);h.parent.consumeMetadataScope(owner,scope);
  const step=await h.parent.reserveAction(owner,'metadata');await h.parent.settleAction(owner,step,{readBytes:0,physicalReadUpperBound:0,readCalls:0,openAttempts:2,readBytesUnknown:false});
  h.parent.dispose();await h.parent.settled();assert.equal(h.parent.state().cleanup,'complete');
  assert.equal(p.status().terminalVerified,true);assert.equal(p.status().records,6);assert.equal(p.status().registered,true);
  assert.equal(p.status().listeners,0);
  const lines=f.data().toString().trim().split('\n').map(x=>JSON.parse(x));assert.equal(lines.at(-1).record.stage,'closing');
  assert.equal(lines.at(-1).record.actionsUsed,2);assert.equal(lines.at(-1).record.io.openAttempts,2);assert.equal(f.requests.at(-1),'close');
  assert(!f.data().includes(Buffer.from('NeverOpenedAuditUnit')));assert(!f.data().includes(Buffer.from('a.js')));
});
test('R2B copied or foreign record cannot mint audit authorization',async t=>{
  const f=fakePort(t),p=await f.make({enabled:true});mainParent(t,p);
  await assert.rejects(p.append({version:'local-copy-parent-audit-v1',runId:'a'.repeat(48)}));assert.deepEqual(f.requests,['init']);
});
test('R2B original task waits for actual audit exit after terminal ACK and cannot deadlock on its own closing record',async t=>{
  const f=fakePort(t,'hold-close'),p=await f.make({enabled:true}),h=mainParent(t,p);await h.begin();h.parent.dispose();
  while(!f.closeHeld())await new Promise(r=>setImmediate(r));
  assert.equal(p.status().closeAcknowledged,true);assert.equal(p.status().exited,false);assert.equal(h.parent.state().cleanup,'pending');
  assert.equal(h.parent.state().finalAuditAcknowledged,false);f.release();await h.parent.settled();assert.equal(h.parent.state().cleanup,'complete');
  assert.equal(h.parent.state().finalAuditAcknowledged,true);
});
for(const mode of ['wrong-ack','wrong-pid','wrong-count','wrong-hash','extra-status'])test('R2B corrupt actual protocol proof never admits original owner: '+mode,async t=>{
  const f=fakePort(t,mode),p=await f.make({enabled:true}),h=mainParent(t,p);
  await assert.rejects(h.begin());h.parent.dispose();await p.close();await h.parent.settled();
  assert.equal(h.parent.state().cleanup,'failed');assert.equal(p.status().terminalVerified,false);assert.equal(p.status().failed,true);
  assert.equal(p.status().listeners,0);
});
test('R2B lost close ACK retains failure despite actual exit0',async t=>{
  const f=fakePort(t,'lost-close-ack'),p=await f.make({enabled:true}),h=mainParent(t,p);await h.begin();h.parent.dispose();await h.parent.settled();
  assert.equal(p.status().exitCode,0);assert.equal(p.status().closeAcknowledged,false);assert.equal(h.parent.state().cleanup,'failed');
});
test('R2B cancel still persists terminal under original counters, no new audit run',async t=>{
  const f=fakePort(t),p=await f.make({enabled:true}),h=mainParent(t,p),owner=await h.begin();h.parent.cancel(owner);h.parent.dispose();await h.parent.settled();
  assert.equal(h.parent.state().reason,'cancelled');assert.equal(h.parent.state().actionsUsed,0);assert.equal(p.status().records,2);
  assert.equal(p.status().terminalVerified,true);assert.equal(new Set(f.data().toString().trim().split('\n').map(x=>JSON.parse(x).record.runId)).size,1);
});
test('R2B record brands and audit-resource attachment cannot be copied or reattached',async t=>{
  const f=fakePort(t),p=await f.make({enabled:true}),h=mainParent(t,p);await h.begin();const r=h.minted[0];
  assert.equal(parents.isLocalCopyAuditRecord(h.parent,r),true);assert.equal(parents.isLocalCopyAuditRecord(h.parent,{...r}),false);
  assert.equal(parents.isLocalCopyAuditRecord({...h.parent},r),false);
  assert.throws(()=>h.parent.retainAuditForRecord({...r},Promise.resolve({closed:true})),/resource_invalid/);
  assert.throws(()=>h.parent.retainAuditForRecord(r,Promise.resolve({closed:true})),/resource_invalid/);
  await assert.rejects(p.append({...r}),/copy_audit_failed/);assert.equal(p.status().records,1);
});
test('R2B lost append reply is bounded and cannot release a clean original task',async t=>{
  const f=fakePort(t,'lost-append-ack'),p=await f.make({enabled:true}),h=mainParent(t,p);
  await assert.rejects(h.begin());h.parent.dispose();await h.parent.settled();
  assert.equal(p.status().failed,true);assert.equal(h.parent.state().cleanup,'failed');assert.equal(p.status().terminalVerified,false);
});
