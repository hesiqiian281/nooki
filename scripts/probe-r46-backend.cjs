'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'probe-r37-backend.cjs');
let source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r37-natural-background','candidate-ph1-r46-shared-settings-dsh')
 .replaceAll('r37-natural-background-stickers-20261113','r46-shared-proactive-dsh-20261114').replaceAll('r37_backend_offline.py','r46_backend_offline.py');
const anchor="assert(ready,'backend readiness');await wait(2200);";assert.equal(source.split(anchor).length,2);
source=source.replace(anchor,`assert(ready,'backend readiness');
 const build=await (await fetch('http://127.0.0.1:'+port+'/app/api/r28/build',{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(1000)})).json();
 assert.equal(build.revision,'ph1-r46-shared-settings-dsh');
 const page=await (await fetch('http://127.0.0.1:'+port+'/console',{signal:AbortSignal.timeout(1000)})).text();
 assert(page.includes('whale-open-proactive'));assert(page.includes('本人共用不使用'));assert(page.includes('列出文件夹内容'));
 await wait(2200);`);
source=source.replace('ready:true,stableMs:2200','ready:true,revision:build.revision,actualManagementHtml:true,stableMs:2200');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
