'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r37-natural-background'),candidate=path.join(home,'candidate-ph1-r38-qq-message-boundaries');
const app=path.join(candidate,'stage/app'),bundle=path.join(candidate,'bundle/win-unpacked'),e=path.join(root,'.runtime-cache/r38-message-boundaries-20261114');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const list=(dir,prefix='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(i=>{assert(!i.isSymbolicLink());return i.isDirectory()?list(path.join(dir,i.name),prefix+i.name+'/'):[prefix+i.name];});
(async()=>{
 assert(!fs.existsSync(path.join(candidate,'manifest.json')),'R38 already sealed');
 const old=read(path.join(prior,'manifest.json')),oldApp=read(path.join(prior,'asar-stage-proof.json'));
 for(const [n,h]of Object.entries(old))assert.equal(hash(fs.readFileSync(path.join(prior,'bundle/win-unpacked',n))),h,n);
 const appFiles=list(app),bundleFiles=list(bundle);
 assert.deepEqual(appFiles.slice().sort(),Object.keys(oldApp).sort());assert.deepEqual(bundleFiles.slice().sort(),Object.keys(old).sort());
 const appChanges={},engineChanges={};
 for(const n of appFiles){const h=hash(fs.readFileSync(path.join(app,n)));if(h!==oldApp[n])appChanges[n]={before:oldApp[n],after:h};}
 assert.deepEqual(Object.keys(appChanges).sort(),['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js'].sort());
 for(const n of bundleFiles){if(n==='resources/app.asar')continue;const h=hash(fs.readFileSync(path.join(bundle,n)));if(h!==old[n])engineChanges[n]={before:old[n],after:h};}
 assert.deepEqual(Object.keys(engineChanges).sort(),['core/batch.py','core/chatlog.py','plugins/deepseek_chat.py','plugins/desktop_app.py'].map(n=>'resources/engine/'+n).sort());
 for(const n of ['core/prompt.py','core/personas.py','core/llm.py','core/relation.py','core/chat_service.py','core/persona_memory_link.py','core/persona_chat_context.py','core/stickers.py','plugins/sticker_cmd.py'])
  assert.equal(hash(fs.readFileSync(path.join(bundle,'resources/engine',n))),old['resources/engine/'+n],n);
 const meta=read(path.join(app,'package.json'));assert.equal(meta.whaleExperienceRevision,'ph1-r38-qq-message-boundaries');
 const release=fs.readFileSync(path.join(app,'desktop/daily-release.js'),'utf8');
 for(const v of ['WhaleBuddy-R28-Unified-Daily-20261112','port: 18298',"appId: 'cn.whalebuddy.desktop.r28'"])assert(release.includes(v));
 const proof=Object.fromEntries(appFiles.map(n=>[n,hash(fs.readFileSync(path.join(app,n)))]));
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));
 for(const [n,h]of Object.entries(proof))assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),h,n);
 const manifest=Object.fromEntries(bundleFiles.map(n=>[n,hash(fs.readFileSync(path.join(bundle,n)))]));
 const entry='Start-Companion-R38-QQ-Message-Boundaries.cmd';
 if(process.argv.includes('--reseal-after-source-check')){
  assert.equal(hash(fs.readFileSync(path.join(root,entry))),hash(fs.readFileSync(path.join(e,'unreleased-first-seal',entry))));
  assert(read(path.join(e,'unreleased-first-seal/reason.json')).unreleased);
 }else{
  assert(!fs.existsSync(path.join(root,entry)));
  fs.writeFileSync(path.join(root,entry),'@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r38-qq-message-boundaries\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n',{flag:'wx'});
 }
 const result={revision:meta.whaleExperienceRevision,artifactCount:bundleFiles.length,asarFileCount:appFiles.length,appChanges,engineChanges,profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,entry,realApiCalls:0,keyReads:0,qqSends:0,privateDataCopied:false,currentBackendVerified:false,manualAcceptance:false};
 for(const [n,v]of [['manifest.json',manifest],['asar-stage-proof.json',proof],['pack-result.json',result]])fs.writeFileSync(path.join(candidate,n),JSON.stringify(v,null,2),{flag:'wx'});
 console.log(JSON.stringify({revision:result.revision,artifactCount:result.artifactCount,asarFileCount:result.asarFileCount,changedApp:Object.keys(appChanges).length,changedEngine:Object.keys(engineChanges).length,entry}));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
