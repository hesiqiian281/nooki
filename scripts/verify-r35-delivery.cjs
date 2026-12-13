'use strict';
// Follow the R34 delivery proof: immutable old payloads, exact source mapping,
// original document bodies, owned test receipts and preserved dirty entries.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/r35-shared-settings-20261113');
const candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r35-shared-settings');
const prior=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r34-reply-protocol');
const app=path.join(candidate,'stage/app'),bundle=path.join(candidate,'bundle/win-unpacked');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const owner=read(path.join(evidence,'owner.json'));assert.equal(owner.taskId,'whale-r35-shared-settings-20261113');assert.equal(owner.status,'in_progress');
assert(!fs.existsSync(path.join(evidence,'delivery-verification.json')),'already verified');
const protectedFiles=read(path.join(evidence,'protected-before.json'));assert.equal(Object.keys(protectedFiles).length,21498);
for(const [name,digest] of Object.entries(protectedFiles))assert.equal(hash(fs.readFileSync(path.join(root,name))),digest,'old artifact '+name);
const manifest=read(path.join(candidate,'manifest.json')),baseline=read(path.join(candidate,'baseline-manifest.json'));
const pack=read(path.join(candidate,'pack-result.json')),proof=read(path.join(candidate,'asar-stage-proof.json')),oldProof=read(path.join(prior,'asar-stage-proof.json'));
assert.equal(Object.keys(manifest).length,1599);assert.deepEqual(Object.keys(manifest).sort(),Object.keys(baseline).sort());
assert.equal(Object.keys(proof).length,473);assert.equal(pack.changed.length,11);assert.equal(Object.keys(pack.asarChanged).length,9);
assert.equal(pack.revision,'ph1-r35-shared-settings');assert.equal(pack.profile,'WhaleBuddy-R28-Unified-Daily-20261112');assert.equal(pack.port,18298);
const engineNames=['core/reminders.py','core/r28_delivery_contract.py','core/r28_runtime.py','core/desktop_daily_delivery.py',
 'core/desktop_relation.py','core/relation.py','plugins/reminder_cmd.py','plugins/console.py','plugins/desktop_app.py','webadmin/index.html'];
assert.deepEqual(pack.changed.slice().sort(),['resources/app.asar',...engineNames.map(n=>'resources/engine/'+n)].sort());
const asarNames=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js',
 'ui/index.html','ui/app.js','ui/r26-capabilities.js','ui/chat-interactions.js','desktop/chat-context-menu.js'];
assert.deepEqual(Object.keys(pack.asarChanged).sort(),asarNames.sort());
for(const [name,digest] of Object.entries(manifest)){
 assert.equal(hash(fs.readFileSync(path.join(bundle,name))),digest,name);
 if(!pack.changed.includes(name))assert.equal(digest,baseline[name],'unchanged candidate '+name);
}
for(const [name,digest] of Object.entries(proof)){
 assert.equal(hash(fs.readFileSync(path.join(app,name))),digest,'stage '+name);
 assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),name.split('/').join(path.sep))),digest,'ASAR '+name);
 if(!asarNames.includes(name))assert.equal(digest,oldProof[name],'unchanged ASAR '+name);
}
const sourceMappings={};
for(const name of engineNames.filter(n=>!['plugins/desktop_app.py','webadmin/index.html'].includes(n)))sourceMappings['engine/'+name]='resources/engine/'+name;
for(const name of ['ui/r26-capabilities.js','ui/chat-interactions.js','desktop/chat-context-menu.js'])sourceMappings[name]='app.asar/'+name;
const sourceBefore=read(path.join(evidence,'source-before.json'));
for(const [name,target] of Object.entries(sourceMappings)){
 assert.equal(hash(fs.readFileSync(path.join(root,name))),hash(fs.readFileSync(target.startsWith('app.asar/')?path.join(app,target.slice(9)):path.join(bundle,target))),name);
 assert.equal(sourceBefore[name],target.startsWith('app.asar/')?oldProof[target.slice(9)]:baseline[target],'root started at protected R34 '+name);
}
const unchanged=['core/prompt.py','core/personas.py','core/chat_service.py','core/llm.py','core/persona_memory_link.py',
 'core/desktop_memory_natural.py','core/desktop_memory_intent.py','core/natural_memory_transport.py',
 'core/desktop_reply_protocol.py','core/r28_sticker_protocol.py','core/r29_gallery_host.py','core/r29_legacy_gallery.py'];
for(const name of unchanged)assert.equal(manifest['resources/engine/'+name],baseline['resources/engine/'+name],name);
const commands=[
 ['node scripts/check-r35-node.cjs','node-final.log',/pass 183[\s\S]*fail 0/,183,'node-final.exit.txt'],
 ['.runtime-cache/companion-ph1/candidate-ph1-r35-shared-settings/bundle/win-unpacked/resources/runtime/python.exe -I -B scripts/check-r35-offline.py --candidate --repairs','python-bundled-final.log',/Ran 18 tests[\s\S]*\nOK/,18,'python-bundled-final.exit.txt'],
 ['engine/.venv/Scripts/python.exe -I -B scripts/check-r35-offline.py --candidate --adjacent','python-adjacent.log',/Ran 72 tests[\s\S]*\nOK/,72,'python-adjacent.exit.txt'],
 ['engine/.venv/Scripts/python.exe -I -B scripts/check-r35-offline.py --candidate --protocol','python-memory-guards.log',/Ran 72 tests[\s\S]*\nOK/,72,'python-memory-guards.exit.txt'],
 ['engine/.venv/Scripts/python.exe -I -B scripts/check-r35-offline.py --candidate --management','python-management.log',/Ran 36 tests[\s\S]*\nOK/,36,'python-management.exit.txt'],
 ['.runtime-cache/companion-ph1/candidate-ph1-r35-shared-settings/bundle/win-unpacked/resources/runtime/python.exe -I -B scripts/check-r35-bundle-composition.py','bundle-composition-first.log',/"typedProtocolToOriginalHost": true/,23,'bundle-composition-first.exit.txt'],
 ['node scripts/run-r35-ui-probe.cjs --sealed','ui-sealed-offscreen-layout.log',/"ipcErrors":false[\s\S]*"exitHex":"0x0"/,null,'ui-sealed-offscreen-layout.exit.txt'],
 ['node scripts/pack-companion-r35-settings.cjs','pack-first.log',/"artifacts":1599/,null,'pack-first.exit.txt'],
 ['Start-Companion-R35-Shared-Settings.cmd --check-only','launch-check-only.log',/application not started/,null,'launch-check-only.exit.txt'],
 ['node scripts/update-r35-docs.cjs','docs-resume.log',/"priorBodiesPreserved":true/,null,'docs-resume.exit.txt'],
];
const logs={};
for(const [command,name,pattern,count,exitFile] of commands){
 const bytes=fs.readFileSync(path.join(evidence,name));assert(pattern.test(bytes.toString('utf8')),name);
 assert.equal(fs.readFileSync(path.join(evidence,exitFile),'utf8').trim(),'0',exitFile);
 logs[name]={command,exit:0,count,exitEvidence:exitFile,sha256:hash(bytes)};
}
const retainedFirsts=['python-first.log','python-expanded.log','node-first.log','node-adapted.log',
 'ui-stage-first.log','ui-stage-selector.log','ui-stage-visible.log','ui-stage-root-scroll.log',
 'ui-sealed-final.log','ui-sealed-offscreen.log','docs-first-failure.json'];
for(const name of retainedFirsts)assert(fs.statSync(path.join(evidence,name)).size>0,name);
assert(/failures=1, errors=3/.test(fs.readFileSync(path.join(evidence,'python-first.log'),'utf8')));
assert(/original manager Save must be visible/.test(fs.readFileSync(path.join(evidence,'ui-stage-visible.log'),'utf8')));
const uiPath='ui-r35-sealed-vun9rS/result.json',ui=read(path.join(evidence,uiPath));
assert.equal(ui.ok,true);assert.equal(ui.sealed,true);assert.equal(ui.actualPreloadBodySha256,proof['desktop/preload.js']);
for(const field of ['originalManagerOnly','compactReminder','visibleControlsHitTested','animationsSettledBeforeReview',
 'orderedSticker','failedStickerExplicit','reminderReloaded','errorDiagnosticReloaded','errorNeverRetried','ordinarySuccessUncluttered'])assert.equal(ui[field],true,field);
assert.equal(ui.layout.columns,5);assert.equal(ui.layout.scroll,true);assert.equal(ui.reminderAcks,1);
assert.equal(ui.editCalls,1);assert.equal(ui.sharedSettingSaves,1);assert.equal(ui.settingsChats.length,1);
assert.equal(ui.consolePosts.length,2);assert.equal(ui.consolePosts[0].body.store,'reminders');
assert.equal(ui.consolePosts[1].body.action,'shared_save');assert.equal(ui.diagnosticChats.length,1);assert.equal(ui.fakeChats.length,1);assert.equal(ui.bubbles.length,3);
for(const request of ui.consoleRequests)assert.equal(new URL(request.url).origin,'http://127.0.0.1:18298');
assert.deepEqual(ui.errors,[]);assert.deepEqual(ui.diagnostics,[]);assert.equal(ui.realApiCalls,0);assert.equal(ui.privateChatReads,0);assert.equal(ui.qqOperations,0);
const screenshots=['synthetic-compact-reminder.png','synthetic-original-reminder-manager.png','synthetic-shared-role-settings.png','synthetic-shared-reminder-reload.png'];
const screenHashes=Object.fromEntries(screenshots.map(n=>{const p=path.join(path.dirname(uiPath),n);assert(fs.statSync(path.join(evidence,p)).size>1000);return[p,hash(fs.readFileSync(path.join(evidence,p)))];}));
for(const update of read(path.join(evidence,'doc-updates.json'))){
 const bytes=fs.readFileSync(path.join(root,update.name)),prefix=fs.readFileSync(path.join(evidence,update.addition));
 assert.equal(prefix.length,update.bytes);assert(bytes.subarray(update.offset,update.offset+prefix.length).equals(prefix));
 assert.equal(hash(Buffer.concat([bytes.subarray(0,update.offset),bytes.subarray(update.offset+prefix.length)])),update.before,'prior document body '+update.name);
}
const status=spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024});assert.equal(status.status,0);
const before=fs.readFileSync(path.join(evidence,'git-before.txt'),'utf8').split(/\r?\n/).filter(Boolean),after=new Set(status.stdout.split(/\r?\n/).filter(Boolean));
for(const row of before)assert(after.has(row),'dirty entry lost '+row);
assert.equal(before.filter(row=>row!=='?? scripts/prepare-companion-r35.cjs').length,1723);
for(const [args,expected] of [[['branch','--show-current'],'main'],[['rev-parse','--short','HEAD'],'dc4eb32']]){
 const result=spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(result.status,0);assert.equal(result.stdout.trim(),expected);
}
const sourceNames=[...Object.keys(sourceMappings),'engine/test_r35_shared_settings.py','desktop/r35-shared-settings.test.js',
 ...fs.readdirSync(path.join(root,'scripts')).filter(n=>/r35.*\.(?:py|cjs)$/.test(n)).map(n=>'scripts/'+n)];
const jsNames=[...new Set(sourceNames.filter(n=>/\.(?:js|cjs)$/.test(n)).concat(asarNames.filter(n=>n.endsWith('.js')).map(n=>path.relative(root,path.join(app,n)))))];
for(const name of jsNames){const result=spawnSync(process.execPath,['--check',path.join(root,name)],{cwd:root,windowsHide:true,encoding:'utf8'});assert.equal(result.status,0,name+': '+result.stderr);}
const pythonNames=[...new Set(sourceNames.filter(n=>n.endsWith('.py')).concat(pack.changed.filter(n=>n.endsWith('.py')).map(n=>path.relative(root,path.join(bundle,n)))))];
const compile='import sys,json,pathlib\nfor p in json.loads(sys.stdin.buffer.read().decode("utf-8")): compile(pathlib.Path(p).read_bytes(),p,"exec")\n';
const syntax=spawnSync(path.join(bundle,'resources/runtime/python.exe'),['-I','-B','-c',compile],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify(pythonNames)});assert.equal(syntax.status,0,syntax.stderr);
const sourceHashes=Object.fromEntries([...new Set(sourceNames.concat(['HANDOFF.md','TODO.md','AGENTS.md','docs/R27-cross-channel-delivery-plan.md','Start-Companion-R35-Shared-Settings.cmd']))].map(n=>[n,hash(fs.readFileSync(path.join(root,n)))]));
const result={taskId:owner.taskId,revision:pack.revision,artifactCount:1599,asarFileCount:473,protectedCount:21498,
 originalDirtyPreserved:1723,snapshotDirtyRows:before.length,finalDirtyCount:after.size,
 logs,sourceMappings,sourceHashes,unchangedCandidateModules:unchanged,changedPayloads:pack.changed,asarChanged:Object.keys(pack.asarChanged),
 nodeSyntaxCount:jsNames.length,pythonSyntaxCount:pythonNames.length,uiResult:uiPath,screenshots:screenHashes,retainedFirsts,
 uiFixtureWarnings:'MaxListenersExceededWarning retained; owned repeated registrations. Hidden stale frame evidence retained; final offscreen compositor + child-frame readiness.',
 newReminderAuthority:'original reminders.json',legacySqlTasks:'preserved in place',sharedReminderGlobalSwitch:true,
 sharedModeAndTracking:'explicit save using existing verified same-role owner binding',relationScores:'separate preserved records',
 extraModelPolishingCalls:0,stickerChanges:false,realModelCalls:0,realCredentialReads:0,privateChatOrMemoryRead:false,
 originalGalleryImageReads:0,qqOperations:0,userProfileStarted:false,oldExperimentsResumed:false,
 syntheticBackendReconstruction:true,actualCandidateMountAndShutdown:true,syntheticPageReload:true,
 fullUserApplicationRestartVerified:false,realOneBotConnectionVerified:false,realUserAcceptance:false,
 rollbackLimit:'R34 retains but does not deliver R35 new canonical desktop reminder rows; inspect/cancel in R35 before rollback. Old SQL tasks remain compatible.',
 manifestSha256:hash(fs.readFileSync(path.join(candidate,'manifest.json')))};
fs.writeFileSync(path.join(evidence,'git-after.txt'),status.stdout,{flag:'wx'});
fs.writeFileSync(path.join(evidence,'delivery-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});
Object.assign(owner,{status:'complete',finishedAt:new Date().toISOString(),verification:'delivery-verification.json',manifestSha256:result.manifestSha256,realUserAcceptance:false});
fs.writeFileSync(path.join(evidence,'owner.json'),JSON.stringify(owner,null,2));
console.log(JSON.stringify({revision:result.revision,artifacts:1599,asar:473,protected:21498,originalDirty:1723,currentDirty:after.size,
 nodeTests:183,bundledTargetedTests:18,nodeSyntax:jsNames.length,pythonSyntax:pythonNames.length,sealedUi:true,realModelCalls:0,realUserAcceptance:false}));
