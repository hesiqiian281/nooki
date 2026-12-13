'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),asar=require('@electron/asar'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r38-message-boundaries-20261114');
const candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r38-qq-message-boundaries'),prior=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background');
const bundle=path.join(candidate,'bundle/win-unpacked'),stage=path.join(candidate,'stage/app');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const manifest=read(path.join(candidate,'manifest.json')),proof=read(path.join(candidate,'asar-stage-proof.json')),pack=read(path.join(candidate,'pack-result.json'));
assert.equal(Object.keys(manifest).length,1602);assert.equal(Object.keys(proof).length,475);assert.equal(pack.revision,'ph1-r38-qq-message-boundaries');
for(const [n,h]of Object.entries(manifest))assert.equal(hash(fs.readFileSync(path.join(bundle,n))),h,n);
for(const [n,h]of Object.entries(proof)){assert.equal(hash(fs.readFileSync(path.join(stage,n))),h,n);assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),h,n);}
const old=read(path.join(prior,'manifest.json')),oldProof=read(path.join(prior,'asar-stage-proof.json'));
assert.equal(hash(fs.readFileSync(path.join(prior,'manifest.json'))),'d21d32cb420461cd6888305ff1a97bd61d07eb786ec5c8aad586cfa60f1ecedf');
for(const [n,h]of Object.entries(old))assert.equal(hash(fs.readFileSync(path.join(prior,'bundle/win-unpacked',n))),h,n);
for(const [n,h]of Object.entries(oldProof)){assert.equal(hash(fs.readFileSync(path.join(prior,'stage/app',n))),h,n);assert.equal(hash(asar.extractFile(path.join(prior,'bundle/win-unpacked/resources/app.asar'),n.split('/').join(path.sep))),h,n);}
const protectedFiles=read(path.join(e,'protected-before.json'));for(const [n,h]of Object.entries(protectedFiles))assert.equal(hash(fs.readFileSync(path.join(root,n))),h,n);
const first=path.join(e,'unreleased-first-seal'),firstManifest=read(path.join(first,'manifest.json'));
for(const [n,h]of Object.entries(firstManifest)){const backup=path.join(first,n);assert.equal(hash(fs.readFileSync(fs.existsSync(backup)?backup:path.join(bundle,n))),h,'first seal '+n);}
assert.equal(hash(fs.readFileSync(path.join(first,'resources/app.asar'))),manifest['resources/app.asar'],'UI/IPC observed the same final ASAR');
const sourceBefore=read(path.join(e,'source-before.json')),allowed=new Set(['engine/core/batch.py','engine/core/chatlog.py','engine/plugins/deepseek_chat.py','engine/test_chat_context_recovery.py','HANDOFF.md','TODO.md','docs/R27-cross-channel-delivery-plan.md']);
const sourceChanges={};for(const [n,h]of Object.entries(sourceBefore)){const after=hash(fs.readFileSync(path.join(root,n)));if(after!==h){assert(allowed.has(n),'unrelated prior source changed '+n);sourceChanges[n]={before:h,after};}}
assert.equal(Object.keys(sourceChanges).length,7);
for(const n of ['core/prompt.py','core/personas.py','core/llm.py','core/relation.py','core/chat_service.py','core/persona_memory_link.py','core/persona_chat_context.py','core/stickers.py','plugins/sticker_cmd.py'])assert.equal(manifest['resources/engine/'+n],old['resources/engine/'+n],n);
for(const row of read(path.join(e,'candidate-source-delivery.json')))assert.equal(row.sha256,manifest['resources/engine/'+row.path],row.path);
for(const d of read(path.join(e,'documentation-preservation.json'))){const bytes=fs.readFileSync(path.join(root,d.path));assert.equal(hash(bytes),d.afterSha256);assert.equal(hash(bytes.subarray(d.prefixBytes)),d.beforeSha256);assert.equal(bytes.length-d.prefixBytes,d.beforeBytes);}
const expected=[['target-delivery.log',0,24],['history-adjacent-final.log',0,41],['protocol-final.log',0,72],['rollback-first.log',0,1],['composition-first.log',0,23],['build-first.log',0,13],['backend-second.log',0,2],['ui-sealed-first.log',0,null],['launch-check.log',0,null],['pack-final.log',0,null],['r37-baseline.log',1,11],['target-first.log',1,24],['history-adjacent-first.log',1,41],['history-adjacent-r37-baseline.log',1,41],['backend-first.log',1,null]];
const logs={};for(const [n,exit,count]of expected){const b=fs.readFileSync(path.join(e,n)),text=b.toString('utf8').replace(/^\uFEFF/,'');assert.equal(Number(fs.readFileSync(path.join(e,n+'.exit'),'utf8').replace(/^\uFEFF/,'').trim()),exit,n);if(count&&/Ran \d+ tests?/.test(text))assert(text.includes('Ran '+count+' test'),n);if(exit===0&&/Ran \d+ tests?/.test(text))assert(/^OK$/m.test(text),n);logs[n]={exit,count,sha256:hash(b)};}
assert(fs.readFileSync(path.join(e,'r37-baseline.log'),'utf8').includes('AssertionError: 1 != 2'));
const jsonLines=n=>fs.readFileSync(path.join(e,n),'utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(s=>s.startsWith('{')).map(s=>JSON.parse(s));
const backend=jsonLines('backend-second.log').find(v=>v.originalBotEntrypoint);assert(backend.ok&&backend.cycles.length===2);assert.notEqual(backend.cycles[0].pid,backend.cycles[1].pid);for(const v of backend.cycles)assert(v.ready&&v.normalExit.code===0&&v.portReleased&&v.cold.deduplicatedAfterColdRead);
assert.equal(backend.sameOwnedHistory,true);assert.equal(backend.userProfileOpened,false);
const ipc=read(path.join(e,'candidate-ipc-observed.json'));assert.equal(ipc.ipcResult.revision,pack.revision);assert.equal(ipc.artifactSha256,manifest['resources/app.asar']);
const build=jsonLines('build-first.log').find(v=>v.actualAsarIpc);assert.equal(build.checks,13);
assert.equal(jsonLines('composition-first.log').find(v=>v.actualCandidateImports).checks,23);
const ui=jsonLines('ui-sealed-first.log').find(v=>v.actualRenderer);assert(ui.ok&&ui.sealed&&ui.actualChatIpc&&ui.draftPreserved);assert.equal(ui.actualPreloadBodySha256,proof['desktop/preload.js']);
const capturedFixture=fs.readFileSync(path.join(e,'target-delivery.log'),'utf8').match(/owned fixtures: ([^\r\n]+)/);assert(capturedFixture);
const artifactDir=path.resolve(capturedFixture[1],'media-results');assert(artifactDir.startsWith(e+path.sep));
const artifactFiles=fs.readdirSync(artifactDir).filter(n=>n.endsWith('.json')),testFiles=artifactFiles.filter(n=>n.startsWith('test_')&&!n.endsWith('-history.json')&&!n.endsWith('-other.json'));
assert.equal(testFiles.length,24);let fakeHttp=0;const artifactHashes={};
for(const n of artifactFiles){const b=fs.readFileSync(path.join(artifactDir,n));artifactHashes[path.relative(root,path.join(artifactDir,n)).split(path.sep).join('/')]=hash(b);if(testFiles.includes(n)){const v=JSON.parse(b.toString('utf8'));fakeHttp+=Array.isArray(v)?v.filter(i=>i.wire).length:(v.wires||[]).length;}}
assert.equal(fakeHttp,32);
const boundary=read(path.join(artifactDir,'qq-two-platform-messages-boundary.json'));assert.equal(boundary.userRows,2);assert.deepEqual(boundary.queuedOriginalIds,boundary.sourceMessages.map(v=>String(v.id)));
const rows=boundary.history.filter(r=>r.role==='user');for(let i=0;i<2;i++){assert(rows[i].content.includes(boundary.sourceMessages[i].text));assert.equal(rows[i].meta.qq_message_id,String(boundary.sourceMessages[i].id));assert.equal(rows[i].meta.qq_actor_id,'12345');assert.equal(rows[i].meta.qq_self_id,'99999');}
for(const row of boundary.history.filter(r=>r.role==='assistant'))assert(!row.meta.qq_message_id);
const status=spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(status.status,0);
const statusLines=t=>t.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/).filter(Boolean),before=statusLines(fs.readFileSync(path.join(e,'git-before.txt'),'utf8')),after=new Set(statusLines(status.stdout));for(const line of before)assert(after.has(line),'original dirty removed '+line);
const syntax=[];for(const n of ['scripts/prepare-companion-r38.cjs','scripts/pack-companion-r38.cjs','scripts/check-r38-build.cjs','scripts/probe-r38-backend.cjs','scripts/probe-r38-ui.cjs','scripts/run-r38-ui-probe.cjs','scripts/verify-r38-delivery.cjs']){const r=spawnSync(process.execPath,['--check',path.join(root,n)],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);syntax.push(n);}
const python=['core/batch.py','core/chatlog.py','plugins/deepseek_chat.py','plugins/desktop_app.py'].map(n=>path.join(bundle,'resources/engine',n));
const parse=spawnSync(path.join(bundle,'resources/runtime/python.exe'),['-I','-B','-c','import ast,json,sys;[ast.parse(open(p,encoding="utf-8").read(),filename=p) for p in json.loads(sys.stdin.read())]'],{input:JSON.stringify(python),encoding:'utf8',windowsHide:true});assert.equal(parse.status,0,parse.stderr);
const report='docs/数字伙伴_R38QQ原消息边界保留与独立候选_2026-11-14.md';
const result={revision:pack.revision,offlineDeliveryComplete:true,realUserAcceptance:false,currentUserBackendVerified:false,realOneBotVerified:false,artifactCount:1602,asarFileCount:475,manifestSha256:hash(fs.readFileSync(path.join(candidate,'manifest.json'))),
 oldR37ArtifactsVerified:1602,oldR37MappingsVerified:475,oldMetadataAndLaunchersVerified:Object.keys(protectedFiles).length,unreleasedFirstSealPreserved:true,sourceChanges,originalDirtyPreserved:before.length,currentDirty:after.size,
 tests:{target:24,historyAdjacent:41,protocolAdjacent:72,actualMountedRoutes:23,finalAsarBuildIpc:13,oldR37Loader:1,fullBackendColdCycles:2,hiddenRendererPreloadIpc:true,fakeHttpInFinalTarget:32},logs,syntax:{js:syntax.length,python:python.length},
 originalQqBoundariesPreserved:true,oldUnknownBoundariesOrIdsInvented:false,modelsStillUseOriginalBatching:true,extraPerMessageModelCallsAdded:false,entry:pack.entry,rollbackEntry:'Start-Companion-R37-Natural-Background.cmd',profile:pack.profile,port:pack.port,documentation:report,
 realApiCalls:0,credentialReads:0,privateDataReads:0,qqOperations:0,userApplicationOperations:0,old319LedgerReadOrWritten:false,productionRulesAndModelParametersUnchanged:true,overallNaturalReceiptGoalComplete:false,realPureStickerStyleVerified:false};
fs.writeFileSync(path.join(e,'artifact-hashes.json'),JSON.stringify(artifactHashes,null,2),{flag:'wx'});fs.writeFileSync(path.join(e,'git-after.txt'),status.stdout,{flag:'wx'});fs.writeFileSync(path.join(e,'delivery-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});
const owner=read(path.join(e,'owner.json'));Object.assign(owner,{status:'complete',revision:pack.revision,verification:'delivery-verification.json',realUserAcceptance:false});fs.writeFileSync(path.join(e,'owner.json'),JSON.stringify(owner,null,2));
fs.writeFileSync(path.join(e,'CURRENT.md'),'# R38 已独立交付离线，真人待验\n\n入口'+pack.entry+'；修订'+pack.revision+'，同R28资料/18298。原QQ消息分条入史/来源/重载已修，模型合批用途保留。24/41/72/23/13/1检查、双冷启动及隐藏UI通过；首败与未发布首封保留。R37及旧资料/账本不动，真实API/key/QQ/现用应用操作0。详见'+report+'和delivery-verification.json。停在本批交付，不恢复旧319实验或系统转述新任务。\n');
console.log(JSON.stringify({ok:true,revision:result.revision,artifactCount:1602,asarFileCount:475,oldR37Verified:1602,oldDirtyPreserved:before.length,currentDirty:after.size,tests:result.tests,realApiCalls:0,realUserAcceptance:false,report}));
