'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.runtime-cache/companion-ph1');
const stage=path.join(base,'candidate-ph1-r24-r19-full'),prior=path.join(base,'candidate-ph1-r19');
const bundle=path.join(stage,'bundle/win-unpacked'),app=path.join(stage,'stage/app');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function files(dir,prefix=''){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{assert(!e.isSymbolicLink());const n=prefix+e.name;return e.isDirectory()?files(path.join(dir,e.name),n+'/'):[n];});}
async function main(){
 assert(!fs.existsSync(path.join(stage,'manifest.json')),'Already packed; review before repacking');
 const baseline=JSON.parse(fs.readFileSync(path.join(stage,'baseline-manifest.json'),'utf8'));
 for(const [rel,h]of Object.entries(baseline))assert.equal(sha(fs.readFileSync(path.join(prior,'bundle/win-unpacked',rel))),h,'R19 changed '+rel);
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));
 const manifest=Object.fromEntries(files(bundle).map(n=>[n,sha(fs.readFileSync(path.join(bundle,n)))]));
 const changed=Object.keys(manifest).filter(n=>manifest[n]!==baseline[n]);
 fs.writeFileSync(path.join(stage,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
 fs.writeFileSync(path.join(stage,'pack-result.json'),JSON.stringify({changed,artifactCount:Object.keys(manifest).length,applicationStarted:false,baselineVerified:true},null,2),{flag:'wx'});
 let launch=fs.readFileSync(path.join(prior,'launch.cjs'),'utf8');
 launch=launch.replace('R19 history-preserving experience candidate. Keeps the SAME clean-test profile, imported personas and configuration. Exit the old daily test tray instance first. QQ is unchanged.','R24 independent full workbench. New empty profile and port 18294; no old keys/history imported. QQ defaults off and requires explicit enable approval.');
 fs.writeFileSync(path.join(stage,'launch.cjs'),launch,{flag:'wx'});
 fs.copyFileSync(path.join(prior,'watch-child.cjs'),path.join(stage,'watch-child.cjs'),fs.constants.COPYFILE_EXCL);
 const cmd='@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r24-r19-full\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n';
 fs.writeFileSync(path.join(root,'Start-Companion-R24-Full.cmd'),cmd,{flag:'wx'});
 console.log(JSON.stringify({stage,changed,artifactCount:Object.keys(manifest).length}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});