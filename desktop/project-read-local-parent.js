'use strict';
// Main-only original local-read request. No ForTest parent, disk, child, model,
// actual audit sink or source reader is installed here. R2 must supply those.
const crypto = require('node:crypto');
const wire = require('./local-code-channel'), contract = require('./project-read-copy-contract');
const SLOTS = new WeakMap(), OWNERS = new WeakMap(), SCOPES = new WeakMap(), PARENTS = new WeakSet();
const PARENT_HOSTS = new WeakMap(), AUDIT_RECORDS = new WeakMap();
const SELECTION_CONTEXTS = new WeakMap();
const bodyContract=require('./project-read-body-contract'),BODY_PARENTS=new WeakSet(),BODY_GRANTS=new WeakMap();
const viewContract=require('./project-read-view-contract'),VIEW_PARENTS=new WeakSet();
const VERSION = 'selected-copy-read-intent-v1', SCOPE_VERSION = 'selected-copy-metadata-scope-v1';
const LIFETIME_MS = 60000, MAX_ACTIONS = 30, MAX_AUDIT = 92;
const REASONS = new Set(['released','cancelled','expired','clock_invalid','context_invalid','host_failed','owner_gone',
  'document_changed','hidden','locked','quitting','backend_changed','recipient_changed','policy_changed','disabled',
  'audit_failed','limit_exhausted','selection_invalid','selection_cancelled','metadata_denied','consent_invalid',
  'scope_invalid','step_invalid','io_invalid','body_not_authorized','resource_unknown','operation_denied','source_unavailable','body_denied','body_grant_invalid']);
const object = x => x !== null && typeof x === 'object';
const id = () => crypto.randomBytes(24).toString('hex');
function fail(code) { const e = new Error(code); e.code = code; throw e; }
function zeros() { return {readBytes:0,physicalReadUpperBound:0,readCalls:0,openAttempts:0,readBytesUnknown:false}; }
function createLocalCopyParent(options = {}) {
  const enabled = options.enabled ?? false;
  if (typeof enabled !== 'boolean') fail('configuration_invalid');
  if (!enabled) return null; // do not inspect or load any host ports
  const {window,pageURL,backend,recipient,policy,current,chooseSource,confirmMetadata,appendAudit,powerMonitor,app} = options;
  const bodyMode=Object.hasOwn(options,'bodyProfile');
  const viewMode=Object.hasOwn(options,'viewProfile');
  if(viewMode&&(!viewContract.isBodyViewProfile(options.viewProfile)||viewContract.bodyProfile(options.viewProfile)!==options.bodyProfile))fail('configuration_invalid');
  if(bodyMode&&(!bodyContract.isBodyReadProfile(options.bodyProfile)||typeof options.confirmBody!=='function')
    ||!bodyMode&&Object.hasOwn(options,'confirmBody'))fail('configuration_invalid');
  const intentVersion=bodyMode?bodyContract.INTENT:VERSION;
  const clock = options.clock || {wall:Date.now,mono:()=>performance.now(),set:setTimeout,clear:clearTimeout};
  if (!wire.exact(clock,['wall','mono','set','clear']) || !Object.values(clock).every(f=>typeof f==='function')
      || !window?.webContents || typeof pageURL !== 'string' || !pageURL.startsWith('file:') || !object(backend)
      || !wire.exact(recipient,['kind','revision']) || recipient.kind !== 'local-only' || !contract.revision(recipient.revision)
      || !wire.exact(policy,['revision','contractVersion','deniedRoots','limits']) || !contract.revision(policy.revision)
      || policy.contractVersion !== contract.VERSION || !Array.isArray(policy.deniedRoots) || policy.deniedRoots.length<1 || policy.deniedRoots.length>32
      || ![current,chooseSource,confirmMetadata,appendAudit].every(f=>typeof f==='function')) fail('configuration_invalid');
  const limits = contract.freezeLimits(policy.limits), denied = Object.freeze(policy.deniedRoots.map(p=>{
    if(typeof p!=='string' || !/^[A-Za-z]:\\/.test(p))fail('configuration_invalid');return p.toLowerCase();
  }));
  if(bodyMode&&Object.keys(limits).some(k=>limits[k]!==contract.LIMITS[k]))fail('configuration_invalid'); // first fixed body profile; never silently raise a reduced original cap
  const contents=window.webContents, frame=contents.mainFrame, pid=frame?.processId, route=frame?.routingId;
  if(!frame || !Number.isSafeInteger(pid) || !Number.isSafeInteger(route)
      || ![window,contents,powerMonitor,app,backend].every(p=>p && typeof p.on==='function' && typeof p.removeListener==='function')) fail('configuration_invalid');
  if(SLOTS.has(app))fail('host_busy');
  const privateHost={}, documentRef=id(), bootRef=id(), recipientRevision=recipient.revision, policyRevision=policy.revision;
  let row=null, closed=false, locked=false, listenerFailure=false;
  const listeners=[];SLOTS.set(app,privateHost);
  function pending(r) { return Boolean(r && (r.jobs.size || r.step)); }
  function cleanup(r) { return pending(r)?'pending':listenerFailure || r?.auditFailed?'failed':r?.unknown?'unknown':'complete'; }
  function releaseSlot() {
    if(closed && !listeners.length && cleanup(row)==='complete' && (!row || row.finalAck) && SLOTS.get(app)===privateHost)SLOTS.delete(app);
  }
  function failAudit(r){
    r.auditFailed=true;stop(r,'audit_failed');
    if(viewMode&&r.auditClose&&!r.auditCloseStarted){r.auditCloseStarted=true;track(r,Promise.resolve().then(()=>r.auditClose()));}
  }
  function own(owner) { if(OWNERS.get(owner)!==row || !row || row.host!==privateHost)fail('owner_invalid');return row; }
  function finish(r) {
    if(r.reason && !r.step && [...r.jobs].every(t=>t.resourceKind==='terminal-audit') && !r.finalScheduled) {
      r.finalScheduled=true;
      void audit(r,'closing','lifecycle',true).then(()=>{r.finalAck=true;releaseSlot();},()=>{r.auditFailed=true;});
    }
    releaseSlot();
  }
  function stop(r,reason) {
    if(!r || r.reason)return;
    r.reason=REASONS.has(reason)?reason:'host_failed';r.phase='stopped';
    try { clock.clear(r.timer);r.timer=null; } catch { listenerFailure=true; }
    r.abort.abort();r.interrupt({interrupted:true});
    if(r.scope)SCOPES.delete(r.scope);r.scope=null;
    if(r.bodyGrant)BODY_GRANTS.delete(r.bodyGrant);r.bodyGrant=null;
    r.privateScope=null;r.bodySource=null;
    finish(r);
  }
  function track(r,promise,proof=false,resourceKind=null) {
    const token={resourceKind};r.jobs.add(token);
    const observed=Promise.resolve(promise).then(value=>{
      if(proof && (!wire.exact(value,['closed']) || value.closed!==true)){r.unknown=true;stop(r,'resource_unknown');}
      return {value};
    },()=>{if(proof){r.unknown=true;stop(r,'resource_unknown');}return {error:true};}).finally(()=>{r.jobs.delete(token);finish(r);});
    token.promise=observed;return observed;
  }
  function guard(r,event) {
    if(r.reason)fail(r.reason);
    if(r.checking){stop(r,'context_invalid');fail('context_invalid');}r.checking=true;
    try {
      const a=clock.wall(),b=clock.mono();
      if(!Number.isSafeInteger(a)||!Number.isFinite(b)||a<r.wall||b<r.mono)fail('clock_invalid');
      r.wall=a;r.mono=b;if(a>=r.expiresAtMs||b>=r.deadline)fail('expired');
      if(closed)fail('released');if(locked)fail('locked');
      if(window.isDestroyed()||contents.isDestroyed()||window.webContents!==contents||contents.mainFrame!==frame||frame.parent!==null
        ||frame.detached===true||frame.processId!==pid||frame.routingId!==route||frame.url!==pageURL)fail('document_changed');
      if(!window.isVisible())fail('hidden');
      if(event && (event.sender!==contents||event.senderFrame!==frame))fail('document_changed');
      const c=current();
      if(c && typeof c.then==='function'){track(r,c);fail('context_invalid');}
      if(!wire.exact(c,['backend','recipient','policyRevision','enabled','locked','active']))fail('context_invalid');
      if(c.backend!==backend)fail('backend_changed');
      if(c.recipient!==recipient||recipient.kind!=='local-only'||recipient.revision!==recipientRevision)fail('recipient_changed');
      if(c.policyRevision!==policyRevision||policy.revision!==policyRevision||policy.contractVersion!==contract.VERSION)fail('policy_changed');
      if(c.enabled!==true)fail('disabled');if(c.locked!==false)fail('locked');if(c.active!==true)fail('owner_gone');
      const after=clock.wall(),afterMono=clock.mono();
      if(!Number.isSafeInteger(after)||!Number.isFinite(afterMono)||after<a||afterMono<b)fail('clock_invalid');
      r.wall=after;r.mono=afterMono;if(after>=r.expiresAtMs||afterMono>=r.deadline)fail('expired');
    } catch(e) { stop(r,e.code);fail(r.reason); } finally {r.checking=false;}
  }
  async function wait(r,call) {
    guard(r);
    const job=track(r,Promise.resolve().then(()=>{guard(r);return call();}));
    const result=await Promise.race([job,r.interrupted]);guard(r);
    if(result.error){stop(r,'host_failed');fail('host_failed');}return result.value;
  }
  async function audit(r,stage,operation,terminal=false) {
    if(r.auditFailed||r.auditSeq>=MAX_AUDIT){failAudit(r);fail('audit_failed');}
    if(!terminal)guard(r);
    const record=Object.freeze({version:viewMode?viewContract.RECORD:bodyMode?bodyContract.RECORD:'local-copy-parent-audit-v1',runId:r.runId,sequence:++r.auditSeq,stage,operation,
      actionsUsed:r.used,expiresAtMs:r.expiresAtMs,scopeDigest:r.scopeDigest,...(bodyMode?{bodyDigest:r.bodyDigest}:{}),io:Object.freeze({...r.io})});
    AUDIT_RECORDS.set(record,{host:privateHost,row:r});
    const digest=crypto.createHash('sha256').update(wire.encode(record)).digest('hex');
    const work=r.auditTail.then(async()=>{
      if(r.auditFailed)fail('audit_failed');
      const result=appendAudit(record,Object.freeze({signal:r.abort.signal}));
      if(!(result instanceof Promise))fail('audit_failed');
      const ack=await result;
      if(!wire.exact(ack,['version','runId','sequence','digest'])||ack.version!=='local-copy-parent-ack-v1'
          ||ack.runId!==r.runId||ack.sequence!==record.sequence||ack.digest!==digest)fail('audit_failed');
    }).catch(e=>{failAudit(r);throw e;});
    r.auditTail=work.catch(()=>{});
    const observed=track(r,work);
    const result=terminal?await observed:await Promise.race([observed,r.interrupted]);
    if(result.error){failAudit(r);fail('audit_failed');}
    if(!terminal)guard(r);
  }
  function state(owner) {
    const r=owner===undefined?row:own(owner);
    if(r&&!r.reason){try{guard(r);}catch{/* fixed reason already retained */}}
    return Object.freeze({version:'local-copy-original-parent-v1',documentRef,closed,phase:r?.reason?(cleanup(r)==='pending'?'cleanup_pending':'closed'):r?.phase||'idle',
      reason:r?.reason||'none',cleanup:cleanup(r),actionsUsed:r?.used||0,maxActions:MAX_ACTIONS,modelSlots:0,
      expiresAtMs:r?.expiresAtMs||null,deadline:r?.deadline||null,pendingJobs:r?.jobs.size||0,stepPending:Boolean(r?.step),
      metadataScopeConsumed:r?.scopeConsumed||false,io:Object.freeze({...r?.io||zeros()}),auditRecords:r?.auditSeq||0,
      finalAuditAcknowledged:r?.finalAck||false,metadataOnly:!bodyMode,...(bodyMode?{bodyGrantConsumed:r?.bodyGrantConsumed||false}:{}),nativeSourceAttached:false,durableAuditVerified:false,
      ordinaryApplicationIntegrated:false,productionReady:false});
  }
  async function begin(event,request) {
    if(closed)fail('released');if(row)fail('parent_retired');
    if(event?.sender!==contents||event?.senderFrame!==frame)fail('document_changed');
    if(!wire.exact(request,['intentVersion','operation','documentRef'])||request.intentVersion!==intentVersion
        ||request.operation!=='read-local-copy'||request.documentRef!==documentRef)fail('intent_invalid');
    const wall=clock.wall(),mono=clock.mono();
    if(!Number.isSafeInteger(wall)||!Number.isFinite(mono))fail('clock_invalid');
    const owner=Object.freeze({});
    row={host:privateHost,owner,runId:id(),wall,mono,deadline:mono+LIFETIME_MS,expiresAtMs:wall+LIFETIME_MS,
      used:0,io:zeros(),abort:new AbortController(),timer:null,reason:null,phase:'accepting',jobs:new Set(),step:null,
      auditSeq:0,auditTail:Promise.resolve(),auditFailed:false,finalAck:false,finalScheduled:false,unknown:false,
      scope:null,scopeDigest:null,scopeConsumed:false,selectionAttempted:false,checking:false,resourceKinds:new Set(),
      bodyDigest:null,bodyGrant:null,bodyGrantConsumed:false,bodyConsentAttempted:false,bodyCaptureAttempted:false,bodySource:null,privateScope:null,
      bodyCaptureSucceeded:false,viewClaimed:false,auditClose:null,auditCloseStarted:false};
    row.interrupted=new Promise(resolve=>{row.interrupt=resolve;});OWNERS.set(owner,row);
    guard(row,event);
    try {row.timer=clock.set(()=>stop(row,'expired'),Math.max(0,Math.min(row.expiresAtMs-row.wall,row.deadline-row.mono)));if(row.timer==null)throw Error();}
    catch {listenerFailure=true;stop(row,'host_failed');fail('host_failed');}
    await audit(row,'accepted','begin');row.phase='active';return owner;
  }
  async function reserve(owner,operation,selecting=false) {
    const r=own(owner);guard(r);
    if(!['select_scope','metadata',...(bodyMode?['body_consent','body_capture']:[]),...(viewMode?['view_list','view_read','view_search']:[])].includes(operation)
      ||['select_scope','body_consent'].includes(operation)&&!selecting||operation==='metadata'&&!r.scopeConsumed
      ||operation==='body_capture'&&(!r.bodyGrantConsumed||r.bodyCaptureAttempted)
      ||operation.startsWith('view_')&&(!r.bodyCaptureSucceeded||!r.viewClaimed)){stop(r,'operation_denied');fail('operation_denied');}
    if(operation==='body_capture')r.bodyCaptureAttempted=true;
    if(r.step)fail('busy');if(r.used>=MAX_ACTIONS){stop(r,'limit_exhausted');fail('limit_exhausted');}
    const token=Object.freeze({});const step={token,operation,done:null,resolve:null};step.done=new Promise(resolve=>{step.resolve=resolve;});
    r.step=step;r.used++;
    try {await audit(r,'reserved',operation);return token;}
    catch(e){if(r.step===step){r.step=null;step.resolve();}finish(r);throw e;}
  }
  async function settleAction(owner,token,io) {
    const r=own(owner),step=r.step;
    if(!step||step.token!==token||step.settling){stop(r,'step_invalid');fail('step_invalid');}
    step.settling=true;
    const valid=wire.exact(io,Object.keys(zeros()))&&['readBytes','physicalReadUpperBound','readCalls','openAttempts'].every(k=>Number.isSafeInteger(io[k])&&io[k]>=r.io[k])
      &&io.readBytes<=limits.physicalBytes&&io.physicalReadUpperBound<=limits.physicalBytes&&io.physicalReadUpperBound>=io.readBytes
      &&io.readCalls<=524288&&io.openAttempts<=512&&typeof io.readBytesUnknown==='boolean'&&(!r.io.readBytesUnknown||io.readBytesUnknown);
    if(!valid){r.io.readBytesUnknown=true;r.io.physicalReadUpperBound=limits.physicalBytes;stop(r,'io_invalid');}
    else {const viewUnchanged=viewMode&&step.operation.startsWith('view_')&&Object.keys(zeros()).every(k=>io[k]===r.io[k]);
      r.io={...io};if(io.readBytesUnknown)r.io.physicalReadUpperBound=limits.physicalBytes;
      if(io.readBytesUnknown)stop(r,bodyMode&&step.operation==='body_capture'?'source_unavailable':'body_not_authorized');
      else if(io.readBytes&&!(bodyMode&&step.operation==='body_capture'&&r.bodyGrantConsumed)&&!viewUnchanged)stop(r,'body_not_authorized');
      if(viewMode&&step.operation.startsWith('view_')&&!viewUnchanged)stop(r,'io_invalid');}
    try {await audit(r,r.reason?'withheld':'settled',step.operation,true);}finally{r.step=null;step.resolve();finish(r);}
    if(!valid)fail('io_invalid');if(r.reason)fail(r.reason);
    if(step.operation==='body_capture')r.bodyCaptureSucceeded=true;return state(owner);
  }
  async function selectScope(owner,event) {
    const r=own(owner);guard(r,event);if(r.selectionAttempted)fail('selection_replayed');r.selectionAttempted=true;
    const step=await reserve(owner,'select_scope',true);
    try {
      r.phase='choosing';
      const selected=await wait(r,()=>chooseSource(Object.freeze({signal:r.abort.signal,expiresAtMs:r.expiresAtMs,maxFiles:limits.files})));
      if(wire.exact(selected,['cancelled'])&&selected.cancelled===true){stop(r,'selection_cancelled');fail('selection_cancelled');}
      if(!wire.exact(selected,['rootPath','relativeFiles'])||!contract.rootAllowed(selected.rootPath,denied)){stop(r,'selection_invalid');fail('selection_invalid');}
      const rootPath=selected.rootPath;
      let files;try{files=contract.freezeFiles(selected.relativeFiles,limits);}catch{stop(r,'selection_invalid');fail('selection_invalid');}
      const scopeDigest=crypto.createHash('sha256').update(wire.encode({contractVersion:contract.VERSION,rootPath,relativeFiles:files,runId:r.runId,
        policyRevision,recipientRevision,expiresAtMs:r.expiresAtMs})).digest('hex');
      r.phase='confirming_metadata';
      const consent=await wait(r,()=>confirmMetadata(Object.freeze({rootPath,relativeFiles:files,scopeDigest,
        contractVersion:contract.VERSION,expiresAtMs:r.expiresAtMs,signal:r.abort.signal})));
      if(!wire.exact(consent,['accepted','contractVersion','scopeDigest'])||typeof consent.accepted!=='boolean'||consent.contractVersion!==contract.VERSION||consent.scopeDigest!==scopeDigest){stop(r,'consent_invalid');fail('consent_invalid');}
      if(!consent.accepted){stop(r,'metadata_denied');fail('metadata_denied');}
      r.scopeDigest=scopeDigest;guard(r,event);
      const scope=Object.freeze({});SCOPES.set(scope,{row:r,rootPath,relativeFiles:files});r.scope=scope;r.phase='metadata_scope_ready';
      await settleAction(owner,step,r.io);return scope;
    } catch(e) {
      stop(r,e.code);
      if(r.step?.token===step){try{await settleAction(owner,step,r.io);}catch{/* original fixed stop reason */}}
      throw e;
    }
  }
  function consumeMetadataScope(owner,scope) {
    const r=own(owner),data=SCOPES.get(scope),matches=r.scope===scope&&data?.row===r;
    if(r.scope)SCOPES.delete(r.scope);r.scope=null;
    if(!matches||r.scopeConsumed){stop(r,'scope_invalid');fail('scope_invalid');}
    guard(r);r.scopeConsumed=true;
    if(bodyMode)r.privateScope=data;
    return Object.freeze({version:SCOPE_VERSION,contractVersion:contract.VERSION,bootRef,runId:r.runId,documentRef,generation:1,policyRevision,recipientRevision,
      expiresAtMs:r.expiresAtMs,scopeDigest:r.scopeDigest,rootPath:data.rootPath,relativeFiles:data.relativeFiles,
      limits,modelSlots:0,readBodyAllowed:false}); // main-private R2 handoff only, never an IPC reply
  }
  async function requestBodyConsent(owner,source,reviewTicket){
    const r=own(owner);guard(r);if(!bodyMode||!r.scopeConsumed||r.bodyConsentAttempted){stop(r,'body_grant_invalid');fail('body_grant_invalid');}r.bodyConsentAttempted=true;
    try{await require('./project-read-body-review').takeBodyReview({ticket:reviewTicket,parent:api,owner,source});guard(r);}
    catch{stop(r,'body_grant_invalid');fail(r.reason);}
    const view=require('./project-read-selected-metadata-port').heldMetadataView(source,api,owner);
    if(!view.bodyCapable||view.scopeDigest!==r.scopeDigest||view.expiresAtMs!==r.expiresAtMs)fail('body_grant_invalid');
    r.bodySource=source;r.bodyBinding=Object.freeze({sourceRef:view.sourceRef,runId:r.runId,scopeDigest:r.scopeDigest,
      metadataDigest:view.metadata.digest,expiresAtMs:r.expiresAtMs,policyRevision,recipientRevision,generation:1});
    r.bodyDigest=crypto.createHash('sha256').update(wire.encode(r.bodyBinding)).digest('hex');
    const step=await reserve(owner,'body_consent',true);
    try{
      const decision=await wait(r,()=>options.confirmBody(Object.freeze({version:bodyContract.VERSION,bodyDigest:r.bodyDigest,
        metadataDigest:view.metadata.digest,manifest:view.metadata.manifest,rootPath:r.privateScope.rootPath,
        expiresAtMs:r.expiresAtMs,signal:r.abort.signal})));
      if(!wire.exact(decision,['accepted','version','bodyDigest'])||typeof decision.accepted!=='boolean'
        ||decision.version!==bodyContract.VERSION||decision.bodyDigest!==r.bodyDigest){stop(r,'consent_invalid');fail('consent_invalid');}
      if(!decision.accepted){stop(r,'body_denied');fail('body_denied');}
      const grant=Object.freeze({});BODY_GRANTS.set(grant,{row:r,source});r.bodyGrant=grant;
      await settleAction(owner,step,r.io);return grant;
    }catch(e){stop(r,e.code);if(r.step?.token===step)try{await settleAction(owner,step,r.io);}catch{/* original reason */}throw e;}
  }
  function consumeBodyGrant(owner,grant,source){
    const r=own(owner),data=BODY_GRANTS.get(grant);if(r.bodyGrant)BODY_GRANTS.delete(r.bodyGrant);r.bodyGrant=null;
    if(!bodyMode||!data||data.row!==r||data.source!==source||r.bodySource!==source||r.bodyGrantConsumed){stop(r,'body_grant_invalid');fail('body_grant_invalid');}
    guard(r);const view=require('./project-read-selected-metadata-port').heldMetadataView(source,api,owner);
    if(view.metadata.digest!==r.bodyBinding.metadataDigest||view.sourceRef!==r.bodyBinding.sourceRef){stop(r,'body_grant_invalid');fail('body_grant_invalid');}
    r.bodyGrantConsumed=true;return Object.freeze({version:bodyContract.PERMIT,...r.bodyBinding,bodyDigest:r.bodyDigest,modelSlots:0,readBodyAllowed:true});
  }
  function retainResource(owner,kind,completion) {
    const r=own(owner);guard(r);
    if(!['backend','native','audit'].includes(kind)||!(completion instanceof Promise))fail('resource_invalid');
    if(r.resourceKinds.has(kind)) {
      // A late duplicate may already own work: observe it, revoke, and retain
      // uncertainty rather than releasing the slot as if nothing was started.
      r.unknown=true;track(r,completion,true);stop(r,'resource_unknown');fail('resource_invalid');
    }
    r.resourceKinds.add(kind);
    track(r,completion,true);return true;
  }
  function claimBodyView(owner,capture){
    const r=own(owner);guard(r);
    if(!viewMode||!r.bodyCaptureSucceeded||r.viewClaimed){stop(r,'operation_denied');fail('operation_denied');}
    r.viewClaimed=true;
    try{
      const entries=require('./project-read-selected-metadata-port').consumeCapturedBody(capture,api,owner);
      return {entries,binding:Object.freeze({runId:r.runId,parentRef:documentRef,rootRef:id(),rootVersion:'selected-copy-captured-v1',recipientVersion:recipientRevision,generation:1}),
        deadline:r.deadline/1000,expiresAtMs:r.expiresAtMs,clock:()=>clock.mono()/1000,wall:()=>clock.wall()/1000};
    }catch(e){stop(r,'source_unavailable');throw e;}
  }
  function retainAuditForRecord(record,completion,onFailure) {
    const data=AUDIT_RECORDS.get(record),r=row;
    if(!data||data.host!==privateHost||data.row!==r||record.stage!=='accepted'||record.sequence!==1
      ||!(completion instanceof Promise)||r.resourceKinds.has('audit')
      ||onFailure!==undefined&&(!viewMode||typeof onFailure!=='function'))fail('resource_invalid');
    r.auditClose=onFailure||null;
    r.resourceKinds.add('audit');track(r,completion,true,'terminal-audit');return true;
  }
  function cancel(owner) {const r=own(owner);stop(r,'cancelled');return state(owner);}
  function dispose(reason='released') {
    closed=true;if(row)stop(row,reason);
    for(const [p,n,f] of listeners.splice(0))try{p.removeListener(n,f);}catch{listenerFailure=true;}
    if(row)finish(row);else releaseSlot();return state();
  }
  async function settled() {
    for(;;){const jobs=row?[...row.jobs].map(t=>t.promise).filter(Boolean):[];
      if(row?.step)jobs.push(row.step.done);
      if(!jobs.length)return state();await Promise.allSettled(jobs);
    }
  }
  function listen(p,n,f){listeners.push([p,n,f]);p.on(n,f);}
  try {
    listen(window,'hide',()=>stop(row,'hidden'));listen(window,'closed',()=>dispose('owner_gone'));
    listen(contents,'did-start-navigation',(_e,_url,_inPlace,main)=>{if(main!==false)stop(row,'document_changed');});
    listen(contents,'render-process-gone',()=>stop(row,'owner_gone'));listen(contents,'destroyed',()=>dispose('owner_gone'));
    listen(backend,'close',()=>stop(row,'owner_gone'));listen(backend,'error',()=>stop(row,'owner_gone'));
    listen(powerMonitor,'lock-screen',()=>{locked=true;stop(row,'locked');});listen(powerMonitor,'unlock-screen',()=>{locked=false;});
    listen(app,'before-quit',()=>dispose('quitting'));
  } catch {listenerFailure=true;dispose('host_failed');fail('lifecycle_invalid');}
  const api=Object.freeze({descriptor:()=>Object.freeze({intentVersion,documentRef,operation:'read-local-copy',metadataOnly:!bodyMode,modelSlots:0}),
    begin,state,selectScope,consumeMetadataScope,reserveAction:(owner,operation)=>reserve(owner,operation),settleAction,retainResource,retainAuditForRecord,cancel,dispose,settled,
    ...(bodyMode?{requestBodyConsent,consumeBodyGrant}:{}),...(viewMode?{claimBodyView,checkView:owner=>{const r=own(owner);guard(r);if(!r.viewClaimed)fail('operation_denied');return state(owner);}}:{}),signal:owner=>own(owner).abort.signal});
  SELECTION_CONTEXTS.set(api,(owner,event)=>{
    const r=own(owner);guard(r,event);
    if(!['active','choosing'].includes(r.phase)||r.scopeConsumed)fail('selection_invalid');
    return Object.freeze({documentRef,phase:r.phase,signal:r.abort.signal,expiresAtMs:r.expiresAtMs,
      policyRevision,recipientRevision,contractVersion:contract.VERSION,deniedRoots:denied});
  }); // main-private observation only: no scope, action, new deadline or body grant
  PARENTS.add(api);if(bodyMode)BODY_PARENTS.add(api);if(viewMode)VIEW_PARENTS.add(api);PARENT_HOSTS.set(api,privateHost);return api;
}
module.exports=Object.freeze({createLocalCopyParent,isLocalCopyParent:value=>PARENTS.has(value),
  sourceSelectionContext:(parent,owner,event)=>{
    const check=SELECTION_CONTEXTS.get(parent);if(!check)fail('owner_invalid');return check(owner,event);
  },
  isBodyCopyParent:value=>BODY_PARENTS.has(value),
  isBodyViewParent:value=>VIEW_PARENTS.has(value),
  isLocalCopyAuditRecord:(parent,record)=>PARENTS.has(parent)&&AUDIT_RECORDS.get(record)?.host===PARENT_HOSTS.get(parent),VERSION,SCOPE_VERSION,LIFETIME_MS,MAX_ACTIONS});
