'use strict';
// Default-off source candidate, own fixed audit cache only. Not ordinary startup.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const wire=require('./local-code-channel'),parents=require('./project-read-local-parent');
const {installedProjectPython}=require('./project-read-native-port');
const bodyContract=require('./project-read-body-contract');
const viewContract=require('./project-read-view-contract');
const ROOT=path.resolve(__dirname,'..'),VERSION='local-copy-audit-pipe-v1',CAPACITY=94208;
const token=()=>crypto.randomBytes(24).toString('hex'),hash=x=>crypto.createHash('sha256').update(x).digest('hex');
function fail(){const e=new Error('copy_audit_failed');e.code='copy_audit_failed';throw e;}
async function createCopyAuditPort(options={}) {
  const enabled=options.enabled??false;if(typeof enabled!=='boolean')fail();if(!enabled)return null;
  const bodyMode=Object.hasOwn(options,'bodyProfile');
  const viewMode=Object.hasOwn(options,'viewProfile');
  if(!wire.exact(options,viewMode?['enabled','bodyProfile','viewProfile']:bodyMode?['enabled','bodyProfile']:['enabled'])||bodyMode&&!bodyContract.isBodyReadProfile(options.bodyProfile)
    ||viewMode&&(!viewContract.isBodyViewProfile(options.viewProfile)||viewContract.bodyProfile(options.viewProfile)!==options.bodyProfile))fail();
  const protocolVersion=viewMode?viewContract.PIPE:bodyMode?'local-copy-body-audit-pipe-v1':VERSION,auditVersion=viewMode?viewContract.AUDIT:bodyMode?'local-copy-body-audit-v1':'local-copy-audit-v1';
  const cache=path.join(ROOT,'.runtime-cache');fs.mkdirSync(cache,{recursive:true});
  if(fs.lstatSync(cache).isSymbolicLink()||fs.realpathSync(cache)!==cache)fail();
  const stage=fs.mkdtempSync(path.join(cache,'project-copy-audit-')),nonce=token();
  const child=spawn(installedProjectPython(),['-I','-S','-B',path.join(ROOT,'scripts/fixtures/project-read-copy-audit-worker.py'),viewMode?'--private-copy-view-audit':bodyMode?'--private-copy-body-audit':'--private-copy-audit'],
    {cwd:ROOT,windowsHide:true,env:Object.fromEntries(['SystemRoot','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),stdio:['pipe','pipe','pipe']});
  let parent=null,bound=false,registered=false,runId=null,sequence=-1,records=0,bytes=0,expectedData=Buffer.alloc(0),last=null;
  let pending=null,buffer=Buffer.alloc(0),exited=false,exitCode=null,exitSignal=null,failed=false,closeAck=false,closing=null,stderrBytes=0,forced=false;
  let diagnostic=null,diagnosticBytes=Buffer.alloc(0);
  let exitResolve,proofResolve;const exit=new Promise(r=>{exitResolve=r;}),proof=new Promise(r=>{proofResolve=r;});
  const listeners=[];
  const on=(target,name,fn)=>{listeners.push([target,name,fn]);target.on(name,fn);};
  const retireListeners=()=>{for(const [target,name,fn] of listeners.splice(0))target.removeListener(name,fn);};
  let timer=setTimeout(()=>abort(),5000);
  const emptyHash=hash(Buffer.alloc(0));
  function status(){return Object.freeze({started:true,pid:child.pid||null,exited,exitCode,exitSignal,failed,forced,closeAcknowledged:closeAck,
    bound,registered,records,committedBytes:bytes,fileSha256:hash(expectedData),native:last?.status||null,
    cleanup:!exited?'pending':closeAck&&exitCode===0?'complete':'unknown',pending:Boolean(pending),stderrBytes,
    terminalVerified:Boolean(last?.status?.terminal)&&closeAck&&exitCode===0&&!failed,listeners:listeners.length,productionReady:false,...(viewMode?{diagnostic}:{} )});}
  function abort(){failed=true;forced=true;if(pending){const p=pending;pending=null;clearTimeout(p.timer);p.reject(Error('copy_audit_failed'));}if(!exited)child.kill();}
  on(child.stdin,'error',()=>{failed=true;});on(child,'error',()=>{failed=true;});
  on(child,'close',(code,signal)=>{exited=true;exitCode=code;exitSignal=signal;clearTimeout(timer);retireListeners();
    if(pending){const p=pending;pending=null;clearTimeout(p.timer);p.reject(Error('copy_audit_failed'));}
    if(!closing){failed=true;proofResolve({closed:false});}exitResolve();});
  on(child.stderr,'data',d=>{stderrBytes+=d.length;if(stderrBytes>16384)abort();
    if(viewMode&&diagnosticBytes.length+d.length<=256){diagnosticBytes=Buffer.concat([diagnosticBytes,d]);
      try{const v=JSON.parse(diagnosticBytes.toString('utf8'));if(wire.exact(v,['code','remainingMs'])&&['initial_deadline_invalid','initial_deadline_clamped'].includes(v.code)&&Number.isSafeInteger(v.remainingMs))diagnostic=Object.freeze(v);}catch{/* bounded diagnostic only */}}});
  on(child.stdout,'data',d=>{
    buffer=Buffer.concat([buffer,d]);if(buffer.length>65537){abort();return;}
    const at=buffer.indexOf(10);if(at<0)return;
    try {
      const value=wire.decode(buffer.subarray(0,at));buffer=buffer.subarray(at+1);
      if(!pending||buffer.length||!wire.exact(value,['version','nonce','requestId','sequence','pid','ok','code','ack','status'])
        ||value.version!==protocolVersion||value.nonce!==nonce||value.requestId!==pending.requestId||value.sequence!==pending.sequence||value.pid!==child.pid
        ||typeof value.ok!=='boolean'||!['ready','committed','closed','close_unknown','audit_failed'].includes(value.code)
        ||!wire.exact(value.status,['records','committedBytes','sha256','failed','closed','terminal','ownedHandles','cleanup','capacity','productionReady'])
        ||!Number.isSafeInteger(value.status.records)||value.status.records<records||value.status.records>92
        ||!Number.isSafeInteger(value.status.committedBytes)||value.status.committedBytes<bytes||value.status.committedBytes>CAPACITY
        ||!Number.isSafeInteger(value.status.ownedHandles)||value.status.ownedHandles<0||value.status.ownedHandles>64
        ||!['failed','closed','terminal'].every(k=>typeof value.status[k]==='boolean')
        ||!['pending','complete','unknown'].includes(value.status.cleanup)||value.status.capacity!==CAPACITY||value.status.productionReady!==false
        ||typeof value.status.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.status.sha256))fail();
      last=value;const p=pending;pending=null;clearTimeout(p.timer);p.resolve(value);
    }catch{abort();}
  });
  function rpc(op,extra={}) {
    if(exited||pending||closing&&op!=='close')fail();const requestId=token(),seq=++sequence;
    return new Promise((resolve,reject)=>{pending={requestId,sequence:seq,resolve,reject,timer:setTimeout(abort,1500)};
      child.stdin.write(Buffer.concat([wire.encode({version:protocolVersion,nonce,requestId,sequence:seq,op,...extra}),Buffer.from('\n')]),e=>{if(e)abort();});
    });
  }
  async function close() {
    if(closing)return closing;
    closing=(async()=>{
      const t=setTimeout(abort,1800);
      try {
        if(pending)fail();
        if(!exited){const reply=await rpc('close');
          closeAck=reply.ok&&reply.code==='closed'&&reply.ack===null&&reply.status.closed&&reply.status.cleanup==='complete'
            &&reply.status.ownedHandles===0&&reply.status.records===records&&reply.status.committedBytes===bytes&&reply.status.sha256===hash(expectedData);
          if(!closeAck)failed=true;child.stdin.end();await exit;}
      }catch{failed=true;abort();await exit;}
      finally{clearTimeout(t);clearTimeout(timer);proofResolve({closed:closeAck&&exitCode===0});}
      return status();
    })();return closing;
  }
  async function append(record) {
    if(!bound||failed||closing||!parents.isLocalCopyAuditRecord(parent,record))fail();
    if(!registered){if(record.stage!=='accepted'||record.sequence!==1)fail();
      parent.retainAuditForRecord(record,proof,...(viewMode?[()=>close()]:[]));registered=true;runId=record.runId;
      clearTimeout(timer);timer=setTimeout(abort,Math.max(1,record.expiresAtMs-Date.now()+1000));}
    if(record.runId!==runId||record.sequence!==records+1||records>=92)fail();
    const line=Buffer.concat([wire.encode({auditVersion,previousHash:hash(expectedData),record}),Buffer.from('\n')]);
    if(line.length>1024||bytes+line.length>CAPACITY)fail();
    try {
      const r=await rpc('append',{record}),expected=Buffer.concat([expectedData,line]);
      if(!r.ok||r.code!=='committed'||r.status.failed||r.status.closed||r.status.records!==records+1
        ||r.status.committedBytes!==expected.length||r.status.sha256!==hash(expected)
        ||!wire.exact(r.ack,['version','runId','sequence','digest'])||r.ack.version!=='local-copy-parent-ack-v1'
        ||r.ack.runId!==runId||r.ack.sequence!==record.sequence||r.ack.digest!==hash(wire.encode(record)))fail();
      records++;bytes=expected.length;expectedData=expected;
      if(record.stage==='closing'){await close();if(!status().terminalVerified)fail();}
      return r.ack;
    }catch{failed=true;await close();fail();}
  }
  try {const ready=await rpc('init',{hostPath:stage,ownerPid:process.pid});
    if(!ready.ok||ready.code!=='ready'||ready.ack!==null||ready.status.records!==0||ready.status.committedBytes!==0
      ||ready.status.sha256!==emptyHash||ready.status.failed||ready.status.closed||ready.status.terminal||ready.status.ownedHandles!==1)fail();
  }catch{failed=true;await close();fail();}
  return Object.freeze({bindParent:value=>{if(bound||closing||!parents.isLocalCopyParent(value)||parents.isBodyCopyParent(value)!==bodyMode||parents.isBodyViewParent(value)!==viewMode)fail();parent=value;bound=true;return true;},
    append,close,status,evidence:()=>Object.freeze({stage:path.relative(ROOT,stage),runId})});
}
module.exports=Object.freeze({createCopyAuditPort,VERSION});
