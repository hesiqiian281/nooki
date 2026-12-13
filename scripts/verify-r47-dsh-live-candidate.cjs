'use strict';
// Seal only evidence already obtained. Never starts a listener or DSH.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.runtime-cache/r47-dsh-live-candidate-20261116'),prior=path.join(root,'.runtime-cache/r47-dsh-minimal-runtime-20261116'),r47=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const read=p=>fs.readFileSync(p),sha=b=>crypto.createHash('sha256').update(b).digest('hex'),json=p=>JSON.parse(read(p).toString('utf8'));
const write=(name,value)=>fs.writeFileSync(path.join(out,name),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx'});
assert(!fs.existsSync(path.join(out,'completion.json')),'already sealed');
const admission=json(path.join(out,'admission.json'));
assert.equal(sha(read(path.join(prior,'completion.json'))),admission.previousCompletionSha256);
const previousChanges=[];
for(const row of admission.previousFiles){
  assert.equal(sha(read(path.join(prior,row.file))),row.sha256,'previous layer changed');
  const actual=sha(read(path.join(out,row.file)));
  if(actual!==row.sha256)previousChanges.push(row.file);
}
assert.deepEqual(previousChanges,['candidate-source/engine/core/dsh_runtime_adapter.py']);
for(const row of json(path.join(prior,'completion.json')).helpers)assert.equal(sha(read(path.join(root,row.file))),row.sha256,'previous helper changed');
assert.equal(sha(read(path.join(root,json(path.join(prior,'completion.json')).doc))),json(path.join(prior,'completion.json')).docSha256);
const manifest=json(path.join(r47,'manifest.json'));
assert.equal(sha(read(path.join(r47,'manifest.json'))),'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907');
let payloads=0;for(const [file,hash] of Object.entries(manifest)){assert.equal(sha(read(path.join(r47,'bundle/win-unpacked',file))),hash);payloads++;}
assert.equal(sha(read(path.join(out,'candidate-source/engine/core/jsonstore.py'))),manifest['resources/engine/core/jsonstore.py']);
for(const [file,hash] of Object.entries(admission.pins))assert.equal(sha(read(path.join(admission.installed,file))),hash);
assert.equal(json(path.join(admission.installed,'package.json')).version,'0.2.1-rc.2');
const oldCli=json(path.join(root,'.runtime-cache/r47-dsh-adapter-boundary-20261115/admission.json')).installedPublic.publicFiles.find(x=>x.file==='lib/bin.js');
assert.equal(sha(read(path.join(admission.installed,'lib/bin.js'))),oldCli.sha256);
const closure=new Map(),labels=new Set(),cases=[];
for(const [which,log] of [['happy','http-happy-fence.log'],['listen-failure','http-listen-failure-final.log'],['auth-failure','http-auth-failure-final.log']]){
  const logText=read(path.join(out,log)).toString('utf8'),line=logText.split(/\r?\n/).find(x=>x.startsWith('{"which":'));
  const run=JSON.parse(line);assert.equal(run.exit,0);assert.equal(run.which,which);assert.equal(run.error,null);
  const owned=path.resolve(run.owned);assert(owned.startsWith(out+path.sep+'http-components-'));
  const result=json(path.join(owned,'result.json'));assert.equal(result.ok,true);assert.equal(result.realHttpListeners,0);assert.equal(result.realCredentialsRead,0);
  for(const row of result.loadedFiles){assert.equal(sha(read(row.file)),row.sha256,'final test closure changed');
    if(row.file.toLowerCase().startsWith(path.resolve(admission.installed).toLowerCase()+path.sep))closure.set(path.relative(admission.installed,row.file).replaceAll('\\','/'),row.sha256);
  }
  result.checks.forEach(x=>labels.add(x));cases.push({which,exit:0,log,logSha256:sha(read(path.join(out,log))),owned:path.relative(root,owned).replaceAll('\\','/'),checks:result.checks});
}
write('loaded-public-code.json',{version:'0.2.1-rc.2',files:[...closure].map(([file,sha256])=>({file,sha256})),osSandboxProof:false});
const frozen=json(path.join(out,'reviewed-runtime-inputs.json'));
for(const [group,base] of [['public',admission.installed],['candidate',out],['helpers',root]])for(const row of frozen[group])assert.equal(sha(read(path.join(base,row.file))),row.sha256,'reviewed runtime inputs changed');
assert.equal(sha(read(admission.node)),frozen.nodeSha256);
assert.equal(frozen.public.length,closure.size);
const staticChecks=json(path.join(out,'static-checks.json'));assert.equal(staticChecks.checks.length,12);
for(const check of staticChecks.checks){assert.equal(check.exit,check.expected);assert.equal(check.error,null);}
const python=[];
for(const [log,count] of [['io-final.log',19],['adjacent-first.log',55]]){
  const txt=read(path.join(out,log)).toString('utf8');assert(txt.includes('Ran '+count+' tests'));assert(/\r?\nOK\r?\n/.test(txt));
  python.push({log,exit:0,tests:count,sha256:sha(read(path.join(out,log))),realDshProcesses:0,stdlibWindowsSocketpair:true});
}
const sourceFiles=[];
function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,e.name);if(e.isDirectory())walk(file);else if(!e.name.endsWith('.pyc'))sourceFiles.push({file:path.relative(out,file).replaceAll('\\','/'),sha256:sha(read(file))});}}
walk(path.join(out,'candidate-source'));write('source-manifest.json',{sources:sourceFiles,previousFilesUnchanged:14,modifiedInheritedFiles:previousChanges,realStartupAuthorized:false});
const doc='docs/数字伙伴_R47_DSH真实联调候选与边界执行审查_2026-11-16.md';assert(fs.existsSync(path.join(root,doc)));
const handoff='> **2026-11-16 R47 rc.2真实联调源码候选/执行方案已准备，未启动真实DSH或改安全设置。** 新目录r47-dsh-live-candidate-20261116继承原记录/审批/租约，仅隔离adapter准入＋新受限I/O和实际HTTP/认证组件；缺api-remotes导致$events不ready的首败已留证并补原组件。实际组件＋假server的合成本地签名认证、401/403/409、HTTP会话回执、逻辑ready和Peer退出通过；19新I/O＋55原断言相邻通过，Windows asyncio受限首败后正式权限同脚本通过，无真实服务。仅计划默认入口，live-check-001/批准票据未创建。提出私有Node三条窄规则、文件/网络canary和WFP证据审查，再另批1实例/300秒/5HTTP/1WS/零工具零模型；OS边界、真实HTTP/WS/Windows回收仍未验，不称系统沙箱。原R47全部1606、上批15材料/旧DSH14pins/CLI/资料及dirty保留，0私人凭据/QQ/用户窗口/生产端口/下载/防火墙改动。见[候选、精确命令、首败、风险与待确认动作]('+doc+')；completion.json realStartupAuthorized=false。\n\n';
const todo='## R47 DSH真实联调候选与边界执行审查：2026-11-16\n\n- [x] 独立源码候选复用原Lifecycle/RuntimeAdapter/ServiceLease；实际HTTP/auth/gateway/remotes最小装配，Cookie仅新合成home，不加载默认Web或真实资料。\n- [x] 3组新实际组件/假载体验证、19 I/O方法、55相邻方法；首败原件保留。旧测试不重复累计为新进展。\n- [x] 默认仅计划的操作入口、固定文件/网络canary和精确私有Node三规则增/查/删脚本；0真实DSH/安全设置修改。\n- [ ] 用户单独批准边界前置：空根/公开Node副本、精确管理员规则、自有canary及现成WFP自有PID证据；无证据或loopback/DNS无法约束即停止。\n- [ ] 前置合格后再另批一个300秒rc.2组件实例，最多5HTTP/1WS，无prompt/工具/模型。原封R47入口、真实工作/QQ、OS沙箱均未验，不扩权限或rc.3。\n\n[具体范围与回退]('+doc+')。本批交付停止，realStartupAuthorized=false。\n\n';
for(const [file,prefix] of [['HANDOFF.md',handoff],['TODO.md',todo]]){
  const before=read(path.join(out,file+'.before'));assert(read(path.join(root,file)).equals(before),'concurrent doc edit');
  fs.writeFileSync(path.join(root,file),Buffer.concat([Buffer.from(prefix),before]));assert(read(path.join(root,file)).subarray(Buffer.byteLength(prefix)).equals(before));
}
const git=args=>{const r=cp.spawnSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:6*1024*1024});assert.equal(r.status,0);return r.stdout;};
const status=git(['status','--short','--untracked-files=all']);write('git-after.txt',status);
const before=read(path.join(out,'git-before.txt')).toString('utf8').trimEnd().split(/\r?\n/),after=new Set(status.trimEnd().split(/\r?\n/));assert(before.every(x=>after.has(x)),'old dirty removed');
write('git-identity-final.txt',git(['branch','--show-current'])+git(['log','-6','--oneline']));
assert.equal(read(path.join(out,'git-identity-final.txt')).toString(),read(path.join(out,'git-identity.txt')).toString());
const helpers=['scripts/prepare-r47-dsh-live-candidate.cjs','scripts/check-r47-dsh-live-components.cjs','scripts/fixtures/r47-dsh-live-components.mjs','scripts/check-r47-dsh-live-io.py','scripts/check-r47-dsh-live-adjacent.py','scripts/run-r47-dsh-one-audit.py','scripts/freeze-r47-dsh-live-inputs.cjs','scripts/check-r47-dsh-live-review.cjs','scripts/verify-r47-dsh-live-candidate.cjs'].map(file=>({file,sha256:sha(read(path.join(root,file)))}));
const failureNames=['http-happy-first.log','http-happy-after-config.log','http-happy-after-order.log','http-happy-after-context.log','http-happy-after-peer.log','http-happy-after-bytes.log','http-happy-after-agent.log','http-happy-final.log','io-first.log','io-after-dependency.log','io-after-socketpair-admission.log'];
assert(!fs.existsSync(path.join(out,'live-check-001')));assert(!fs.existsSync(path.join(out,'approved-boundary-evidence.json')));
write('completion.json',{ok:true,scope:'isolated_real_io_candidate_and_unapproved_boundary_review_plan',actualComponentCases:cases,distinctComponentChecks:labels.size,python,
  inheritedSourcesUnchanged:10,inheritedAdapterModifiedOnlyInNewCopy:true,previousMaterialFilesUnchanged:15,
  r47PayloadsUnchanged:payloads,installedVersion:'0.2.1-rc.2',installedPinsUnchanged:14,installedPublicClosurePinned:closure.size,oldCliUnchanged:true,oldDirtyUntrackedRetained:before.length,oldDocBytesRetained:true,
  actualAuthenticationComponentWithFakeCarrierVerified:true,realHttpProfileImplemented:true,ioBackendImplemented:true,
  realDshProcesses:0,realHttpListeners:0,realDshConnections:0,realModelApiCalls:0,realCredentialsRead:0,privateDataRead:0,firewallAclSecurityChanges:0,qqSends:0,userWindowOperations:0,productionPortUsed:false,downloads:0,
  actualWindowsDshProcessCleanupVerified:false,osNetworkSandboxProven:false,realStartupAuthorized:false,boundaryApprovalIssued:false,liveRootCreated:false,
  failuresRetained:failureNames.concat(['static-checks-first-failure.json']).map(log=>({log,sha256:sha(read(path.join(out,log)))})),staticChecks:12,reviewedRuntimeInputsSha256:sha(read(path.join(out,'reviewed-runtime-inputs.json'))),doc,docSha256:sha(read(path.join(root,doc))),helpers});
console.log(JSON.stringify({ok:true,componentChecks:labels.size,newIoTests:19,adjacent:55,r47PayloadsUnchanged:payloads,publicClosure:closure.size,realStartupAuthorized:false}));
