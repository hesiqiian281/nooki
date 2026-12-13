'use strict';
// Frozen R45 + exact R46 source overlay. No user data or root dirty business code.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1'),e=path.join(root,'.runtime-cache/r46-shared-proactive-dsh-20261114');
const prior=path.join(home,'candidate-ph1-r45-startup-log'),target=path.join(home,'candidate-ph1-r46-shared-settings-dsh');
const entry='Start-Companion-R46-Shared-Settings-DSH.cmd',revision='ph1-r46-shared-settings-dsh';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
function hash(p){const h=crypto.createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(1048576);try{for(let n;(n=fs.readSync(fd,b,0,b.length,null));)h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
const bytesHash=b=>crypto.createHash('sha256').update(b).digest('hex');
const list=(dir,pre='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(d=>{assert(!d.isSymbolicLink());return d.isDirectory()?list(path.join(dir,d.name),pre+d.name+'/'):[pre+d.name];});
const stamp=s=>s.replaceAll('r45-startup-log','r46-shared-settings-dsh').replaceAll('R45 Startup Log','R46 Shared Settings DSH').replaceAll('R45 · 启动日志修复','R46 · 共用主动与目录检查');
async function main(){
 assert.equal(process.argv.length,2);assert(!fs.existsSync(target));assert(!fs.existsSync(path.join(root,entry)));
 assert.equal(hash(path.join(prior,'manifest.json')),'94ee373468b90845ac554eb37e811815ef97d0da36734372ca8c13f210b9c71e');
 const baseline=read(path.join(prior,'manifest.json')),oldApp=read(path.join(prior,'asar-stage-proof.json')),overlay=read(path.join(e,'source-manifest.json'));
 const bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
 for(const [n,h]of Object.entries(baseline)){
  assert(!n.includes('..')&&!n.includes('\\')&&!/(^|\/)\.env|resources\/engine\/(data|logs|backups)\//i.test(n));
  const from=path.join(prior,'bundle/win-unpacked',n);assert.equal(hash(from),h,'frozen R45 '+n);
  const dest=path.join(bundle,n);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(from,dest,fs.constants.COPYFILE_EXCL);
 }
 asar.extractAll(path.join(bundle,'resources/app.asar'),app);
 for(const [n,h]of Object.entries(oldApp))assert.equal(hash(path.join(app,n)),h,'extracted R45 '+n);
 for(const [n,proof]of Object.entries(overlay)){
  assert(!n.includes('..')&&!n.includes('\\'));const from=path.join(e,'stage-source',n);assert.equal(hash(from),proof.after,'tested overlay '+n);
  const dest=n.startsWith('engine/')?path.join(bundle,'resources',n):path.join(app,n);
  if(proof.before)assert.equal(hash(dest),proof.before,'exact base '+n);else assert(!fs.existsSync(dest),'new exact module '+n);
  fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(from,dest);
 }
 const stamps=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js'];
 for(const n of stamps){const f=path.join(app,n),before=fs.readFileSync(f,'utf8'),after=stamp(before);assert.notEqual(after,before,n);fs.writeFileSync(f,after);}
 const backend=path.join(bundle,'resources/engine/plugins/desktop_app.py'),s=fs.readFileSync(backend,'utf8');assert.equal(s.split('ph1-r45-startup-log').length,2);fs.writeFileSync(backend,s.replace('ph1-r45-startup-log',revision));
 assert.equal(hash(path.join(app,'desktop/main.js')),oldApp['desktop/main.js'],'R45 logging and main unchanged');
 assert.equal(read(path.join(app,'package.json')).whaleExperienceRevision,revision);
 const release=fs.readFileSync(path.join(app,'desktop/daily-release.js'),'utf8');for(const token of ['WhaleBuddy-R28-Unified-Daily-20261112','port: 18298',"appId: 'cn.whalebuddy.desktop.r28'"])assert(release.includes(token));
 const proof=Object.fromEntries(list(app).sort().map(n=>[n,hash(path.join(app,n))]));
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));asar.uncache(path.join(bundle,'resources/app.asar'));
 for(const [n,h]of Object.entries(proof))assert.equal(bytesHash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),h,n);
 const manifest=Object.fromEntries(list(bundle).sort().map(n=>[n,hash(path.join(bundle,n))]));assert.deepEqual(Object.keys(manifest).sort(),Object.keys(baseline).sort());
 const appChanges=Object.keys(proof).filter(n=>proof[n]!==oldApp[n]),payloadChanges=Object.keys(manifest).filter(n=>manifest[n]!==baseline[n]);
 const allowedApp=new Set([...Object.keys(overlay).filter(n=>!n.startsWith('engine/')),...stamps]);assert.deepEqual(appChanges.sort(),[...allowedApp].sort());
 assert.deepEqual(payloadChanges.sort(),['resources/app.asar','resources/engine/plugins/desktop_app.py',...Object.keys(overlay).filter(n=>n.startsWith('engine/')).map(n=>'resources/'+n)].sort());
 for(const [n,h]of Object.entries(baseline))assert.equal(hash(path.join(prior,'bundle/win-unpacked',n)),h,'preserved R45 '+n);
 for(const n of ['launch.cjs','watch-child.cjs']){let content=fs.readFileSync(path.join(prior,n),'utf8');if(n==='launch.cjs')content=content.replace('R45 startup-log trial.','R46 shared-settings and readonly directory trial.');fs.writeFileSync(path.join(target,n),content,{flag:'wx'});}
 const result={revision,entry,title:'鲸鱼娘 R46 · 共用主动与目录检查',profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,artifacts:Object.keys(manifest).length,asarFiles:Object.keys(proof).length,sourceFiles:Object.keys(overlay).length,appChanges,payloadChanges,oldR45ArtifactsUnchanged:Object.keys(baseline).length,mainUnchanged:true,realMigration:false,regularEntryTested:false,realApiCalls:0,keyReads:0,qqOperations:0,userWindowOperations:0};
 for(const [n,v]of [['manifest.json',manifest],['asar-stage-proof.json',proof],['pack-result.json',result]])fs.writeFileSync(path.join(target,n),JSON.stringify(v,null,2),{flag:'wx'});
 fs.writeFileSync(path.join(root,entry),'@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r46-shared-settings-dsh\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n',{flag:'wx'});
 fs.writeFileSync(path.join(e,'pack-result.json'),JSON.stringify({...result,manifestSha256:hash(path.join(target,'manifest.json'))},null,2),{flag:'wx'});console.log(JSON.stringify({...result,manifestSha256:hash(path.join(target,'manifest.json'))}));
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
