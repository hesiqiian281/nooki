'use strict';
// Test-only copy of immutable R36, not a new product candidate or real profile.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),prior=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r36-build-identity');
const target=path.join(root,'.runtime-cache/companion-ph1/acceptance-r36-isolated-20261113'),evidence=path.join(root,'.runtime-cache/r36-isolated-acceptance-20261113');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const resume=process.argv[2]==='--finish-partial';assert(process.argv.length===(resume?3:2));
if(resume){assert(fs.existsSync(target)&&fs.existsSync(evidence)&&!fs.existsSync(path.join(evidence,'owner.json'))&&!fs.existsSync(path.join(target,'manifest.json')),'not the owned unsealed partial');}
else assert(!fs.existsSync(target)&&!fs.existsSync(evidence),'isolated acceptance occupied');
const baseline=read(path.join(prior,'manifest.json')),protectedFiles=read(path.join(root,'.runtime-cache/r36-build-identity-20261113/protected-before.json'));
for(const [n,d] of Object.entries(baseline))protectedFiles[path.relative(root,path.join(prior,'bundle/win-unpacked',n))]=d;
for(const [n,d] of Object.entries(read(path.join(prior,'asar-stage-proof.json'))))protectedFiles[path.relative(root,path.join(prior,'stage/app',n))]=d;
for(const n of fs.readdirSync(root).filter(n=>/^Start-Companion.*\.cmd$/.test(n)))protectedFiles[n]=hash(fs.readFileSync(path.join(root,n)));
for(const [n,d] of Object.entries(protectedFiles))assert.equal(hash(fs.readFileSync(path.join(root,n))),d,n);
if(!resume){
fs.mkdirSync(evidence);fs.mkdirSync(target);fs.writeFileSync(path.join(evidence,'protected-before.json'),JSON.stringify(protectedFiles,null,2));
const git=cp.spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024});assert.equal(git.status,0);fs.writeFileSync(path.join(evidence,'git-before.txt'),git.stdout);
const docs={};for(const n of ['HANDOFF.md','TODO.md','docs/R27-cross-channel-delivery-plan.md'])docs[n]=hash(fs.readFileSync(path.join(root,n)));fs.writeFileSync(path.join(evidence,'source-before.json'),JSON.stringify(docs,null,2));
}
const bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
if(!resume){
for(const n of Object.keys(baseline)){assert(!/(^|\/)\.env|resources\/engine\/(data|logs)\//.test(n));const dest=path.join(bundle,n);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(prior,'bundle/win-unpacked',n),dest,fs.constants.COPYFILE_EXCL);}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(baseline,null,2));
}
const edit=(n,a,b)=>{const p=path.join(app,n),s=fs.readFileSync(p,'utf8');if(!s.includes(a)){assert(s.includes(b),n+': '+a);return;}fs.writeFileSync(p,s.replaceAll(a,b));};
for(const n of ['package.json','desktop/daily-release.js','desktop/runtime-status-export.js']){edit(n,'whalebuddy-r36-build-identity','whalebuddy-r36-isolated-acceptance');edit(n,'r36-build-identity-v1','r36-isolated-acceptance-v1');}
const meta=read(path.join(app,'package.json'));meta.whaleAcceptanceMode='offline-replay-only';fs.writeFileSync(path.join(app,'package.json'),JSON.stringify(meta,null,2));
edit('desktop/daily-release.js','WhaleBuddy-R28-Unified-Daily-20261112','WhaleBuddy-R36-Isolated-Acceptance-20261113');
edit('desktop/daily-release.js','cn.whalebuddy.desktop.r28','cn.whalebuddy.desktop.r36.acceptance');edit('desktop/daily-release.js','port: 18298','port: 18336');
edit('desktop/daily-release.js','WhaleBuddy R36 Build Identity','WhaleBuddy R36 Isolated Acceptance');
edit('desktop/backend-bridge.js',"deps.path.join(engine, 'bot.py')","deps.path.join(engine, 'isolated_acceptance.py')");
edit('desktop/backend-bridge.js',"DESKTOP_QQ_ENABLED: deps.preferences.qqChannelEnabled === true ? '1' : '0'","DESKTOP_QQ_ENABLED: '0'");
edit('desktop/daily-release-launch.js',"const { app, dialog } = require('electron');","const { app, dialog } = require('electron');\nrequire('./isolated-acceptance.cjs').prepare(app);");
edit('desktop/daily-release-launch.js','  prepared = true; bootNote',"  require('./isolated-acceptance.cjs').finish();\n  prepared = true; bootNote");
for(const n of ['desktop/app-windows.js','ui/index.html','ui/app.js'])edit(n,'R36 · 后端版本核对修复','R36 · 隔离回放验收（无真实API）');
fs.copyFileSync(path.join(root,'scripts/fixtures/r36-isolated-desktop.cjs'),path.join(app,'desktop/isolated-acceptance.cjs'));
fs.copyFileSync(path.join(root,'scripts/fixtures/r36_isolated_backend.py'),path.join(bundle,'resources/engine/isolated_acceptance.py'));
fs.writeFileSync(path.join(evidence,'owner.json'),JSON.stringify({taskId:'r36-isolated-acceptance-20261113',sourceThreadId:'6af6e0a3-cab8-8191-9df6-fd7c8bd0b038',status:'in_progress',startedAt:new Date().toISOString(),scope:'offline_isolation_only_credentials_reuse_unavailable',realCalls:0,authorizedCallsUntouched:10,authorizedCnyUntouched:'1',realSendEnabled:false},null,2));
console.log(JSON.stringify({target,artifactsBefore:1599,protected:Object.keys(protectedFiles).length,profile:'owned acceptance-root only',port:18336,privateDataCopied:false,realApiCalls:0}));
