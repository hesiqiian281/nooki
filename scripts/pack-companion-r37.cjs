'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1'),prior=path.join(home,'candidate-ph1-r36-build-identity'),candidate=path.join(home,'candidate-ph1-r37-natural-background');
const app=path.join(candidate,'stage/app'),bundle=path.join(candidate,'bundle/win-unpacked'),evidence=path.join(root,'.runtime-cache/r37-natural-background-stickers-20261113');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
function files(dir,prefix=''){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{assert(!e.isSymbolicLink());return e.isDirectory()?files(path.join(dir,e.name),prefix+e.name+'/'):[prefix+e.name];});}
const engineNames=['core/memes.py','core/r29_legacy_gallery.py','core/r29_gallery_host.py','core/r28_sticker_protocol.py','core/r28_runtime.py','core/send.py','plugins/desktop_app.py','plugins/deepseek_chat.py','plugins/meme_cmd.py','plugins/reminder_cmd.py'];
const newEngine=['core/sticker_retrieval.py','core/qq_sticker_selection.py','core/receipt_narration.py'];
const appNames=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','desktop/ipc-chat.js','desktop/main.js','desktop/ipc-app.js','desktop/preferences.js','desktop/preload.js','desktop/r27-daily-ipc.js','desktop/r28-daily-ipc.js','ui/index.html','ui/app.js','ui/r28-daily-ui.js'];
const newApp=['desktop/r37-background.js','desktop/r37-native-consent.js'];
(async()=>{
 assert(!fs.existsSync(path.join(candidate,'manifest.json')),'already sealed');
 const protectedFiles=read(path.join(evidence,'protected-before.json'));
 for(const [n,h]of Object.entries(protectedFiles))assert.equal(hash(fs.readFileSync(path.join(root,n))),h,n);
 const baseline=read(path.join(candidate,'baseline-manifest.json')),oldApp=read(path.join(prior,'asar-stage-proof.json'));
 const appFiles=files(app),bundleFiles=files(bundle);assert.deepEqual(appFiles.slice().sort(),[...Object.keys(oldApp),...newApp].sort());
 assert.deepEqual(bundleFiles.slice().sort(),[...Object.keys(baseline),...newEngine.map(n=>'resources/engine/'+n)].sort());
 const appChanges={},engineChanges={};
 for(const n of appFiles){const h=hash(fs.readFileSync(path.join(app,n)));if(h!==oldApp[n]){assert([...appNames,...newApp].includes(n),'unrelated app '+n);appChanges[n]={before:oldApp[n]||null,after:h};}}
 assert.deepEqual(Object.keys(appChanges).sort(),[...appNames,...newApp].sort());
 for(const n of bundleFiles){if(n==='resources/app.asar')continue;const h=hash(fs.readFileSync(path.join(bundle,n)));if(h!==baseline[n]){assert([...engineNames,...newEngine].map(x=>'resources/engine/'+x).includes(n),'unrelated payload '+n);engineChanges[n]={before:baseline[n]||null,after:h};}}
 assert.deepEqual(Object.keys(engineChanges).sort(),[...engineNames,...newEngine].map(x=>'resources/engine/'+x).sort());
 const metadata=read(path.join(app,'package.json'));assert.equal(metadata.whaleExperienceRevision,'ph1-r37-natural-background');
 const release=fs.readFileSync(path.join(app,'desktop/daily-release.js'),'utf8');for(const x of ['WhaleBuddy-R28-Unified-Daily-20261112','port: 18298',"appId: 'cn.whalebuddy.desktop.r28'"])assert(release.includes(x));
 for(const n of ['core/prompt.py','core/personas.py','core/llm.py','core/relation.py','core/chat_service.py','core/persona_memory_link.py','core/reminders.py','core/desktop_reply_protocol.py'])assert.equal(hash(fs.readFileSync(path.join(bundle,'resources/engine',n))),baseline['resources/engine/'+n],n);
 const proof={};for(const n of appFiles)proof[n]=hash(fs.readFileSync(path.join(app,n)));
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));
 for(const n of appFiles)assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),proof[n],n);
 const manifest=Object.fromEntries(bundleFiles.map(n=>[n,hash(fs.readFileSync(path.join(bundle,n)))]));
 for(const n of Object.keys(manifest))assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\/|__pycache__/i.test(n));
 const entry='Start-Companion-R37-Natural-Background.cmd';assert(!fs.existsSync(path.join(root,entry)));
 fs.writeFileSync(path.join(root,entry),'@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r37-natural-background\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n',{flag:'wx'});
 const result={revision:metadata.whaleExperienceRevision,artifactCount:bundleFiles.length,asarFileCount:appFiles.length,protectedCount:Object.keys(protectedFiles).length,appChanges,engineChanges,profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,entry,realApiCalls:0,keyReads:0,qqSends:0,privateDataCopied:false,currentBackendVerified:false};
 for(const [n,v]of [['manifest.json',manifest],['asar-stage-proof.json',proof],['pack-result.json',result]])fs.writeFileSync(path.join(candidate,n),JSON.stringify(v,null,2),{flag:'wx'});
 console.log(JSON.stringify({revision:result.revision,artifacts:result.artifactCount,asar:result.asarFileCount,protected:result.protectedCount,changedApp:Object.keys(appChanges).length,changedEngine:Object.keys(engineChanges).length}));
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
