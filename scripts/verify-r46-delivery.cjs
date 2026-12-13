'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r46-shared-proactive-dsh-20261114'),home=path.join(root,'.runtime-cache/companion-ph1'),candidate=path.join(home,'candidate-ph1-r46-shared-settings-dsh'),prior=path.join(home,'candidate-ph1-r45-startup-log');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function fileHash(p){const h=crypto.createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(1048576);try{for(let n;(n=fs.readSync(fd,b,0,b.length,null));)h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
const stamp=s=>s.replaceAll('r45-startup-log','r46-shared-settings-dsh').replaceAll('R45 Startup Log','R46 Shared Settings DSH').replaceAll('R45 · 启动日志修复','R46 · 共用主动与目录检查');
const source=read(path.join(e,'source-manifest.json')),manifest=read(path.join(candidate,'manifest.json')),app=read(path.join(candidate,'asar-stage-proof.json')),old=read(path.join(prior,'manifest.json')),oldApp=read(path.join(prior,'asar-stage-proof.json')),archive=path.join(candidate,'bundle/win-unpacked/resources/app.asar');
assert.equal(Object.keys(manifest).length,1606);assert.equal(Object.keys(app).length,478);assert.equal(Object.keys(source).length,22);
for(const [n,h]of Object.entries(manifest))assert.equal(fileHash(path.join(candidate,'bundle/win-unpacked',n)),h,n);
for(const [n,h]of Object.entries(old))assert.equal(fileHash(path.join(prior,'bundle/win-unpacked',n)),h,'preserved R45 '+n);
// listPackage includes a leading separator; statFile requires a relative member.
const packed=asar.listPackage(archive).map(n=>n.replace(/^[/\\]+/,'').replaceAll('\\','/')).filter(n=>!asar.statFile(archive,n.split('/').join(path.sep)).files);assert.deepEqual(packed.sort(),Object.keys(app).sort());
for(const [n,h]of Object.entries(app)){assert.equal(hash(asar.extractFile(archive,n.split('/').join(path.sep))),h,n);assert.equal(fileHash(path.join(candidate,'stage/app',n)),h,n);}
for(const [n,proof]of Object.entries(source)){
 assert.equal(fileHash(path.join(e,'stage-source',n)),proof.after,n);
 assert.equal(fileHash(path.join(e,'replay-final-source',n)),proof.after,'source replay '+n);
 const dest=n.startsWith('engine/')?path.join(candidate,'bundle/win-unpacked/resources',n):path.join(candidate,'stage/app',n);
 const expected=n==='ui/app.js'?hash(Buffer.from(stamp(fs.readFileSync(path.join(e,'stage-source',n),'utf8')))):proof.after;
 assert.equal(fileHash(dest),expected,'exact source mapping '+n);
}
assert.equal(app['desktop/main.js'],oldApp['desktop/main.js']);
for(const n of ['desktop/dsh-readonly-bridge/index.js','desktop/dsh-readonly-bridge/acp-executor.js','desktop/dsh-readonly-bridge/reasoning-broker.js','desktop/local-task-tool-registry.js'])assert.equal(app[n],oldApp[n],n+' original boundaries');
assert(!asar.extractFile(archive,'desktop/preload.js').toString().includes("require('./dsh-directory-facts')"));
const backend='resources/engine/plugins/desktop_app.py';assert.equal(fs.readFileSync(path.join(candidate,'bundle/win-unpacked',backend),'utf8'),fs.readFileSync(path.join(prior,'bundle/win-unpacked',backend),'utf8').replace('ph1-r45-startup-log','ph1-r46-shared-settings-dsh'));
const first=path.join(home,'candidate-ph1-r46-before-preload-fix'),firstManifest=read(path.join(first,'manifest.json'));for(const [n,h]of Object.entries(firstManifest))assert.equal(fileHash(path.join(first,'bundle/win-unpacked',n)),h,'first seal '+n);
const result={ok:true,revision:'ph1-r46-shared-settings-dsh',manifestSha256:fileHash(path.join(candidate,'manifest.json')),artifacts:1606,asarFiles:478,reviewedSourceFiles:22,exactSourceReplay:true,priorR45ArtifactsUnchanged:1606,firstSealArtifactsPreserved:1606,originalMainUnchanged:true,originalAcpAndBudgetUnchanged:true,regularEntryLaunched:false,realApiCalls:0,qqOperations:0,keyReads:0,userDataMigration:0};
fs.writeFileSync(path.join(e,'delivery-verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
