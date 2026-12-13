'use strict';
// R33 delivery proof, narrowed to R34's reviewed files and owned offline evidence.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/r34-reply-protocol-20261113');
const candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r34-reply-protocol');
const app=path.join(candidate,'stage/app'),bundle=path.join(candidate,'bundle/win-unpacked');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const owner=read(path.join(evidence,'owner.json'));assert.equal(owner.taskId,'whale-r34-reply-protocol-20261113');assert.equal(owner.status,'in_progress');
assert(!fs.existsSync(path.join(evidence,'delivery-verification.json')),'already verified');
const protectedFiles=read(path.join(evidence,'protected-before.json'));assert.equal(Object.keys(protectedFiles).length,19425);
for(const [name,digest] of Object.entries(protectedFiles))assert.equal(hash(fs.readFileSync(path.join(root,name))),digest,'old artifact '+name);
const manifest=read(path.join(candidate,'manifest.json')),pack=read(path.join(candidate,'pack-result.json')),proof=read(path.join(candidate,'asar-stage-proof.json'));
assert.equal(Object.keys(manifest).length,1599);assert.equal(pack.changed.length,7);assert.equal(Object.keys(pack.asarChanged).length,7);assert.equal(Object.keys(proof).length,473);
assert.deepEqual(pack.addedPayloads,['resources/engine/core/desktop_reply_protocol.py']);assert.equal(pack.protocolVersion,2);
assert.equal(pack.revision,'ph1-r34-reply-protocol');assert.equal(pack.profile,'WhaleBuddy-R28-Unified-Daily-20261112');assert.equal(pack.port,18298);
for(const [name,digest] of Object.entries(manifest))assert.equal(hash(fs.readFileSync(path.join(bundle,name))),digest,name);
for(const [name,digest] of Object.entries(proof)){
 assert.equal(hash(fs.readFileSync(path.join(app,name))),digest,'stage '+name);
 assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),name.split('/').join(path.sep))),digest,'ASAR '+name);
}
const sourceMappings={'ui/chat-presentation.js':'app.asar/ui/chat-presentation.js'};
for(const name of ['desktop_reply_protocol.py','natural_capability_router.py','r26_capability_host.py','r28_runtime.py','r28_sticker_protocol.py'])sourceMappings['engine/core/'+name]='resources/engine/core/'+name;
for(const [name,target] of Object.entries(sourceMappings))assert.equal(hash(fs.readFileSync(path.join(root,name))),hash(fs.readFileSync(target.startsWith('app.asar/')?path.join(app,target.slice(9)):path.join(bundle,target))),name);
const sourceBefore=read(path.join(evidence,'source-before.json'));
const unchanged=['engine/core/desktop_memory_natural.py','engine/core/desktop_memory_intent.py','engine/core/natural_memory_transport.py','engine/core/chat_service.py','engine/core/llm.py'];
for(const name of unchanged)assert.equal(hash(fs.readFileSync(path.join(root,name))),sourceBefore[name],'unchanged memory/transport '+name);
const commands=[
 ['node scripts/check-r34-node.cjs','node-verified-final.log',/pass 177[\s\S]*fail 0/,177,'node-verified-final.exit.txt'],
 ['engine/.venv/Scripts/python.exe -I -B scripts/check-r34-offline.py --candidate --repairs','python-typed-final.log',/Ran 17 tests[\s\S]*\nOK/,17],
 ['.runtime-cache/companion-ph1/candidate-ph1-r34-reply-protocol/bundle/win-unpacked/resources/runtime/python.exe -I -B scripts/check-r34-offline.py --candidate --repairs','python-bundled-final.log',/Ran 17 tests[\s\S]*\nOK/,17,'python-bundled-final.exit.txt'],
 ['engine/.venv/Scripts/python.exe -I -B scripts/check-r34-offline.py --candidate --adjacent','python-adjacent.log',/Ran 72 tests[\s\S]*\nOK/,72],
 ['engine/.venv/Scripts/python.exe -I -B scripts/check-r34-offline.py --candidate --protocol','python-memory-guards.log',/Ran 72 tests[\s\S]*\nOK/,72],
 ['engine/.venv/Scripts/python.exe -I -B scripts/check-r34-offline.py --candidate --management','python-management.log',/Ran 36 tests[\s\S]*\nOK/,36],
 ['engine/.venv/Scripts/python.exe -I -B scripts/check-r34-offline.py --candidate --runtime-keep','python-r33-runtime.log',/Ran 6 tests[\s\S]*\nOK/,6],
 ['.runtime-cache/companion-ph1/candidate-ph1-r34-reply-protocol/bundle/win-unpacked/resources/runtime/python.exe -I -B scripts/check-r34-bundle-composition.py','bundle-composition-first.log',/"typedProtocolToOriginalHost": true/,null,'bundle-composition-first.exit.txt'],
 ['node scripts/run-r34-ui-probe.cjs --sealed','ui-sealed-final.log',/"ipcErrors":false[\s\S]*"exitHex":"0x0"/,null,'ui-sealed-final.exit.txt'],
 ['node scripts/pack-companion-r34-reply.cjs','pack-first.log',/"artifacts":1599/,null,'pack-first.exit.txt'],
 ['Start-Companion-R34-Reply-Protocol.cmd --check-only','launch-check-only.log',/application not started/,null,'launch-check-only.exit.txt'],
];
const logs={};
for(const [command,name,pattern,count,exitFile] of commands){
 const bytes=fs.readFileSync(path.join(evidence,name));assert(pattern.test(bytes.toString('utf8')),name);
 if(exitFile)assert.equal(fs.readFileSync(path.join(evidence,exitFile),'utf8').trim(),'0',exitFile);
 logs[name]={command,exit:0,count,exitEvidence:exitFile||'recorded_tool_result',sha256:hash(bytes)};
}
const retainedFirsts=['python-first.log','python-expanded.log','python-memory-diagnostic.log','node-first.log','ui-stage-first.log','ui-stage-fixed.log','ui-stage-final.log'];
for(const name of retainedFirsts)assert(fs.statSync(path.join(evidence,name)).size>0,name);
assert(/failures=4, errors=2/.test(fs.readFileSync(path.join(evidence,'python-first.log'),'utf8')));
assert(/protocol error missing/.test(fs.readFileSync(path.join(evidence,'ui-stage-first.log'),'utf8')));
const uiPath='ui-r34-sealed-liXekE/result.json',ui=read(path.join(evidence,uiPath));
assert.equal(ui.ok,true);assert.equal(ui.sealed,true);assert.equal(ui.layout.columns,5);assert.equal(ui.layout.scroll,true);assert.equal(ui.layout.managementOutside,true);
assert.equal(ui.actualPreloadBodySha256,proof['desktop/preload.js']);
for(const field of ['orderedSticker','failedStickerExplicit','reminderReloaded','errorDiagnosticReloaded','errorNeverRetried','ordinarySuccessUncluttered'])assert.equal(ui[field],true,field);
assert.equal(ui.reminderAcks,1);assert.equal(ui.editCalls,1);assert.equal(ui.diagnosticChats.length,1);assert.equal(ui.fakeChats.length,1);assert.equal(ui.bubbles.length,3);
assert.equal(ui.diagnosticLayout.direction,'column');assert.equal(ui.diagnosticLayout.below,true);assert(ui.diagnosticLayout.width>400);
assert.deepEqual(ui.errors,[]);assert.deepEqual(ui.diagnostics,[]);assert.equal(ui.realApiCalls,0);assert.equal(ui.privateChatReads,0);assert.equal(ui.qqOperations,0);
assert.deepEqual(ui.themes.map(t=>t.thumbnail),[88,88]);assert.notEqual(ui.themes[0].background,ui.themes[1].background);
for(const update of read(path.join(evidence,'doc-updates.json'))){
 const bytes=fs.readFileSync(path.join(root,update.name)),prefix=fs.readFileSync(path.join(evidence,update.addition));
 assert.equal(prefix.length,update.bytes);assert(bytes.subarray(update.offset,update.offset+prefix.length).equals(prefix));
 assert.equal(hash(Buffer.concat([bytes.subarray(0,update.offset),bytes.subarray(update.offset+prefix.length)])),update.before,'prior document body '+update.name);
}
const status=spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024});assert.equal(status.status,0);
const before=fs.readFileSync(path.join(evidence,'git-before.txt'),'utf8').split(/\r?\n/).filter(Boolean),after=new Set(status.stdout.split(/\r?\n/).filter(Boolean));
for(const row of before)assert(after.has(row),'dirty entry lost '+row);
for(const [args,expected] of [[['branch','--show-current'],'main'],[['rev-parse','--short','HEAD'],'dc4eb32']]){
 const result=spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(result.status,0);assert.equal(result.stdout.trim(),expected);
}
const sourceNames=[...Object.keys(sourceMappings),'engine/test_r34_reply_protocol.py','desktop/r34-reply-protocol.test.js',
 ...fs.readdirSync(path.join(root,'scripts')).filter(n=>/r34.*\.(?:py|cjs)$/.test(n)).map(n=>'scripts/'+n)];
const jsNames=[...new Set(sourceNames.filter(n=>/\.(?:js|cjs)$/.test(n)).concat(Object.keys(pack.asarChanged).filter(n=>n.endsWith('.js')).map(n=>path.relative(root,path.join(app,n)))))];
for(const name of jsNames){const result=spawnSync(process.execPath,['--check',path.join(root,name)],{cwd:root,windowsHide:true,encoding:'utf8'});assert.equal(result.status,0,name+': '+result.stderr);}
const pythonNames=[...new Set(sourceNames.filter(n=>n.endsWith('.py')).concat(pack.changed.filter(n=>n.endsWith('.py')).map(n=>path.relative(root,path.join(bundle,n)))))];
const compile='import sys,json,pathlib\nfor p in json.loads(sys.stdin.buffer.read().decode("utf-8")): compile(pathlib.Path(p).read_bytes(),p,"exec")\n';
const syntax=spawnSync(path.join(bundle,'resources/runtime/python.exe'),['-I','-B','-c',compile],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify(pythonNames)});assert.equal(syntax.status,0,syntax.stderr);
const sourceHashes=Object.fromEntries([...new Set(sourceNames.concat(unchanged,['HANDOFF.md','TODO.md','docs/R27-cross-channel-delivery-plan.md','Start-Companion-R34-Reply-Protocol.cmd']))].map(n=>[n,hash(fs.readFileSync(path.join(root,n)))]));
const result={taskId:owner.taskId,revision:pack.revision,artifactCount:1599,asarFileCount:473,protectedCount:Object.keys(protectedFiles).length,
 originalDirtyPreserved:before.filter(row=>row!=='?? scripts/prepare-companion-r34.cjs').length,snapshotDirtyRows:before.length,finalDirtyCount:after.size,
 logs,sourceMappings,sourceHashes,unchangedSource:unchanged,changedPayloads:pack.changed,addedPayloads:pack.addedPayloads,asarChanged:Object.keys(pack.asarChanged),nodeSyntaxCount:jsNames.length,pythonSyntaxCount:pythonNames.length,
 uiResult:uiPath,retainedFirsts,uiFixtureWarnings:'MaxListenersExceededWarning retained; repeated owned registrations',
 realModelCalls:0,realCredentialReads:0,privateChatOrMemoryRead:false,originalGalleryImageReads:0,qqOperations:0,userProfileStarted:false,oldExperimentsResumed:false,
 syntheticBackendReconstruction:true,actualCandidateMountAndShutdown:true,syntheticPageReload:true,fullUserApplicationRestartVerified:false,realUserAcceptance:false,
 rawRealModelFailureCause:'unknown',manifestSha256:hash(fs.readFileSync(path.join(candidate,'manifest.json')))};
fs.writeFileSync(path.join(evidence,'git-after.txt'),status.stdout,{flag:'wx'});
fs.writeFileSync(path.join(evidence,'delivery-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});
Object.assign(owner,{status:'complete',finishedAt:new Date().toISOString(),verification:'delivery-verification.json',manifestSha256:result.manifestSha256,realUserAcceptance:false});
fs.writeFileSync(path.join(evidence,'owner.json'),JSON.stringify(owner,null,2));
console.log(JSON.stringify({revision:result.revision,artifacts:1599,asar:473,protected:result.protectedCount,originalDirty:result.originalDirtyPreserved,currentDirty:after.size,nodeTests:177,bundledTargetedTests:17,nodeSyntax:jsNames.length,pythonSyntax:pythonNames.length,sealedUi:true,realModelCalls:0,realUserAcceptance:false}));
