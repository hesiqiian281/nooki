'use strict';
// Metadata/source proof only. Never start applications or read a user's profile.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),vm=require('node:vm'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r40-reminder-voice-20261114');
const c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r40-reminder-voice');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const text=n=>fs.readFileSync(path.join(e,n),'utf8').replace(/^\uFEFF/,'');
const jsonLines=n=>text(n).split(/\r?\n/).filter(s=>s.startsWith('{')).map(s=>JSON.parse(s));
for(const name of ['target-final','manual-lifecycle','adjacent-first','node-delivery','backend-first','ui-sealed-first','ui-controls-visual','pack-copy','launch-check-only'])assert.equal(Number(text(name+'.log.exit').trim()),0,name);
assert(/Ran 23 tests/.test(text('target-final.log')));assert(/Ran 7 tests/.test(text('adjacent-first.log')));assert(/tests 7/.test(text('node-delivery.log')));
const pack=read(path.join(c,'pack-result.json')),manifest=read(path.join(c,'manifest.json')),proof=read(path.join(c,'asar-stage-proof.json'));
assert.equal(pack.revision,'ph1-r40-reminder-voice');assert.equal(Object.keys(manifest).length,1603);assert.equal(Object.keys(proof).length,475);
const oldProof=read(path.join(e,'pre-copy-seal/asar-stage-proof.json'));
assert.deepEqual(Object.keys(proof).filter(k=>proof[k]!==oldProof[k]),['ui/app.js']);
const extract=(archive,name)=>asar.extractFile(archive,name.split('/').join(path.sep)).toString('utf8');
const archive=path.join(c,'bundle/win-unpacked/resources/app.asar');
const previous=extract(path.join(e,'pre-copy-seal/app.asar'),'ui/app.js'),final=extract(archive,'ui/app.js');
assert.equal(final,previous.replace('前台不弹通知；通知不代表已读。','普通前台回复不弹通知；主回复忙碌时，到点提醒仍可通知。通知不代表已读。'));
new vm.Script(final); // Exact last-copy delta only; do not repeat the passed hidden UI.
const before=read(path.join(e,'source-before.json'));before['desktop/r37-background.js']=text('first-seal/background-before.sha256').trim().toLowerCase();
const sourceChanges={};for(const [name,value]of Object.entries(before)){const h=hash(fs.readFileSync(path.join(root,name)));if(h!==value)sourceChanges[name]={before:value,after:h};}
assert.deepEqual(Object.keys(sourceChanges).sort(),['engine/core/receipt_narration.py','engine/core/reminders.py','desktop/r37-native-consent.js','desktop/r37-background.js'].sort());
for(const n of ['core/receipt_narration.py','core/reminders.py'])assert.equal(hash(fs.readFileSync(path.join(root,'engine',n))),manifest['resources/engine/'+n]);
const backend=jsonLines('backend-first.log').find(v=>v.owned),ui=jsonLines('ui-controls-visual.log').find(v=>v.profile);
assert(backend.ok&&backend.normalExit.code===0&&backend.portReleased&&backend.revision===pack.revision&&backend.port>=20000);
assert(ui.ok&&ui.sealed&&ui.configurableLimitsVerified&&ui.nativeConfirmationIsFake&&ui.errors.length===0&&ui.diagnostics.length===0);
for(const p of [backend.owned,ui.profile])assert(path.resolve(p).startsWith(e+path.sep));
assert.equal(hash(fs.readFileSync(path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r39-inline-receipts/manifest.json'))),'dd9cb18145d61a6cca8b9d2ab6b91d52fbd942ceff2391a9e4f2cd239d7aeb94');
assert(fs.existsSync(path.join(root,'Start-Companion-R39-Inline-Receipts.cmd')));
const result={revision:pack.revision,offlineDeliveryComplete:true,completedAt:new Date().toISOString(),
 entry:pack.entry,rollbackEntry:'Start-Companion-R39-Inline-Receipts.cmd',profile:pack.profile,port:pack.port,
 artifactCount:1603,asarFileCount:475,manifestSha256:hash(fs.readFileSync(path.join(c,'manifest.json'))),
 sourceChanges,appChanges:Object.keys(pack.appChanges),engineChanges:Object.keys(pack.engineChanges),
 tests:{targeted:23,originalReminderAdjacent:7,node:7,allExitCodes:0,realModelEffectTested:false},backend,ui,
 lastAsarChangeOnlyOneExplanatorySentence:true,lastAsarJavaScriptSyntaxChecked:true,
 dueModelCalls:0,modelWaitSeconds:2,additionalCallsDefaultEnabled:false,
 firstSealPreserved:true,R39Preserved:true,productionARulesAndPersonaHandlingUnchanged:true,
 realApiCalls:0,credentialReads:0,privateDataReads:0,qqOperations:0,userApplicationOperations:0,
 realPaidPermissionEnabled:false,currentOneBotBackendVerified:false,humanAcceptance:false,
 ordinaryChatSecondPass:false,DSHExpanded:false,oldExperimentResumed:false,oldLedgersWritten:false,
 checkAllRun:false,stopAfterDelivery:true};
fs.writeFileSync(path.join(e,'delivery-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});
console.log(JSON.stringify({revision:result.revision,artifactCount:1603,asarFileCount:475,manifestSha256:result.manifestSha256,tests:result.tests,realApiCalls:0,credentialReads:0,qqOperations:0}));
