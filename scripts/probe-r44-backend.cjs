'use strict';
// Reuse the original full bot/uvicorn lifecycle with the same offline guard.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), assert = require('node:assert/strict');
const original = path.join(__dirname, 'probe-r37-backend.cjs');
let source = fs.readFileSync(original, 'utf8')
  .replaceAll('candidate-ph1-r37-natural-background', 'candidate-ph1-r44-shared-services')
  .replaceAll('r37-natural-background-stickers-20261113', 'r44-shared-services-20261114')
  .replaceAll('r37_backend_offline.py', 'r44_backend_offline.py');
const anchor = "assert(ready,'backend readiness');await wait(2200);";
assert.equal(source.split(anchor).length, 2);
source = source.replace(anchor, `assert(ready,'backend readiness');
  const build=await (await fetch('http://127.0.0.1:'+port+'/app/api/r28/build',{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(1000)})).json();
  assert.equal(build.revision,'ph1-r44-shared-services');
  const management=await (await fetch('http://127.0.0.1:'+port+'/console',{signal:AbortSignal.timeout(1000)})).text();
  assert(management.includes("operation==='shared_adopt'"));assert(management.includes('回退到桌面并保留新互动'));
  const denied=await fetch('http://127.0.0.1:'+port+'/console/api/relation',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'shared_adopt',persona_id:'p_12345678',confirmed:true}),signal:AbortSignal.timeout(1000)});
  assert.equal(denied.status,403,'blank profile requires original administrator setup');
  assert.equal((await denied.json()).need_setup,true,'denial is original setup gate, not an arbitrary error');
  await wait(2200);`);
source = source.replace('ready:true,stableMs:2200', 'ready:true,pid:child.pid,revision:build.revision,managementPageActual:true,managementUnauthorizedDenied:true,stableMs:2200');
const compiled = new Module(original, module); compiled.filename = original; compiled.paths = module.paths; compiled._compile(source, original);
