'use strict';
// One independent seal, no refinements of published or previous candidates.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r40-reminder-voice'),candidate=path.join(home,'candidate-ph1-r41-default-reminder');
const app=path.join(candidate,'stage/app'),bundle=path.join(candidate,'bundle/win-unpacked');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const list=(dir,prefix='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(v=>{assert(!v.isSymbolicLink());return v.isDirectory()?list(path.join(dir,v.name),prefix+v.name+'/'):[prefix+v.name];});
(async()=>{
 assert.equal(process.argv.length,2);assert(!fs.existsSync(path.join(candidate,'manifest.json')),'already sealed');
 assert.equal(hash(fs.readFileSync(path.join(prior,'manifest.json'))),'eddea9e7cd6ca7b089821c0646ec33f89f6b59861017959556eecae6234b24d9');
 const baseline=read(path.join(prior,'manifest.json')),oldApp=read(path.join(prior,'asar-stage-proof.json'));
 for(const [n,h]of Object.entries(baseline))assert.equal(hash(fs.readFileSync(path.join(prior,'bundle/win-unpacked',n))),h,'protected R40 '+n);
 const appFiles=list(app),bundleFiles=list(bundle);assert.deepEqual(appFiles.slice().sort(),Object.keys(oldApp).sort());assert.deepEqual(bundleFiles.slice().sort(),Object.keys(baseline).sort());
 const appChanges={},engineChanges={};
 for(const n of appFiles){const h=hash(fs.readFileSync(path.join(app,n)));if(h!==oldApp[n])appChanges[n]={before:oldApp[n],after:h};}
 assert.deepEqual(Object.keys(appChanges).sort(),['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js','desktop/r37-native-consent.js','desktop/r27-daily-ipc.js'].sort());
 for(const n of bundleFiles){if(n==='resources/app.asar')continue;const h=hash(fs.readFileSync(path.join(bundle,n)));if(h!==baseline[n])engineChanges[n]={before:baseline[n],after:h};}
 assert.deepEqual(Object.keys(engineChanges).sort(),['core/receipt_narration.py','core/r28_runtime.py','core/llm.py','plugins/desktop_app.py','plugins/reminder_cmd.py'].map(n=>'resources/engine/'+n).sort());
 const release=fs.readFileSync(path.join(app,'desktop/daily-release.js'),'utf8');
 for(const text of ['WhaleBuddy-R28-Unified-Daily-20261112','port: 18298',"appId: 'cn.whalebuddy.desktop.r28'"])assert(release.includes(text));
 assert.equal(read(path.join(app,'package.json')).whaleExperienceRevision,'ph1-r41-default-reminder');
 for(const n of ['core/prompt.py','core/personas.py','core/relation.py','core/chat_service.py','core/reminders.py','core/chatlog.py','core/persona_memory_link.py','core/r28_proactive_generation.py','plugins/proactive.py','plugins/deepseek_chat.py'])assert.equal(hash(fs.readFileSync(path.join(bundle,'resources/engine',n))),baseline['resources/engine/'+n],n);
 const proof=Object.fromEntries(appFiles.map(n=>[n,hash(fs.readFileSync(path.join(app,n)))]));await asar.createPackage(app,path.join(bundle,'resources/app.asar'));
 for(const [n,h]of Object.entries(proof))assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),h,n);
 const manifest=Object.fromEntries(bundleFiles.map(n=>[n,hash(fs.readFileSync(path.join(bundle,n)))]));
 const entry='Start-Companion-R41-Default-Reminder.cmd';assert(!fs.existsSync(path.join(root,entry)));
 fs.writeFileSync(path.join(root,entry),'@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r41-default-reminder\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n',{flag:'wx'});
 const result={revision:'ph1-r41-default-reminder',artifactCount:bundleFiles.length,asarFileCount:appFiles.length,appChanges,engineChanges,entry,profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,reminderNarration:'automatic-current-role-and-model',separateReminderPermit:false,separateReminderQuota:false,dueModelCalls:0,timeoutSeconds:6,clientRetries:0,R40AllArtifactsUnchanged:true,realApiCalls:0,keyReads:0,qqSends:0,privateDataCopied:false,currentBackendVerified:false,manualAcceptance:false};
 for(const [n,v]of [['manifest.json',manifest],['asar-stage-proof.json',proof],['pack-result.json',result]])fs.writeFileSync(path.join(candidate,n),JSON.stringify(v,null,2),{flag:'wx'});
 console.log(JSON.stringify({revision:result.revision,artifactCount:bundleFiles.length,asarFileCount:appFiles.length,entry,appChanges:Object.keys(appChanges),engineChanges:Object.keys(engineChanges)}));
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
