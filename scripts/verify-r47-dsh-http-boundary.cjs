'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.runtime-cache/r47-dsh-http-boundary-20261116'),prior=path.join(root,'.runtime-cache/r47-dsh-http-protocol-20261116'),r47=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const read=p=>fs.readFileSync(p),sha=b=>crypto.createHash('sha256').update(b).digest('hex'),json=p=>JSON.parse(read(p).toString('utf8'));
const write=(file,value)=>fs.writeFileSync(path.join(out,file),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const git=args=>{const r=cp.spawnSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024});assert.equal(r.status,0);return r.stdout;};
assert(!fs.existsSync(path.join(out,'completion.json')),'do not overwrite sealed evidence');
const admission=json(path.join(out,'admission.json')),parent=json(path.join(prior,'completion.json'));
assert.equal(sha(read(path.join(prior,'completion.json'))),admission.previousCompletionSha256);
assert.equal(sha(read(path.join(prior,'source-manifest.json'))),admission.previousSourceManifestSha256);
const sources=admission.previousSources.map(row=>{
  assert.equal(sha(read(path.join(prior,'candidate-source/engine',row.file))),row.sha256);
  const hash=sha(read(path.join(out,'candidate-source/engine',row.file)));assert.equal(hash,row.sha256);
  return{file:row.file,sha256:hash,change:'unchanged'};
});assert.equal(sources.length,11);
assert.equal(sha(read(path.join(prior,'source.patch'))),parent.patchSha256);
for(const row of parent.fixtures)assert.equal(sha(read(path.join(root,row.file))),row.sha256,'old fixture changed');
assert.equal(sha(read(path.join(root,parent.doc))),parent.docSha256);
const runtime=json(path.join(r47,'stage/app/desktop/r24-dsh-runtime.json'));
assert.equal(json(path.join(runtime.installed,'package.json')).version,'0.2.1-rc.2');
for(const [file,hash] of Object.entries(runtime.pin.files))assert.equal(sha(read(path.join(runtime.installed,file))),hash);
const oldAdmission=json(path.join(root,'.runtime-cache/r47-dsh-adapter-boundary-20261115/admission.json'));
assert.equal(sha(read(path.join(runtime.installed,'lib/bin.js'))),oldAdmission.installedPublic.publicFiles.find(r=>r.file==='lib/bin.js').sha256);
const manifest=json(path.join(r47,'manifest.json'));
assert.equal(sha(read(path.join(r47,'manifest.json'))),'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907');
for(const [file,hash] of Object.entries(manifest))assert.equal(sha(read(path.join(r47,'bundle/win-unpacked',file))),hash,file);
assert.equal(Object.keys(manifest).length,1606);
const audit=json(path.join(out,'public-boundary-audit.json'));assert.equal(audit.observations.length,8);assert.equal(audit.realConnectionAllowed,false);
for(const row of audit.sources)assert.equal(sha(read(path.join(runtime.installed,row.file))),row.sha256);
const runs=[['http',31],['broker',5],['bridge',11],['adapter-storage',5],['lease-process',2]].map(([name,count])=>{
  const bytes=read(path.join(out,name+'.log')),text=bytes.toString('utf8');assert.equal(Number(text.match(/Ran (\d+) tests? in /)?.[1]),count);assert(/^OK\s*$/m.test(text));
  return{log:name+'.log',exit:0,methods:count,sha256:sha(bytes)};
});assert.equal(runs.reduce((a,r)=>a+r.methods,0),54);
assert(read(path.join(out,'lease-process.log')).toString('utf8').includes('exact lease fixture children: 3'));
const doc='docs/数字伙伴_R47_DSH真实HTTP与最小profile准入阻塞审查_2026-11-16.md';assert(fs.existsSync(path.join(root,doc)));
const handoff='> **2026-11-16 R47最小profile准入审查停在隔离边界；未补成真实HTTP。** 新十一源快照与上批封签逐字一致；54既有方法复核通过，不与旧120相加。公开证据：fs-local的cwd不是目录隔离；HTTP create需factory及fs/附件等服务；base/minimal声明额外能力；Node24.19.0权限项不限制网络；认证成功但未建socket的API Peer可留至Host退出。空工具声明不能证明实际注册/零模型/无外网，未新增真实carrier或可执行启动方案，不以默认Web绕过。十公开文件hash/八静态观察＋纯路径反例，3固定Python锁child、0DSH/凭据/私人数据/付费API/QQ/窗口/生产端口。R47全部1606、上批十一源/补丁/夹具、旧DSH14pins/CLI及原dirty/untracked保留。先确定实际custom组合与可验证隔离，闭合后才另报1自有实例具体方案待批；当前不建议授权启动。见[证据、未实现项与停止原因]('+doc+')；证据.runtime-cache/r47-dsh-http-boundary-20261116/completion.json。\n\n';
const todo='## DSH最小profile：2026-11-16停在隔离准入\n\n- [x] 十一源快照逐字保留上批；54既有方法复核exit0，八静态观察单列，不当作新功能/真实服务验收。\n- [x] cwd不是文件隔离、现成base/minimal非零能力、create需factory、Node24无网络权限项、未建socket的Peer可残留；0真实服务/凭据/私人I/O。\n- [ ] 实际custom profile完整依赖/空工具注册与零模型证明；不能删空Agent服务假装支持session/create。\n- [ ] 确定可验证目录/出网隔离。若需受限后端、运行环境或系统改动，先报具体范围，当前不改网络/安全设置或升级。\n- [ ] 闭合后才补真实认证/运输/精确归属的start/stop并提交单自有实例具体方案待批；当前无可执行启动入口，不直接联调。\n\n[停止结论与证据]('+doc+')。原R47/旧候选/生产A/人设/资料/DSH不动。\n\n';
for(const [file,prefix] of [['HANDOFF.md',handoff],['TODO.md',todo]]){
  const previous=read(path.join(out,file+'.before'));assert.equal(sha(read(path.join(root,file))),sha(previous),'concurrent doc edit');
  const current=Buffer.concat([Buffer.from(prefix),previous]);fs.writeFileSync(path.join(root,file),current);
  assert(read(path.join(root,file)).subarray(current.length-previous.length).equals(previous));
}
const status=git(['status','--short','--untracked-files=all']);write('git-after.txt',status);
const oldLines=read(path.join(out,'git-before.txt')).toString('utf8').trimEnd().split(/\r?\n/),now=new Set(status.trimEnd().split(/\r?\n/));assert(oldLines.every(line=>now.has(line)),'old status disappeared');
write('git-identity-final.txt',git(['branch','--show-current'])+git(['log','-6','--oneline']));
write('source-manifest.json',{sources,functionalChanges:0,realConnectionAllowed:false});
const helperFiles=['scripts/prepare-r47-dsh-http-boundary.cjs','scripts/audit-r47-dsh-http-boundary.cjs','scripts/check-r47-dsh-http-boundary.py','scripts/verify-r47-dsh-http-boundary.cjs','scripts/fixtures/r47-dsh-boundary-lease-child.py'].map(file=>({file,sha256:sha(read(path.join(root,file)))}));
write('completion.json',{ok:true,outcome:'stopped_at_unproven_isolation_boundary',implementationComplete:false,scope:'public_contract_audit_and_existing_offline_regression_only',sources,runs,methodsRechecked:54,previous120NotRerunOrAdded:true,staticObservations:8,actualDshBootTests:0,
  realConnectionAllowed:false,realStartupPlanReady:false,realHttpTransportImplemented:false,concreteProfileAssembled:false,actualToolRegistryObserved:false,noEgressBoundaryProven:false,
  protected:{r47PayloadsUnchanged:1606,previousSourcesUnchanged:11,previousPatchUnchanged:true,previousCompletionUnchanged:true,previousFixturesUnchanged:true,installedVersion:'0.2.1-rc.2',installedPinsUnchanged:14,installedCliUnchanged:true,oldDirtyUntrackedRetained:oldLines.length,oldDocBytesRetained:true},
  syntheticPythonLeaseChildren:3,realDshStarts:0,realDshConnections:0,credentialsRead:0,privateDataRead:0,paidApiCalls:0,qqSends:0,userWindowOperations:0,productionPortUsed:false,downloads:0,
  inheritedPatchSha256:parent.patchSha256,doc,docSha256:sha(read(path.join(root,doc))),helperFiles,
  requiredNext:'prove actual custom composition, restricted file scope and no-egress; only then request an exact one-owned-instance startup plan'});
console.log(JSON.stringify({ok:true,outcome:'stopped_at_unproven_isolation_boundary',sources:11,methodsRechecked:54,realStartupPlanReady:false,r47Unchanged:1606}));
