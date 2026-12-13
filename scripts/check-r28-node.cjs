'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),app=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/stage/app');
const own=['desktop/r28-daily-ipc.test.js','desktop/r28-daily-ui.test.js','desktop/r28-stage-ui.test.js',
 'desktop/r28-work-progress.test.js','desktop/r28-stage-work.test.js','desktop/r28-stage-view.test.js','desktop/r28-release-identity.test.js'];
const adjacent=['desktop/r26-dsh-router.test.js','desktop/r26-dsh-chat-bridge.test.js','desktop/r26-capability-ipc.test.js',
 'desktop/r26-capabilities-ui.test.js','desktop/r27-daily-ipc.test.js','desktop/r27-daily-ui.test.js',
 'desktop/dsh-readonly-bridge/index.test.js','desktop/dsh-readonly-bridge/reasoning-broker.test.js'];
const output=fs.mkdtempSync(path.join(root,'.runtime-cache/r27-continuation-20261112/node-adjacent-'));
const generated=[];
for(const [i,file]of adjacent.entries()){
 const original=path.join(root,file);let source=fs.readFileSync(original,'utf8');
 // Preserve the original R27 tests unchanged. Only these owned copies adapt
 // the R28 native-view fixture and the deliberately replaced no-provider text.
 if(file==='desktop/r27-daily-ipc.test.js'){
  source=source.replace("dialog:dialog||{showMessageBox:async()=>({response:1})},requestApi:async(...args)=>{calls.push(args);",
   "mainWindow:{isDestroyed:()=>false,isVisible:()=>true},view:{current:()=>({personaId:PID,epoch:1,busy:false})},hostToken:'synthetic-host-token',dialog:Object.fromEntries(Object.entries(dialog||{showMessageBox:async()=>({response:1})}).map(([name,fn])=>[name,(...a)=>fn(a.at(-1))])),requestApi:async(...args)=>{calls.push(args);if(args[0]==='/app/api/r28/view')return{ok:true};");
 }
 if(file==='desktop/r27-daily-ui.test.js'){
  source=source.replace('settings has literal no-model notice, import renders safe image, and selftest is separate','R28 bounded-provider notice, safe import and separate local selftest');
  const before='assert.match(box.children[3].textContent,/尚未接模型/);';if(!source.includes(before))throw Error('R27 notice fixture anchor changed');
  source=source.replace(before,"assert.match(box.children[3].textContent,/本次原生批准/);assert.match(box.children[3].textContent,/客户端预算/);assert.match(box.children[3].textContent,/不发送 QQ/);");
 }
 const rewritten=source.replace(/require\((['"])(\.{1,2}\/[^'"]+)\1\)/g,(_match,_q,name)=>{
  const resolved=path.resolve(path.dirname(original),name),relative=path.relative(root,resolved),staged=path.join(app,relative);
  const target=fs.existsSync(staged)||fs.existsSync(staged+'.js')||fs.existsSync(path.join(staged,'index.js'))?staged:resolved;
  return 'require('+JSON.stringify(target)+')';
 });
 const dest=path.join(output,i+'.test.cjs');fs.writeFileSync(dest,rewritten);generated.push(dest);
}
// No suppliers, apps or real DSH workers are launched: the selected tests use
// fake transports/tools and the bridge's direct protocol/lifecycle methods.
const result=spawnSync(process.execPath,['--test',...own.map(n=>path.join(root,n)),...generated],{cwd:root,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:4*1024*1024});
process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');if(result.error)console.error(result.error.code);
process.exitCode=result.status===0?0:1;
