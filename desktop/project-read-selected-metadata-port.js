'use strict';
// Main-private R2-A. Never accepts a caller pathname/DTO/command or synthetic parent.
const {spawn}=require('node:child_process'),path=require('node:path'),crypto=require('node:crypto');
const parentAPI=require('./project-read-local-parent'),wire=require('./local-code-channel');
const contract=require('./project-read-copy-contract');
const {installedProjectPython}=require('./project-read-native-port');
const bodyContract=require('./project-read-body-contract');
const ROOT=path.resolve(__dirname,'..'),SCRIPT=path.join(ROOT,'scripts/fixtures/project-read-selected-metadata-worker.py');
const VERSION='selected-copy-metadata-pipe-v1';
const HELD_VERSION='selected-copy-held-metadata-pipe-v1',HELD=new WeakMap(),CAPTURED=new WeakMap();
const token=()=>crypto.randomBytes(24).toString('hex');
function fail(code='metadata_transport_failed'){const e=new Error(code);e.code=code;throw e;}
function createPort(options={},held=false,body=false) {
  const enabled=options.enabled??false;if(typeof enabled!=='boolean')fail('configuration_invalid');if(!enabled)return null;
  if(!wire.exact(options,['enabled','parent','owner','scope'])||!parentAPI.isLocalCopyParent(options.parent))fail('parent_invalid');
  if(parentAPI.isBodyCopyParent(options.parent)!==body)fail('parent_invalid');
  const {parent,owner,scope}=options;
  const binding=parent.consumeMetadataScope(owner,scope),signal=parent.signal(owner),python=installedProjectPython();
  const protocolVersion=body?'selected-copy-body-pipe-v1':held?HELD_VERSION:VERSION,sourceRef=token();let preparedValue=null,verifying=false,captureAttempted=false;
  const nonce=token();let child=null,pending=null,buffer=Buffer.alloc(0),seq=0,started=false,closing=null,exited=false;
  let exitCode=null,exitSignal=null,closeAck=false,forced=false,error=null,last=null,stderrBytes=0,timer=null,step=null;
  let exitResolve,proofResolve;const exit=new Promise(r=>{exitResolve=r;}),proof=new Promise(r=>{proofResolve=r;});
  const listeners=[];
  const on=(target,name,fn)=>{listeners.push([target,name,fn]);target.on(name,fn);};
  const retireListeners=()=>{for(const [target,name,fn] of listeners.splice(0))target.removeListener(name,fn);};
  parent.retainResource(owner,'native',proof); // before any spawn; retirement proof from this exact child
  const io=()=>({readBytes:last?.state?.readBytes||0,physicalReadUpperBound:last?.state?.physicalReadUpperBound||0,readCalls:last?.state?.readCalls||0,openAttempts:last?.state?.openAttempts||0,readBytesUnknown:last?.state?.readBytesUnknown||false});
  function live(){const s=parent.state(owner);if(signal.aborted||s.reason!=='none')fail(s.reason);return s;}
  function state(){return Object.freeze({attempted:started,started:Boolean(child),pid:child?.pid||null,exited,exitCode,exitSignal,closeAcknowledged:closeAck,forced,error,
    cleanup:!child?(closing?'complete':'held'):!exited?'pending':closeAck&&exitCode===0&&!error?'complete':'unknown',
    pending:Boolean(pending),stderrBytes,lastState:last?.state||null,heldMetadata:held&&Boolean(preparedValue)&&!closing&&!exited,
    metadataOnly:!body,bodyReads:last?.state?.readCalls||0,listeners:listeners.length,productionReady:false});}
  function send(op,extra={}) {
    if(!child||exited||pending||closing&&op!=='close')fail();if(op!=='close')live();
    const requestId=token(),sequence=++seq;
    const request={version:protocolVersion,nonce,requestId,sequence,op,...extra};
    const promise=new Promise((resolve,reject)=>{pending={requestId,sequence,resolve,reject};
      child.stdin.write(Buffer.concat([wire.encode(request),Buffer.from('\n')]),e=>{
        if(e&&pending?.requestId===requestId){pending=null;error||='stdin_failed';reject(Error('metadata_transport_failed'));}
      });
    });
    if(pending)pending.promise=promise;return promise;
  }
  function abort(){if(child&&!exited&&!closing&&!child.stdin.destroyed&&!child.stdin.writableEnded)
    child.stdin.write(Buffer.concat([wire.encode({version:protocolVersion,nonce,cancel:true}),Buffer.from('\n')]));
    if(held&&!closing)queueMicrotask(()=>{void close();});}
  function start() {
    live();child=spawn(python,['-I','-S','-B',body?path.join(ROOT,'scripts/fixtures/project-read-selected-body-worker.py'):SCRIPT,body?'--private-selected-body':held?'--private-selected-held-metadata':'--private-selected-metadata'],{cwd:ROOT,windowsHide:true,
      env:Object.fromEntries(['SystemRoot','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),stdio:['pipe','pipe','pipe']});
    on(child.stdin,'error',()=>{error||='stdin_failed';});
    on(child,'error',()=>{error||='spawn_failed';});
    on(child,'close',(code,osSignal)=>{exited=true;exitCode=code;exitSignal=osSignal;clearTimeout(timer);signal.removeEventListener('abort',abort);retireListeners();
      if(pending){const p=pending;pending=null;p.reject(Error('metadata_transport_failed'));}exitResolve();});
    on(child.stderr,'data',d=>{stderrBytes+=d.length;if(stderrBytes>16384){error='stderr_limit';child.kill();}});
    on(child.stdout,'data',d=>{
      buffer=Buffer.concat([buffer,d]);if(buffer.length>(body?400001:65537)){error='reply_limit';child.kill();return;}
      const at=buffer.indexOf(10);if(at<0)return;
      try {
        const v=body?bodyContract.decodeBodyReply(buffer.subarray(0,at)):wire.decode(buffer.subarray(0,at));buffer=buffer.subarray(at+1);
        if(!pending||buffer.length||!wire.exact(v,['version','nonce','requestId','sequence','pid','runId','scopeDigest','ok','code','result','state'])
          ||v.version!==protocolVersion||v.nonce!==nonce||v.requestId!==pending.requestId||v.sequence!==pending.sequence||v.pid!==child.pid
          ||v.runId!==binding.runId||v.scopeDigest!==binding.scopeDigest||typeof v.ok!=='boolean'
          ||!['selected_seed','selected_metadata','selected_closed','close_unknown','protocol_invalid',
            'request_replayed','source_unavailable','cancelled','expired','open_denied','object_unsupported','capture_limit',
            'volume_changed','metadata_unavailable','platform_unsupported','open_limit','open_uncertain','clock_invalid','identity_changed','metadata_limit',
            ...(held?['selected_metadata_verified']:[]),...(body?['body_authorized','selected_body','approval_invalid','encoding_denied','content_withheld','short_read','read_limit','read_count_unknown']:[])].includes(v.code)
          ||!wire.exact(v.state,['readBytes','readCalls','physicalReadUpperBound','readBytesUnknown','openAttempts','nativeMetadataCalls','ownedHandles','cleanup','metadataOnly','productionReady'])
          ||!['readBytes','readCalls','physicalReadUpperBound'].every(k=>Number.isSafeInteger(v.state[k])&&v.state[k]>=0&&v.state[k]<=524288)
          ||typeof v.state.readBytesUnknown!=='boolean'||v.state.physicalReadUpperBound<v.state.readBytes
          ||!body&&(v.state.readBytes!==0||v.state.readCalls!==0||v.state.physicalReadUpperBound!==0||v.state.readBytesUnknown!==false)
          ||v.state.metadataOnly!==!body||v.state.productionReady!==false
          ||!['openAttempts','nativeMetadataCalls','ownedHandles'].every(k=>Number.isSafeInteger(v.state[k])&&v.state[k]>=0&&v.state[k]<=(k==='nativeMetadataCalls'?(held?4096:1024):512))
          ||!['complete','pending','unknown'].includes(v.state.cleanup)
          ||last&&['openAttempts','nativeMetadataCalls','readBytes','readCalls','physicalReadUpperBound','readBytesUnknown'].some(k=>v.state[k]<last.state[k]))fail();
        last=v;const p=pending;pending=null;p.resolve(v);
      }catch{error='reply_invalid';child.kill();}
    });
    signal.addEventListener('abort',abort,{once:true});
    timer=setTimeout(()=>{forced=true;error||='deadline';abort();child.kill();},Math.max(1,Math.min(binding.expiresAtMs-Date.now(),parent.state(owner).deadline-performance.now())));
  }
  async function close() {
    if(closing)return closing;
    closing=(async()=>{
      if(!child){started=true;proofResolve({closed:true});return state();}
      const killTimer=setTimeout(()=>{if(!exited){forced=true;error||='close_timeout';child.kill();}},1000);
      try {
        // Do not race a close frame against an outstanding request. A lost reply
        // is bounded by this cleanup timer; no new read or original-budget reset.
        if(pending)await Promise.race([exit,pending.promise.catch(()=>{})]);
        if(!exited&&!pending){const p=send('close');child.stdin.end();const r=await p;
          closeAck=r.ok&&r.code==='selected_closed'&&r.result===null&&r.state.cleanup==='complete'&&r.state.ownedHandles===0;}
        if(!exited){child.stdin.end();await exit;}
      }catch{error||='close_unacknowledged';if(!exited){child.kill();await exit;}}
      finally{clearTimeout(killTimer);await exit;preparedValue=null;proofResolve({closed:closeAck&&exitCode===0&&!error});}
      return state();
    })();return closing;
  }
  async function readMetadata() {
    if(started||closing)fail('request_replayed');started=true;let output=null,failed=null;
    const base=parent.state(owner).io;
    try {
      step=await parent.reserveAction(owner,'metadata');live();start();
      const s=live(),sentAtMs=Date.now(),remainingMs=Math.floor(Math.min(binding.expiresAtMs-sentAtMs,s.deadline-performance.now()));
      const seeded=await send('seed',{ownerPid:process.pid,scope:binding,remainingMs,sentAtMs,...(body?{sourceRef,profileVersion:bodyContract.VERSION}:{})});
      if(!seeded.ok||seeded.code!=='selected_seed'||seeded.result!==null)fail();live();
      const prepared=await send('prepare');if(!prepared.ok||prepared.code!=='selected_metadata')fail(prepared.code);live();
      output=contract.freezeManifest(prepared.result,binding.relativeFiles,binding.limits);if(held)preparedValue=output;
    }catch(e){failed=e.code||'metadata_transport_failed';parent.dispose('source_unavailable');}
    finally {
      if(!held||failed)await close();
      if(step){const counts=io();counts.openAttempts+=base.openAttempts;
        if(child&&(error||(!held||failed)&&!closeAck)){counts.readBytesUnknown=true;counts.physicalReadUpperBound=binding.limits.physicalBytes;}
        try{await parent.settleAction(owner,step,counts);}catch(e){failed||=e.code||'metadata_transport_failed';}}
    }
    if(failed){if(held)await close();fail(failed);}live();if(!held&&state().cleanup!=='complete')fail();return output;
  }
  async function revalidateMetadata(){
    if(!held||!preparedValue||closing||exited)fail('held_source_invalid');if(verifying)fail('busy');verifying=true;
    let activeStep=null,failure=null;const base=parent.state(owner).io;
    try{live();activeStep=await parent.reserveAction(owner,'metadata');const r=await send('verify');
      if(!r.ok||r.code!=='selected_metadata_verified')fail(r.code);live();
      const checked=contract.freezeManifest(r.result,binding.relativeFiles,binding.limits);if(checked.digest!==preparedValue.digest)fail('identity_changed');
    }catch(e){failure=e.code||'metadata_transport_failed';parent.dispose('source_unavailable');await close();}
    finally{if(activeStep){const counts=io();counts.openAttempts=base.openAttempts;
      if(error){counts.readBytesUnknown=true;counts.physicalReadUpperBound=binding.limits.physicalBytes;}
      try{await parent.settleAction(owner,activeStep,counts);}catch(e){failure||=e.code||'metadata_transport_failed';}}
      verifying=false;}
    if(failure)fail(failure);live();return preparedValue;
  }
  async function capture(grant){
    if(!body||!preparedValue||closing||captureAttempted)fail('body_grant_invalid');captureAttempted=true;
    let activeStep=null,result=null,failure=null,dispatched=false;const expected=preparedValue;
    try{
      const permit=parent.consumeBodyGrant(owner,grant,port);activeStep=await parent.reserveAction(owner,'body_capture');
      const auth=await send('authorize',{grant:permit});if(!auth.ok||auth.code!=='body_authorized'||!wire.exact(auth.result,['approvalRef'])
        ||typeof auth.result.approvalRef!=='string'||!/^[a-f0-9]{48}$/.test(auth.result.approvalRef))fail(auth.code);
      live();dispatched=true;const reply=await send('capture',{approvalRef:auth.result.approvalRef});
      if(!reply.ok||reply.code!=='selected_body'||!Array.isArray(reply.result)||reply.result.length!==expected.manifest.files.length)fail(reply.code);
      const names=new Set();let bytes=0;
      result=Object.freeze(reply.result.map(item=>{if(!wire.exact(item,['relative','data','sha256'])||typeof item.data!=='string')fail('body_reply_invalid');
        const meta=expected.manifest.files.find(f=>f.relative===item.relative);if(!meta||names.has(item.relative))fail('body_reply_invalid');names.add(item.relative);
        const data=Buffer.from(item.data,'base64');bytes+=data.length;if(data.toString('base64')!==item.data||data.length!==meta.byteCount
          ||crypto.createHash('sha256').update(data).digest('hex')!==item.sha256||bytes>binding.limits.captureBytes)fail('body_reply_invalid');
        return Object.freeze({relative:item.relative,bytes:data,sha256:item.sha256});}));
      if(last.state.readBytes!==bytes||last.state.readBytesUnknown)fail('body_reply_invalid');live();
    }catch(e){failure=e.code||'source_unavailable';parent.dispose('source_unavailable');}
    finally{await close();if(activeStep){const counts=io();
      if(dispatched&&(error||!closeAck)){counts.readBytesUnknown=true;counts.physicalReadUpperBound=binding.limits.physicalBytes;}
      try{await parent.settleAction(owner,activeStep,counts);}catch(e){failure||=e.code||'source_unavailable';}}}
    if(failure)fail(failure);live();if(state().cleanup!=='complete')fail('source_unavailable');
    if(parentAPI.isBodyViewParent(parent)){
      const revoke=()=>CAPTURED.delete(result);
      CAPTURED.set(result,{parent,owner,signal,revoke,entries:result.map(f=>({path:f.relative,kind:'file',bytes:Buffer.from(f.bytes)}))});
      signal.addEventListener('abort',revoke,{once:true});if(signal.aborted)revoke();
    }
    return result;
  }
  const port=Object.freeze({readMetadata,...(held?{revalidateMetadata}:{}),...(body?{capture}:{}),close,state});
  if(held)HELD.set(port,{parent,owner,view:()=>{live();if(!preparedValue||closing||exited)fail('held_source_invalid');
    return Object.freeze({sourceRef,runId:binding.runId,scopeDigest:binding.scopeDigest,expiresAtMs:binding.expiresAtMs,
      policyRevision:binding.policyRevision,recipientRevision:binding.recipientRevision,generation:binding.generation,
      metadata:preparedValue,bodyCapable:body,authorizesBodyRead:false,modelSlots:0});}});
  return port;
}
module.exports=Object.freeze({createSelectedMetadataPort:options=>createPort(options,false),createHeldMetadataPort:options=>createPort(options,true),
  createSelectedBodyPort:options=>createPort(options,true,true),
  consumeCapturedBody:(capture,parent,owner)=>{const row=CAPTURED.get(capture);if(row){CAPTURED.delete(capture);row.signal.removeEventListener('abort',row.revoke);}
    if(!row||row.parent!==parent||row.owner!==owner||!parentAPI.isBodyViewParent(parent))fail('captured_source_invalid');return row.entries;},
  heldMetadataView:(port,parent,owner)=>{const row=HELD.get(port);if(!row||row.parent!==parent||row.owner!==owner)fail('held_source_invalid');return row.view();},VERSION,HELD_VERSION});
