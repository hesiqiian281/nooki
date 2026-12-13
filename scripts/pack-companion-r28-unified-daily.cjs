'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily');
const evidence=path.join(root,'.runtime-cache/r27-continuation-20261112'),app=path.join(candidate,'stage/app'),bundle=path.join(candidate,'bundle/win-unpacked');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const archiveFile=(archive,name)=>asar.extractFile(archive,name.split('/').join(path.sep));
function files(dir,prefix=''){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{assert(!e.isSymbolicLink(),'link '+e.name);const n=prefix+e.name;return e.isDirectory()?files(path.join(dir,e.name),n+'/'):[n];});}
async function main(){
 assert(!fs.existsSync(path.join(candidate,'manifest.json')),'R28 already sealed, never overwrite');
 const owner=JSON.parse(fs.readFileSync(path.join(evidence,'owner.json')));assert.equal(owner.taskId,'whale-r27-visible-continuation-20261112');
 assert.equal(owner.ownerThreadId,'01a1b0f7-85f8-74d2-8531-eebe1b911fc4');
 const protectedFiles=JSON.parse(fs.readFileSync(path.join(evidence,'protected-before.json')));
 for(const [rel,h]of Object.entries(protectedFiles))assert.equal(sha(fs.readFileSync(path.join(root,rel))),h,'protected artifact changed '+rel);
 const baseline=JSON.parse(fs.readFileSync(path.join(candidate,'baseline-manifest.json'))),prior=path.resolve(candidate,'../candidate-ph1-r27-daily-integration/bundle/win-unpacked');
 for(const rel of ['core/prompt.py','core/personas.py','core/chat_service.py','core/llm.py','core/desktop_memory.py']){
  const r='resources/engine/'+rel;assert.equal(sha(fs.readFileSync(path.join(bundle,r))),baseline[r],'unrelated production behavior changed '+r);
 }
 for(const [rel,h]of Object.entries(baseline))assert.equal(sha(fs.readFileSync(path.join(prior,rel))),h,'R27 baseline changed '+rel);
 const pkg=JSON.parse(fs.readFileSync(path.join(app,'package.json')));assert.equal(pkg.whaleExperienceRevision,'ph1-r28-unified-daily');assert.equal(pkg.whaleReleaseChannel,'r28-unified-daily-v1');
 const identity=fs.readFileSync(path.join(app,'desktop/daily-release.js'),'utf8');assert(identity.includes('port: 18298'));assert(identity.includes("environment.WHALE_R28_UNIFIED = '1'"));assert(identity.includes('WhaleBuddy-R28-Unified-Daily-20261112'));
 const py=['r28_delivery_contract','r28_proactive_generation','r28_sticker_protocol','r28_runtime'];
 const maps={};for(const n of py){const rel='engine/core/'+n+'.py',destination='resources/engine/core/'+n+'.py';assert.equal(sha(fs.readFileSync(path.join(root,rel))),sha(fs.readFileSync(path.join(bundle,destination))),rel);maps[rel]=destination;}
 for(const rel of ['desktop/r28-host-view.js','desktop/r28-work-progress.js','desktop/r28-daily-ipc.js','ui/r28-work-progress-ui.js','ui/r28-daily-ui.js']){
  assert.equal(sha(fs.readFileSync(path.join(root,rel))),sha(fs.readFileSync(path.join(app,rel))),rel);maps[rel]='app.asar/'+rel;
 }
 const baselineTests=new Set(['desktop/r24-qq-enable.test.js','desktop/dsh-readonly-bridge/reasoning-broker.test.js','desktop/dsh-readonly-bridge/index.test.js']);
 const stageFiles=files(app);for(const n of stageFiles){
  assert(!/(^|\/)\.env($|\.)|__pycache__/.test(n),'unexpected app stage file '+n);
  if(/\.test\.[cm]?js$/.test(n)){assert(baselineTests.has(n),'unexpected test artifact '+n);assert.equal(sha(fs.readFileSync(path.join(app,n))),sha(archiveFile(path.join(prior,'resources/app.asar'),n)),'baseline test modified '+n);}
 }
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));
 const asarProof={};for(const n of stageFiles){const hash=sha(fs.readFileSync(path.join(app,n)));assert.equal(sha(archiveFile(path.join(bundle,'resources/app.asar'),n)),hash,'ASAR differs '+n);asarProof[n]=hash;}
 const manifest=Object.fromEntries(files(bundle).map(n=>[n,sha(fs.readFileSync(path.join(bundle,n)))]));
 for(const rel of Object.keys(manifest))assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\/|__pycache__/i.test(rel),'unexpected artifact '+rel);
 const changed=Object.keys(manifest).filter(n=>manifest[n]!==baseline[n]);
 const receipt={taskId:owner.taskId,revision:'ph1-r28-unified-daily',profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,
  artifactCount:Object.keys(manifest).length,asarFileCount:stageFiles.length,protectedCount:Object.keys(protectedFiles).length,changed,
  rootModuleMappings:maps,applicationStarted:false,realApiCalls:0,privateDataCopied:false,newDeliveryQqSenderEnabled:false,defaultProactive:false};
 fs.writeFileSync(path.join(candidate,'asar-stage-proof.json'),JSON.stringify(asarProof,null,2),{flag:'wx'});
 fs.writeFileSync(path.join(candidate,'pack-result.json'),JSON.stringify(receipt,null,2),{flag:'wx'});
 fs.writeFileSync(path.join(candidate,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
 const cmd='@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r28-unified-daily\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n';
 fs.writeFileSync(path.join(root,'Start-Companion-R28-Unified-Daily.cmd'),cmd,{flag:'wx'});
 const status=JSON.parse(fs.readFileSync(path.join(candidate,'stage-status.json')));Object.assign(status,{packaged:true,revision:receipt.revision,applicationStarted:false});fs.writeFileSync(path.join(candidate,'stage-status.json'),JSON.stringify(status,null,2));
 console.log(JSON.stringify(receipt));
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
