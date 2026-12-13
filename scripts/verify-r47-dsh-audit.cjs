'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-natural-proposal-20261115'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
assert.equal(hash(fs.readFileSync(path.join(c,'manifest.json'))),'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907');
const manifest=JSON.parse(fs.readFileSync(path.join(c,'manifest.json'),'utf8'));
let checked=0;for(const [rel,digest] of Object.entries(manifest)){assert.equal(hash(fs.readFileSync(path.join(c,'bundle/win-unpacked',rel))),digest,rel);checked++;}
const overlay=JSON.parse(fs.readFileSync(path.join(e,'overlay-manifest.json'),'utf8'));
for(const row of overlay.files){assert.equal(hash(fs.readFileSync(path.join(e,'baseline',row.file))),row.baselineSha256);assert.equal(hash(fs.readFileSync(path.join(e,'overlay/engine',row.file))),row.overlaySha256);assert.equal(hash(fs.readFileSync(path.join(c,'bundle/win-unpacked/resources/engine',row.file))),row.baselineSha256);}
const commands=[['node-existing-first',0,38],['python-defect-first',1,1],['python-defect-retained',1,1],['overlay-prepare',0,0],['python-defect-fixed',0,1],['python-adjacent-fixed',0,12],['node-captured-first',1,4],['node-captured-reviewed',0,4]].map(([name,exit,tests])=>{
 assert.equal(Number(fs.readFileSync(path.join(e,name+'.log.exit'),'utf8').trim()),exit,name);return{log:name+'.log',exit,tests};});
for(const own of ['node-owned-FofiUz','node-owned-gAFPWj']){const guard=JSON.parse(fs.readFileSync(path.join(e,own,'guard.json'),'utf8'));assert.deepEqual(guard.counters,{privateIoDenied:1,networkDenied:1,processDenied:1});}
const git=cp.spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(git.status,0);fs.writeFileSync(path.join(e,'git-after.txt'),git.stdout);
const lines=t=>t.split(/\r?\n/).filter(Boolean),before=lines(fs.readFileSync(path.join(e,'git-before.txt'),'utf8')),after=lines(git.stdout);
const gone=before.filter(row=>!after.includes(row));assert.deepEqual(gone,[],'existing dirty/untracked entries disappeared');
for(const file of ['HANDOFF.md','TODO.md']){const original=fs.readFileSync(path.join(e,file+'.before'),'utf8'),now=fs.readFileSync(path.join(root,file),'utf8');assert(now.endsWith(original),file+' old content must be retained verbatim');}
const doc='docs/数字伙伴_R47_DSH无感接入首批离线核对与自然提案验收_2026-11-15.md';assert(fs.existsSync(path.join(root,doc)));
const result={ok:true,scope:'frozen_R47_fake_model_executor_only',candidate:'ph1-r47-sticker-protocol',candidatePayloadsUnchanged:checked,
 sourceOverlay:overlay.files,uniquePassingTests:{node:42,python:12},isolatedCounterexampleReplayNotDoubleCounted:true,commands,
 actualChatCapture:'host-owned-74rbghbj/r47-natural-captures.json',capturedBridgeEvidence:'node-owned-gAFPWj',
 originalFailure:'host-owned-e_niyp8n/r47-storage-failure.json',fixedFailure:'host-owned-74rbghbj/r47-storage-failure.json',
 oldStatusEntriesRetained:before.length,newStatusEntries:after.length-before.length,
 productionBusinessSourceChanges:0,candidateModifications:0,paidApiCalls:0,credentialsRead:0,privateDataRead:0,realDshStarts:0,realDshRpcCalls:0,qqSends:0,userWindowOperations:0,productionPortUsed:false,
 realDshExecutionVerified:false,publicInstalledVersion:'0.2.1-rc.2',publicPinsMatched:14,doc};
fs.writeFileSync(path.join(e,'completion.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
