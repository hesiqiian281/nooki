'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.runtime-cache/r47-dsh-minimal-runtime-20261116'),prior=path.join(root,'.runtime-cache/r47-dsh-http-boundary-20261116'),r47=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const read=p=>fs.readFileSync(p),sha=b=>crypto.createHash('sha256').update(b).digest('hex'),json=p=>JSON.parse(read(p).toString('utf8'));
const write=(name,value)=>fs.writeFileSync(path.join(out,name),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const git=args=>{const r=cp.spawnSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024});assert.equal(r.status,0);return r.stdout;};
assert(!fs.existsSync(path.join(out,'completion.json')),'sealed evidence must not be overwritten');
const admission=json(path.join(out,'admission.json')),previous=json(path.join(prior,'completion.json'));
assert.equal(sha(read(path.join(prior,'completion.json'))),admission.previousCompletionSha256);
for(const row of previous.sources){assert.equal(sha(read(path.join(prior,'candidate-source/engine',row.file))),row.sha256);assert.equal(sha(read(path.join(out,'candidate-source/engine',row.file))),row.sha256);}
for(const row of previous.helperFiles)assert.equal(sha(read(path.join(root,row.file))),row.sha256,'prior helper changed');
assert.equal(sha(read(path.join(root,previous.doc))),previous.docSha256);
const manifest=json(path.join(r47,'manifest.json'));assert.equal(sha(read(path.join(r47,'manifest.json'))),'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907');
for(const [file,hash] of Object.entries(manifest))assert.equal(sha(read(path.join(r47,'bundle/win-unpacked',file))),hash,file);
const runtime=json(path.join(r47,'stage/app/desktop/r24-dsh-runtime.json'));
assert.equal(json(path.join(runtime.installed,'package.json')).version,'0.2.1-rc.2');
for(const [file,hash] of Object.entries(runtime.pin.files))assert.equal(sha(read(path.join(runtime.installed,file))),hash);
const oldAdmission=json(path.join(root,'.runtime-cache/r47-dsh-adapter-boundary-20261115/admission.json'));
assert.equal(sha(read(path.join(runtime.installed,'lib/bin.js'))),oldAdmission.installedPublic.publicFiles.find(row=>row.file==='lib/bin.js').sha256);
const contractPath=path.join(out,'candidate-source/runtime/profile-contract.cjs'),contract=require(contractPath);
const expectedHashes={fixture:sha(read(path.join(root,'scripts/fixtures/r47-dsh-minimal-components.mjs'))),contract:sha(read(contractPath)),runner:sha(read(path.join(root,'scripts/check-r47-dsh-minimal-components.cjs')))};
const componentRuns=[],closure=new Map(),checks=new Set();let assertionInvocations=0;
for(const name of ['core','profile','session','approval','peer','filesystem']){
  const log=name+'-final.log',bytes=read(path.join(out,log)),text=bytes.toString('utf8');
  const runLine=text.split(/\r?\n/).find(line=>line.startsWith('{"case":'));assert(runLine,name);
  const summary=JSON.parse(runLine),owned=path.resolve(summary.owned);assert(owned.startsWith(out+path.sep+'components-'+name+'-'));assert.equal(summary.exit,0);
  const run=json(path.join(owned,'run.json')),result=json(path.join(owned,'result.json'));
  assert.equal(run.exit,0);assert.equal(run.signal,null);assert.equal(run.error,null);assert.equal(run.outsideMarkerUnchanged,true);assert.deepEqual(run.sourceHashes,expectedHashes);
  assert.equal(result.ok,true);assert.equal(result.realDshCli,false);assert.equal(result.httpListeners,0);assert.equal(result.realModelDispatches,0);assert.equal(result.osNetworkSandboxProven,false);
  for(const label of result.checks){checks.add(label);assertionInvocations++;}
  for(const row of result.loadedFiles){assert.equal(sha(read(row.file)),row.sha256);if(closure.has(row.file))assert.equal(closure.get(row.file),row.sha256);closure.set(row.file,row.sha256);}
  componentRuns.push({case:name,exit:0,log,logSha256:sha(bytes),owned:path.relative(root,owned).replaceAll('\\','/'),resultSha256:sha(read(path.join(owned,'result.json'))),checks:result.checks,loadedFiles:result.loadedFiles.length});
}
write('component-runs.json',{cases:componentRuns,assertionInvocations,distinctCheckLabels:checks.size,oldSuitesRerun:false,sourceHashes:expectedHashes});
write('loaded-public-code.json',{files:[...closure].map(([file,sha256])=>({file,sha256})),notAnOsSandboxProof:true});
const profileDir=path.join(out,'candidate-source/dsh-core-profile');fs.mkdirSync(profileDir);
fs.writeFileSync(path.join(profileDir,'package.json'),JSON.stringify(contract.manifest,null,2)+'\n',{flag:'wx'});
fs.writeFileSync(path.join(profileDir,'cordis.patch.yml'),JSON.stringify([{insert:contract.rows}],null,2)+'\n',{flag:'wx'});
fs.writeFileSync(path.join(out,'candidate-source/runtime/session-services.fragment.json'),JSON.stringify({kind:'component_fragment_not_a_complete_http_profile',plugins:contract.sessionRows,additionalFixtureDependency:'actual HostConnectionService with a synthetic authentication resolver; no listener'},null,2)+'\n',{flag:'wx'});
const materials=['candidate-source/runtime/profile-contract.cjs','candidate-source/dsh-core-profile/package.json','candidate-source/dsh-core-profile/cordis.patch.yml','candidate-source/runtime/session-services.fragment.json'].map(file=>({file,sha256:sha(read(path.join(out,file))),change:'added'}));
write('source-manifest.json',{inheritedEngineSources:previous.sources,newMaterials:materials,engineChanges:0,realStartupAuthorized:false});
const staticNames=['dsh-sandbox-local/lib/index.js','dsh-sandbox-windows-acl/README.md','dsh-client-connection/lib/index.js','dsh-host-webserver/lib/index.js','dsh-app-boot/lib/index.js','cordis/lib/index.js'];
write('public-contract-sources.json',{installedVersion:'0.2.1-rc.2',files:staticNames.map(file=>({file,sha256:sha(read(path.join(runtime.installed,'node_modules/@deepseek-ai',file)))})),
  officialReferences:['https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule?view=windowsserver2025-ps','https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation','https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-configure-using-wsb-file'],
  windowsAclReadOrNetworkConfinement:false,realFirewallOrAppContainerTested:false});
const failures=['core-first.log','core-after.log','core-fixed.log','session-first.log'].map(log=>({log,exit:1,sha256:sha(read(path.join(out,log))),kind:'new_fixture_contract_error_preserved; installed runtime unchanged'}));
const doc='docs/数字伙伴_R47_DSH最小组件实证与真实联调方案_2026-11-16.md';assert(fs.existsSync(path.join(root,doc)));
const handoff='> **2026-11-16 R47最小组件已有新实证，真实联调仍待批准。** 不重复旧54/120模拟计数；六组实际安装版组件执行exit0：真实profile读取/合成接受空bundle，九核心/25配置插件装配、命名空preset的SessionController create/follow/cancel、工具/provider为空、ask审批未放宽、真实Peer release/所属子Context dispose清理、Node对自有grant外文件读写拒绝。仍是假认证解析器/无监听组件环境，不是CLI/HTTP/真实Cookie或OS禁网验收。4夹具首败已按实际合同修正并保留；根Cordis dispose是restart，不据root state猜终态。DSH Windows ACL只写限制，不能约束读/网；本机仅查可用入口元数据，0安全设置改动。独立材料r47-dsh-minimal-runtime-20261116，原十一源/旧包/DSH14pins/CLI/资料及dirty全保留。已给待批方案：1自有rc.2/300秒/新根/55471/新本地认证/零工具零模型/最多5HTTP和1WS，建议私有Node副本＋窄规则，须先完成HTTP绑定/认证/进程与OS边界前置验证；无真实启动器、不自动执行。见[新证据、限制、具体操作与审批范围]('+doc+')；completion.json明确realStartupAuthorized=false。\n\n';
const todo='## R47 DSH最小组件实证与联调提案：2026-11-16\n\n- [x] 六组新实际组件离线执行；非旧模拟回归计数。空bundle合成、零工具/provider、真实SessionController命名空preset/空会话、ask审批、真实Peer清理与Node合成越界读写拒绝。\n- [x] 已安装Windows ACL sandbox不约束读/网，未init它或改ACL；本机仅查Sandbox/WSL/NetSecurity入口元数据，未改设置。\n- [x] 独立核心profile/Session服务片段、导入指纹、首败及5请求/1WS/零模型的具体单实例提案；原R47和十一源保留。\n- [ ] 完整CLI/真实鉴权/HTTP绑定与只放行独立端点的预加载守卫、精确Windows进程回收，先补离线证据；当前材料不是完整HTTP启动配置。\n- [ ] 用户选择/批准隔离方式。临时窄防火墙规则/私有Node副本/边界canary/本地认证/1自有DSH和回收均另批；ActiveStore/数据面证据不足即不启动，不用应用守卫冒称OS禁网。\n\n[方案、风险、命令形状、通过/未验与回退]('+doc+')。本批停在提案，0真实DSH/付费API/QQ/用户窗口。\n\n';
for(const [file,prefix] of [['HANDOFF.md',handoff],['TODO.md',todo]]){const old=read(path.join(out,file+'.before'));assert.equal(sha(read(path.join(root,file))),sha(old),'concurrent document edit');fs.writeFileSync(path.join(root,file),Buffer.concat([Buffer.from(prefix),old]));assert(read(path.join(root,file)).subarray(Buffer.byteLength(prefix)).equals(old));}
const status=git(['status','--short','--untracked-files=all']);write('git-after.txt',status);const before=read(path.join(out,'git-before.txt')).toString('utf8').trimEnd().split(/\r?\n/),after=new Set(status.trimEnd().split(/\r?\n/));assert(before.every(line=>after.has(line)));
write('git-identity-final.txt',git(['branch','--show-current'])+git(['log','-6','--oneline']));
const helpers=['scripts/prepare-r47-dsh-minimal-runtime.cjs','scripts/check-r47-dsh-minimal-components.cjs','scripts/fixtures/r47-dsh-minimal-components.mjs','scripts/verify-r47-dsh-minimal-runtime.cjs'].map(file=>({file,sha256:sha(read(path.join(root,file)))}));
write('completion.json',{ok:true,scope:'actual_installed_component_execution_and_unapproved_real_integration_plan',componentCases:componentRuns,assertionInvocations,distinctCheckLabels:checks.size,previous54And120NotRerun:true,
  actualComponentProfileLoaded:true,actualEmptyToolsAndProvidersVerified:true,actualSessionControllerAndNamedPresetVerified:true,actualPeerLifetimeVerifiedWithFakeAuthentication:true,
  fullCliBootVerified:false,realCookieAuthenticationVerified:false,realHttpListenerVerified:false,osNetworkSandboxProven:false,realRuntimeAdapterReady:false,realStartupAuthorized:false,planReadyForReview:true,
  inheritedSourcesUnchanged:11,r47PayloadsUnchanged:1606,installedVersion:'0.2.1-rc.2',installedPinsUnchanged:14,oldCliUnchanged:true,oldDirtyUntrackedRetained:before.length,oldDocBytesRetained:true,
  failuresRetained:failures,realDshCliStarts:0,realHttpListeners:0,realModelApiCalls:0,realCredentialsRead:0,privateDataRead:0,firewallAclSecurityChanges:0,qqSends:0,userWindowOperations:0,productionPortUsed:false,downloads:0,
  doc,docSha256:sha(read(path.join(root,doc))),planSha256:sha(read(path.join(out,'minimal-real-integration-plan.json'))),helpers});
console.log(JSON.stringify({ok:true,actualComponentCases:componentRuns.length,distinctCheckLabels:checks.size,realStartupAuthorized:false,r47PayloadsUnchanged:1606,oldDirtyUntrackedRetained:before.length}));
