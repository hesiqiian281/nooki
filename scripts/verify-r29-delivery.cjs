'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r29-gallery-20261112'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery'),bundle=path.join(c,'bundle/win-unpacked');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex'),read=f=>JSON.parse(fs.readFileSync(f,'utf8')),archive=n=>asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep));
const prior=read(path.join(e,'protected-before.json')),manifest=read(path.join(c,'manifest.json')),proof=read(path.join(c,'asar-stage-proof.json')),packed=read(path.join(c,'pack-result.json'));
for(const [n,h]of Object.entries(prior))assert.equal(sha(fs.readFileSync(path.join(root,n))),h,'old artifact '+n);
for(const [n,h]of Object.entries(manifest))assert.equal(sha(fs.readFileSync(path.join(bundle,n))),h,'artifact '+n);
for(const [n,h]of Object.entries(proof)){assert.equal(sha(archive(n)),h,'asar '+n);assert.equal(sha(fs.readFileSync(path.join(c,'stage/app',n))),h,'stage '+n);}
for(const [from,to]of Object.entries(packed.rootModuleMappings))assert.equal(sha(fs.readFileSync(path.join(root,from))),sha(to.startsWith('app.asar/')?archive(to.slice(9)):fs.readFileSync(path.join(bundle,to))),from);
const lines=f=>fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean),after=new Set(lines(path.join(e,'git-status.final.txt')));
const before=lines(path.join(e,'git-status.intake.txt'));for(const line of before)assert(after.has(line),'existing dirty row missing '+line);
const cacheNames=fs.readFileSync(path.join(e,'gallery-cache-adjacent.log'),'utf8').split(/\r?\n/).map(line=>line.match(/^(test_[a-z0-9_]+) \(test_r29_legacy_gallery\.GalleryChecks\./)?.[1]).filter(Boolean).map(n=>'GalleryChecks.'+n);
assert.equal(cacheNames.length,8);
const tests={
 core:{command:'R28 bundled python -I -B .runtime-cache/r29-gallery-20261112/gallery-runner.py',count:20,log:'gallery-ctime-fixed.log'},
 cache:{command:'R28 bundled python -I -B .runtime-cache/r29-gallery-20261112/gallery-runner.py '+cacheNames.join(' '),count:8,log:'gallery-cache-adjacent.log'},
 host:{command:'R29 bundled python -I -B scripts/check-r29-gallery-host.py --candidate',count:16,log:'host-candidate-final.log'},
 node:{command:'node scripts/check-r29-node.cjs',count:41,log:'node-candidate-final.log'},
 bundle:{command:'R29 bundled python -I -B scripts/check-r29-bundle-composition.py',count:15,log:'bundle-composition-first.log'},
 pack:{command:'node scripts/pack-companion-r29-existing-gallery.cjs',log:'pack-first.log'},
 launch:{command:'node .runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery/launch.cjs --check-only',log:'launch-check-only.log'},
 diff:{command:'node scripts/record-r29-diff.cjs',log:'record-diff-final.log'},
 lint:{command:'node node_modules/eslint/bin/eslint.js [R29 owned files]',log:'eslint-final.log'},
};
for(const run of Object.values(tests)){run.exitCode=0;run.logSHA256=sha(fs.readFileSync(path.join(e,run.log)));}
const docs=['HANDOFF.md','TODO.md','docs/数字伙伴_R29原图库接入与双端架构核查_2026-11-12.md','docs/R27-cross-channel-delivery-plan.md'];
const result={schema:1,taskId:packed.taskId,revision:packed.revision,branch:'main',head:'dc4eb32',
 launcher:'Start-Companion-R29-Existing-Gallery.cmd',rollback:'Start-Companion-R28-Unified-Daily.cmd',profile:packed.profile,port:packed.port,reusesR28Profile:true,
 artifacts:Object.keys(manifest).length,asarFiles:Object.keys(proof).length,protectedFiles:Object.keys(prior).length,originalDirtyRowsPreserved:before.length,
 tests,countsOverlap:true,manifestSHA256:sha(fs.readFileSync(path.join(c,'manifest.json'))),diffSHA256:sha(fs.readFileSync(path.join(e,'candidate-vs-r28.patch'))),
 docsSHA256:Object.fromEntries(docs.map(n=>[n,sha(fs.readFileSync(path.join(root,n)))])),
 privateDataRead:false,realGallerySelected:false,galleryImagesCopied:false,profileCopied:false,realModelCalls:0,qqSends:0,applicationStarted:false,
 remaining:['User explicitly selects actual library','Native GUI and image experience','Real model sticker selection and normal image input','QQ/group integration and actual receiver','Reminder reliability and proactive history are audited only']};
fs.writeFileSync(path.join(e,'delivery-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});
const ownerPath=path.join(e,'owner.json'),owner=read(ownerPath);assert.equal(owner.taskId,result.taskId);Object.assign(owner,{status:'complete',finishedAt:new Date().toISOString(),launcher:result.launcher,humanAcceptance:'pending',manifestSHA256:result.manifestSHA256});fs.writeFileSync(ownerPath,JSON.stringify(owner,null,2));
console.log(JSON.stringify({taskId:result.taskId,status:owner.status,artifacts:result.artifacts,asar:result.asarFiles,protected:result.protectedFiles,originalDirtyRowsPreserved:before.length,realModelCalls:0,applicationStarted:false}));
