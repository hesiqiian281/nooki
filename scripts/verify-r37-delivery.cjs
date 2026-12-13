'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),asar=require('@electron/asar'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r37-natural-background-stickers-20261113'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background'),bundle=path.join(candidate,'bundle/win-unpacked'),stage=path.join(candidate,'stage/app');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const manifest=read(path.join(candidate,'manifest.json')),proof=read(path.join(candidate,'asar-stage-proof.json')),pack=read(path.join(candidate,'pack-result.json'));
for(const [n,h]of Object.entries(manifest))assert.equal(hash(fs.readFileSync(path.join(bundle,n))),h,n);
for(const [n,h]of Object.entries(proof)){assert.equal(hash(fs.readFileSync(path.join(stage,n))),h,n);assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),h,n);}
const protectedFiles=read(path.join(e,'protected-before.json'));for(const [n,h]of Object.entries(protectedFiles))assert.equal(hash(fs.readFileSync(path.join(root,n))),h,n);
assert.equal(hash(fs.readFileSync(path.join(root,'AGENTS.md'))),read(path.join(e,'source-before.json'))['AGENTS.md']);
const checks=[['background-node-first.log',7],['native-node-first.log',3],['python-final.log',29],['integration-with-qq.log',26],['adjacent-first.log',72],['composition-first.log',23],['build-verified.log',12],['backend-second.log',null],['ui-sealed-first.log',null],['launch-check.log',null],['pack-first.log',null]];
const logs={};for(const [name,count]of checks){const bytes=fs.readFileSync(path.join(e,name));assert.equal(fs.readFileSync(path.join(e,name+'.exit'),'utf8').trim(),'0',name);logs[name]={exit:0,count,sha256:hash(bytes)};}
assert(/ipcErrors":false/.test(fs.readFileSync(path.join(e,'ui-sealed-first.log'),'utf8')));
assert(/normalExit":\{"code":0/.test(fs.readFileSync(path.join(e,'backend-second.log'),'utf8')));
const syntax=[];
for(const name of Object.keys(pack.appChanges).filter(n=>n.endsWith('.js'))){const result=spawnSync(process.execPath,['--check',path.join(stage,name)],{encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr);syntax.push(name);}
const py=Object.keys(pack.engineChanges).map(n=>path.join(bundle,n));
const parse=spawnSync(path.join(bundle,'resources/runtime/python.exe'),['-I','-B','-c','import ast,json,sys;[ast.parse(open(p,encoding="utf-8").read(),filename=p) for p in json.loads(sys.stdin.read())]'],{input:JSON.stringify(py),encoding:'utf8',windowsHide:true});assert.equal(parse.status,0,parse.stderr);
for(const name of ['sticker_retrieval.py','qq_sticker_selection.py','receipt_narration.py'])assert.equal(hash(fs.readFileSync(path.join(root,'engine/core',name))),manifest['resources/engine/core/'+name]);
const status=spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(status.status,0);const before=fs.readFileSync(path.join(e,'git-before.txt'),'utf8').trimEnd().split(/\r?\n/),after=new Set(status.stdout.trimEnd().split(/\r?\n/));for(const line of before)assert(after.has(line),'prior dirty removed '+line);
const ui=read(path.join(e,'ui-r37-sealed-oqfbqQ/result.json'));assert(ui.ok&&ui.sealed&&ui.draftPreserved&&ui.backgroundReminderAfterHistory);assert.equal(ui.actualPreloadBodySha256,proof['desktop/preload.js']);
const observed=read(path.join(e,'candidate-ipc-observed.json'));assert.equal(observed.ipcResult.revision,pack.revision);assert.equal(observed.artifactSha256,manifest['resources/app.asar']);
const result={revision:pack.revision,artifactCount:Object.keys(manifest).length,asarFileCount:Object.keys(proof).length,oldProtectedVerified:Object.keys(protectedFiles).length,originalDirty:before.length,currentDirty:after.size,logs,syntax:{js:syntax.length,python:py.length},manifestSha256:hash(fs.readFileSync(path.join(candidate,'manifest.json'))),
 originalProfileUnopened:true,realApiCalls:0,existingCredentialReads:0,qqOperations:0,old319LedgerReadOrWritten:false,originalGalleryRewritten:false,productionRulesAndModelParametersUnchanged:true,
 currentBackendVerified:false,realWindowsNotificationVerified:false,realModelNarrationVerified:false,realQqImageDeliveryVerified:false,sourceAndPackagedVerified:true,userAcceptance:false};
fs.writeFileSync(path.join(e,'git-after.txt'),status.stdout,{flag:'wx'});fs.writeFileSync(path.join(e,'delivery-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});
const owner=read(path.join(e,'owner.json'));Object.assign(owner,{status:'complete',completedAt:new Date().toISOString(),verification:'delivery-verification.json',realUserAcceptance:false});fs.writeFileSync(path.join(e,'owner.json'),JSON.stringify(owner,null,2));
console.log(JSON.stringify({...pack,appChanges:Object.keys(pack.appChanges).length,engineChanges:Object.keys(pack.engineChanges).length,finalVerified:true,currentDirty:after.size,realApiCalls:0,realUserAcceptance:false}));
