'use strict';
// New immutable candidate: frozen R44 + the third-tested three logging lines.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const patch=require('./fixtures/r44-startup-log-patch.cjs');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r44-shared-services'),target=path.join(home,'candidate-ph1-r45-startup-log');
const e=path.join(root,'.runtime-cache/r45-startup-log-20261114'),fix=path.join(root,'.runtime-cache/r44-startup-log-fix-20261114');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function fileHash(p){const h=crypto.createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(1024*1024);try{for(let n;(n=fs.readSync(fd,b,0,b.length,null));)h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
const list=(dir,prefix='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(r=>{assert(!r.isSymbolicLink());return r.isDirectory()?list(path.join(dir,r.name),prefix+r.name+'/'):[prefix+r.name];});
const stamp=s=>s.replaceAll('r44-shared-services','r45-startup-log').replaceAll('R44 Shared Services','R45 Startup Log').replaceAll('R44 · 双端共用服务','R45 · 启动日志修复');
const entry='Start-Companion-R45-Startup-Log.cmd',revision='ph1-r45-startup-log';
async function main(){
 assert.equal(process.argv.length,2);assert(!fs.existsSync(target));assert(!fs.existsSync(path.join(root,entry)));
 assert.equal(fileHash(path.join(prior,'manifest.json')),'7d269ab6863159fbd39918041f764637f8ba8a6225b16aad0ca8f62aa9342733');
 const verified=read(path.join(fix,'result.json')),tested=read(path.join(fix,'preflight.json'));assert(verified.ok&&verified.attemptNumber===3&&verified.regularEntryTested===false);
 assert.equal(Number(fs.readFileSync(path.join(fix,'target-and-adjacent.log.exit'),'utf8').trim()),0);
 assert.equal(verified.readiness.observed.privateIoDenied,1);
 const baseline=read(path.join(prior,'manifest.json')),oldApp=read(path.join(prior,'asar-stage-proof.json'));
 const bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
 for(const [n,h]of Object.entries(baseline)){
  assert(!n.includes('..')&&!n.includes('\\')&&!/(^|\/)\.env|resources\/engine\/(data|logs|backups)\//i.test(n));
  const from=path.join(prior,'bundle/win-unpacked',n);assert.equal(fileHash(from),h,n);const dest=path.join(bundle,n);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(from,dest,fs.constants.COPYFILE_EXCL);
 }
 asar.extractAll(path.join(bundle,'resources/app.asar'),app);assert.deepEqual(list(app).sort(),Object.keys(oldApp).sort());
 for(const [n,h]of Object.entries(oldApp))assert.equal(fileHash(path.join(app,n)),h,'R44 extracted '+n);
 const mainFile=path.join(app,'desktop/main.js'),fixed=patch(fs.readFileSync(mainFile,'utf8'));
 assert.equal(hash(Buffer.from(fixed)),tested.appProof['desktop/main.js'],'same third-tested logging patch');fs.writeFileSync(mainFile,fixed);
 const stamps=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js'];
 for(const n of stamps){const file=path.join(app,n),old=fs.readFileSync(file,'utf8'),next=stamp(old);assert.notEqual(next,old,n);fs.writeFileSync(file,next);}
 const backendFile=path.join(bundle,'resources/engine/plugins/desktop_app.py'),backend=fs.readFileSync(backendFile,'utf8');
 assert.equal(backend.split('ph1-r44-shared-services').length,2);fs.writeFileSync(backendFile,backend.replace('ph1-r44-shared-services',revision));
 for(const n of ['launch.cjs','watch-child.cjs']){let s=fs.readFileSync(path.join(prior,n),'utf8');if(n==='launch.cjs'){assert(s.includes('R44 shared-services trial.'));s=s.replace('R44 shared-services trial.','R45 startup-log trial.');}fs.writeFileSync(path.join(target,n),s,{flag:'wx'});}
 const appFiles=list(app),proof=Object.fromEntries(appFiles.map(n=>[n,fileHash(path.join(app,n))]));
 const appChanges=Object.fromEntries(appFiles.filter(n=>proof[n]!==oldApp[n]).map(n=>[n,{before:oldApp[n],after:proof[n]}]));
 assert.deepEqual(Object.keys(appChanges).sort(),['desktop/main.js',...stamps].sort());
 const release=fs.readFileSync(path.join(app,'desktop/daily-release.js'),'utf8');for(const token of ['WhaleBuddy-R28-Unified-Daily-20261112','port: 18298',"appId: 'cn.whalebuddy.desktop.r28'"])assert(release.includes(token));
 assert.equal(read(path.join(app,'package.json')).whaleExperienceRevision,revision);
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));asar.uncache(path.join(bundle,'resources/app.asar'));
 for(const [n,h]of Object.entries(proof))assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),h,n);
 const files=list(bundle);assert.deepEqual(files.sort(),Object.keys(baseline).sort());
 const manifest=Object.fromEntries(files.map(n=>[n,fileHash(path.join(bundle,n))]));
 const payloadChanges=Object.fromEntries(files.filter(n=>manifest[n]!==baseline[n]).map(n=>[n,{before:baseline[n],after:manifest[n]}]));
 assert.deepEqual(Object.keys(payloadChanges).sort(),['resources/app.asar','resources/engine/plugins/desktop_app.py'].sort());
 for(const [n,h]of Object.entries(baseline))assert.equal(fileHash(path.join(prior,'bundle/win-unpacked',n)),h,'protected R44 '+n);
 const result={revision,title:'鲸鱼娘 R45 · 启动日志修复',entry,profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,artifacts:1606,asar:475,
  functionalSourceChanges:['desktop/main.js'],loggingAddedLines:3,appChanges,payloadChanges,thirdTestedMainSha256:tested.appProof['desktop/main.js'],
  oldR44ArtifactsUnchanged:1606,originalBufferModuleChanged:false,ordinaryBusinessChanged:false,permissionsChanged:false,productionAChanged:false,realMigration:false,
  regularEntryTested:false,fullFinalJointStartTested:false,priorThirdJointWasIsolatedDerivative:true,realApiCalls:0,keyReads:0,qqOperations:0,userAppOperations:0};
 for(const [n,v]of [['manifest.json',manifest],['asar-stage-proof.json',proof],['pack-result.json',result]])fs.writeFileSync(path.join(target,n),JSON.stringify(v,null,2),{flag:'wx'});
 fs.writeFileSync(path.join(root,entry),'@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r45-startup-log\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n',{flag:'wx'});
 fs.writeFileSync(path.join(e,'pack-result.json'),JSON.stringify({...result,manifestSha256:fileHash(path.join(target,'manifest.json'))},null,2),{flag:'wx'});
 console.log(JSON.stringify({revision,entry,artifacts:1606,asar:475,sourceChanges:result.functionalSourceChanges,versionFiles:stamps.length,oldR44ArtifactsUnchanged:1606,manifestSha256:fileHash(path.join(target,'manifest.json'))}));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
