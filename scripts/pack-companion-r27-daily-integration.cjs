'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1'),stage=path.join(home,'candidate-ph1-r27-daily-integration'),prior=path.join(home,'candidate-ph1-r26-natural-capabilities');
const bundle=path.join(stage,'bundle/win-unpacked'),app=path.join(stage,'stage/app');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function files(dir,prefix=''){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{assert(!e.isSymbolicLink());const n=prefix+e.name;return e.isDirectory()?files(path.join(dir,e.name),n+'/'):[n];});}
async function main(){
 assert(!fs.existsSync(path.join(stage,'manifest.json')),'Already finalized; no overwrite');
 const baseline=JSON.parse(fs.readFileSync(path.join(stage,'baseline-manifest.json'),'utf8'));
 for(const [rel,h]of Object.entries(baseline))assert.equal(sha(fs.readFileSync(path.join(prior,'bundle/win-unpacked',rel))),h,'R26 changed '+rel);
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));
 const manifest=Object.fromEntries(files(bundle).map(n=>[n,sha(fs.readFileSync(path.join(bundle,n)))]));
 const changed=Object.keys(manifest).filter(n=>manifest[n]!==baseline[n]);
 for(const rel of Object.keys(manifest))assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\/|__pycache__/i.test(rel));
 fs.writeFileSync(path.join(stage,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
 fs.writeFileSync(path.join(stage,'pack-result.json'),JSON.stringify({changed,artifactCount:Object.keys(manifest).length,applicationStarted:false,baselineVerified:true,privateDataCopied:false,profile:'WhaleBuddy-R27-Daily-Integration-20261112',port:18297},null,2),{flag:'wx'});
 const cmd='@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r27-daily-integration\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n';
 fs.writeFileSync(path.join(root,'Start-Companion-R27-Daily-Integration.cmd'),cmd,{flag:'wx'});
 console.log(JSON.stringify({changed,artifactCount:Object.keys(manifest).length,baselineVerified:true}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
