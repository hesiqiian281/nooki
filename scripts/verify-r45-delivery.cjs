'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r45-startup-log-20261114');
const c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r45-startup-log'),old=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r44-shared-services'),fix=path.join(root,'.runtime-cache/r44-startup-log-fix-20261114');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function fileHash(p){const h=crypto.createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(1024*1024);try{for(let n;(n=fs.readSync(fd,b,0,b.length,null));)h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
const list=(dir,prefix='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(x=>{assert(!x.isSymbolicLink());return x.isDirectory()?list(path.join(dir,x.name),prefix+x.name+'/'):[prefix+x.name];});
for(const n of ['pack-first','final-log-adjacent','launch-check-only'])assert.equal(Number(fs.readFileSync(path.join(e,n+'.log.exit'),'utf8').trim()),0,n);
assert(fs.readFileSync(path.join(e,'final-log-adjacent.log'),'utf8').includes('tests 12'));
const manifest=read(path.join(c,'manifest.json')),prior=read(path.join(old,'manifest.json')),proof=read(path.join(c,'asar-stage-proof.json')),oldProof=read(path.join(old,'asar-stage-proof.json')),pack=read(path.join(c,'pack-result.json'));
assert.equal(fileHash(path.join(old,'manifest.json')),'7d269ab6863159fbd39918041f764637f8ba8a6225b16aad0ca8f62aa9342733');
for(const [base,map]of [[c,manifest],[old,prior]]){assert.deepEqual(list(path.join(base,'bundle/win-unpacked')).sort(),Object.keys(map).sort());for(const [n,h]of Object.entries(map))assert.equal(fileHash(path.join(base,'bundle/win-unpacked',n)),h,n);}
for(const [n,h]of Object.entries(proof)){assert.equal(hash(asar.extractFile(path.join(c,'bundle/win-unpacked/resources/app.asar'),n.split('/').join(path.sep))),h,n);assert.equal(fileHash(path.join(c,'stage/app',n)),h,n);}
assert.equal(Object.keys(manifest).length,1606);assert.equal(Object.keys(proof).length,475);
const appChanges=Object.keys(proof).filter(n=>proof[n]!==oldProof[n]).sort(),payloadChanges=Object.keys(manifest).filter(n=>manifest[n]!==prior[n]).sort();
assert.deepEqual(appChanges,Object.keys(pack.appChanges).sort());assert.deepEqual(payloadChanges,['resources/app.asar','resources/engine/plugins/desktop_app.py']);
const stamp=s=>s.replaceAll('r44-shared-services','r45-startup-log').replaceAll('R44 Shared Services','R45 Startup Log').replaceAll('R44 · 双端共用服务','R45 · 启动日志修复');
for(const n of appChanges){const source=fs.readFileSync(path.join(old,'stage/app',n),'utf8'),expected=n==='desktop/main.js'?require('./fixtures/r44-startup-log-patch.cjs')(source):stamp(source);assert.equal(fs.readFileSync(path.join(c,'stage/app',n),'utf8'),expected,'exact final change '+n);}
const backend=n=>fs.readFileSync(path.join(n,'bundle/win-unpacked/resources/engine/plugins/desktop_app.py'),'utf8');assert.equal(backend(c),backend(old).replace('ph1-r44-shared-services','ph1-r45-startup-log'));
const meta=read(path.join(c,'stage/app/package.json')),release=require(path.join(c,'stage/app/desktop/daily-release.js')),status=require(path.join(c,'stage/app/desktop/runtime-status-export.js'));
assert.equal(meta.whaleExperienceRevision,'ph1-r45-startup-log');assert.equal(release.IDENTITY.profileName,'WhaleBuddy-R28-Unified-Daily-20261112');assert.equal(release.IDENTITY.port,18298);assert.equal(release.IDENTITY.name,meta.name);
assert.equal(status.enabledFor({isPackaged:true},meta),true);assert.equal(status.enabledFor({isPackaged:true},{...meta,name:'whalebuddy-r44-shared-services'}),false);
assert(fs.readFileSync(path.join(c,'stage/app/ui/index.html'),'utf8').includes('鲸鱼娘 R45 · 启动日志修复'));
const third=read(path.join(fix,'result.json')),thirdProof=read(path.join(fix,'preflight.json'));assert(third.ok&&third.attemptNumber===3&&third.backendStopped&&third.portReleased);assert.equal(proof['desktop/main.js'],thirdProof.appProof['desktop/main.js']);
assert.equal(fileHash(path.join(c,'stage/app/desktop/log-buffer.js')),oldProof['desktop/log-buffer.js']);assert.equal(fileHash(path.join(root,'desktop/log-buffer.js')),oldProof['desktop/log-buffer.js']);
for(const [name,h]of Object.entries(read(path.join(fix,'prior-records-protected.json'))))assert.equal(fileHash(path.join(root,name)),h,'two failures remain '+name);
for(const dir of ['r44-joint-start-audit-20261114','r44-joint-diagnostic-20261114']){const p=read(path.join(root,'.runtime-cache',dir,'preflight.json'));assert.equal(fileHash(path.join(p.bundle,'resources/app.asar')),p.derivedAsar,'failed derivative retained '+dir);}
assert(read(path.join(fix,'owned-process-final.json')).every(x=>x.stillRunning===false));
const fixedState={status:'isolated_logging_fix_verified',sourceFiles:['desktop/main.js'],addedLines:3,baselineMethods:8,baselineFailed:4,baselineExit:1,targetedMethods:8,originalAdjacentMethods:4,offlineExit:0,thirdDerivedJoint:third,formalR44Modified:false,priorTwoFailuresPreserved:true,sourceMainSha256:proof['desktop/main.js']};
fs.writeFileSync(path.join(fix,'fix-verification.json'),JSON.stringify(fixedState,null,2),{flag:'wx'});
const result={status:'independent_candidate_delivered_offline_human_pending',revision:pack.revision,title:pack.title,entry:pack.entry,profile:pack.profile,port:pack.port,
 manifestSha256:fileHash(path.join(c,'manifest.json')),artifactCount:1606,asarFilesVerified:475,appChanges,payloadChanges,functionalFiles:['desktop/main.js'],functionalAddedLines:3,logBufferModuleChanged:false,
 finalAsarLogMethods:8,originalAdjacentMethods:4,finalOfflineExit:0,identityGateVerified:true,oldR44ArtifactsUnchanged:1606,oldR44ManifestSha256:fileHash(path.join(old,'manifest.json')),
 thirdJointEvidence:path.relative(root,path.join(fix,'result.json')),thirdJointKind:'isolated_derived_joint_start',thirdElectronExit:third.electronExit.code,thirdPythonExit:third.backendExit.code,thirdPythonGracefulExit:false,
 regularFinalEntryJointTested:false,finalNativeUiTested:false,actualOneBotBackendVerified:false,humanAcceptance:false,realApiCalls:0,keyReads:0,qqOperations:0,userAppOperations:0,dataMigrated:false,ordinaryBusinessChanged:false,productionAChanged:false,permissionsChanged:false,oldLedgerChanged:false,checkAllRun:false};
fs.writeFileSync(path.join(e,'delivery-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});
console.log(JSON.stringify({revision:result.revision,entry:result.entry,manifestSha256:result.manifestSha256,artifacts:1606,asar:475,finalLogTests:12,oldR44Unchanged:1606,finalEntryNotStarted:true}));
