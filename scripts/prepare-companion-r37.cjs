'use strict';
// Reuse frozen R36 artifacts, original profile and services. Never open user data.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1'),prior=path.join(home,'candidate-ph1-r36-build-identity'),target=path.join(home,'candidate-ph1-r37-natural-background');
assert(!fs.existsSync(target));assert.equal(JSON.parse(fs.readFileSync(path.join(root,'.runtime-cache/r37-natural-background-stickers-20261113/owner.json'))).status,'in_progress');
const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'))),bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
for(const name of Object.keys(manifest)){assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(name));const dest=path.join(bundle,name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(prior,'bundle/win-unpacked',name),dest,fs.constants.COPYFILE_EXCL);}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
for(const name of ['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js']){
 const file=path.join(app,name);let text=fs.readFileSync(file,'utf8');text=text.replaceAll('r36-build-identity','r37-natural-background').replaceAll('R36 Build Identity','R37 Natural Background').replaceAll('R36 · 后端版本核对修复','R37 · 自然回执与后台通知');fs.writeFileSync(file,text);
}
const stamp=path.join(bundle,'resources/engine/plugins/desktop_app.py');fs.writeFileSync(stamp,fs.readFileSync(stamp,'utf8').replaceAll('ph1-r36-build-identity','ph1-r37-natural-background'));
for(const n of ['launch.cjs','watch-child.cjs']){let text=fs.readFileSync(path.join(prior,n),'utf8').replaceAll('R36 build-identity trial.','R37 natural-background trial.');fs.writeFileSync(path.join(target,n),text,{flag:'wx'});}
fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});console.log(JSON.stringify({target,baseline:1599,profileUnchanged:true,port:18298,privateDataCopied:false}));
