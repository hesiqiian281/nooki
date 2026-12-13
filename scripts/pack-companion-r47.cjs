'use strict';
// Frozen R46 + the exact verified five-file patch; target is new and exclusive.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1'),e=path.join(root,'.runtime-cache/r47-sticker-trial-20261115');
const prior=path.join(home,'candidate-ph1-r46-shared-settings-dsh'),target=path.join(home,'candidate-ph1-r47-sticker-protocol');
const entry='Start-Companion-R47-Sticker-Protocol.cmd',revision='ph1-r47-sticker-protocol',repairRoot=path.join(root,'.runtime-cache/r46-sticker-protocol-20261115');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
function hash(p){const h=crypto.createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(1048576);try{for(let n;(n=fs.readSync(fd,b,0,b.length,null));)h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
const bytesHash=b=>crypto.createHash('sha256').update(b).digest('hex');
const list=(dir,pre='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(d=>{assert(!d.isSymbolicLink());return d.isDirectory()?list(path.join(dir,d.name),pre+d.name+'/'):[pre+d.name];});
const stamp=s=>s.replaceAll('r46-shared-settings-dsh','r47-sticker-protocol').replaceAll('R46 Shared Settings DSH','R47 Sticker Protocol').replaceAll('R46 · 共用主动与目录检查','R47 · 表情协议修复');
async function main(){
 assert.equal(process.argv.length,2);assert(!fs.existsSync(target));assert(!fs.existsSync(path.join(root,entry)));
 assert.equal(hash(path.join(prior,'manifest.json')),'a92a3fea4bdaf4f50e449ed82d92918c7903f3b7655bd6c5a4f83ad75e44f19b');
 const verified=read(path.join(repairRoot,'repair-verification.json')),source=read(path.join(repairRoot,'source-manifest.json'));
 assert(verified.ok);assert.equal(verified.patchSha256,'f0b6678fe26b2c83b849ff632ec6c5152d7c45be887dfbc905e43273ca3136c8');
 assert.equal(hash(path.join(root,verified.patch)),verified.patchSha256);assert.equal(hash(path.join(repairRoot,'source-manifest.json')),verified.sourceManifestSha256);
 const expected=['engine/core/prompt.py','engine/core/qq_sticker_selection.py','engine/core/reply.py','engine/plugins/deepseek_chat.py','engine/plugins/desktop_app.py'];assert.deepEqual(Object.keys(source).sort(),expected.sort());
 // Use the reviewed exact-hunk replayer; it reads code only and creates five files.
 const env={};for(const name of Object.keys(process.env))if(/^(systemroot|windir|path|comspec|pathext|temp|tmp|number_of_processors|processor_architecture|os)$/i.test(name))env[name]=process.env[name];
 const replayLog=cp.execFileSync(path.join(prior,'bundle/win-unpacked/resources/runtime/python.exe'),['-I','-B',path.join(root,'scripts/stage-r46-sticker-repair.py'),'--replay'],{cwd:root,env,windowsHide:true,encoding:'utf8',timeout:10000});
 fs.writeFileSync(path.join(e,'patch-replay.log'),replayLog,{flag:'wx'});
 const replay=path.resolve(replayLog.match(/Exact repair replay root: (.+)/)[1].trim());assert(replay.startsWith(repairRoot+path.sep));
 for(const [name,proof]of Object.entries(source)){
  assert.equal(hash(path.join(prior,'bundle/win-unpacked/resources',name)),proof.before,'baseline '+name);
  assert.equal(hash(path.join(replay,name)),proof.after,'exact applied patch '+name);
 }
 const baseline=read(path.join(prior,'manifest.json')),oldApp=read(path.join(prior,'asar-stage-proof.json')),bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
 for(const [name,value]of Object.entries(baseline)){
  assert(!name.includes('..')&&!name.includes('\\')&&!/(^|\/)\.env|resources\/engine\/(data|logs|backups)\//i.test(name));
  const from=path.join(prior,'bundle/win-unpacked',name);assert.equal(hash(from),value,'frozen '+name);
  const dest=path.join(bundle,name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(from,dest,fs.constants.COPYFILE_EXCL);
 }
 asar.extractAll(path.join(bundle,'resources/app.asar'),app);
 for(const [name,value]of Object.entries(oldApp))assert.equal(hash(path.join(app,name)),value,'extracted '+name);
 for(const [name,proof]of Object.entries(source)){
  const dest=path.join(bundle,'resources',name);assert.equal(hash(dest),proof.before);fs.copyFileSync(path.join(replay,name),dest);assert.equal(hash(dest),proof.after);
 }
 const stamps=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js'];
 for(const name of stamps){const f=path.join(app,name),before=fs.readFileSync(f,'utf8'),after=stamp(before);assert.notEqual(after,before,name);fs.writeFileSync(f,after);}
 const backend=path.join(bundle,'resources/engine/plugins/desktop_app.py'),s=fs.readFileSync(backend,'utf8');assert.equal(s.split('ph1-r46-shared-settings-dsh').length,2);fs.writeFileSync(backend,s.replace('ph1-r46-shared-settings-dsh',revision));
 assert.equal(hash(path.join(app,'desktop/main.js')),oldApp['desktop/main.js']);
 assert.equal(hash(path.join(app,'desktop/preload.js')),oldApp['desktop/preload.js']);
 assert.equal(read(path.join(app,'package.json')).whaleExperienceRevision,revision);
 const release=fs.readFileSync(path.join(app,'desktop/daily-release.js'),'utf8');for(const token of ['WhaleBuddy-R28-Unified-Daily-20261112','port: 18298',"appId: 'cn.whalebuddy.desktop.r28'"])assert(release.includes(token));
 const proof=Object.fromEntries(list(app).sort().map(name=>[name,hash(path.join(app,name))]));
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));asar.uncache(path.join(bundle,'resources/app.asar'));
 for(const [name,value]of Object.entries(proof))assert.equal(bytesHash(asar.extractFile(path.join(bundle,'resources/app.asar'),name.split('/').join(path.sep))),value,name);
 const manifest=Object.fromEntries(list(bundle).sort().map(name=>[name,hash(path.join(bundle,name))]));
 assert.deepEqual(Object.keys(manifest).sort(),Object.keys(baseline).sort());assert.equal(Object.keys(manifest).length,1606);assert.equal(Object.keys(proof).length,478);
 const appChanges=Object.keys(proof).filter(n=>proof[n]!==oldApp[n]),payloadChanges=Object.keys(manifest).filter(n=>manifest[n]!==baseline[n]);
 assert.deepEqual(appChanges.sort(),stamps.sort());assert.deepEqual(payloadChanges.sort(),['resources/app.asar',...Object.keys(source).map(n=>'resources/'+n)].sort());
 for(const [name,value]of Object.entries(baseline))assert.equal(hash(path.join(prior,'bundle/win-unpacked',name)),value,'preserved R46 '+name);
 for(const name of ['launch.cjs','watch-child.cjs']){let content=fs.readFileSync(path.join(prior,name),'utf8');if(name==='launch.cjs')content=content.replace('R46 shared-settings and readonly directory trial.','R47 sticker-protocol trial.');fs.writeFileSync(path.join(target,name),content,{flag:'wx'});}
 const result={revision,entry,title:'鲸鱼娘 R47 · 表情协议修复',profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,baselineManifest:hash(path.join(prior,'manifest.json')),patchSha256:verified.patchSha256,sourceFiles:5,sourceReplay:replay,artifacts:1606,asarFiles:478,appChanges,payloadChanges,mainUnchanged:true,preloadUnchanged:true,oldR46ArtifactsUnchanged:1606,regularEntryTested:false,realMigration:false,realApiCalls:0,keyReads:0,qqOperations:0,userWindowOperations:0};
 for(const [name,value]of [['manifest.json',manifest],['asar-stage-proof.json',proof],['pack-result.json',result]])fs.writeFileSync(path.join(target,name),JSON.stringify(value,null,2),{flag:'wx'});
 fs.writeFileSync(path.join(root,entry),'@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r47-sticker-protocol\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n',{flag:'wx'});
 const final={...result,manifestSha256:hash(path.join(target,'manifest.json'))};fs.writeFileSync(path.join(e,'pack-result.json'),JSON.stringify(final,null,2),{flag:'wx'});console.log(JSON.stringify(final));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
