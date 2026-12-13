'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{classifyBodyUIClose}=require('./project-read-close-evidence');
function complete(reason='released'){
  return {handlers:0,listeners:0,parent:{closed:true,pendingJobs:0,stepPending:false,cleanup:'complete',expiresAtMs:1900000000000,actionsUsed:9,finalAuditAcknowledged:true,reason,bodyGrantConsumed:true,io:{readBytes:71,readBytesUnknown:false}},
    source:{exited:true,exitCode:0,forced:false,error:null,cleanup:'complete',closeAcknowledged:true,lastState:{ownedHandles:0},listeners:0},
    audit:{started:true,exited:true,exitCode:0,failed:false,forced:false,cleanup:'complete',terminalVerified:true,closeAcknowledged:true,native:{ownedHandles:0},listeners:0}};
}
test('close verdict separates completed capture from goal success',()=>{const r=classifyBodyUIClose(complete());assert.equal(r.taskOutcome,'body_captured');assert.equal(r.exitCode,0);assert.equal(r.goalVerified,false);});
test('user denials with complete zero-read evidence close normally',()=>{for(const reason of ['metadata_denied','body_denied']){const x=complete(reason);x.parent.io.readBytes=0;x.parent.bodyGrantConsumed=false;if(reason==='metadata_denied')x.source=null;assert.equal(classifyBodyUIClose(x).taskOutcome,'user_denied');}});
test('untouched close explicitly says no original task, not capture success',()=>{const x=complete();Object.assign(x.parent,{expiresAtMs:null,actionsUsed:0,finalAuditAcknowledged:false});x.source=null;x.audit={started:false,starting:false,cleanup:'complete'};assert.equal(classifyBodyUIClose(x).taskOutcome,'not_started');assert.equal(classifyBodyUIClose(x).exitCode,0);});
test('original real failure shape cannot inherit old passed or launcher exit0',()=>{const x=complete('audit_failed');Object.assign(x.parent,{cleanup:'failed',actionsUsed:0,finalAuditAcknowledged:false});Object.assign(x.audit,{exitCode:null,failed:true,forced:true,terminalVerified:false});x.passed=true;x.exitCode=0;assert.equal(classifyBodyUIClose(x).exitCode,3);});
test('every unverified audit close flag remains nonzero',()=>{for(const [key,val]of [['exited',false],['exitCode',null],['failed',true],['forced',true],['terminalVerified',false],['closeAcknowledged',false],['listeners',1]]){const x=complete();x.audit[key]=val;assert.notEqual(classifyBodyUIClose(x).exitCode,0,key);}});
test('source unknown read and actual native handle or IPC work cannot be called complete',()=>{for(const mutate of [x=>x.source.lastState.ownedHandles=1,x=>x.source.exitCode=4,x=>x.parent.io.readBytesUnknown=true,x=>x.parent.pendingJobs=1,x=>x.parent.stepPending=true,x=>x.handlers=1,x=>x.listeners=1,x=>x.audit.native.ownedHandles=1]){const x=complete();mutate(x);assert.notEqual(classifyBodyUIClose(x).exitCode,0);}});
test('audited task faults are distinct from valid user cancellation',()=>{assert.equal(classifyBodyUIClose(complete('source_unavailable')).exitCode,1);assert.equal(classifyBodyUIClose(complete('cancelled')).exitCode,0);});
test('idle with an audit start still pending cannot be reported untouched',()=>{const x=complete();Object.assign(x.parent,{expiresAtMs:null,actionsUsed:0,finalAuditAcknowledged:false});x.source=null;x.audit={started:false,starting:true,cleanup:'pending'};assert.notEqual(classifyBodyUIClose(x).exitCode,0);});
test('R3-C picker cleanup is required in addition to source/audit close evidence',()=>{
  for(const state of [{closed:false,pendingJobs:0,cleanup:'complete'},{closed:true,pendingJobs:1,cleanup:'pending'},{closed:true,pendingJobs:0,cleanup:'unknown'}]){
    const x=complete();x.sourceAdmission=state;assert.equal(classifyBodyUIClose(x).exitCode,3);assert.equal(classifyBodyUIClose(x).reason,'source_selection_cleanup_unverified');
  }
  const x=complete();x.sourceAdmission={closed:true,pendingJobs:0,cleanup:'complete'};assert.equal(classifyBodyUIClose(x).exitCode,0);
});
test('R3-C root mismatch remains failure while actual selection cancellation is controlled',()=>{
  const bad=complete('selection_invalid');bad.source=null;bad.parent.io.readBytes=0;bad.parent.bodyGrantConsumed=false;
  assert.equal(classifyBodyUIClose(bad).exitCode,1);
  const cancelled=complete('selection_cancelled');cancelled.source=null;cancelled.parent.io.readBytes=0;cancelled.parent.bodyGrantConsumed=false;
  assert.equal(classifyBodyUIClose(cancelled).exitCode,0);assert.equal(classifyBodyUIClose(cancelled).taskOutcome,'selection_cancelled');
});
