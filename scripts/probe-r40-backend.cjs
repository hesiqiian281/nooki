'use strict';
// One full isolated startup/ready/stability/normal-exit cycle, not two old matrices.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r37-backend.cjs');
let source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r37-natural-background','candidate-ph1-r40-reminder-voice')
 .replaceAll('r37-natural-background-stickers-20261113','r40-reminder-voice-20261114').replaceAll('r37_backend_offline.py','r40_backend_offline.py');
source=source.replace("assert(ready,'backend readiness');await wait(2200);",
 "assert(ready,'backend readiness');const build=await (await fetch('http://127.0.0.1:'+port+'/app/api/r28/build',{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(1000)})).json();assert.equal(build.revision,'ph1-r40-reminder-voice');await wait(2200);");
source=source.replace('ready:true,stableMs:2200','ready:true,pid:child.pid,revision:build.revision,stableMs:2200');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
