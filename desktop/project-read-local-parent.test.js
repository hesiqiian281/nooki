'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),crypto=require('node:crypto');
const {createLocalCopyParent,VERSION}=require('./project-read-local-parent');
const wire=require('./local-code-channel');
const ZERO=()=>({readBytes:0,physicalReadUpperBound:0,readCalls:0,openAttempts:0,readBytesUnknown:false});
const ack=r=>({version:'local-copy-parent-ack-v1',runId:r.runId,sequence:r.sequence,digest:crypto.createHash('sha256').update(wire.encode(r)).digest('hex')});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};}
function setup(t,over={}) {
  const app=new EventEmitter(),backend=new EventEmitter(),powerMonitor=new EventEmitter(),contents=new EventEmitter(),window=new EventEmitter();
  const frame={parent:null,detached:false,processId:2,routingId:4,url:'file:///own-r1.html'};
  contents.mainFrame=frame;contents.isDestroyed=()=>false;window.webContents=contents;window.isDestroyed=()=>false;window.isVisible=()=>true;
  const recipient={kind:'local-only',revision:'local-copy-v1'},policy={revision:'r1',contractVersion:'cooperative-local-copy-v1',
    deniedRoots:['C:\\Users','C:\\Windows','D:\\Forbidden'],limits:{}};
  const current={backend,recipient,policyRevision:'r1',enabled:true,locked:false,active:true};
  let wall=1000,mono=20,next=0;const timers=new Map(),rows=[],counts={choose:0,confirm:0};
  const options={enabled:true,window,pageURL:frame.url,backend,recipient,policy,app,powerMonitor,current:()=>current,
    clock:{wall:()=>wall,mono:()=>mono,set:(fn,ms)=>{const n=++next;timers.set(n,{fn,ms});return n;},clear:n=>timers.delete(n)},
    chooseSource:async()=>{counts.choose++;return{rootPath:'D:\\SyntheticCopy',relativeFiles:['src/a.js']};},
    confirmMetadata:async d=>{counts.confirm++;return{accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest};},
    appendAudit:async r=>{rows.push(r);return ack(r);},...over};
  const api=createLocalCopyParent(options);
  t.after(async()=>{api.dispose();await api.settled();});
  const event={sender:contents,senderFrame:frame},request=api.descriptor();
  const raw=()=>({intentVersion:request.intentVersion,operation:request.operation,documentRef:request.documentRef});
  return{api,event,raw,frame,contents,window,backend,recipient,policy,current,app,powerMonitor,options,rows,timers,counts,
    clocks:(a,b)=>{wall=a;mono=b;},begin:()=>api.begin(event,raw())};
}
async function selected(h){const o=await h.begin(),s=await h.api.selectScope(o,h.event);return{o,s};}
test('R1 defaults off without touching host getters; no reader/model/ForTest interface',()=>{
  assert.equal(createLocalCopyParent(),null);
  assert.equal(createLocalCopyParent({enabled:false,get window(){throw Error('access');}}),null);
  assert.throws(()=>createLocalCopyParent({enabled:'yes'}),/configuration_invalid/);
});
test('R1 exact main request creates one opaque original owner and fixed 60s/30/zero-model budget',async t=>{
  const h=setup(t),o=await h.begin(),s=h.api.state(o);
  assert.equal(VERSION,'selected-copy-read-intent-v1');assert.deepEqual(o,{});assert(Object.isFrozen(o));
  assert.equal(s.expiresAtMs,61000);assert.equal(s.deadline,60020);assert.equal(s.maxActions,30);assert.equal(s.modelSlots,0);
  assert.equal(s.actionsUsed,0);assert.equal(s.nativeSourceAttached,false);assert.equal(s.durableAuditVerified,false);
  assert.equal(h.rows[0].stage,'accepted');assert.equal(h.timers.values().next().value.ms,60000);
  for(const op of ['capture','execute','model','write','ForTest'])assert.equal(h.api[op],undefined);
  await assert.rejects(h.begin(),/parent_retired/);
});
for(const field of ['version','path','approved','limit','oldIntent','extra'])test('R1 rejects caller authority fields: '+field,async t=>{
  const h=setup(t),r=h.raw();
  if(field==='oldIntent')r.intentVersion='local-fixture-intent-v1';else r[field]=true;
  await assert.rejects(h.api.begin(h.event,r),/intent_invalid/);assert.equal(h.rows.length,0);assert.equal(h.counts.choose,0);
});
for(const kind of ['sender','frame','documentRef'])test('R1 foreign origin before admission: '+kind,async t=>{
  const h=setup(t),e={...h.event},r=h.raw();if(kind==='sender')e.sender={};if(kind==='frame')e.senderFrame={...h.frame};if(kind==='documentRef')r.documentRef='a'.repeat(48);
  await assert.rejects(h.api.begin(e,r));assert.equal(h.rows.length,0);
});
test('R1 metadata native consent produces a private once-only scope without body permission',async t=>{
  const h=setup(t),{o,s}=await selected(h);
  assert.equal(h.counts.choose,1);assert.equal(h.counts.confirm,1);assert.equal(h.api.state(o).actionsUsed,1);
  const d=h.api.consumeMetadataScope(o,s);assert.equal(d.rootPath,'D:\\SyntheticCopy');assert.deepEqual(d.relativeFiles,['src/a.js']);
  assert.equal(d.readBodyAllowed,false);assert.equal(d.modelSlots,0);assert.equal(d.expiresAtMs,61000);
  assert.equal(h.api.state(o).metadataScopeConsumed,true);
  assert(!JSON.stringify(h.api.state(o)).includes('SyntheticCopy'));assert(!JSON.stringify(h.rows).includes('src/a.js'));
  await assert.rejects(h.api.selectScope(o,h.event),/selection_replayed/);
  assert.throws(()=>h.api.consumeMetadataScope(o,s),/scope_invalid/);
});
for(const kind of ['json-owner','json-scope','foreign-scope'])test('R1 copy/cross ownership cannot mint scope: '+kind,async t=>{
  const h=setup(t),{o,s}=await selected(h);
  if(kind==='json-owner')assert.throws(()=>h.api.consumeMetadataScope({},s),/owner_invalid/);
  else {
    const other=kind==='foreign-scope'?setup(t):null,foreign=other?await selected(other):null;
    assert.throws(()=>h.api.consumeMetadataScope(o,foreign?.s||{}),/scope_invalid/);
    assert.throws(()=>h.api.consumeMetadataScope(o,s));
    if(other)assert.equal(other.api.consumeMetadataScope(foreign.o,foreign.s).readBodyAllowed,false);
  }
});
for(const picked of [{cancelled:true},{rootPath:'D:\\Forbidden\\copy',relativeFiles:['a.js']},
  {rootPath:'D:\\SyntheticCopy',relativeFiles:['../a.js']},{rootPath:'D:\\SyntheticCopy',relativeFiles:['.env']},
  {rootPath:'D:\\SyntheticCopy',relativeFiles:['src/a.js','src/A.js']},{rootPath:'D:\\SyntheticCopy',relativeFiles:['a.js'],approved:true}]) {
  test('R1 picker cancellation/invalid selection never reaches metadata confirmation: '+JSON.stringify(picked),async t=>{
    const h=setup(t,{chooseSource:async()=>picked}),o=await h.begin();
    await assert.rejects(h.api.selectScope(o,h.event));assert.equal(h.counts.confirm,0);assert.equal(h.api.state(o).io.readBytes,0);
  });
}
for(const mode of ['denied','boolean','wrong-digest','wrong-version'])test('R1 metadata confirmation is typed and exact: '+mode,async t=>{
  const h=setup(t,{confirmMetadata:async d=>mode==='boolean'?true:{accepted:mode!=='denied',contractVersion:mode==='wrong-version'?'other-v1':d.contractVersion,scopeDigest:mode==='wrong-digest'?'0'.repeat(64):d.scopeDigest}}),o=await h.begin();
  await assert.rejects(h.api.selectScope(o,h.event),mode==='denied'?/metadata_denied/:/consent_invalid/);
  assert.equal(h.api.state(o).metadataScopeConsumed,false);assert.equal(h.api.state(o).io.readBytes,0);
});
for(const kind of ['wall-expiry','mono-expiry','wall-rollback','mono-rollback','task','recipient','recipient-kind','policy','contract','backend','hidden','route','document','lock']) {
  test('R1 original owner latches changed context: '+kind,async t=>{
    const h=setup(t),o=await h.begin();
    if(kind==='wall-expiry')h.clocks(61000,20);if(kind==='mono-expiry')h.clocks(1000,60020);
    if(kind==='wall-rollback')h.clocks(999,20);if(kind==='mono-rollback')h.clocks(1000,19);
    if(kind==='task')h.current.active=false;if(kind==='recipient')h.current.recipient={...h.recipient};
    if(kind==='recipient-kind')h.recipient.kind='model';if(kind==='contract')h.policy.contractVersion='other-v1';
    if(kind==='policy')h.current.policyRevision='r2';if(kind==='backend')h.current.backend={};
    if(kind==='hidden')h.window.isVisible=()=>false;if(kind==='route')h.frame.routingId++;if(kind==='document')h.contents.mainFrame={...h.frame};
    if(kind==='lock')h.powerMonitor.emit('lock-screen');
    assert.notEqual(h.api.state(o).reason,'none');
    h.current.active=true;h.current.recipient=h.recipient;h.current.backend=h.backend;h.current.policyRevision='r1';
    await assert.rejects(h.api.selectScope(o,h.event));assert.equal(h.counts.choose,0);
  });
}
test('R1 original clock starts before audit or other async waits and cannot be renewed',async t=>{
  const entered=deferred(),release=deferred();let first=true;
  const h=setup(t,{appendAudit:async r=>{if(first){first=false;entered.resolve();await release.promise;}return ack(r);}});
  const p=h.begin();await entered.promise;h.clocks(61000,60020);h.api.state();release.resolve();
  await assert.rejects(p,/expired/);assert.equal(h.api.state().expiresAtMs,61000);assert.equal(h.counts.choose,0);
});
test('R1 cancel while picker pending retains work and burns late selection',async t=>{
  const entered=deferred(),release=deferred();const h=setup(t,{chooseSource:async()=>{entered.resolve();return release.promise;}}),o=await h.begin();
  const p=h.api.selectScope(o,h.event);await entered.promise;h.api.cancel(o);
  await assert.rejects(p,/cancelled/);assert.equal(h.api.state(o).cleanup,'pending');
  release.resolve({rootPath:'D:\\SyntheticCopy',relativeFiles:['a.js']});await h.api.settled();
  assert.equal(h.counts.confirm,0);assert.equal(h.api.state(o).cleanup,'complete');assert.equal(h.api.state(o).metadataScopeConsumed,false);
});
test('R1 late consent after navigation does not issue a scope or restore a task',async t=>{
  const entered=deferred(),release=deferred();const h=setup(t,{confirmMetadata:async()=>{entered.resolve();return release.promise;}}),o=await h.begin();
  const p=h.api.selectScope(o,h.event);await entered.promise;h.contents.emit('did-start-navigation',{},'file:///other',false,true);
  await assert.rejects(p,/document_changed/);assert.equal(h.api.state(o).cleanup,'pending');release.resolve({accepted:true,scopeDigest:'0'.repeat(64)});
  await h.api.settled();assert.equal(h.api.state(o).metadataScopeConsumed,false);
});
test('R1 same original ledger counts selection and metadata, refuses concurrent step and never resets 30 actions',async t=>{
  const h=setup(t),{o,s}=await selected(h);h.api.consumeMetadataScope(o,s);
  const first=await h.api.reserveAction(o,'metadata');await assert.rejects(h.api.reserveAction(o,'metadata'),/busy/);
  await h.api.settleAction(o,first,{...ZERO(),openAttempts:1});
  for(let n=2;n<30;n++){const a=await h.api.reserveAction(o,'metadata');await h.api.settleAction(o,a,{...ZERO(),openAttempts:1});}
  assert.equal(h.api.state(o).actionsUsed,30);await assert.rejects(h.api.reserveAction(o,'metadata'),/limit_exhausted/);
  assert.equal(h.api.state(o).actionsUsed,30);assert(h.rows.length<=92);
});
for(const operation of ['model','capture','write','read','search','list','execute','select_scope'])test('R1 does not grant later body/snapshot/model operation: '+operation,async t=>{
  const h=setup(t),{o,s}=await selected(h);h.api.consumeMetadataScope(o,s);
  await assert.rejects(h.api.reserveAction(o,operation),/operation_denied/);assert.equal(h.api.state(o).actionsUsed,1);
});
test('R1 after cancellation a genuine in-flight step settles once to same ledger; no refund',async t=>{
  const h=setup(t),{o,s}=await selected(h);h.api.consumeMetadataScope(o,s);const step=await h.api.reserveAction(o,'metadata');
  h.api.cancel(o);assert.equal(h.api.state(o).cleanup,'pending');
  await assert.rejects(h.api.settleAction(o,step,{...ZERO(),openAttempts:2}),/cancelled/);await h.api.settled();
  assert.equal(h.api.state(o).cleanup,'complete');assert.equal(h.api.state(o).actionsUsed,2);assert.equal(h.api.state(o).io.openAttempts,2);
});
for(const kind of ['decrease','unknown-body','positive-body','over-limit'])test('R1 I/O cannot be decreased/hidden or authorize body: '+kind,async t=>{
  const h=setup(t),{o,s}=await selected(h);h.api.consumeMetadataScope(o,s);
  let step=await h.api.reserveAction(o,'metadata');await h.api.settleAction(o,step,{...ZERO(),openAttempts:2});step=await h.api.reserveAction(o,'metadata');
  const io={...ZERO(),openAttempts:2};if(kind==='decrease')io.openAttempts=1;
  if(kind==='unknown-body')io.readBytesUnknown=true;if(kind==='positive-body'){io.readBytes=1;io.physicalReadUpperBound=1;}
  if(kind==='over-limit')io.physicalReadUpperBound=524289;
  await assert.rejects(h.api.settleAction(o,step,io));
  assert.equal(h.api.state(o).actionsUsed,3);assert.notEqual(h.api.state(o).reason,'none');
  if(['decrease','over-limit'].includes(kind)){assert.equal(h.api.state(o).io.physicalReadUpperBound,524288);assert.equal(h.api.state(o).io.readBytesUnknown,true);}
  if(kind==='unknown-body')assert.equal(h.api.state(o).io.physicalReadUpperBound,524288);
});
for(const kind of ['bool','wrong-run','wrong-sequence','wrong-hash','throw'])test('R1 no opaque owner is returned for invalid audit ACK: '+kind,async t=>{
  const h=setup(t,{appendAudit:async r=>{if(kind==='throw')throw Error('do not leak secret');const a=ack(r);
    if(kind==='bool')return true;if(kind==='wrong-run')a.runId='0'.repeat(48);if(kind==='wrong-sequence')a.sequence++;if(kind==='wrong-hash')a.digest='0'.repeat(64);return a;}});
  await assert.rejects(h.begin(),/audit_failed/);await h.api.settled();assert.equal(h.counts.choose,0);assert.equal(h.api.state().cleanup,'failed');
  assert(!JSON.stringify(h.api.state()).includes('secret'));
});
test('R1 pending resource blocks disposal and a second factory until actual closed proof',async t=>{
  const h=setup(t),o=await h.begin(),resource=deferred();h.api.retainResource(o,'native',resource.promise);h.api.dispose();
  assert.equal(h.api.state(o).cleanup,'pending');assert.throws(()=>createLocalCopyParent(h.options),/host_busy/);
  resource.resolve({closed:true});await h.api.settled();assert.equal(h.api.state(o).cleanup,'complete');
  const next=createLocalCopyParent(h.options);next.dispose();await next.settled();
});
for(const result of [false,{closed:false},{closed:true,extra:true}])test('R1 unknown close proof does not free main host slot: '+JSON.stringify(result),async t=>{
  const h=setup(t),o=await h.begin();h.api.retainResource(o,'native',Promise.resolve(result));h.api.dispose();await h.api.settled();
  assert.equal(h.api.state(o).cleanup,'unknown');assert.throws(()=>createLocalCopyParent(h.options),/host_busy/);
});
test('R1 final audit waits for step/resource work, is last and never treats cleanup-pending as done',async t=>{
  const h=setup(t),{o,s}=await selected(h);h.api.consumeMetadataScope(o,s);const a=await h.api.reserveAction(o,'metadata'),res=deferred();
  h.api.retainResource(o,'backend',res.promise);h.api.dispose();assert(!h.rows.some(r=>r.stage==='closing'));
  await assert.rejects(h.api.settleAction(o,a,ZERO()),/released/);assert(!h.rows.some(r=>r.stage==='closing'));
  res.resolve({closed:true});await h.api.settled();assert.equal(h.rows.at(-1).stage,'closing');assert.equal(h.api.state(o).finalAuditAcknowledged,true);
  for(const p of [h.window,h.contents,h.backend,h.app,h.powerMonitor])assert.equal(p.eventNames().length,0);
});
test('R1 picker objects cannot change the root or files while native metadata consent waits',async t=>{
  const entered=deferred(),release=deferred(),picked={rootPath:'D:\\SyntheticCopy',relativeFiles:['src/a.js']};
  const h=setup(t,{chooseSource:async()=>picked,confirmMetadata:async d=>{entered.resolve();await release.promise;return{accepted:true,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest};}}),o=await h.begin();
  const p=h.api.selectScope(o,h.event);await entered.promise;
  picked.rootPath='D:\\DifferentRoot';picked.relativeFiles[0]='other.js';release.resolve();
  const scope=await p,d=h.api.consumeMetadataScope(o,scope);
  assert.equal(d.rootPath,'D:\\SyntheticCopy');assert.deepEqual(d.relativeFiles,['src/a.js']);
});
test('R1 unexpected asynchronous context stays pending until its actual Promise ends',async t=>{
  const d=deferred();let asyncContext=false;
  const h=setup(t,{current:()=>asyncContext?d.promise:h.current}),o=await h.begin();
  asyncContext=true;h.api.state(o);h.api.dispose();assert.equal(h.api.state(o).cleanup,'pending');
  assert.throws(()=>createLocalCopyParent(h.options),/host_busy/);d.resolve({});await h.api.settled();
  assert.equal(h.api.state(o).reason,'context_invalid');assert.equal(h.api.state(o).cleanup,'complete');
});
test('R1 audit rejection after cancellation remains failed, not a clean slot release',async t=>{
  const entered=deferred(),release=deferred();let first=true;
  const h=setup(t,{appendAudit:async r=>{if(first){first=false;entered.resolve();await release.promise;}return ack(r);}});
  const p=h.begin();await entered.promise;h.api.dispose();await assert.rejects(p,/released/);
  assert.equal(h.api.state().cleanup,'pending');release.reject(Error('late audit failure'));await h.api.settled();
  assert.equal(h.api.state().cleanup,'failed');assert.throws(()=>createLocalCopyParent(h.options),/host_busy/);
});
test('R1 resource close uncertainty revokes an active owner before any subsequent scope',async t=>{
  const h=setup(t),o=await h.begin();h.api.retainResource(o,'native',Promise.resolve({closed:false}));
  await h.api.settled();assert.equal(h.api.state(o).reason,'resource_unknown');
  await assert.rejects(h.api.selectScope(o,h.event),/resource_unknown/);assert.equal(h.counts.choose,0);
});
test('R1 one backend/native/audit resource each; a duplicate is observed and revokes without freeing the slot',async t=>{
  const h=setup(t),o=await h.begin(),a=deferred(),b=deferred();
  h.api.retainResource(o,'native',a.promise);
  assert.throws(()=>h.api.retainResource(o,'native',b.promise),/resource_invalid/);
  h.api.dispose();assert.equal(h.api.state(o).cleanup,'pending');
  a.resolve({closed:true});b.resolve({closed:true});await h.api.settled();
  assert.equal(h.api.state(o).cleanup,'unknown');assert.throws(()=>createLocalCopyParent(h.options),/host_busy/);
});
