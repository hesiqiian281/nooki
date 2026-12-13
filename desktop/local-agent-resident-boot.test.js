'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
const { createResidentBoot } = require('./local-agent-resident-boot');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const { createLocalAgentNativeAuditHost } = require('./local-agent-native-audit-host');
const { inspectLocalAgentAudit } = require('./local-agent-audit-v2-readback');
const { scanImports } = require('../scripts/lib/local-task-fixture-import-audit.cjs');
const schema = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..'), python = path.join(root, 'engine/.venv/Scripts/python.exe');
const intent = { intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' };

async function harness(t, scenario = 'normal', waitReady = true) {
  const child = spawn(python, [path.join(root, 'scripts/local-agent-resident-boot-fixture.py'), scenario==='subscribe_stop'?'normal':scenario==='late_cancel_executor'?'late_cancel':scenario], {
    cwd: root, windowsHide: true, stdio: ['pipe','pipe','pipe'],
    env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8' },
  });
  let output = '', error = '', boot;
  child.stdout.on('data', x => { output += x; if (output.length > 32768) child.kill(); });
  child.stderr.on('data', x => { error += x; if (error.length > 32768) child.kill(); });
  const exit = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const watchdog = setTimeout(() => child.kill(), 15000);
  const config = { ...structuredClone(fixture.configuration), model: 'owned-byte-model-v1', dailyLimit: 50000 };
  const listeners = new Set(), event = {};
  const state = { frame: {}, backend: child, recipient: { kind: 'text-metadata', ...schema.configuration(config) },
    policyRevision: config.policyRevision, networkRevision: config.networkRevision,
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const lifecycle = { documentLease: e => e === event ? state.frame : null,
    subscribeSafety: fn => {
      listeners.add(fn);
      if(scenario==='subscribe_stop' && listeners.size===2)fn('migrating');
      return () => listeners.delete(fn);
    } };
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }), getContext: () => state,
    confirm: async () => ({ response: 0 }), subscribeSafety: lifecycle.subscribeSafety,
  } });
  t.after(async () => {
    boot?.close(); candidate.parents.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit; clearTimeout(watchdog);
  });
  try { boot = await createResidentBoot({ enabled: true, child, isCurrent: c => c === state.backend, parents: candidate.parents, lifecycle }); }
  catch(error){ assert.equal(listeners.size,0,'synchronous revocation must remove late returned subscription');throw error; }
  let offers;
  if (waitReady) offers = await boot.ready;
  async function attach(index) {
    const result = await candidate.parents.begin(intent); assert.equal(result.ok, true, result.code);
    const session = await boot.attach(result.owner, event, offers[index].parentRef);
    return { ...session, owner: result.owner };
  }
  async function twoCalls(s, nativeAudit = false) {
    const executor = candidate.createBudgetExecutor(s.owner, s.ports);
    let session = candidate.createTextSession(s.owner, { configuration: () => config, execute: executor.execute });
    let auditHost, auditRoot;
    if(nativeAudit){
      auditRoot=fs.mkdtempSync(path.join(root,'.runtime-cache/d4-resident-audit-'));
      const audits=[];
      auditHost=createLocalAgentNativeAuditHost({enabled:true,getDeployment:()=>({packaged:false,appPath:root}),
        getLifecycle:()=>lifecycle,getBackend:()=>state.backend,getAuditRoot:()=>auditRoot,
        resolvePython:()=>({command:python,args:[],version:'3.12.14',launchMode:'script'}),
        spawn:(command,args,options)=>{
          const child=spawn(command,args,options),done=new Promise(yes=>child.once('close',(code,signal)=>yes({code,signal})));
          audits.push({child,done});return child;
        }});
      t.after(async()=>{auditHost.dispose();for(const row of audits){
        if(row.child.exitCode===null && row.child.signalCode===null)row.child.kill();await row.done;
      }});
      assert.equal((await auditHost.open({event,owner:s.owner,parents:candidate.parents,session,resident:boot,lease:{...s.lease}})).code,'audit_host_channel_denied');
      assert.equal(audits.length,0);
      const opened=await auditHost.open({event,owner:s.owner,parents:candidate.parents,session,resident:boot,lease:s.lease});
      assert.equal(opened.ok,true,opened.code);session=opened.session;
    }
    const a = await session.prepare(schema.message(schema.configuration(config),64,'initial'));
    assert.equal((await session.dispatch(a.ticket)).ok, true);
    const read = await session.read(); assert.equal(read.ok,true);
    const b = await session.prepare(schema.message(schema.configuration(config),64,'result',read.view));
    assert.equal((await session.dispatch(b.ticket)).ok,true);
    if(nativeAudit){
      assert.equal(session.status().phase,'complete');assert.equal(session.status().io.ownerClosed,true);
      assert.equal(candidate.parents.status().auditOwnerPending,false);
      const metadata=fs.readFileSync(path.join(auditRoot,s.ports.binding.runId+'.jsonl'),'utf8');
      assert.equal(inspectLocalAgentAudit(metadata,s.ports.binding.runId).result,'sequence_settled');
      fs.writeFileSync(path.join(auditRoot,'evidence.json'),JSON.stringify({runId:s.ports.binding.runId,parentScoped:true,
        audit:session.status().audit,ownerClosed:session.status().io.ownerClosed,bodyRecorded:/"messages"|"content"/.test(metadata)}));
      auditHost.dispose();assert.equal((await auditHost.waitForCleanup()).ok,true);
    }
    assert.equal(await executor.close(),true);
  }
  function frame(s, operation = 'execute', sequence = 1) {
    const authority = candidate.parents.authority(s.owner), recipient = schema.configuration(config);
    return schema.canonical({ portVersion: 'local-agent-budget-port-v1', ...s.ports.binding, sequence, operation,
      payload: operation === 'execute' ? { callId: '1'.repeat(48), phase: 'initial', messageVersion: schema.MESSAGE,
        recipient, body: schema.message(recipient,64,'initial'), expiresAtMs: authority.expiresAtMs, remainingMs: authority.remainingMs }
        : operation === 'state' ? { callId: '1'.repeat(48) } : {} });
  }
  async function done(expectedCode = 0) {
    boot.close(); const actual = await exit; const receipt = await boot.bootExit;
    assert.equal(actual.code,expectedCode,error); assert.equal(actual.signal,null,error); assert.equal(error,'');
    const summary=JSON.parse(output.trim());
    assert.equal(summary.providerImported,false);assert.equal(summary.openWriters,0);
    assert.equal(receipt.clean,boot.status().code==='resident_closed' && expectedCode===0);
    assert.equal(boot.status().bootClosed,true);assert.equal(boot.status().childClosed,true);
    assert.equal(boot.status().openSockets,0);assert.equal(boot.status().listening,false);
    assert.equal(boot.status().pending,false);assert.equal(boot.status().queued,0);assert.equal(boot.status().waiters,0);
    assert.equal(boot.status().productionReady,false);assert.equal(boot.status().formalAgentConnected,false);
    assert.equal(listeners.size,0);
    assert.equal(/"key"|parentProof|"messages"|"content"|"nonce"/.test(output),false);
    if (expectedCode===0) {
      assert.equal(summary.host.closed,true);assert.equal(summary.lockHeld,false);
      assert.equal(summary.fixtureDisposedUnverifiedFile,false);
      assert(summary.budgets.every(b=>b.modelCallsOutstanding===0));
    } else assert.equal(receipt.clean,false);
    return summary;
  }
  return { child, exit, boot, candidate, event, offers, state, config, lifecycle, attach, twoCalls, frame, done };
}

test('resident factory defaults off without touching ports and refuses child JSON',async()=>{
  assert.deepEqual(await createResidentBoot({get child(){throw Error();}}),{enabled:false,code:'disabled'});
  await assert.rejects(createResidentBoot({enabled:true,child:{pid:123}}),/resident_ports_invalid/);
});

for (const scenario of ['normal','preused']) test('actual resident child serves TWO original parents with ONE ledger: '+scenario,async t=>{
  const h=await harness(t,scenario),a=await h.attach(0);
  assert.equal(h.candidate.parents.expectBackendOwnerClose(a.owner).ok,false);
  assert.equal(await h.boot.retire(a.lease),false); // unused original counters cannot claim normal completion
  await h.twoCalls(a);assert.equal(await h.boot.retire(a.lease),true);
  assert.equal(h.candidate.parents.status().sessionOwnerPending,false);
  assert.equal(h.child.exitCode,null);assert.equal(h.boot.status().bootClosed,false);
  h.candidate.parents.finish(a.owner);
  const b=await h.attach(1);
  await assert.rejects(a.ports.request(h.frame(b)),/resident_session_denied/);
  assert.equal(h.boot.cancel(a.lease).ok,false);assert.equal(await h.boot.retire(a.lease),true);
  assert.equal(h.candidate.parents.authority(b.owner).ok,true);
  await assert.rejects(h.boot.retire({...b.lease}),/resident_session_denied/);
  await h.twoCalls(b);assert.equal(await h.boot.retire(b.lease),true);h.candidate.parents.finish(b.owner);
  const s=await h.done();assert.equal(s.calls,4);assert.equal(s.host.ledger.settledAttempts,4);
  assert.equal(s.host.ledger.committedTokens,s.observedUsed);assert.equal(s.host.ledger.reservedTokens,0);
  assert.deepEqual(s.budgets.map(x=>x.modelRequestsReserved),scenario==='preused'?[3,2]:[2,2]);
  assert.equal(h.boot.status().sessionUnknown,0);
});

test('resident A and B each retain original native audit worker and exact parent runId',async t=>{
  const h=await harness(t);
  for(const index of [0,1]){
    const s=await h.attach(index);await h.twoCalls(s,true);
    assert.equal(h.candidate.parents.status().sessionOwnerPending,true);
    assert.equal(await h.boot.retire(s.lease),true);h.candidate.parents.finish(s.owner);
    assert.equal(h.child.exitCode,null);
  }
  const s=await h.done();assert.equal(s.calls,4);assert.equal(s.host.ledger.settledAttempts,4);
});

test('resident cancellation waits for real sender, preserves unknown and denies fresh parent',async t=>{
  const h=await harness(t,'late_cancel'),a=await h.attach(0);
  assert.equal(JSON.parse(await a.ports.request(h.frame(a))).code,'accepted');
  h.boot.cancel(a.lease);
  assert.equal(h.candidate.parents.status().sessionOwnerPending,true);
  assert.equal((await h.candidate.parents.begin(intent)).code,'parent_busy');
  assert.equal(await h.boot.retire(a.lease),true);
  assert.equal(h.candidate.parents.status().sessionOwnerPending,false);
  assert.equal(h.child.exitCode,null);
  const b=(await h.candidate.parents.begin(intent)).owner;
  await assert.rejects(h.boot.attach(b,h.event,h.offers[1].parentRef),/resident_admission_denied/);
  const s=await h.done();assert.equal(s.calls,1);assert.equal(s.host.ledger.usageUnknown,true);
  assert(s.host.ledger.reservedTokens>64);assert.equal(s.host.ledger.committedTokens,0);
});

test('resident cancellation drains ORIGINAL Node executor promise before next parent can start',async t=>{
  const h=await harness(t,'late_cancel_executor'),a=await h.attach(0);
  const executor=h.candidate.createBudgetExecutor(a.owner,a.ports);
  let originalExecution;
  const session=h.candidate.createTextSession(a.owner,{configuration:()=>h.config,execute:(body,authority)=>{
    originalExecution=executor.execute(body,authority);return originalExecution;
  }});
  const ticket=await session.prepare(schema.message(schema.configuration(h.config),64,'initial'));
  const dispatch=session.dispatch(ticket.ticket);
  for(let i=0;i<100 && executor.status().accepted===0;i++)await new Promise(yes=>setTimeout(yes,5));
  assert.equal(executor.status().accepted,1);assert.equal(h.candidate.parents.status().pendingWork,1);
  h.boot.cancel(a.lease);
  const retiring=h.boot.retire(a.lease);
  assert.equal((await h.candidate.parents.begin(intent)).code,'parent_busy');
  assert.equal((await dispatch).ok,false);assert.equal(await retiring,true);
  // Backend retirement and the interrupted public dispatch do not settle the
  // Node executor's still-owned read-only/cancel RPC. Observe its ORIGINAL
  // promise rather than relying on whichever microtask happened to run first.
  if(h.candidate.parents.status().pendingWork)assert.equal((await h.candidate.parents.begin(intent)).code,'parent_busy');
  assert(originalExecution instanceof Promise);await Promise.allSettled([originalExecution]);
  assert.equal(session.status().observedSettlements,1);
  assert.equal(h.candidate.parents.status().pendingWork,0);assert.equal(h.candidate.parents.status().sessionOwnerPending,false);
  assert.equal(executor.status().pendingRequests,0);assert.equal(executor.status().waiters,0);
  const s=await h.done();assert.equal(s.calls,1);assert.equal(s.host.ledger.usageUnknown,true);
});

test('authenticated stale A reply cannot settle B or authorize replay',async t=>{
  const h=await harness(t,'late_old_reply'),a=await h.attach(0);
  await h.twoCalls(a);assert.equal(await h.boot.retire(a.lease),true);h.candidate.parents.finish(a.owner);
  const b=await h.attach(1),raw=h.frame(b);
  await assert.rejects(b.ports.request(raw),/resident_frame_denied/);
  await assert.rejects(b.ports.request(raw),/resident_session_denied/);
  const s=await h.done();
  assert(s.calls>=2 && s.calls<=3);assert.equal(s.budgets[0].modelRequestsReserved,2);assert.equal(s.budgets[1].modelRequestsReserved,1);
  assert.equal(h.candidate.parents.status().cleanupFailed,true);assert.equal(h.boot.status().code,'resident_frame_denied');
});

test('lost admission ACK cannot release session before actual child exit or re-admit',async t=>{
  const h=await harness(t,'drop_admit');const owner=(await h.candidate.parents.begin(intent)).owner;
  await assert.rejects(h.boot.attach(owner,h.event,h.offers[0].parentRef),/resident_admission_denied/);
  await assert.rejects(h.boot.attach(owner,h.event,h.offers[0].parentRef),/resident_admission_denied/);
  const s=await h.done();assert.equal(s.calls,0);assert.equal(h.candidate.parents.status().cleanupFailed,true);
  assert.equal(h.boot.status().sessionUnknown,1);
});

test('lost execute ACK stops boot without replay and retains confirmed original charge',async t=>{
  const h=await harness(t,'drop_execute'),a=await h.attach(0),raw=h.frame(a);
  await assert.rejects(a.ports.request(raw),/resident_reply_lost/);
  await assert.rejects(a.ports.request(raw),/resident_session_denied/);
  const s=await h.done();assert.equal(s.calls,1);assert.equal(s.host.ledger.settledAttempts,1);
  assert.equal(s.host.ledger.committedTokens,s.observedUsed);assert.equal(s.host.ledger.reservedTokens,0);
  assert.equal(h.candidate.parents.status().cleanupFailed,true);
});

test('lost retirement proof is NOT replaced by close ACK or fake process exit',async t=>{
  const h=await harness(t,'drop_retire'),a=await h.attach(0);await h.twoCalls(a);
  assert.equal(await h.boot.retire(a.lease),false);
  const s=await h.done();assert.equal(s.calls,2);assert.equal(s.host.ledger.settledAttempts,2);
  assert.equal(h.candidate.parents.status().cleanupFailed,true);assert.equal(h.boot.status().sessionUnknown,1);
});

test('backend reload refuses input and can retire only original session footprint',async t=>{
  const h=await harness(t,'reload'),a=await h.attach(0);
  assert.equal(JSON.parse(await a.ports.request(h.frame(a))).code,'configuration_changed');
  h.boot.cancel(a.lease);assert.equal(await h.boot.retire(a.lease),true);
  const s=await h.done();assert.equal(s.calls,0);assert.equal(s.host.ledger.reservedTokens,0);
});

test('settlement storage fault retains failed session until actual owner exit; no green cleanup',async t=>{
  const h=await harness(t,'settle_fail'),a=await h.attach(0);
  assert.equal(JSON.parse(await a.ports.request(h.frame(a))).code,'accepted');
  let reply;
  for(let sequence=2;sequence<30;sequence++){
    reply=JSON.parse(await a.ports.request(h.frame(a,'state',sequence)));
    if(reply.payload.stage==='settled')break;
    await new Promise(yes=>setTimeout(yes,10));
  }
  assert.equal(reply.payload.stage,'settled');assert.notEqual(reply.payload.code,'model_settled');
  h.boot.cancel(a.lease);assert.equal(await h.boot.retire(a.lease),false);
  assert.equal(h.candidate.parents.status().sessionOwnerPending,true);
  const s=await h.done(3);assert.equal(s.host.closed,false);assert.equal(s.fixtureDisposedUnverifiedFile,true);
  assert.equal(s.lockHeld,true);assert(s.host.ledger.reservedTokens>64);assert.equal(s.calls,1);
  assert.equal(h.candidate.parents.status().sessionOwnerPending,false);assert.equal(h.candidate.parents.status().cleanupFailed,true);
});

test('duplicate backend offer never reaches a parent or model',async t=>{
  const h=await harness(t,'duplicate_offer',false);await assert.rejects(h.boot.ready,/resident_frame_denied/);
  assert.equal((await h.done()).calls,0);
});

test('unexpected actual child death closes physical boot but not a clean session',async t=>{
  const h=await harness(t),a=await h.attach(0),raw=h.frame(a);h.child.kill();await h.exit;await h.boot.bootExit;
  assert.equal(h.boot.status().bootClosed,true);assert.equal(h.boot.status().openSockets,0);
  assert.equal(h.candidate.parents.status().sessionOwnerPending,false);assert.equal(h.candidate.parents.status().cleanupFailed,true);
  await assert.rejects(a.ports.request(raw),/resident_session_denied/);
  await assert.rejects(createResidentBoot({enabled:true,child:h.child,isCurrent:()=>true,parents:h.candidate.parents,lifecycle:h.lifecycle}),/resident_ports_invalid/);
});

test('resident bootstrap synchronous safety revocation must remove late subscription',async t=>{
  await assert.rejects(harness(t,'subscribe_stop'),/resident_boot_failed/);
});

test('resident current-backend identity change revokes boot without touching user applications',async t=>{
  const h=await harness(t);await h.attach(0);h.state.backend={};
  await new Promise(yes=>setTimeout(yes,35));
  assert.equal(h.boot.status().stopped,true);assert.equal((await h.done()).calls,0);
});

test('resident assembly import edges remain exact, with no production app or budget construction',()=>{
  const scan=scanImports(fs.readFileSync(path.join(root,'desktop/local-agent-resident-boot.js'),'utf8'));
  assert.deepEqual(scan.violations,[]);
  assert.deepEqual(scan.imports.map(x=>x.specifier).sort(),['node:child_process','./local-agent-runtime/parent.contract','node:net','node:crypto','node:perf_hooks',
    './local-agent-runtime/messages.contract','./local-agent-runtime/policy.contract','./local-agent-private-admission','./local-agent-runtime/session-owner.contract'].sort());
  const script='import ast,json,pathlib; t=ast.parse(pathlib.Path("engine/core/local_agent_resident_host.py").read_text());print(json.dumps({"imports":[n.module for n in ast.walk(t) if isinstance(n,ast.ImportFrom)]+[a.name for n in ast.walk(t) if isinstance(n,ast.Import) for a in n.names],"newBudget":any(isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=="ComputerRunBudget" for n in ast.walk(t))}))';
  const p=spawnSync(python,['-c',script],{cwd:root,windowsHide:true,encoding:'utf8'});assert.equal(p.status,0,p.stderr);
  const graph=JSON.parse(p.stdout);assert.equal(graph.newBudget,false);
  assert.deepEqual(graph.imports.sort(),[null,'local_agent_parent_registry','local_agent_append_ledger'].sort());
  for(const f of ['desktop/main.js','desktop/preload.js','desktop/backend-bridge.js','desktop/source-launch.js','engine/bot.py'])
    assert.equal(/local-agent-resident|local_agent_resident/.test(fs.readFileSync(path.join(root,f),'utf8')),false,f);
});
