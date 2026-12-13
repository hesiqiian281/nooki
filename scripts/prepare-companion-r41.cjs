'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r40-reminder-voice'),target=path.join(home,'candidate-ph1-r41-default-reminder');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');assert(!fs.existsSync(target));
assert.equal(hash(fs.readFileSync(path.join(prior,'manifest.json'))),'eddea9e7cd6ca7b089821c0646ec33f89f6b59861017959556eecae6234b24d9');
const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'),'utf8')),bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
for(const [name,h]of Object.entries(manifest)){assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(name));const bytes=fs.readFileSync(path.join(prior,'bundle/win-unpacked',name));assert.equal(hash(bytes),h,name);const dest=path.join(bundle,name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,bytes,{flag:'wx'});}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
for(const name of ['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js']){const p=path.join(app,name),old=fs.readFileSync(p,'utf8'),next=old.replaceAll('r40-reminder-voice','r41-default-reminder').replaceAll('R40 Reminder Voice','R41 Default Reminder').replaceAll('R40 · 角色提醒','R41 · 默认提醒表达');assert.notEqual(next,old,name);fs.writeFileSync(p,next);}
const stamp=path.join(bundle,'resources/engine/plugins/desktop_app.py');fs.writeFileSync(stamp,fs.readFileSync(stamp,'utf8').replaceAll('ph1-r40-reminder-voice','ph1-r41-default-reminder'));
for(const n of ['launch.cjs','watch-child.cjs'])fs.writeFileSync(path.join(target,n),fs.readFileSync(path.join(prior,n),'utf8').replaceAll('R40 reminder-voice trial.','R41 default-reminder trial.'),{flag:'wx'});
fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
console.log(JSON.stringify({target,baselineArtifacts:1603,profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,privateDataCopied:false,R40NotLaunchedOrStopped:true}));
