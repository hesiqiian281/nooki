'use strict';
// Copy only sealed R37 code/runtime artifacts. No profile, credentials or data discovery.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r37-natural-background'),target=path.join(home,'candidate-ph1-r38-qq-message-boundaries');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
assert(!fs.existsSync(target),'R38 target already occupied');
assert.equal(hash(fs.readFileSync(path.join(prior,'manifest.json'))),'d21d32cb420461cd6888305ff1a97bd61d07eb786ec5c8aad586cfa60f1ecedf');
const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'),'utf8'));
const bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
for(const [n,h]of Object.entries(manifest)){
 assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(n));
 const old=path.join(prior,'bundle/win-unpacked',n),dest=path.join(bundle,n),bytes=fs.readFileSync(old);
 assert.equal(hash(bytes),h,n);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,bytes,{flag:'wx'});
}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
for(const n of ['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js']){
 const f=path.join(app,n),before=fs.readFileSync(f,'utf8');
 const after=before.replaceAll('r37-natural-background','r38-qq-message-boundaries').replaceAll('R37 Natural Background','R38 QQ Message Boundaries').replaceAll('R37 · 自然回执与后台通知','R38 · QQ原消息边界保留');
 assert.notEqual(after,before,'identity file not updated '+n);fs.writeFileSync(f,after);
}
const stamp=path.join(bundle,'resources/engine/plugins/desktop_app.py');
fs.writeFileSync(stamp,fs.readFileSync(stamp,'utf8').replaceAll('ph1-r37-natural-background','ph1-r38-qq-message-boundaries'));
for(const n of ['launch.cjs','watch-child.cjs'])fs.writeFileSync(path.join(target,n),fs.readFileSync(path.join(prior,n),'utf8').replaceAll('R37 natural-background trial.','R38 QQ message-boundaries trial.'),{flag:'wx'});
fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
console.log(JSON.stringify({target,artifactsCopied:Object.keys(manifest).length,profileUnchanged:true,port:18298,privateDataCopied:false,notSealed:true}));
