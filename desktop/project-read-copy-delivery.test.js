'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const report = require('./project-read-copy-delivery');
const ROOT = path.resolve(__dirname,'..'), NAME = 'project-read-t2c2-ui-ABC123';
function input() {
  return { stageName: NAME, scenario: 'subset', termination: 'probe_complete',
    before: { phase:'ready',reason:'owned_copy_read_verified',actionsUsed:8,originalBudget:{modelRequestsReserved:0},rootPath:'DO_NOT_EXPORT',text:'DO_NOT_EXPORT' },
    after: {started:true,exited:true,exitCode:0,cleanup:'complete'},
    sourceBefore:{phase:'selected',reason:'none',selectedFiles:2},sourceAfter:{pending:false},
    evidence:{diagnostic:'DO_NOT_EXPORT',receipt:{inputThreadExited:true,
      closed:{cleanup:'complete',outstanding:0,failed:false,nativeWorkers:[{pid:123,exited:true}]},
      receipt:{originalExpiresAtMs:10000,effectiveExpiresAtMs:9999,audit:{path:'DO_NOT_EXPORT',sha256:'a'.repeat(64),byteCount:200},
        parent:{cleanup:'complete',journal:{closed:true,pendingHandles:0},sourceImport:{io:{readBytes:44,readCalls:2,openAttempts:13,readBytesUnknown:false,physicalReadUpperBound:44}}},
        native:{started:true,pid:123,exited:true,exitCode:0,pending:false,cleanup:'complete',lastState:{ownedHandles:0,rootPath:'DO_NOT_EXPORT'}}}}} };
}
test('D CLI keeps implicit interactive, explicit help/report and finite probes only',()=>{
  assert.deepEqual(report.parseArgs([]),{mode:'interactive'});
  assert.equal(report.parseArgs(['--help']).mode,'help');
  assert.equal(report.parseArgs(['--probe-all']).mode,'probe-all');
  for(const s of report.SCENARIOS) assert.equal(report.parseArgs(['--probe',s]).scenario,s);
  assert.deepEqual(report.parseArgs(['--report',NAME]),{mode:'report',stageName:NAME});
});
test('D CLI rejects paths, roots, flags, unknown and conflicting cases before I/O',()=>{
  for(const args of [['--report','../'+NAME],['--report','D:/user'],['--report',NAME+'/profile'],['--probe','shell'],
    ['--probe',''],['--probe-all','--start'],['--help','extra'],['--root','D:/user'],['--probe','subset','extra']]) {
    assert.throws(()=>report.parseArgs(args),/arguments_invalid/,JSON.stringify(args));
  }
});
test('D summary uses actual original close/native/audit, exports no body/path/diagnostic or business success',()=>{
  const x=report.buildSummary(input());
  assert.equal(x.cleanupVerified,true);assert.equal(x.evidenceComplete,true);assert.equal(x.goalVerified,false);
  assert.equal(x.budget.deadlineNotExtended,true);assert.equal(x.io.readBytes,44);assert.equal(x.owner.exitedWorkers,1);
  assert.equal(x.audit.verifiedByThisReporter,false);assert(!JSON.stringify(x).includes('DO_NOT_EXPORT'));
  assert.equal(report.validateSummary({...x,text:'DO_NOT_EXPORT'},NAME).goalVerified,false);
  assert(!JSON.stringify(report.validateSummary({...x,text:'DO_NOT_EXPORT'},NAME)).includes('DO_NOT_EXPORT'));
});
for(const kind of ['picker-pending','host-pending','missing-close','owner-not-exited','exit-failed','stdin-alive','outstanding',
  'parent-pending','journal-open','native-not-exited','native-handles','wrong-worker','worker-not-exited']) {
  test('D cannot certify actual cleanup when '+kind,()=>{
    const x=input(), o=x.evidence.receipt, r=o.receipt;
    if(kind==='picker-pending')x.sourceAfter.pending=true;
    if(kind==='host-pending')x.after.cleanup='pending';
    if(kind==='missing-close')delete x.evidence.receipt;
    if(kind==='owner-not-exited')x.after.exited=false;
    if(kind==='exit-failed')x.after.exitCode=2;
    if(kind==='stdin-alive')o.inputThreadExited=false;
    if(kind==='outstanding')o.closed.outstanding=1;
    if(kind==='parent-pending')r.parent.cleanup='pending';
    if(kind==='journal-open')r.parent.journal.closed=false;
    if(kind==='native-not-exited')r.native.exited=false;
    if(kind==='native-handles')r.native.lastState.ownedHandles=1;
    if(kind==='wrong-worker')r.native.pid=124;
    if(kind==='worker-not-exited')o.closed.nativeWorkers[0].exited=false;
    const result=report.buildSummary(x);
    assert.equal(result.cleanupVerified,false);assert.equal(result.evidenceComplete,false);
  });
}
test('D idle close is no work, not a fabricated worker exit or read success',()=>{
  const x=report.buildSummary({stageName:NAME,scenario:'idle-close',termination:'window_closed',after:{cleanup:'complete'}});
  assert.equal(x.cleanupVerified,true);assert.equal(x.owner.started,false);assert.equal(x.native.exited,false);
  assert.equal(x.io,null);assert.equal(x.goalVerified,false);assert.equal(x.owner.originalCloseObserved,false);
});
test('D a missing/unknown IO value remains unknown even if the process exited',()=>{
  const x=input();delete x.evidence.receipt.receipt.parent.sourceImport.io;
  assert.equal(report.buildSummary(x).io,null);
  x.evidence.receipt.receipt.parent.sourceImport.io={readBytes:NaN,readCalls:-1};
  const v=report.buildSummary(x);assert.equal(v.io.readBytes,null);assert.equal(v.io.readCalls,null);assert.equal(v.io.readBytesUnknown,true);
});
for(const kind of ['bad-audit','extended-deadline','missing-deadline','failed'])test('D resource cleanup alone is not full evidence: '+kind,()=>{
  const x=input();
  if(kind==='bad-audit')x.evidence.receipt.receipt.audit.sha256='secret';
  if(kind==='extended-deadline')x.evidence.receipt.receipt.effectiveExpiresAtMs=10001;
  if(kind==='missing-deadline')delete x.evidence.receipt.receipt.originalExpiresAtMs;
  if(kind==='failed')x.failed=true;
  const r=report.buildSummary(x);assert.equal(r.cleanupVerified,true);assert.equal(r.evidenceComplete,false);
});
test('D reasons and phases are finite, never arbitrary errors or user strings',()=>{
  const x=input();x.before.reason='password';x.before.phase='DO_NOT_EXPORT';x.sourceBefore.reason='DO_NOT_EXPORT';
  const r=report.buildSummary(x);assert.equal(r.beforeClose.reason,'unknown');assert(!JSON.stringify(r).includes('DO_NOT_EXPORT'));
});
test('D replayed/mutated reports cannot become a permit or a business verdict',()=>{
  const r=report.buildSummary(input());
  for(const change of [{goalVerified:true},{productionReady:true},{realUserAcceptance:true},{arbitraryUserRootsSupported:true},
    {stageName:'../x'},{schema:'other'},{cleanup:'pending_or_unverified'},{failed:true}])
    assert.throws(()=>report.validateSummary({...r,...change},NAME),/summary_invalid/);
});
test('D writer reads only exact bounded own-stage reports and never overwrites a previous record',t=>{
  const base=path.join(ROOT,'.runtime-cache');const stage=fs.mkdtempSync(path.join(base,'project-read-t2c2-ui-'));
  // Keep this batch-owned tiny directory as evidence; no recursive cleanup of other sessions.
  const name=path.basename(stage);t.diagnostic(name);
  const x=report.buildSummary({...input(),stageName:name});report.writeRecord(ROOT,name,'session-summary.json',x);
  assert.deepEqual(report.readRecord(ROOT,name,'session-summary.json'),x);
  assert.throws(()=>report.writeRecord(ROOT,name,'session-summary.json',{}),/EEXIST/);
  for(const file of ['profile/Preferences','../.env','result.json'])assert.throws(()=>report.readRecord(ROOT,name,file),/record_invalid/);
  assert.throws(()=>report.ownedStage(ROOT,'../'+name),/stage_invalid/);
  report.writeRecord(ROOT,name,'launcher.json',{childExitCode:0});
  assert.throws(()=>report.writeRecord(ROOT,name,'launcher.json',{text:'x'.repeat(33000)}),/record_limit/);
});
test('D report reader rejects oversized, invalid UTF8, hardlinked and junction targets',t=>{
  const stage=fs.mkdtempSync(path.join(ROOT,'.runtime-cache','project-read-t2c2-ui-')),name=path.basename(stage);
  const file=path.join(stage,'session-summary.json');t.diagnostic(name);
  fs.writeFileSync(file,'x'.repeat(32769));assert.throws(()=>report.readRecord(ROOT,name,'session-summary.json'),/record_invalid/);
  fs.writeFileSync(file,Buffer.from([0xff]));assert.throws(()=>report.readRecord(ROOT,name,'session-summary.json'));
  fs.writeFileSync(file,'{}');fs.linkSync(file,path.join(stage,'copy.json'));
  assert.throws(()=>report.readRecord(ROOT,name,'session-summary.json'),/record_invalid/);
  const junction=path.join(ROOT,'.runtime-cache','project-read-t2c2-ui-'+Math.random().toString(36).slice(2,10));
  fs.symlinkSync(stage,junction,'junction');assert.throws(()=>report.readRecord(ROOT,path.basename(junction),'session-summary.json'),/stage_invalid/);
});
test('D cancellation before a delayed close retains transport for a genuine zero-handle close receipt',async t=>{
  const {createOwnedCopySelectionPortForTest,installedProjectPython}=require('./project-read-native-port');
  const controller=new AbortController();
  const port=createOwnedCopySelectionPortForTest({enabled:true,python:installedProjectPython(),expiresAtMs:Date.now()+8000,signal:controller.signal});
  t.after(()=>port.close());
  await port.seed();await port.selectFiles(['src/a.js']);const prepared=await port.prepare();
  assert.equal(prepared.ok,true);assert(prepared.state.ownedHandles>0);
  port.cancel();
  // Deliberately replay the cancellation-before-close gap found in the native-confirmation case.
  await new Promise(resolve=>setTimeout(resolve,160));
  assert.equal(port.state().exited,false,'cancel revokes reads; only close/EOF/deadline ends transport');
  const result=await port.close();
  assert.equal(result.exited,true);assert.equal(result.error,null);assert.equal(result.forcedExit,false);
  assert.equal(result.lastState.ownedHandles,0);assert.equal(result.lastState.cleanup,'complete');
  assert.equal(result.lastState.readBytes,0);assert.equal(result.exitCode,0);
});
test('D concurrent authority/session cancellation cannot write after the close RPC ends stdin',async t=>{
  const {createOwnedCopySelectionPortForTest,installedProjectPython}=require('./project-read-native-port');
  const port=createOwnedCopySelectionPortForTest({enabled:true,python:installedProjectPython(),expiresAtMs:Date.now()+8000,signal:new AbortController().signal});
  t.after(()=>port.close());await port.seed();await port.selectFiles(['src/a.js']);await port.prepare();
  const closing=port.close();port.cancel();
  const result=await closing;
  assert.equal(result.error,null);assert.equal(result.lastState.ownedHandles,0);
  assert.equal(result.lastState.cleanup,'complete');assert.equal(result.exited,true);assert.equal(result.exitCode,0);
});
test('D visible presentation is explicit, checks its own window and never touches hidden probes',()=>{
  assert.equal(report.presentOwnedWindow(new Proxy({}, {get(){throw Error('must not access');}})),null);
  const calls=[],window={isDestroyed:()=>false,center:()=>calls.push('center'),show:()=>calls.push('show'),focus:()=>calls.push('focus'),
    isVisible:()=>true,isFocused:()=>false};
  assert.deepEqual(report.presentOwnedWindow(window,true),{requested:true,visibleAfterShow:true,focusedAfterShow:false});
  assert.deepEqual(calls,['center','show','focus']);
});
test('D failure to show or an unavailable own window cannot report successful startup',()=>{
  assert.throws(()=>report.presentOwnedWindow({isDestroyed:()=>true},true),/window_unavailable/);
  const window={isDestroyed:()=>false,center(){},show(){},focus(){},isVisible:()=>false};
  assert.throws(()=>report.presentOwnedWindow(window,true),/interactive_window_not_visible/);
  assert.throws(()=>report.presentOwnedWindow(window,'yes'),/presentation_invalid/);
});
test('D watchdog remains failed evidence even when idle resources were fully reclaimed',()=>{
  const x=report.buildSummary({stageName:NAME,scenario:'interactive',termination:'watchdog',after:{cleanup:'complete'}});
  assert.equal(x.cleanupVerified,true);assert.equal(x.failed,true);assert.equal(x.evidenceComplete,false);
  const old={...x,failed:false,evidenceComplete:true};
  assert.equal(report.validateSummary(old,NAME).evidenceComplete,false,'historical idle watchdog record cannot be promoted');
});
test('D interactive evidence requires actual presentation attestation while cleanup stays separate',()=>{
  const x={stageName:NAME,scenario:'interactive',termination:'window_closed',after:{cleanup:'complete'}};
  assert.equal(report.buildSummary(x).evidenceComplete,false);
  const good=report.buildSummary({...x,presentation:{ready:true,requested:true,showEvents:1,visibleAfterShow:true,focusedAfterShow:false}});
  assert.equal(good.evidenceComplete,true);assert.equal(good.goalVerified,false);assert.equal(report.validateSummary(good,NAME).presentationVerified,true);
});
