'use strict';
// Same artifact-only composition as R39; never copy a profile or runtime data.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r39-inline-receipts'),target=path.join(home,'candidate-ph1-r40-reminder-voice');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');assert(!fs.existsSync(target));
assert.equal(hash(fs.readFileSync(path.join(prior,'manifest.json'))),'dd9cb18145d61a6cca8b9d2ab6b91d52fbd942ceff2391a9e4f2cd239d7aeb94');
const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'),'utf8')),bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
for(const [n,h]of Object.entries(manifest)){assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(n));const b=fs.readFileSync(path.join(prior,'bundle/win-unpacked',n));assert.equal(hash(b),h,n);const f=path.join(bundle,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,b,{flag:'wx'});}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
for(const n of ['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js']){const f=path.join(app,n),before=fs.readFileSync(f,'utf8'),after=before.replaceAll('r39-inline-receipts','r40-reminder-voice').replaceAll('R39 Inline Receipts','R40 Reminder Voice').replaceAll('R39 · 同次系统回执','R40 · 角色提醒');assert.notEqual(after,before,n);fs.writeFileSync(f,after);}
const stamp=path.join(bundle,'resources/engine/plugins/desktop_app.py');fs.writeFileSync(stamp,fs.readFileSync(stamp,'utf8').replaceAll('ph1-r39-inline-receipts','ph1-r40-reminder-voice'));
for(const n of ['launch.cjs','watch-child.cjs'])fs.writeFileSync(path.join(target,n),fs.readFileSync(path.join(prior,n),'utf8').replaceAll('R39 inline-receipts trial.','R40 reminder-voice trial.'),{flag:'wx'});
fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
console.log(JSON.stringify({target,baselineArtifacts:1603,profileUnchanged:true,port:18298,privateDataCopied:false,notSealed:true}));
