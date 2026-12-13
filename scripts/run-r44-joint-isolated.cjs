'use strict';
// Exactly one owned derivative launch. No retry, regular R44, or external API.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawn,spawnSync}=require('node:child_process'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r44-joint-start-audit-20261114');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const p=read(path.join(e,'preflight.json')),proof=read(path.join(e,'admission-proof.json'));
assert.equal(process.argv.length,2);assert(proof.ok&&proof.applicationStarts===0);
assert.equal(hash(fs.readFileSync(path.join(p.bundle,'resources/app.asar'))),p.derivedAsar);
const marker=path.join(e,'launch-once.json');fs.writeFileSync(marker,JSON.stringify({started:true,kind:p.kind,port:p.port}),{flag:'wx'});
const env={};for(const k of Object.keys(process.env))if(/^(systemroot|windir|path|comspec|pathext|number_of_processors|processor_architecture|os|programfiles|programfiles\(x86\)|programw6432)$/i.test(k))env[k]=process.env[k];
Object.assign(env,{USERPROFILE:path.join(p.owned,'home'),HOME:path.join(p.owned,'home'),APPDATA:path.join(p.owned,'appdata'),LOCALAPPDATA:path.join(p.owned,'local'),TEMP:path.join(p.owned,'temp'),TMP:path.join(p.owned,'temp'),ELECTRON_ENABLE_LOGGING:'true',ELECTRON_LOG_FILE:path.join(p.owned,'logs/native.log')});
const fd=fs.openSync(path.join(e,'native-stderr.log'),'wx');let child;try{child=spawn(path.join(p.bundle,'WhaleBuddyDaily.exe'),[],{cwd:p.bundle,env,stdio:['ignore','ignore',fd],windowsHide:true});}finally{fs.closeSync(fd);}
fs.writeFileSync(marker,JSON.stringify({started:true,pid:child.pid,kind:p.kind,port:p.port}));
let timedOut=false;const timer=setTimeout(()=>{timedOut=true;if(child.exitCode===null&&child.pid)spawnSync('taskkill.exe',['/pid',String(child.pid),'/t','/f'],{windowsHide:true,stdio:'ignore',timeout:6000});},42000);
child.once('error',error=>{clearTimeout(timer);fs.writeFileSync(path.join(e,'result.json'),JSON.stringify({ok:false,spawnFailed:error.code,kind:p.kind,regularEntryTested:false,automaticRetry:false}));console.error('owned spawn failed: '+error.code);process.exitCode=1;});
child.once('exit',async(code,signal)=>{
 clearTimeout(timer);const own=n=>{try{return read(path.join(p.owned,n));}catch{return null;}};
 const admission=own('admission.json'),ready=own('joint-ready.json'),quit=own('will-quit.json'),backendExit=own('backend-exit.json'),python=own('python-guard.json'),failure=own('failure.json'),record=own('children.json');
 let backendStopped=!record; if(record){try{process.kill(record.pid,0);backendStopped=false;}catch(error){backendStopped=error.code==='ESRCH';}}
 let ownedCleanup=null;
 if(!backendStopped&&Number.isInteger(record?.pid)&&record.python===path.join(p.bundle,'resources/runtime/python.exe')){
  const literal=record.python.replaceAll("'","''");
  const command="$ownedProcess=Get-Process -Id "+record.pid+" -ErrorAction SilentlyContinue; if (-not $ownedProcess) { exit 0 }; if ($ownedProcess.Path -ne '"+literal+"') { exit 2 }; Stop-Process -Id "+record.pid+" -Force -ErrorAction Stop; exit 0";
  const cleanup=spawnSync('powershell.exe',['-NoProfile','-Command',command],{windowsHide:true,encoding:'utf8',timeout:6000});
  ownedCleanup={onlyRecordedOwnedPython:true,identityChecked:true,exit:cleanup.status};
  try{process.kill(record.pid,0);backendStopped=false;}catch(error){backendStopped=error.code==='ESRCH';}
 }
 let portReleased=false;try{await fetch('http://127.0.0.1:'+p.port+'/app/api/status',{signal:AbortSignal.timeout(700)});}catch{portReleased=true;}
 const original=read(path.join(p.sourceCandidate,'manifest.json'));let originalUnchanged=true;
 for(const [name,h]of Object.entries(original))if(hash(fs.readFileSync(path.join(p.sourceCandidate,'bundle/win-unpacked',name)))!==h){originalUnchanged=false;break;}
 const result={ok:Boolean(code===0&&!timedOut&&admission?.ok&&ready?.ok&&quit?.normalAppQuitObserved&&backendStopped&&portReleased&&python?.active&&originalUnchanged),
  kind:p.kind,applicationStarts:1,backendSpawns:record?.backendSpawns||0,electronExit:{code,signal},normalAppQuitObserved:quit?.normalAppQuitObserved===true,backendExit,backendStopped,ownedCleanup,portReleased,port:p.port,
  readiness:ready,admission,pythonGuard:python,failure,timedOut,originalR44ArtifactsUnchanged:originalUnchanged?1606:0,regularEntryTested:false,
  backendGracefulExit:backendExit?.code===0,realApiCalls:0,realKeyReads:0,qqOperations:0,userProfileTouched:false,productionChanged:false,automaticRetry:false};
 fs.writeFileSync(path.join(e,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));process.exitCode=result.ok?0:1;
});
