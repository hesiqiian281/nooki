'use strict';
// Same immutable-payload/document proof convention as R35, scoped to identity.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/r36-build-identity-20261113');
const candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r36-build-identity'),prior=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r35-shared-settings');
const app=path.join(candidate,'stage/app'),bundle=path.join(candidate,'bundle/win-unpacked');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const owner=read(path.join(evidence,'owner.json'));assert.equal(owner.taskId,'whale-r36-build-identity-20261113');assert.equal(owner.status,'in_progress');assert(!fs.existsSync(path.join(evidence,'delivery-verification.json')));
const protectedFiles=read(path.join(evidence,'protected-before.json'));assert.equal(Object.keys(protectedFiles).length,23571);
for(const [name,digest] of Object.entries(protectedFiles))assert.equal(hash(fs.readFileSync(path.join(root,name))),digest,'protected '+name);
const manifest=read(path.join(candidate,'manifest.json')),baseline=read(path.join(candidate,'baseline-manifest.json')),proof=read(path.join(candidate,'asar-stage-proof.json')),oldProof=read(path.join(prior,'asar-stage-proof.json')),pack=read(path.join(candidate,'pack-result.json'));
assert.equal(Object.keys(manifest).length,1599);assert.equal(Object.keys(proof).length,473);assert.deepEqual(Object.keys(manifest).sort(),Object.keys(baseline).sort());
assert.deepEqual(pack.changed.slice().sort(),['resources/app.asar','resources/engine/plugins/desktop_app.py']);
const asarChanges=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','desktop/r28-daily-ipc.js','ui/app.js','ui/index.html'];
assert.deepEqual(Object.keys(pack.asarChanged).sort(),asarChanges.sort());
assert.equal(pack.revision,'ph1-r36-build-identity');assert.equal(pack.port,18298);assert.equal(pack.profile,'WhaleBuddy-R28-Unified-Daily-20261112');
for(const [name,digest] of Object.entries(manifest)){
 assert.equal(hash(fs.readFileSync(path.join(bundle,name))),digest,name);
 if(!pack.changed.includes(name))assert.equal(digest,baseline[name],'unrelated payload '+name);
}
for(const [name,digest] of Object.entries(proof)){
 assert.equal(hash(fs.readFileSync(path.join(app,name))),digest,'stage '+name);
 assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),name.split('/').join(path.sep))),digest,'ASAR '+name);
 if(!asarChanges.includes(name))assert.equal(digest,oldProof[name],'unrelated ASAR '+name);
}
const oldPlugin=fs.readFileSync(path.join(prior,'bundle/win-unpacked/resources/engine/plugins/desktop_app.py'),'utf8');
assert.equal(oldPlugin.split('revision="ph1-r35-shared-settings"').length,2);
assert.equal(fs.readFileSync(path.join(bundle,'resources/engine/plugins/desktop_app.py'),'utf8'),oldPlugin.replace('revision="ph1-r35-shared-settings"','revision="ph1-r36-build-identity"'),'Python is stamp-only');
const oldIpc=fs.readFileSync(path.join(prior,'stage/app/desktop/r28-daily-ipc.js'),'utf8');
assert.equal(fs.readFileSync(path.join(app,'desktop/r28-daily-ipc.js'),'utf8'),oldIpc
 .replace('const PID = /^p_[a-f0-9]{8}$/;',"const BUILD_REVISION = require('../package.json').whaleExperienceRevision;\nconst PID = /^p_[a-f0-9]{8}$/;")
 .replace("result?.revision==='ph1-r30-daily-integration'","typeof BUILD_REVISION==='string' && BUILD_REVISION.length>0 && result?.revision===BUILD_REVISION"),'IPC safety unchanged outside strict metadata match');
const metadata=read(path.join(app,'package.json'));assert.equal(metadata.whaleExperienceRevision,pack.revision);
assert(fs.readFileSync(path.join(app,'ui/index.html'),'utf8').includes('data-build-revision="'+pack.revision+'"'));
assert(fs.readFileSync(path.join(app,'ui/app.js'),'utf8').includes('revision: document.documentElement.dataset.buildRevision'));
const commands=[
 ['R35 packaged Python -I -B scripts/check-r36-bundle-composition.py --baseline','baseline-routes.log','baseline-routes.exit.txt',0,/"revision": "ph1-r35-shared-settings"/,23],
 ['node scripts/check-r36-build.cjs --baseline','baseline-asar-first.log','baseline-asar-first.exit.txt',1,/final ASAR IPC must accept its own actual mounted backend revision/,null],
 ['R36 packaged Python -I -B scripts/check-r36-bundle-composition.py','candidate-routes.log','candidate-routes.exit.txt',0,/"revision": "ph1-r36-build-identity"/,23],
 ['node scripts/check-r36-build.cjs --stage','stage-build.log','stage-build.exit.txt',0,/"checks":12/,12],
 ['node scripts/check-r36-node.cjs','node-first.log','node-first.exit.txt',0,/pass 183[\s\S]*fail 0/,183],
 ['node scripts/pack-companion-r36-identity.cjs','pack-first.log','pack-first.exit.txt',0,/"artifacts":1599/,null],
 ['node scripts/check-r36-build.cjs','final-asar-build.log','final-asar-build.exit.txt',0,/"actualAsarIpc":true/,12],
 ['node scripts/run-r36-ui-probe.cjs --sealed','ui-sealed-settings.log','ui-sealed-settings.exit.txt',0,/"ipcErrors":false[\s\S]*"exitHex":"0x0"/,null],
 ['Start-Companion-R36-Build-Identity.cmd --check-only','launch-check-only.log','launch-check-only.exit.txt',0,/application not started/,null],
 ['node scripts/update-r36-docs.cjs','docs-first.log','docs-first.exit.txt',0,/"priorBodiesPreserved":true/,null],
];
const logs={};for(const [command,name,exitFile,exit,pattern,count] of commands){const bytes=fs.readFileSync(path.join(evidence,name));assert(pattern.test(bytes.toString('utf8')),name);assert.equal(fs.readFileSync(path.join(evidence,exitFile),'utf8').trim(),String(exit));logs[name]={command,exit,count,exitFile,sha256:hash(bytes)};}
const observed=read(path.join(evidence,'candidate-ipc-observed.json'));assert.equal(observed.sourceMode,'asar');assert.equal(observed.metadataRevision,pack.revision);assert.equal(observed.ipcResult.ok,true);assert.equal(observed.ipcResult.revision,pack.revision);assert.equal(observed.route.routeCount,1);assert.equal(observed.route.anonymousStatus,401);assert.equal(observed.route.nonLoopbackStatus,401);assert.equal(observed.artifactSha256,manifest['resources/app.asar']);
const oldObserved=read(path.join(evidence,'baseline-ipc-observed.json'));assert.equal(oldObserved.ipcResult.ok,false);assert.equal(oldObserved.route.response.revision,'ph1-r35-shared-settings');
const uiPath='ui-r36-sealed-nfL3Dd/result.json',ui=read(path.join(evidence,uiPath));assert.equal(ui.ok,true);assert.equal(ui.sealed,true);assert.equal(ui.actualPreloadBodySha256,proof['desktop/preload.js']);
for(const n of ['buildIdentityChecked','wrongBuildRejected','originalManagerOnly','compactReminder','visibleControlsHitTested','errorNeverRetried','reminderReloaded'])assert.equal(ui[n],true,n);
assert.deepEqual(ui.buildReceipts,[{route:'/app/api/r28/build',revision:pack.revision},{route:'/app/api/r28/build',revision:'ph1-r35-shared-settings'}]);
assert.equal(ui.sharedSettingSaves,1);assert.equal(ui.editCalls,1);assert.equal(ui.realApiCalls,0);assert.equal(ui.privateChatReads,0);assert.equal(ui.qqOperations,0);assert.deepEqual(ui.errors,[]);assert.deepEqual(ui.diagnostics,[]);
assert.equal(fs.readFileSync(path.join(evidence,'ui-sealed-first.exit.txt'),'utf8').trim(),'1');assert(fs.statSync(path.join(evidence,'ui-sealed-first.log')).size>0);
const screenshots=Object.fromEntries(['synthetic-build-confirmed.png','synthetic-build-mismatch.png'].map(n=>{const p=path.join(path.dirname(uiPath),n);return[p,hash(fs.readFileSync(path.join(evidence,p)))];}));
const sourceBefore=read(path.join(evidence,'source-before.json'));assert.equal(hash(fs.readFileSync(path.join(root,'AGENTS.md'))),sourceBefore['AGENTS.md']);
for(const update of read(path.join(evidence,'doc-updates.json'))){const bytes=fs.readFileSync(path.join(root,update.name)),prefix=fs.readFileSync(path.join(evidence,update.addition));assert.equal(prefix.length,update.bytes);assert(bytes.subarray(update.offset,update.offset+prefix.length).equals(prefix));assert.equal(hash(Buffer.concat([bytes.subarray(0,update.offset),bytes.subarray(update.offset+prefix.length)])),update.before,'prior doc '+update.name);}
const status=spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:4*1024*1024});assert.equal(status.status,0);
const before=fs.readFileSync(path.join(evidence,'git-before.txt'),'utf8').split(/\r?\n/).filter(Boolean),after=new Set(status.stdout.split(/\r?\n/).filter(Boolean));for(const row of before)assert(after.has(row),'dirty lost '+row);assert.equal(before.filter(n=>n!=='?? scripts/prepare-companion-r36.cjs').length,1739);
for(const [args,value] of [[['branch','--show-current'],'main'],[['rev-parse','--short','HEAD'],'dc4eb32']]){const r=spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(r.status,0);assert.equal(r.stdout.trim(),value);}
const scripts=fs.readdirSync(path.join(root,'scripts')).filter(n=>/r36.*\.(?:py|cjs)$/.test(n)).map(n=>'scripts/'+n);
const js=[...scripts.filter(n=>n.endsWith('.cjs')),...asarChanges.filter(n=>n.endsWith('.js')).map(n=>path.relative(root,path.join(app,n)))];
for(const name of js){const r=spawnSync(process.execPath,['--check',path.join(root,name)],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(r.status,0,name+': '+r.stderr);}
const py=[...scripts.filter(n=>n.endsWith('.py')),path.relative(root,path.join(bundle,'resources/engine/plugins/desktop_app.py'))];
const r=spawnSync(path.join(bundle,'resources/runtime/python.exe'),['-I','-B','-c','import sys,json,pathlib\nfor p in json.loads(sys.stdin.read()): compile(pathlib.Path(p).read_bytes(),p,"exec")'],{cwd:root,encoding:'utf8',windowsHide:true,input:JSON.stringify(py)});assert.equal(r.status,0,r.stderr);
const result={taskId:owner.taskId,revision:pack.revision,artifactCount:1599,asarFileCount:473,protectedCount:23571,originalDirtyPreserved:1739,snapshotDirtyRows:before.length,finalDirtyCount:after.size,
 changedPayloads:pack.changed,asarChanged:Object.keys(pack.asarChanged),nodeSyntaxCount:js.length,pythonSyntaxCount:py.length,
 logs,uiResult:uiPath,screenshots,oldFailurePreserved:true,sourceOfTruth:'trusted package whaleExperienceRevision; exact IPC and stamped UI/backend prepack check',
 originalServicesUnchanged:true,stickerChanges:false,realModelCalls:0,realCredentialReads:0,privateChatOrMemoryRead:false,qqOperations:0,userProfileStarted:false,
 actualAsarIpcToCapturedActualMountedRoute:true,transport:'synthetic authenticated ASGI capture and owned UI replay; no real TCP',
 currentUserApiRevisionVerified:false,currentOneBotBackendVerified:false,fullUserApplicationRestartVerified:false,realUserAcceptance:false,
 manifestSha256:hash(fs.readFileSync(path.join(candidate,'manifest.json')))};
fs.writeFileSync(path.join(evidence,'git-after.txt'),status.stdout,{flag:'wx'});fs.writeFileSync(path.join(evidence,'delivery-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});
Object.assign(owner,{status:'complete',finishedAt:new Date().toISOString(),verification:'delivery-verification.json',manifestSha256:result.manifestSha256,realUserAcceptance:false});fs.writeFileSync(path.join(evidence,'owner.json'),JSON.stringify(owner,null,2));
console.log(JSON.stringify({revision:pack.revision,artifacts:1599,asar:473,protected:23571,originalDirty:1739,currentDirty:after.size,buildChecks:12,nodeTests:183,mountChecks:23,sealedUi:true,realApiCalls:0,currentUserApiRevisionVerified:false}));
