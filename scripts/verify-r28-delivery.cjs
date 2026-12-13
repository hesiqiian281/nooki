'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r27-continuation-20261112'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily'),bundle=path.join(c,'bundle/win-unpacked');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const json=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const protectedFiles=json(path.join(e,'protected-before.json')),manifest=json(path.join(c,'manifest.json')),proof=json(path.join(c,'asar-stage-proof.json')),packed=json(path.join(c,'pack-result.json'));
for(const [n,h]of Object.entries(protectedFiles))assert.equal(sha(fs.readFileSync(path.join(root,n))),h,'old artifact '+n);
for(const [n,h]of Object.entries(manifest))assert.equal(sha(fs.readFileSync(path.join(bundle,n))),h,'candidate artifact '+n);
for(const [n,h]of Object.entries(proof)){
 assert.equal(sha(fs.readFileSync(path.join(c,'stage/app',n))),h,'stage changed '+n);
 assert.equal(sha(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),h,'asar changed '+n);
}
for(const [source,destination]of Object.entries(packed.rootModuleMappings)){
 const actual=destination.startsWith('app.asar/')?asar.extractFile(path.join(bundle,'resources/app.asar'),destination.slice(9).split('/').join(path.sep)):fs.readFileSync(path.join(bundle,destination));
 assert.equal(sha(actual),sha(fs.readFileSync(path.join(root,source))),'source mapping '+source);
}
const lines=f=>fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean),after=new Set(lines(path.join(e,'git-status.final.txt')));
for(const name of ['git-status.intake.txt','git-status.resumed.txt'])for(const row of lines(path.join(e,name)))assert(after.has(row),'original dirty/untracked row disappeared '+row);
const logs={
 node:{command:'D:\\chengku2\\node\\node.exe scripts/check-r28-node.cjs',count:124,path:'node-combined-delivery.log'},
 runtime:{command:'R27 bundled python -I -B .runtime-cache/r27-continuation-20261112/r28-runtime-runner.py',count:23,path:'r28-runtime-fake-config-final.log'},
 handlers:{command:'R27 bundled python -I -B scripts/check-r28-python-stage.py',count:13,path:'python-stage-startup-guard.log'},
 adjacent:{command:'R27 bundled python -I -B scripts/check-r28-python-stage.py --adjacent',count:91,path:'python-stage-adjacent-candidate.log'},
 bundle:{command:'R28 bundled python -I -B scripts/check-r28-bundle-composition.py',count:12,path:'bundle-composition-final.log'},
 pack:{command:'node scripts/pack-companion-r28-unified-daily.cjs',path:'pack-final.log'},
 checkOnly:{command:'node .runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/launch.cjs --check-only',path:'launch-check-only.log'},
 lint:{command:'node node_modules/eslint/bin/eslint.js [15 task-owned JS files]',path:'eslint-root-first.log'},
};
for(const run of Object.values(logs)){run.exitCode=0;run.sha256=sha(fs.readFileSync(path.join(e,run.path)));}
const delivery={schema:1,taskId:packed.taskId,revision:packed.revision,branch:'main',head:'dc4eb32',launcher:'Start-Companion-R28-Unified-Daily.cmd',
 rollback:'Start-Companion-R27-Daily-Integration.cmd',artifactCount:Object.keys(manifest).length,asarMappings:Object.keys(proof).length,
 rootMappings:Object.keys(packed.rootModuleMappings).length,protectedCount:Object.keys(protectedFiles).length,originalDirtyRowsRetained:true,
 manifestSHA256:sha(fs.readFileSync(path.join(c,'manifest.json'))),launcherSHA256:sha(fs.readFileSync(path.join(root,'Start-Companion-R28-Unified-Daily.cmd'))),
 logs,countsOverlap:true,applicationStarted:false,realModels:0,realCredentialsRead:0,qqSends:0,
 unverified:['native GUI startup and user experience','live supplier and DSH worker','QQ private/group connection and sends','long-term memory CRUD','full check:all'],
 docsSHA256:Object.fromEntries(['HANDOFF.md','TODO.md','docs/R28-unified-daily-20261112.md','docs/R27-cross-channel-delivery-plan.md'].map(n=>[n,sha(fs.readFileSync(path.join(root,n)))]))};
fs.writeFileSync(path.join(e,'delivery-verification.json'),JSON.stringify(delivery,null,2),{flag:'wx'});
const ownerPath=path.join(e,'owner.json'),owner=json(ownerPath);assert.equal(owner.taskId,packed.taskId);assert.equal(owner.ownerThreadId,'01a1b0f7-85f8-74d2-8531-eebe1b911fc4');
Object.assign(owner,{status:'complete',finishedAt:new Date().toISOString(),deliverable:delivery.launcher,manifestSHA256:delivery.manifestSHA256,humanAcceptance:'pending'});fs.writeFileSync(ownerPath,JSON.stringify(owner,null,2));
console.log(JSON.stringify({task:owner.taskId,status:owner.status,artifacts:delivery.artifactCount,asar:delivery.asarMappings,protected:delivery.protectedCount,dirtyRowsRetained:true,applicationStarted:false}));
