'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r38-qq-message-boundaries'),candidate=path.join(home,'candidate-ph1-r39-inline-receipts');
const app=path.join(candidate,'stage/app'),bundle=path.join(candidate,'bundle/win-unpacked');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const list=(dir,prefix='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(v=>{assert(!v.isSymbolicLink());return v.isDirectory()?list(path.join(dir,v.name),prefix+v.name+'/'):[prefix+v.name];});
(async()=>{
 assert(!fs.existsSync(path.join(candidate,'manifest.json')),'candidate already sealed');
 const baseline=read(path.join(prior,'manifest.json')),oldApp=read(path.join(prior,'asar-stage-proof.json'));
 for(const [n,h]of Object.entries(baseline))assert.equal(hash(fs.readFileSync(path.join(prior,'bundle/win-unpacked',n))),h,n);
 const appFiles=list(app),bundleFiles=list(bundle);assert.deepEqual(appFiles.slice().sort(),Object.keys(oldApp).sort());
 assert.deepEqual(bundleFiles.slice().sort(),[...Object.keys(baseline),'resources/engine/core/inline_receipt.py'].sort());
 const appChanges={},engineChanges={};for(const n of appFiles){const h=hash(fs.readFileSync(path.join(app,n)));if(h!==oldApp[n])appChanges[n]={before:oldApp[n],after:h};}
 assert.deepEqual(Object.keys(appChanges).sort(),['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js','desktop/r26-capability-ipc.js','ui/r26-capabilities.js'].sort());
 for(const n of bundleFiles){if(n==='resources/app.asar')continue;const h=hash(fs.readFileSync(path.join(bundle,n)));if(h!==baseline[n])engineChanges[n]={before:baseline[n]||null,after:h};}
 assert.deepEqual(Object.keys(engineChanges).sort(),['core/inline_receipt.py','core/desktop_reply_protocol.py','core/r26_capability_host.py','core/r28_runtime.py','plugins/desktop_app.py'].map(n=>'resources/engine/'+n).sort());
 for(const n of ['core/prompt.py','core/personas.py','core/llm.py','core/relation.py','core/chat_service.py','core/persona_memory_link.py','core/natural_capability_router.py','core/receipt_narration.py','core/r28_proactive_generation.py','core/r28_delivery_contract.py','core/chatlog.py','core/batch.py','plugins/deepseek_chat.py'])assert.equal(hash(fs.readFileSync(path.join(bundle,'resources/engine',n))),baseline['resources/engine/'+n],n);
 for(const n of ['desktop/preload.js','desktop/r24-readonly-task.js','desktop/r24-work-host.js','desktop/r26-dsh-router.js','desktop/r26-dsh-result.js','desktop/r28-work-progress.js','desktop/r37-native-consent.js']){
  if(Object.hasOwn(oldApp,n))assert.equal(hash(fs.readFileSync(path.join(app,n))),oldApp[n],n);
 }
 const meta=read(path.join(app,'package.json'));assert.equal(meta.whaleExperienceRevision,'ph1-r39-inline-receipts');
 const release=fs.readFileSync(path.join(app,'desktop/daily-release.js'),'utf8');for(const value of ['WhaleBuddy-R28-Unified-Daily-20261112','port: 18298',"appId: 'cn.whalebuddy.desktop.r28'"])assert(release.includes(value));
 const proof=Object.fromEntries(appFiles.map(n=>[n,hash(fs.readFileSync(path.join(app,n)))]));await asar.createPackage(app,path.join(bundle,'resources/app.asar'));
 for(const [n,h]of Object.entries(proof))assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),h,n);
 const manifest=Object.fromEntries(bundleFiles.map(n=>[n,hash(fs.readFileSync(path.join(bundle,n)))]));
 const entry='Start-Companion-R39-Inline-Receipts.cmd';assert(!fs.existsSync(path.join(root,entry)));
 fs.writeFileSync(path.join(root,entry),'@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r39-inline-receipts\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n',{flag:'wx'});
 const result={revision:meta.whaleExperienceRevision,artifactCount:bundleFiles.length,asarFileCount:appFiles.length,appChanges,engineChanges,entry,profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,noAdditionalModelRoundTrips:true,freeFormNarration:false,realApiCalls:0,keyReads:0,qqSends:0,privateDataCopied:false,currentBackendVerified:false,manualAcceptance:false};
 for(const [n,value]of [['manifest.json',manifest],['asar-stage-proof.json',proof],['pack-result.json',result]])fs.writeFileSync(path.join(candidate,n),JSON.stringify(value,null,2),{flag:'wx'});
 console.log(JSON.stringify({revision:result.revision,artifactCount:result.artifactCount,asarFileCount:result.asarFileCount,appChanges:Object.keys(appChanges).length,engineChanges:Object.keys(engineChanges).length,entry}));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
