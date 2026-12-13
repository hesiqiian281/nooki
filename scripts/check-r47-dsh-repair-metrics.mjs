import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const out=path.resolve('.runtime-cache/r47-dsh-offline-repair-20261116');
const {observeRuntime,requireNoDispatch}=await import(pathToFileURL(path.join(out,'candidate-source/runtime/runtime-metrics.mjs')));
let originalCalls=0;
const original=()=>{originalCalls++;throw Error('original_must_not_dispatch');};
const log=[],agent={session:{log}};
const api={llm:{stream:original,prepareCall:original,adapterStream:original,listProviders:()=>[]},
  tools:{execute:original,prepareExecution:original,prepareScheduledExecution:original,dispatchToolBody:original,dispatchScheduledExecution:original,
    wireSchemas:actual=>{assert.equal(actual,agent);return {knownNames:[]};}},
  sessionController:{agents:{resolveAgent:async id=>{assert.equal(id,'owned-only');return {agent};}}}};
const metrics=observeRuntime(api,()=> 'owned-only');const zero=await metrics();requireNoDispatch(zero);
for(const [service,name] of [[api.llm,'stream'],[api.llm,'prepareCall'],[api.llm,'adapterStream'],
    [api.tools,'execute'],[api.tools,'prepareExecution'],[api.tools,'prepareScheduledExecution'],[api.tools,'dispatchToolBody'],[api.tools,'dispatchScheduledExecution']])assert.throws(()=>service[name]({}),/audit_dispatch_forbidden/);
log.push({type:'request/header'},{type:'request/header'},{type:'tool/call'});
const nonzero=await metrics();
assert.deepEqual([nonzero.modelStreamAttempts,nonzero.modelPrepareAttempts,nonzero.modelAdapterAttempts,nonzero.toolExecuteAttempts,nonzero.toolPrepareAttempts,nonzero.toolDispatchAttempts],[1,1,1,1,2,2]);
assert.equal(nonzero.sessionRequestHeaders,2);assert.equal(nonzero.sessionToolCalls,1);assert.equal(originalCalls,0);assert.throws(()=>requireNoDispatch(nonzero),/audit_nonzero_observation/);
fs.writeFileSync(path.join(out,'metrics-counter-check.json'),JSON.stringify({zero,nonzero,originalCalls,realModelCalls:0,realTools:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({allCounterHooksMeasured:true,syntheticLogCountsMeasured:true,originalCalls:0}));
