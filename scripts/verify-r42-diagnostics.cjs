'use strict';
// Finite artifact/evidence checks only, no processes or loaded user settings.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r41-reply-diagnostics-20261114'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r41-default-reminder'),c=path.join(home,'candidate-ph1-r42-reply-diagnostics');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const text=n=>fs.readFileSync(path.join(e,n),'utf8').replace(/^\uFEFF/,'');
for(const n of ['source-final','prepare-final','candidate-first','prompt-evidence-final','node-first','pack-first','launch-check-only'])assert.equal(Number(text(n+'.log.exit').trim()),0,n);
assert(/Ran 9 tests/.test(text('candidate-first.log')));assert(/tests 3/.test(text('node-first.log')));
const owned=n=>{const p=text(n).split(/\r?\n/).find(s=>s.startsWith('owned fixtures: ')).slice('owned fixtures: '.length);assert(path.resolve(p).startsWith(e+path.sep));return p;};
const checks=owned('candidate-first.log'),prompts=owned('prompt-evidence-final.log');
const comparison=read(path.join(checks,'acceptance-equivalence.json'));assert.equal(comparison.syntheticCases,119);assert.equal(comparison.differences,0);
const catalog=read(path.join(checks,'finite-code-catalog.json'));assert.equal(catalog.length,23);
const desktop=read(path.join(prompts,'synthetic-desktop-prompt.json')),qq=read(path.join(prompts,'synthetic-qq-prompt.json'));
assert.equal(desktop.length,2);assert.equal(qq.length,2);assert(desktop[0].content.includes('只输出对方能读的正文'));assert(desktop[1].content.includes('仅输出JSON对象'));
assert.equal(hash(fs.readFileSync(path.join(prior,'manifest.json'))),'5350b25b880a6b6801231fc400efba4593277b5a4a2318d5b49dc8b4186f59bd');
const manifest=read(path.join(c,'manifest.json')),proof=read(path.join(c,'asar-stage-proof.json')),old=read(path.join(prior,'manifest.json'));
for(const [base,map]of [[c,manifest],[prior,old]])for(const [n,h]of Object.entries(map))assert.equal(hash(fs.readFileSync(path.join(base,'bundle/win-unpacked',n))),h,n);
for(const [n,h]of Object.entries(proof))assert.equal(hash(asar.extractFile(path.join(c,'bundle/win-unpacked/resources/app.asar'),n.split('/').join(path.sep))),h,n);
assert.equal(Object.keys(manifest).length,1603);assert.equal(Object.keys(proof).length,475);
assert.equal(hash(fs.readFileSync(path.join(root,'engine/core/receipt_narration.py'))),manifest['resources/engine/core/receipt_narration.py']);
const {settings}=require(path.join(c,'stage/app/desktop/r27-daily-ipc'));
for(const reason of catalog){const raw={ok:true,personaId:'p_12345678',policy:{enabled:false,epoch:1},generation:{runtime_permit:false},reminderNarration:{mode:'automatic',processOnly:true,entered:1,providerStarted:1,httpStarted:1,completed:0,lastReason:reason}};assert.equal(settings(raw,raw.personaId).settings.reminderNarration.lastReason,reason);}
const result={revision:'ph1-r42-reply-diagnostics',diagnosticOnly:true,entry:'Start-Companion-R42-Reply-Diagnostics.cmd',profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,manifestSha256:hash(fs.readFileSync(path.join(c,'manifest.json'))),artifactCount:1603,asarFileCount:475,targetedTests:9,nodeTests:3,comparison,finiteReplyCodes:23,syntheticMessagesDirectory:prompts,candidateChecksDirectory:checks,currentR41SwitchedOrStopped:false,currentR41ArtifactsVerified:1603,productionAChanged:false,receiptPromptChanged:false,validationPredicateIntentionallyChanged:false,separatePermitAdded:false,realApiCalls:0,credentialReads:0,privateResponseReadsOrWrites:0,qqOperations:0,realFailureCauseConfirmed:false,fullBackendStartupRun:false,hiddenRendererRun:false,checkAllRun:false,readyForAuthorizedManualDiagnosis:true};
fs.writeFileSync(path.join(e,'delivery-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});console.log(JSON.stringify(result));
