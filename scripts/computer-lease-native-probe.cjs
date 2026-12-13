'use strict';
// Native read-only evidence on our own fixture; no user-window capture/input.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { readWindowLease } = require('../desktop/windows-window-lease');
const { readWindowAppIdentity } = require('../desktop/windows-app-identity');
const { watchOverlayTarget } = require('../desktop/windows-overlay-watch');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate, duration=12000) { const until=Date.now()+duration;
  while(Date.now()<until) { const result=predicate(); if(result) return result; await pause(50); } throw new Error('probe_timeout'); }
(async()=> {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'whale-b4b-lease-'));
  const exe=path.join(temp,'ComputerLeaseFixture.exe');
  const compiler=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const built=spawnSync(compiler,['/nologo','/target:exe','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/out:'+exe,path.join(__dirname,'computer-lease-fixture.cs')],{windowsHide:true,encoding:'utf8',timeout:15000});
  assert.equal(built.status,0,built.stdout+ built.stderr);
  let fixture,watch; const rows=[],states=[];
  try {
    fixture=spawn(exe,[],{windowsHide:true,stdio:['pipe','pipe','pipe']}); fixture.stdout.setEncoding('utf8');
    let buffer=''; fixture.stdout.on('data',chunk=>{buffer+=chunk; while(buffer.includes('\n')) {
      const i=buffer.indexOf('\n'); const line=buffer.slice(0,i).trim(); buffer=buffer.slice(i+1); if(line)rows.push(JSON.parse(line));
    }});
    const ready=await waitFor(()=>rows.find(row=>row.phase==='ready'));
    const initial=await readWindowLease(ready.handle,ready.processId,{targetHandle:ready.handle}); assert.equal(initial.ok,true,JSON.stringify(initial));
    const identity=await readWindowAppIdentity(`window:${ready.handle}:0`); assert.ok(identity);
    assert.equal(initial.target.processId,ready.processId); assert.ok(initial.target.runtimeId.length); assert.equal(initial.ownerChain.length,0);
    watch=watchOverlayTarget({sourceId:`window:${ready.handle}:0`,processId:ready.processId,title:initial.target.title},Date.now()+45000,{
      trackLifetime:true,processStarted:identity.processStarted,onState:state=>states.push(state),onFailure:()=>states.push({failure:true})});
    assert.equal(await watch.ready,true); assert.equal(states[0].alive,true);
    fixture.stdin.write('change\n'); const changed=await waitFor(()=>rows.find(row=>row.phase==='changed'));
    const second=await readWindowLease(ready.handle,ready.processId,{targetHandle:ready.handle}); assert.equal(second.ok,true,JSON.stringify(second));
    assert.notEqual(second.target.title,initial.target.title); assert.notDeepEqual(second.target.windowRect,initial.target.windowRect);
    assert.deepEqual(second.target.runtimeId,initial.target.runtimeId);
    // An impossible action type guarantees zero input even if the fixture were
    // foreground. Exercise real native proof validation, not injection.
    function nativeProof(proof,window=second.target) {
      const action={type:'__probe_no_input__',expectedWindowRect:window.windowRect,
        expectedClientRect:window.clientRect,expectedDpi:window.dpi,lease:proof};
      return new Promise((resolve,reject)=> {
      const child=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
        path.join(__dirname,'../desktop/windows-input.ps1'),'-Mode','execute','-WindowHandle',window.handle,
        '-ExpectedProcessId',String(ready.processId),'-ExpectedTitleBase64',Buffer.from(window.title).toString('base64'),
        '-ActionBase64',Buffer.from(JSON.stringify(action)).toString('base64')],{windowsHide:true,stdio:['ignore','pipe','ignore']});
      let output=''; const timer=setTimeout(()=> { child.kill(); reject(new Error('proof_timeout')); },8000);
      child.stdout.setEncoding('utf8'); child.stdout.on('data',chunk=> { output+=chunk; if(output.length>16384) child.kill(); });
      child.on('error',error=> { clearTimeout(timer); reject(error); });
      child.on('close',code=> { clearTimeout(timer); try { assert.equal(code,0); resolve(JSON.parse(output.trim())); } catch(error) { reject(error); } });
      });
    }
    const proof={rootHandle:ready.handle,targetHandle:ready.handle,targetClass:second.target.className,ownerChain:[],
      rootRuntimeId:second.target.runtimeId,targetRuntimeId:second.target.runtimeId,processStarted:identity.processStarted};
    const valid=await nativeProof(proof); assert.equal(valid.ok,false);
    assert.match(valid.error,/target_not_foreground|action_not_allowed/);
    assert.match((await nativeProof({...proof,processStarted:'123456789012345'})).error,/lease_process_changed/);
    assert.match((await nativeProof({...proof,targetRuntimeId:[42,999]})).error,/lease_runtime_changed/);
    assert.equal(states.some(s=>s.failure),false,'watcher must stay healthy while proof helpers run');
    await waitFor(()=>states.find(state=>state.alive && state.title===second.target.title));
    assert.equal(changed.foreground,ready.foreground,'fixture must not activate');
    fixture.stdin.write('popup\n'); const popup=await waitFor(()=>rows.find(row=>row.phase==='popup'));
    const owned=await readWindowLease(ready.handle,ready.processId,{targetHandle:popup.handle}); assert.equal(owned.ok,true,JSON.stringify(owned));
    assert.equal(owned.target.className,'#32770'); assert.deepEqual(owned.ownerChain,[ready.handle]);
    assert.equal(owned.password,false); assert.equal(owned.truncated,false); assert.ok(owned.labels.some(s=>s.includes('Synthetic find options')));
    const popupProof={...proof,targetHandle:popup.handle,targetClass:'#32770',ownerChain:[ready.handle],targetRuntimeId:owned.target.runtimeId};
    assert.match((await nativeProof(popupProof,owned.target)).error,/target_not_foreground|action_not_allowed/);
    assert.match((await nativeProof({...popupProof,ownerChain:['999']},owned.target)).error,/lease_owner_changed/);
    assert.match((await nativeProof({...popupProof,rootRuntimeId:[42,999]},owned.target)).error,/lease_runtime_changed/);
    await waitFor(()=>states.some(s=>s.events?.some(e=>e.handle===popup.handle && e.kind==='create')));
    fixture.stdin.write('capture\n'); const capture=await waitFor(()=>rows.find(row=>row.phase==='capture'));
    assert.equal(capture.clientOnly,true); assert.equal(capture.width,owned.target.clientRect.width); assert.equal(capture.height,owned.target.clientRect.height);
    assert.ok(capture.changedSamples>0); assert.ok(capture.changedSamples>capture.blackSamples);
    assert.equal(popup.foreground,ready.foreground);
    fixture.stdin.write('close_popup\n'); await waitFor(()=>states.some(s=>s.events?.some(e=>e.handle===popup.handle && e.kind==='destroy')));
    assert.equal(states.at(-1).alive,true,'closing owned popup must not destroy root lease');
    fixture.stdin.write('password\n'); const password=await waitFor(()=>rows.find(row=>row.phase==='password'));
    const sensitive=await readWindowLease(ready.handle,ready.processId,{targetHandle:password.handle});
    assert.equal(sensitive.ok,true,JSON.stringify(sensitive)); assert.equal(sensitive.password,true);
    fixture.stdin.write('close_popup\n'); await waitFor(()=>rows.filter(row=>row.phase==='popup_closed').length===2);
    fixture.stdin.write('destroy\n'); await waitFor(()=>states.find(state=>state.alive===false));
    const closed=await readWindowLease(ready.handle,ready.processId,{targetHandle:ready.handle}); assert.equal(closed.ok,false);
    console.log(JSON.stringify({passed:true,nativeLease:true,ordinaryTitleAndGeometry:true,lifecycleClose:true,foregroundUnchanged:true,
      runtimeStable:true,nativeProofGuards:true,ownedDialog:true,popupLifecycle:true,passwordDetection:true,
      nativeClientCapturePrototype: capture,inputCount:0,modelCalls:0,userWindowScreenshots:0,fixtureCaptures:1,artifactDirectory:temp}));
  } finally { watch?.stop(); fixture?.kill(); }
})().catch(error=>{console.error(error.stack); process.exitCode=1;});
