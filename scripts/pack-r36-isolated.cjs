'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),target=path.join(root,'.runtime-cache/companion-ph1/acceptance-r36-isolated-20261113'),evidence=path.join(root,'.runtime-cache/r36-isolated-acceptance-20261113');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const files=(dir,prefix='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(x=>{assert(!x.isSymbolicLink());return x.isDirectory()?files(path.join(dir,x.name),prefix+x.name+'/'):[prefix+x.name];});
(async()=>{
 const refresh=process.argv[2]==='--refresh-unpublished';assert(process.argv.length===(refresh?3:2));
 if(refresh){assert.equal(read(path.join(evidence,'owner.json')).status,'in_progress');
   const old=read(path.join(target,'manifest.json'));for(const [n,d] of Object.entries(old))assert.equal(hash(fs.readFileSync(path.join(target,'bundle/win-unpacked',n))),d,n);
   const saved=path.join(evidence,'preflight-v1');fs.mkdirSync(saved);
   for(const [from,to] of [['manifest.json','manifest.json'],['asar-stage-proof.json','asar-stage-proof.json'],['bundle/win-unpacked/resources/app.asar','app.asar']])fs.copyFileSync(path.join(target,from),path.join(saved,to),fs.constants.COPYFILE_EXCL);
 }else assert(!fs.existsSync(path.join(target,'manifest.json')),'isolation sealed');
 const protectedFiles=read(path.join(evidence,'protected-before.json'));for(const [n,d] of Object.entries(protectedFiles))assert.equal(hash(fs.readFileSync(path.join(root,n))),d,n);
 const app=path.join(target,'stage/app'),bundle=path.join(target,'bundle/win-unpacked'),baseline=read(path.join(target,'baseline-manifest.json'));
 for(const n of files(bundle))if(!['resources/app.asar','resources/engine/isolated_acceptance.py'].includes(n))assert.equal(hash(fs.readFileSync(path.join(bundle,n))),baseline[n],n);
 const metadata=read(path.join(app,'package.json'));assert.equal(metadata.whaleAcceptanceMode,'offline-replay-only');assert.equal(metadata.whaleExperienceRevision,'ph1-r36-build-identity');
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));
 const proof=Object.fromEntries(files(app).map(n=>[n,hash(fs.readFileSync(path.join(app,n)))]));
 for(const [n,d] of Object.entries(proof))assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),d,n);
 const manifest=Object.fromEntries(files(bundle).map(n=>[n,hash(fs.readFileSync(path.join(bundle,n)))]));assert.equal(Object.keys(manifest).length,1600);assert.equal(Object.keys(proof).length,474);
 for(const [n,v] of [['manifest.json',manifest],['asar-stage-proof.json',proof]])fs.writeFileSync(path.join(target,n),JSON.stringify(v,null,2),{flag:refresh?'w':'wx'});
 const launch=`'use strict';\nconst fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');\nconst base=path.join(__dirname,'bundle/win-unpacked'),manifest=require('./manifest.json');\nfor(const [n,h] of Object.entries(manifest))if(crypto.createHash('sha256').update(fs.readFileSync(path.join(base,n))).digest('hex')!==h)throw Error('isolated_artifact_changed');\nif(process.argv.slice(2).some(a=>!['--check-only','--acceptance-probe'].includes(a))||process.argv.length>3)throw Error('isolated_arguments_invalid');\nconsole.log('R36 isolated OFFLINE replay only; profile=acceptance-root, port=18336, real API disabled, QQ disabled.');\nif(!process.argv.includes('--check-only')){const env={};for(const n of Object.keys(process.env))if(/^(systemroot|windir|path|comspec|pathext|temp|tmp|appdata|localappdata|userprofile|homedrive|homepath|programfiles|programfiles\\(x86\\)|programw6432|number_of_processors|processor_architecture|os)$/i.test(n))env[n]=process.env[n];\nconst c=spawn(path.join(base,'WhaleBuddyDaily.exe'),process.argv.includes('--acceptance-probe')?['--acceptance-probe']:[],{cwd:base,env,windowsHide:true,stdio:['ignore','inherit','inherit']});c.on('error',()=>{process.exitCode=1;});c.on('exit',code=>{console.log('Isolated process exit: '+code);process.exitCode=code===0?0:1;});}\nelse console.log('Files verified; application not started.');\n`;
 const entry='@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\acceptance-r36-isolated-20261113\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n';
 if(refresh){assert.equal(fs.readFileSync(path.join(target,'launch.cjs'),'utf8'),launch);assert.equal(fs.readFileSync(path.join(root,'Start-Companion-R36-Isolated-Acceptance.cmd'),'utf8'),entry);}
 else{fs.writeFileSync(path.join(target,'launch.cjs'),launch,{flag:'wx'});fs.writeFileSync(path.join(root,'Start-Companion-R36-Isolated-Acceptance.cmd'),entry,{flag:'wx'});}
 console.log(JSON.stringify({artifacts:1600,asar:474,protected:Object.keys(protectedFiles).length,realApiEnabled:false,port:18336}));
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
