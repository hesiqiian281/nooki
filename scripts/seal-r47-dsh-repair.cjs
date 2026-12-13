'use strict';
// Read/verify already obtained evidence. No DSH, probe or firewall execution.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.runtime-cache/r47-dsh-offline-repair-20261116');
const read=p=>fs.readFileSync(p),sha=b=>crypto.createHash('sha256').update(b).digest('hex'),json=p=>JSON.parse(read(p).toString('utf8').replace(/^\uFEFF/,''));
const put=(name,value)=>fs.writeFileSync(path.join(out,name),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx'});
assert(!fs.existsSync(path.join(out,'completion.json')));
const admission=json(path.join(out,'admission.json'));
for(const row of admission.protectedBaselineFiles)assert.equal(sha(read(path.join(root,row.file))),row.sha256,'old baseline changed');
assert.equal(sha(read(path.join(root,admission.previousReview))),admission.previousReviewSha256);
assert.equal(sha(read(path.join(root,'.runtime-cache/r47-dsh-preflight-review-20261116/completion.json'))),admission.previousReviewCompletionSha256);
const manifest=json(path.join(out,'source-manifest.json')),frozen=json(path.join(out,'reviewed-runtime-inputs.json'));
assert.deepEqual(frozen.candidate,manifest.sources);
for(const[group,base]of [['candidate',out],['public',admission.installed],['helpers',root]])for(const row of frozen[group])assert.equal(sha(read(path.join(base,row.file))),row.sha256);
assert.equal(sha(read(admission.node)),frozen.nodeSha256);
for(const[file,hash]of Object.entries(admission.pins))assert.equal(sha(read(path.join(admission.installed,file))),hash);
const r47=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
assert.equal(sha(read(path.join(r47,'manifest.json'))),'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907');
const payload=json(path.join(r47,'manifest.json'));for(const[file,hash]of Object.entries(payload))assert.equal(sha(read(path.join(r47,'bundle/win-unpacked',file))),hash);
const baseline=json(path.join(out,'baseline-evidence/run.json'));assert.equal(baseline.exit,1);assert.equal(baseline.error,null);
const runs=[];
for(const[log,count]of [['focused-flow-first.log',24],['adjacent-first.log',55],['ws-pin-final.log',3]]){
  const bytes=read(path.join(out,log)),text=bytes.toString('utf8');assert(text.includes('Ran '+count+' tests'));assert(/\r?\nOK\r?\n/.test(text));runs.push({log,exit:0,tests:count,sha256:sha(bytes)});
}
const componentRuns=[];
for(const log of ['components-first.log','components-listen-failure.log','components-auth-failure.log']){
  const text=read(path.join(out,log)).toString('utf8'),line=text.split(/\r?\n/).find(l=>l.startsWith('{"which":'));const run=JSON.parse(line);assert.equal(run.exit,0);assert.equal(run.error,null);
  assert(path.resolve(run.owned).startsWith(out+path.sep));const result=json(path.join(run.owned,'result.json'));assert.equal(result.ok,true);assert.equal(result.realHttpListeners,0);
  for(const row of result.loadedFiles)assert.equal(sha(read(row.file)),row.sha256);
  componentRuns.push({case:run.which,exit:0,log,checks:result.checks.length,owned:path.relative(root,run.owned).replaceAll('\\','/'),sha256:sha(read(path.join(out,log)))});
}
const metrics=json(path.join(out,'metrics-counter-check.json')),vm=json(path.join(out,'child-vm-check.json')),probe=json(path.join(out,'probe-observations.json')),staticChecks=json(path.join(out,'static-checks.json'));
assert.equal(metrics.originalCalls,0);assert.equal(metrics.nonzero.modelStreamAttempts,1);assert.equal(metrics.nonzero.sessionRequestHeaders,2);
assert.equal(vm.results.length,5);assert(vm.results.every(r=>r.disposals===1));assert(probe.observations.every(r=>r.passed));
assert.equal(staticChecks.checks.length,15);for(const c of staticChecks.checks){assert.equal(c.exit,c.expected);assert.equal(c.error,null);}
const doc='docs/数字伙伴_R47_DSH审查缺口修复与隔离候选_2026-11-16.md';assert(fs.existsSync(path.join(root,doc)));
const handoff='> **2026-11-16 R47 DSH审查缺口已在新独立源码候选修复，真实链路未验。** 新目录r47-dsh-offline-repair-20261116，入口scripts/run-r47-dsh-repaired-audit.py默认只给计划；清单sources/批次根与路径校验、创建后线程失败归属回收、原生WS禁止所有跳转、固定七canary监督及真实运行时计数已补齐。克隆首败exit1保留；24定向含完整父入口/探针假编排＋55原断言相邻、3组实际组件假server、计数与关闭/探针假时钟、15冷核/未授权/语法检查通过；WS3复核不重复累计。零调用由自有session记录/入口计数观测且非零拒绝，非字面0；计数失败仍dispose。只可终止确切自有canary，DSH超时仍unknown不杀/不重送。原R47全1606、旧候选37封签文件及DSH14pins不变；0真实DSH/探针/安全设置/真实凭据/QQ/用户窗口。live根/操作批准文件均未建，不接rc.3/Super Agent。先分别确认新空根/公开Node、三条新Repair规则及固定探针，再在边界证据合格后另批1实例/5HTTP/1WS/零模型；详见[修复、证据、限制与待批](docs/数字伙伴_R47_DSH审查缺口修复与隔离候选_2026-11-16.md)。\n\n';
const todo='## R47 DSH审查缺口独立修复：2026-11-16\n\n- [x] 新源码候选修正清单定位、分配后异常归属、WS所有跳转拒绝；完整假编排及原生命周期/租约回归通过，原件不改。\n- [x] 固定七canary监督、停止/回收/unknown不重放及实际LLM/tool/session计数接线；计数失败不跳过dispose，未提供任意命令。\n- [x] 冷核/默认计划/拒绝未授权，原R47/旧候选保护；旧首败与修复日志保留。\n- [ ] 另批空根/公开Node副本、Repair三规则增查删、固定探针及自有WFP证据；真实OS文件/网络/Windows回收仍待验，DNS不开放。\n- [ ] 边界合格后再另批一个rc.2组件实例（零工具/模型、5HTTP＋1WS）；原封R47/真实任务/QQ/rc.3未验，不自动升级或接Super Agent。\n\n[候选、入口、证据与回退]('+doc+')。完成离线交付，0真实DSH/探针/规则变更。\n\n';
for(const[file,prefix]of [['HANDOFF.md',handoff],['TODO.md',todo]]){const old=read(path.join(out,file+'.before'));assert(read(path.join(root,file)).equals(old),'concurrent document edit');fs.writeFileSync(path.join(root,file),Buffer.concat([Buffer.from(prefix),old]));assert(read(path.join(root,file)).subarray(Buffer.byteLength(prefix)).equals(old));}
const status=cp.spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024});assert.equal(status.status,0);put('git-after.txt',status.stdout);
const oldLines=read(path.join(out,'git-before.txt')).toString('utf8').trimEnd().split(/\r?\n/),current=new Set(status.stdout.trimEnd().split(/\r?\n/));assert(oldLines.every(l=>current.has(l)));
for(const name of ['live-check-001','approved-boundary-evidence.json','probe-attempt-started.json'])assert(!fs.existsSync(path.join(out,name)));
const helperNames=['scripts/run-r47-dsh-repaired-audit.py','scripts/check-r47-dsh-repair.py','scripts/check-r47-dsh-repair-adjacent.py','scripts/check-r47-dsh-repair-components.cjs','scripts/fixtures/r47-dsh-repair-components.mjs','scripts/check-r47-dsh-repair-probe-vm.cjs','scripts/check-r47-dsh-repair-metrics.mjs','scripts/check-r47-dsh-repair-child-vm.cjs','scripts/freeze-r47-dsh-repair.cjs','scripts/check-r47-dsh-repair-materials.py','scripts/check-r47-dsh-repair-static.cjs','scripts/seal-r47-dsh-repair.cjs'];
put('completion.json',{offlineRepairComplete:true,realStartupAuthorized:false,systemChangesAuthorized:false,realIntegrationVerified:false,sourceFiles:manifest.sources.length,
  baselineFailure:{exit:1,evidence:'baseline-evidence/first-failure.log',sha256:sha(read(path.join(out,'baseline-evidence/first-failure.log')))},focusedAndAdjacent:runs,wsThreeAreRecheckNotAdditionalCoverage:true,actualComponentCases:componentRuns,
  countersObserved:true,counterNonzeroRejectionVerified:true,childVmCases:5,probeVmChecks:probe.observations.length,staticChecks:15,
  r47PayloadsUnchanged:Object.keys(payload).length,oldSealedFilesUnchanged:admission.protectedBaselineFiles.length,installedDshPinsUnchanged:14,dirtyUntrackedRetained:oldLines.length,oldDocBytesRetained:true,
  realDshProcesses:0,realDshConnections:0,realNetworkProbeRuns:0,systemSecurityChanges:0,firewallCommandsInvoked:0,privateCredentialsRead:0,realChatMemoryRead:0,qqSends:0,userWindowOperations:0,productionPortUsed:false,downloads:0,
  operationalLiveRootCreated:false,operationalApprovalIssued:false,testFixturesUseSyntheticNonExecutableNode:true,windowsAsyncioInternalSocketpairOnly:true,
  pending:['actual Windows process/pipe/port cleanup','real HTTP/WS','OS file/network boundary','new isolated Node and rules/canaries approval','real runtime observed zero dispatch receipt'],
  retainedSealIndexFailure:{log:'seal-first.log',exit:1,sha256:sha(read(path.join(out,'seal-first.log')))},doc,docSha256:sha(read(path.join(root,doc))),runtimeInputsSha256:sha(read(path.join(out,'reviewed-runtime-inputs.json'))),helpers:helperNames.map(file=>({file,sha256:sha(read(path.join(root,file)))}))});
console.log(JSON.stringify({offlineRepairComplete:true,realIntegrationVerified:false,focused:24,adjacent:55,sourceFiles:manifest.sources.length,r47PayloadsUnchanged:Object.keys(payload).length}));
