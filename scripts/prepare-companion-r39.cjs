'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r38-qq-message-boundaries'),target=path.join(home,'candidate-ph1-r39-inline-receipts');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');assert(!fs.existsSync(target));
assert.equal(hash(fs.readFileSync(path.join(prior,'manifest.json'))),'7f9778c53c6a598ebb552bc00bd69fdbf5dc7a669113fcfbc0d03024ce5aa882');
const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'),'utf8')),bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
for(const [n,h]of Object.entries(manifest)){assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(n));const b=fs.readFileSync(path.join(prior,'bundle/win-unpacked',n));assert.equal(hash(b),h,n);const f=path.join(bundle,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,b,{flag:'wx'});}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
for(const n of ['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js']){const f=path.join(app,n),before=fs.readFileSync(f,'utf8'),after=before.replaceAll('r38-qq-message-boundaries','r39-inline-receipts').replaceAll('R38 QQ Message Boundaries','R39 Inline Receipts').replaceAll('R38 · QQ原消息边界保留','R39 · 同次系统回执');assert.notEqual(after,before,n);fs.writeFileSync(f,after);}
const stamp=path.join(bundle,'resources/engine/plugins/desktop_app.py');fs.writeFileSync(stamp,fs.readFileSync(stamp,'utf8').replaceAll('ph1-r38-qq-message-boundaries','ph1-r39-inline-receipts'));
for(const n of ['launch.cjs','watch-child.cjs'])fs.writeFileSync(path.join(target,n),fs.readFileSync(path.join(prior,n),'utf8').replaceAll('R38 QQ message-boundaries trial.','R39 inline-receipts trial.'),{flag:'wx'});
fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
console.log(JSON.stringify({target,baselineArtifacts:1602,profileUnchanged:true,port:18298,privateDataCopied:false,notSealed:true}));
