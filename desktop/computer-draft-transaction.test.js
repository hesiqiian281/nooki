'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto'), fs = require('node:fs');
const { EventEmitter, getEventListeners } = require('node:events');
const { normalizeDraftInventory, createComputerDraftTransaction } = require('./computer-draft-transaction.contract');
const { createComputerDraftAuthorizer } = require('./computer-draft-authorization');
const { readWindowsDraft } = require('./windows-draft-read');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const clone = v => JSON.parse(JSON.stringify(v));
const defer = () => { let resolve; const promise = new Promise(r => {resolve=r;}); return {promise,resolve}; };
function initialInventory() { return {kind:'notepad++-scintilla',rootHandle:'11',processId:123,processStarted:'133000000000000000',
  rootRuntimeId:[42,11],editorHandle:'12',editorRuntimeId:[42,12],documentId:'13',bufferId:'103',
  documents:[{documentId:'13',bufferId:'103'},{documentId:'17',bufferId:'107'}]}; }
function harness(overrides = {}) {
  let clock=1000, serial=0;const timers=new Map(),controller=new AbortController();
  const state={active:true,taskRef:'a'.repeat(48),appRef:'b'.repeat(48),policyRevision:'c'.repeat(48),recipientRevision:'d'.repeat(64),generation:1,snapshotToken:'e'.repeat(48)};
  const h={timers,controller,state,inventory:initialInventory(),body:'',anonymous:true,commands:[],details:[],calls:{scope:0,inventory:0,authorize:0,step:0,create:0,proof:0,anonymous:0,read:0},hooks:{}};
  const count = (name,args,fallback) => { h.calls[name]++;return h.hooks[name] ? h.hooks[name](...args) : fallback(); };
  h.args={taskRef:state.taskRef,appRef:state.appRef,expiresAtMs:101000,signal:controller.signal,getContext:()=>state,now:()=>clock,
    setTimer:(fn,ms)=> {const id=++serial;timers.set(id,{fn,at:clock+ms});return id;},clearTimer:id=>timers.delete(id),
    verifyScope:(s,opts)=>count('scope',[s,opts],()=>true),
    readInventory:(s,opts)=>count('inventory',[s,opts],()=>clone(h.inventory)),
    authorizeCreate:(detail,opts)=>count('authorize',[detail,opts],()=>{h.details.push(detail);return true;}),
    consumeStep:(s,opts)=>count('step',[s,opts],()=>true),
    createDraft:(command,opts)=>count('create',[command,opts],()=> {
      h.commands.push(command);assert.equal(command.operation,'create-new-text');assert.ok(Object.isFrozen(command));
      h.inventory={...h.inventory,documentId:'14',bufferId:'104',documents:[...h.inventory.documents,{documentId:'14',bufferId:'104'}]};
      return {ok:true,operationRef:command.operationRef,rootHandle:'11',processId:123,editorHandle:'12',documentId:'14',bufferId:'104'};
    }),
    proveCreation:(proof,opts)=>count('proof',[proof,opts],()=>true),
    verifyAnonymous:(proof,opts)=>count('anonymous',[proof,opts],()=>h.anonymous),
    readCreatedDraft:(receipt,opts)=>count('read',[receipt,opts],()=>h.draft(receipt)),...overrides};
  h.draft=receipt=> ({rootHandle:receipt.rootHandle,processId:receipt.processId,editorHandle:receipt.editorHandle,documentId:receipt.documentId,
    path:null,readOnly:false,codePage:65001,modified:h.body!=='',textSha256:hash(h.body),utf8Bytes:Buffer.byteLength(h.body),utf16Length:h.body.length});
  h.request=()=>({requestId:'f'.repeat(48),appRef:state.appRef,generation:state.generation,snapshotToken:state.snapshotToken});
  h.tick=time=> {clock=time;for(const [id,row] of [...timers]) if(row.at<=clock && timers.has(id)){timers.delete(id);row.fn();}};
  h.tx=createComputerDraftTransaction(h.args);
  h.close=()=> {h.tx?.revoke();assert.equal(timers.size,0);assert.equal(getEventListeners(controller.signal,'abort').length,0);};
  return h;
}
async function created(h) {const row=await h.tx.create(h.request());assert.equal(row.ok,true);return row.creation;}

test('B5b5d inventory is exact bounded immutable metadata: no paths/text/truncation/duplicate buffers or unknown editors',()=> {
  const raw=initialInventory(),v=normalizeDraftInventory(raw);assert.ok(Object.isFrozen(v));assert.ok(Object.isFrozen(v.documents[0]));
  raw.documents[0].bufferId='999';raw.rootRuntimeId[0]=999;assert.equal(v.documents[0].bufferId,'103');assert.equal(v.rootRuntimeId[0],42);
  for(const patch of [{text:'private'},{path:'private'},{kind:'notepad'},{rootHandle:'0'},{editorHandle:'11'},
    {rootHandle:'18446744073709551616'},{documentId:'18446744073709551616'},{processId:0},{processStarted:'x'},
    {rootRuntimeId:[]},{editorRuntimeId:[2147483648]},{documents:[]},{documentId:'99'},
    {documents:[{documentId:'13',bufferId:'103'},{documentId:'13',bufferId:'104'}]},
    {documents:[{documentId:'13',bufferId:'103'},{documentId:'14',bufferId:'103'}]},
    {documents:Array.from({length:65},(_,i)=>({documentId:String(i+13),bufferId:String(i+103)}))}])
    assert.equal(normalizeDraftInventory({...initialInventory(),...patch}),null);
});

test('B5b5d all native/provenance/anonymous/consent/budget dependencies are required; no default Ctrl+N or file fallback',()=> {
  const h=harness();h.close();
  for(const key of ['getContext','verifyScope','readInventory','authorizeCreate','consumeStep','createDraft','proveCreation','verifyAnonymous','readCreatedDraft'])
    assert.equal(createComputerDraftTransaction({...h.args,[key]:undefined}),null,key);
  for(const patch of [{taskRef:''},{appRef:'x'},{expiresAtMs:1000},{expiresAtMs:601001},{signal:AbortSignal.abort()},
    {getContext:()=>({...h.state,active:false})},{getContext:()=>{throw Error('private');}}])
    assert.equal(createComputerDraftTransaction({...h.args,...patch}),null);
  assert.equal(h.calls.create,0);assert.equal(h.calls.read,0);
});

test('B5b5d successful transaction has one authorized new action and private receipt; later fresh frames verify but cannot create twice',async()=> {
  const h=harness(),receipt=await created(h);assert.ok(Object.isFrozen(receipt));assert.match(receipt.creationRef,/^[a-f0-9]{48}$/);
  assert.equal(Object.keys(receipt).length,8);assert.equal(receipt.previousDocumentId,'13');assert.equal(receipt.documentId,'14');
  assert.equal(receipt.operationRef,undefined);assert.equal(h.calls.create,1);assert.equal(h.calls.step,1);assert.equal(h.calls.proof,1);
  assert.equal(h.details[0].expiresAtMs,61000);assert.equal(h.commands[0].expiresAtMs,9000);
  h.state.generation++;h.state.snapshotToken='1'.repeat(48);
  assert.equal(await h.tx.verifyCreation({...receipt},{signal:h.controller.signal}),true);
  assert.equal((await h.tx.create(h.request())).ok,false);assert.equal(h.calls.create,1);
  assert.deepEqual(h.tx.getStatus(),{state:'created',issued:true,hasReceipt:true});h.close();
});

test('B5b5d malformed/model-approved/wrong-frame requests do not enter consent or consume a step',async()=> {
  const h=harness();for(const patch of [{approved:true},{path:'D:\\private.txt'},{shortcut:'ctrl+n'},{requestId:''},{appRef:'0'.repeat(48)},
    {generation:2},{snapshotToken:'0'.repeat(48)}]) assert.equal((await h.tx.create({...h.request(),...patch})).ok,false);
  assert.equal(h.calls.authorize,0);assert.equal(h.calls.create,0);assert.equal(h.calls.step,0);h.close();
});

test('B5b5d only strict true local new-document authorization allows progress; denial burns instance without retry',async()=> {
  for(const value of [false,null,'true',{approved:true}]) {
    const h=harness();h.hooks.authorize=()=>value;
    assert.deepEqual(await h.tx.create(h.request()),{ok:false,status:'denied'});
    assert.equal(h.calls.step,0);assert.equal(h.calls.create,0);h.hooks.authorize=()=>true;
    assert.equal((await h.tx.create(h.request())).ok,false);assert.equal(h.calls.authorize,1);h.close();
  }
});

test('B5b5d document inventory changing during consent or budget is refused BEFORE new action',async()=> {
  for(const stage of ['authorize','step']) {
    const h=harness();h.hooks[stage]=()=> {h.inventory.documentId='17';h.inventory.bufferId='107';return true;};
    const result=await h.tx.create(h.request());assert.equal(result.ok,false);assert.equal(result.status,'denied');assert.equal(h.calls.create,0);h.close();
  }
  const h=harness();h.hooks.step=()=>false;assert.equal((await h.tx.create(h.request())).ok,false);assert.equal(h.calls.create,0);h.close();
  const full=harness();full.inventory.documents=Array.from({length:64},(_,i)=>({documentId:String(i+13),bufferId:String(i+103)}));
  assert.equal((await full.tx.create(full.request())).ok,false);assert.equal(full.calls.authorize,0);assert.equal(full.calls.create,0);full.close();
});

test('B5b5d scope or task changes before issue cannot launch; restoring revoked policy/provider does not revive',async()=> {
  for(const change of [s=>s.active=false,s=>s.taskRef='0'.repeat(48),s=>s.appRef='0'.repeat(48),s=>s.policyRevision='0'.repeat(48),
    s=>s.recipientRevision='0'.repeat(64),s=>s.generation++,s=>s.snapshotToken='0'.repeat(48)]) {
    const h=harness();const old={...h.state};h.hooks.step=()=>{change(h.state);return true;};
    assert.equal((await h.tx.create(h.request())).ok,false);assert.equal(h.calls.create,0);
    Object.assign(h.state,old);assert.equal((await h.tx.create(h.request())).ok,false);h.close();
  }
  const h=harness();h.hooks.scope=()=>false;assert.equal((await h.tx.create(h.request())).ok,false);assert.equal(h.calls.create,0);h.close();
});

test('B5b5d throw/unknown result/wrong operation/old document/old buffer after issue are uncertain, never retried or undone',async()=> {
  for(const mode of ['throw','null','truthy','operation','root','pid','editor','doc','buffer','extra']) {
    const h=harness();h.hooks.create=(cmd)=> {
      if(mode==='throw') throw Error('private');if(mode==='null')return null;
      return {ok:mode==='truthy'?'true':true,operationRef:mode==='operation'?'0'.repeat(48):cmd.operationRef,
        rootHandle:mode==='root'?'99':'11',processId:mode==='pid'?124:123,editorHandle:mode==='editor'?'99':'12',
        documentId:mode==='doc'?'17':'14',bufferId:mode==='buffer'?'107':'104',...(mode==='extra'?{private:'private'}:{})};
    };
    assert.deepEqual(await h.tx.create(h.request()),{ok:false,status:'uncertain'},mode);
    assert.equal(h.calls.create,1);assert.equal(h.tx.getStatus().hasReceipt,false);
    await h.tx.create(h.request());assert.equal(h.calls.create,1);h.close();
  }
});

test('B5b5d changed root/runtime/inventory, missing provenance, named or nonblank document cannot yield an owned receipt',async()=> {
  for(const mode of ['extra-doc','removed','reassigned','root','pid','start','editor-runtime','doc','anonymous','proof-false','proof-truthy',
    'nonblank','modified','readonly','path','encoding']) {
    const h=harness();h.hooks.proof=()=> {
      if(mode==='anonymous')h.anonymous=false;if(mode==='nonblank')h.body='unexpected';
      return mode==='proof-false'?false:mode==='proof-truthy'?{proven:true}:true;
    };
    if(['modified','readonly','path','encoding'].includes(mode)) h.hooks.read=r=>({...h.draft(r),
      ...(mode==='modified'?{modified:true}:mode==='readonly'?{readOnly:true}:mode==='path'?{path:'D:\\private.txt'}:{codePage:936})});
    h.hooks.inventory=()=> {
      const row=clone(h.inventory);if(row.documentId==='14') {
        if(mode==='extra-doc')row.documents.push({documentId:'15',bufferId:'105'});
        if(mode==='removed')row.documents=row.documents.filter(d=>d.documentId!=='17');
        if(mode==='reassigned')row.documents.find(d=>d.documentId==='17').bufferId='999';
        if(mode==='root')row.rootHandle='99';if(mode==='pid')row.processId=124;if(mode==='start')row.processStarted='134000000000000000';
        if(mode==='editor-runtime')row.editorRuntimeId[0]=99;if(mode==='doc'){row.documentId='13';row.bufferId='103';}
      }return row;
    };
    assert.deepEqual(await h.tx.create(h.request()),{ok:false,status:'uncertain'},mode);
    assert.equal(h.calls.create,1);assert.equal(h.tx.getStatus().hasReceipt,false);h.close();
  }
});

test('B5b5d foreign/copied-altered receipts cannot verify or inspect; exact private copies are accepted only within live scope',async()=> {
  const h=harness(),receipt=await created(h),count=h.calls.inventory;
  for(const patch of [{creationRef:'0'.repeat(48)},{taskRef:'0'.repeat(48)},{documentId:'17'},{previousDocumentId:'99'},{approved:true}])
    assert.equal(await h.tx.verifyCreation({...receipt,...patch}),false);
  assert.equal(h.calls.inventory,count);assert.equal(await h.tx.verifyCreation({...receipt}),true);h.close();
});

test('B5b5d later anonymous/buffer/inventory/runtime/task/policy changes permanently revoke receipt with no new input',async()=> {
  for(const mode of ['named','active-doc','inventory','runtime','policy','provider','paused','task']) {
    const h=harness(),receipt=await created(h),old=clone(h.inventory),state={...h.state};
    if(mode==='named')h.anonymous=false;if(mode==='active-doc'){h.inventory.documentId='13';h.inventory.bufferId='103';}
    if(mode==='inventory')h.inventory.documents.push({documentId:'99',bufferId:'199'});
    if(mode==='runtime')h.inventory.rootRuntimeId[0]=99;if(mode==='policy')h.state.policyRevision='0'.repeat(48);
    if(mode==='provider')h.state.recipientRevision='0'.repeat(64);if(mode==='paused')h.state.active=false;if(mode==='task')h.state.taskRef='0'.repeat(48);
    assert.equal(await h.tx.verifyCreation(receipt),false,mode);assert.equal(h.tx.getStatus().hasReceipt,false);
    h.anonymous=true;h.inventory=old;Object.assign(h.state,state);
    assert.equal(await h.tx.verifyCreation(receipt),false);assert.equal(h.calls.create,1);h.close();
  }
});

test('B5b5d cancellation at consent/create/provenance/read bounds ignored callbacks and drops all late receipts',async()=> {
  for(const stage of ['authorize','create','proof','read']) {
    const h=harness(),entered=defer(),late=defer();h.hooks[stage]=()=>{entered.resolve();return late.promise;};
    const pending=h.tx.create(h.request());await entered.promise;h.controller.abort();
    const result=await pending;assert.equal(result.ok,false);assert.equal(result.status,stage==='authorize'?'cancelled':'uncertain');
    assert.equal(h.tx.getStatus().hasReceipt,false);late.resolve(true);await Promise.resolve();h.close();
  }
});

test('B5b5d 8-second creation deadline and shorter task deadline are not renewed by phase progress; expiry clears successful receipt',async()=> {
  for(const short of [false,true]) {
    const h=harness(short?{expiresAtMs:1050}:{}),entered=defer(),late=defer();h.hooks.create=()=>{entered.resolve();return late.promise;};
    const pending=h.tx.create(h.request());await entered.promise;h.tick(short?1050:9000);
    assert.deepEqual(await pending,{ok:false,status:'uncertain'});late.resolve(null);h.close();
  }
  const h=harness(),receipt=await created(h);h.tick(101000);
  assert.deepEqual(h.tx.getStatus(),{state:'revoked',issued:true,hasReceipt:false});assert.equal(await h.tx.verifyCreation(receipt),false);h.close();
});

test('B5b5d consent has fixed 60-second preparation budget; native deadline starts after consent and never outlives preparation/task',async()=> {
  const h=harness(),entered=defer(),accepted=defer();h.hooks.authorize=()=>{entered.resolve();return accepted.promise;};
  const pending=h.tx.create(h.request());await entered.promise;h.tick(60000);accepted.resolve(true);
  assert.equal((await pending).ok,true);assert.equal(h.commands[0].expiresAtMs,61000);
  // The parent preparation fence still expires at 61000: it is NOT renewed by consent.
  h.close();
  const j=harness(),waiting=defer(),late=defer();j.hooks.authorize=()=>{waiting.resolve();return late.promise;};
  const cancelled=j.tx.create(j.request());await waiting.promise;j.tick(61000);
  assert.equal((await cancelled).ok,false);assert.equal(j.calls.create,0);late.resolve(true);j.close();
});

test('B5b5d concurrent create/verify is denied; repeated revoke is idempotent, neither callback nor input is retried',async()=> {
  const h=harness(),entered=defer(),accepted=defer();h.hooks.authorize=()=>{entered.resolve();return accepted.promise;};
  const pending=h.tx.create(h.request());await entered.promise;
  assert.deepEqual(await h.tx.create(h.request()),{ok:false,status:'busy'});assert.equal(await h.tx.verifyCreation({}),false);
  h.tx.revoke();h.tx.revoke();accepted.resolve(true);assert.equal((await pending).ok,false);assert.equal(h.calls.create,0);h.close();
});

test('B5b5d receipt verification cancellation/frame changes invalidate in-flight verification, not a successor scope',async()=> {
  for(const mode of ['abort','generation','frame']) {
    const h=harness(),receipt=await created(h),entered=defer(),late=defer(),external=new AbortController();
    h.hooks.anonymous=()=>{entered.resolve();return late.promise;};
    const pending=h.tx.verifyCreation(receipt,{signal:external.signal});await entered.promise;
    if(mode==='abort')external.abort();else if(mode==='generation')h.state.generation++;else h.state.snapshotToken='0'.repeat(48);
    if(mode!=='abort')late.resolve(true);assert.equal(await pending,false);late.resolve(true);h.close();
    assert.equal(getEventListeners(external.signal,'abort').length,0);
  }
});

test('B5b5d frozen pre-action snapshot/requests cannot be rebound by caller-owned object mutation',async()=> {
  const h=harness(),entered=defer(),late=defer(),request=h.request();
  h.hooks.authorize=detail=>{h.details.push(detail);entered.resolve();return late.promise;};
  const pending=h.tx.create(request);await entered.promise;request.requestId='0'.repeat(48);
  assert.ok(Object.isFrozen(h.details[0].before.documents[0]));assert.ok(Object.isFrozen(h.details[0].request));
  late.resolve(true);assert.equal((await pending).ok,true);assert.equal(h.commands[0].request.requestId,'f'.repeat(48));h.close();
});

function nativeRead(h,creation,signal,verifyCreation) {
  const spawnImpl=()=> {
    const child=new EventEmitter();child.stdout=new EventEmitter();child.stdout.setEncoding=()=>{};child.stdin=new EventEmitter();child.kill=()=>{};
    child.stdin.end=data=> {const request=JSON.parse(data);queueMicrotask(()=> {
      const {path,...draft}=h.draft(creation);child.stdout.emit('data',JSON.stringify({ok:true,operationId:request.operationId,...draft}));child.emit('close',0);
    });};return child;
  };
  return readWindowsDraft({creation,root:{handle:h.inventory.rootHandle,processId:h.inventory.processId,runtimeId:h.inventory.rootRuntimeId,title:'new 1 - Notepad++'},
    identity:{processId:h.inventory.processId,processStarted:h.inventory.processStarted},editorRuntimeId:h.inventory.editorRuntimeId,
    expiresAtMs:h.args.expiresAtMs,signal,current:()=>h.state.active,verifyCreation},
  {platform:'win32',now:h.args.now,setTimer:h.args.setTimer,clearTimer:h.args.clearTimer,spawnImpl});
}

test('B5b5d transaction connects actual B5b5c reader and B5b5a authorization using ONLY fake helper/native creation; no save',async()=> {
  const h=harness();h.hooks.read=(creation,opts)=>nativeRead(h,creation,opts.signal,opts.verifyCreation);
  const creation=await created(h);
  const authorizer=await createComputerDraftAuthorizer({creation,expiresAtMs:h.args.expiresAtMs,signal:h.controller.signal,
    now:h.args.now,setTimer:h.args.setTimer,clearTimer:h.args.clearTimer,getContext:()=>h.state,
    verifyDraftScope:(receipt,opts)=>h.tx.verifyCreation(receipt,opts),
    readDraft:(receipt,opts)=>nativeRead(h,receipt,opts.signal,h.tx.verifyCreation),
    inspectDestination:()=>({kind:'new-local-text',path:'D:\\fixture\\draft.txt',parentIdentity:hash('parent'),exists:false,reparse:false}),confirm:()=>true});
  assert.ok(authorizer);h.body='合成任务草稿';h.state.generation++;h.state.snapshotToken='1'.repeat(48);
  const candidate=await authorizer.prepareDestination('D:\\fixture\\draft.txt');assert.ok(candidate);
  const fields={saveRef:candidate.saveRef,requestId:'2'.repeat(48),appRef:h.state.appRef,generation:h.state.generation,snapshotToken:h.state.snapshotToken};
  const grant=await authorizer.authorize(fields);assert.ok(grant);const intent=await authorizer.take(grant,fields);assert.ok(intent);
  assert.equal(intent.draft.textSha256,hash(h.body));assert.equal(intent.overwrite,false);assert.equal(h.calls.create,1);assert.equal(h.calls.step,1);
  authorizer.revoke();h.close();
});

test('B5b5d coordinator is not a production grant: no default OS/file/input helpers, model interface or installed capability expansion',()=> {
  const source=fs.readFileSync(require.resolve('./computer-draft-transaction.contract'),'utf8');
  for(const forbidden of [/require\(['"]node:fs/,/require\(['"]node:child_process/,/SendInput/,/writeFile/,/spawn\(/,/clipboard/])assert.doesNotMatch(source,forbidden);
  for(const file of ['./main','./preload'])assert.doesNotMatch(fs.readFileSync(require.resolve(file),'utf8'),/computer-draft-transaction|createComputerDraftTransaction/);
  assert.doesNotMatch(fs.readFileSync(require.resolve('./windows-input.ps1'),'utf8'),/ctrl\+n/i);
  const status=harness();assert.deepEqual(Object.keys(status.tx.getStatus()).sort(),['hasReceipt','issued','state']);status.close();
});
