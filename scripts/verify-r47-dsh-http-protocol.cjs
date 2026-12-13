'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-http-protocol-20261116'),prior=path.join(root,'.runtime-cache/r47-dsh-adapter-boundary-20261115'),r47=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex'),read=p=>fs.readFileSync(p),json=p=>JSON.parse(read(p).toString('utf8'));
const write=(file,value)=>{const target=path.join(e,file),bytes=Buffer.from(typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');if(fs.existsSync(target)){assert(read(target).equals(bytes),'partial sealing output changed: '+file);return;}fs.writeFileSync(target,bytes,{flag:'wx'});};
const git=args=>{const got=cp.spawnSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:8*1024*1024});assert.equal(got.status,0);return got.stdout;};
assert(!fs.existsSync(path.join(e,'completion.json')),'sealed result must not be overwritten');
const admission=json(path.join(e,'admission.json')),previous=json(path.join(prior,'source-manifest.json'));
assert.equal(sha(read(path.join(prior,'completion.json'))),admission.priorCompletionSha256);
for(const row of previous.sources)assert.equal(sha(read(path.join(prior,'candidate-source/engine',row.file))),row.sha256);
const manifest=json(path.join(r47,'manifest.json'));assert.equal(sha(read(path.join(r47,'manifest.json'))),admission.r47ManifestSha256);
for(const [file,hash] of Object.entries(manifest))assert.equal(sha(read(path.join(r47,'bundle/win-unpacked',file))),hash,file);
assert.equal(Object.keys(manifest).length,1606);
const runtime=json(path.join(r47,'stage/app/desktop/r24-dsh-runtime.json'));
assert.equal(json(path.join(runtime.installed,'package.json')).version,'0.2.1-rc.2');
assert.equal(Object.keys(runtime.pin.files).length,14);
for(const [file,hash] of Object.entries(runtime.pin.files))assert.equal(sha(read(path.join(runtime.installed,file))),hash);
const oldAdmission=json(path.join(prior,'admission.json')),oldPublic=json(path.join(prior,'public-runtime-contract.json'));
assert.equal(sha(read(path.join(runtime.installed,'lib/bin.js'))),oldAdmission.installedPublic.publicFiles.find(r=>r.file==='lib/bin.js').sha256);
for(const row of oldPublic.files)if(row.present)assert.equal(sha(read(path.join(runtime.installed,row.file))),row.sha256);
const names=fs.readdirSync(path.join(e,'candidate-source/engine/core')).sort();assert.equal(names.length,11);
const sources=names.map(name=>{
  const file='core/'+name,before=path.join(e,'baseline',file),bytes=read(path.join(e,'candidate-source/engine',file)),hash=sha(bytes);
  const baselineSha256=fs.existsSync(before)?sha(read(before)):null;
  return{file,sha256:hash,baselineSha256,change:baselineSha256===null?'added':hash===baselineSha256?'unchanged':'modified'};
});
assert.deepEqual(sources.filter(r=>r.change==='modified').map(r=>r.file),['core/desktop_approval.py','core/dsh.py']);
assert.deepEqual(sources.filter(r=>r.change==='added').map(r=>r.file),['core/dsh_http_protocol.py','core/dsh_minimal_profile.py']);
for(const row of previous.sources){const before=read(path.join(e,'baseline',row.file));assert.equal(sha(before),row.sha256);if(row.file!=='core/dsh.py')assert.equal(sources.find(s=>s.file===row.file).sha256,row.sha256);}
assert.equal(sha(read(path.join(e,'baseline/core/desktop_approval.py'))),admission.approvalSha256);
write('source-manifest.json',{scope:'isolated_rc2_http_offline_only',sources,real_connection_allowed:false});
const diff=cp.spawnSync('git',['diff','--no-index','--','.runtime-cache/r47-dsh-http-protocol-20261116/baseline/core','.runtime-cache/r47-dsh-http-protocol-20261116/candidate-source/engine/core'],{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024});
assert.equal(diff.status,1);assert(diff.stdout.includes('dsh_http_protocol.py'));write('source.patch',diff.stdout);
const publicFiles=[...new Set([...oldPublic.files.map(r=>r.file),'node_modules/@deepseek-ai/dsh-user-approval/lib/index.js','node_modules/@deepseek-ai/dsh-session/lib/index.js'])].map(file=>({file,sha256:sha(read(path.join(runtime.installed,file)))}));
write('public-runtime-contract.json',{installedVersion:'0.2.1-rc.2',method:'static public installed code and official tagged documentation; no CLI/service execution',publicFiles,
  verified:{mux:'/api/remote.mux',open:{endpoint:'$events',payload:{args:{}}},ready:'item of matching stream, value.type=ready/clientId/host',sessionId:'actual session/create result',
    approval:'waterfall approval/request with eventId,agentId,request.toolName',reply:'POST /api/$events/result payload.args={clientId,eventId,outcome}',promptSource:'user/message.data.source.rpcId=request.requestId',
    eventStream:'session/follow snapshot/header/cursor/records then durable event entries',auth:'same-authority authenticated Peer/cookie exchange; real adapter not implemented'},
  unknown:['real Peer/auth and event timing','actual minimal plugin/tool registry','Windows child shutdown/port release','real server cancellation/restart'],
  officialTag:'dsh-v0.2.1-rc.2',officialSources:[...oldPublic.officialSources,'https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.1-rc.2/packages/api/session-controller/src/index.ts']});
write('minimal-profile-contract.json',{schema:1,kind:'non_bootable_validation_declaration',version:'0.2.1-rc.2',preset:'whale-owned-http-audit',
  http_tools:[],file_scope:'owned synthetic metadata only; no user files/body/image/tools',approval:'original broker; cannot approve HTTP tools',model_transport:'fake only; no credentials or auxiliary calls',
  required_service_design:['session','projection','owned persistence','HTTP/RPC','approval event transport'],
  prohibited:['default Web/minimal bundle','shell','file tools','computer','MCP','search','plugin manager','real model transports'],
  actual_plugin_composition_verified:false,real_boot_verified:false,real_connection_allowed:false,
  future_gate:'prove actual custom plugin composition, fake provider/no-egress and exact ownership/auth adapter before requesting real startup permission'});
const captureLog=read(path.join(e,'wire-capture-frozen.log')).toString('utf8'),captureRoot=captureLog.match(/^owned fixtures: (.+)$/m)?.[1].trim();assert(captureRoot);
assert(path.resolve(captureRoot).startsWith(e+path.sep+'host-owned-'));
const captures=['complete-text','approval-denial'].map(name=>{
  const source=path.join(captureRoot,'wire-captures',name+'.json'),bytes=read(source),value=JSON.parse(bytes);
  assert.equal(value.synthetic_only,true);assert(value.http_requests.length>=2);
  return{file:path.relative(root,source).replaceAll('\\','/'),sha256:sha(bytes),synthetic_only:true};
});write('wire-capture-index.json',{scope:'two already passed assertions replayed for synthetic evidence only',additionalUniqueMethods:0,captures});
const specs=[['http-final',31],['wire-regression-final',2],['profile-final',2],['broker-final',5],['records-regression',22],['e2e-regression',1],['lease-regression',13],['lease-process-regression',2],['bridge-regression',11],['adjacent-regression',26],['adapter-storage-regression',5]];
const runs=specs.map(([name,expected])=>{const bytes=read(path.join(e,name+'.log')),log=bytes.toString('utf8'),count=Number(log.match(/Ran (\d+) tests? in /)?.[1]);assert.equal(count,expected,name);assert(/^OK\s*$/m.test(log),name);return{log:name+'.log',exit:0,methods:count,sha256:sha(bytes)};});
assert.equal(runs.reduce((a,r)=>a+r.methods,0),120);
const failures=[['wire-before.log',2,'2 expected original contract regressions; wrong mux and ignored returned sessionId'],['http-first.log',20,'19 passed, internal ProtocolError escaped on blocked re-entry; normalized without permitting resend'],['wire-capture.log',0,'capture runner missing sys import; no tests ran; fixed import only'],['verify-final.log',0,'sealing ENOENT: reused runner reset argv and suppressed sample export; fixed class-local capture flag and readback assertion; original evidence retained']].map(([log,methods,reason])=>({log,exit:1,methods,reason,sha256:sha(read(path.join(e,log)))}));
const doc='docs/数字伙伴_R47_DSH_rc2HTTP协议与最小权限离线验收_2026-11-16.md';assert(fs.existsSync(path.join(root,doc)));
const entry='> **2026-11-16 R47 rc.2 HTTP协议隔离适配完成；真实最小profile未证明，禁止真实连接。** 基于上批封签八源，新十一源保留原记录/审批/任务/租约；仅原桥和broker两源修改＋协议/零工具声明两模块。remote.mux需逻辑$events ready，采用服务实际sessionId，follow来源/turn精确关联，waterfall审批以client/event回传且等待确认；未知不重连/补发，外部不stop，HTTP工具0。原两缺口反例与内部错误首败保留，120不同方法通过，2捕获重放不重复计数；3固定Python锁child、0DSH。实际custom插件/假provider/env和真实auth/start/stop尚缺，不能运行默认Web。R47全部1606、上批八源、旧DSH/14pins/CLI及原dirty/untracked保留，0凭据/私人资料/付费API/QQ/用户窗口/生产端口，不接Super Agent。见[协议、权限、首败、回退和下批边界]('+doc+')；证据.runtime-cache/r47-dsh-http-protocol-20261116/completion.json。仅隔离源码，未封包/部署，完成后停止。\n\n';
const todo='## DSH rc.2 HTTP协议：2026-11-16隔离验收\n\n- [x] 基于上批八源保留记录、入史、审批、任务和OS互斥；新十一源仅两修改＋两新增，原R47不变。\n- [x] 假运输核对remote.mux/$events逻辑ready、真实sessionId、follow来源/turn、waterfall审批及$events/result一次回传；120不同方法通过，原首败保留，0真实DSH。\n- [x] HTTP工具为空、原broker不可扩大批准；实际插件组合未证明，真实carrier拒绝，未部署/未提供真实启动入口。\n- [ ] 先完成真实custom profile/空工具注册、假provider/无公网、独立环境和精确归属/鉴权adapter审查；不能克隆默认Web后改名。\n- [ ] 具备准入证据后另请用户确定1自有rc.2实例/独立端口与根/仅新本地认证/空session/退出，模型0次；当前不启动、连接或接管现用DSH。rc.3和Super Agent不纳入。\n\n[命令、证据、限制与回退]('+doc+')。120测试不代表真实DSH或真人体验通过；本批完成停止。\n\n';
for(const [file,prefix] of [['HANDOFF.md',entry],['TODO.md',todo]]){
  const current=read(path.join(root,file)),before=read(path.join(e,file+'.before'));
  assert.equal(sha(current),sha(before),'concurrent document edit; do not overwrite');
  fs.writeFileSync(path.join(root,file),Buffer.concat([Buffer.from(prefix,'utf8'),before]));
}
const gitAfter=git(['status','--short','--untracked-files=all']);write('git-after.txt',gitAfter);
const beforeLines=read(path.join(e,'git-before.txt')).toString('utf8').trimEnd().split(/\r?\n/),afterSet=new Set(gitAfter.trimEnd().split(/\r?\n/));
assert(beforeLines.every(line=>afterSet.has(line)),'old dirty/untracked status disappeared');
write('git-identity-final.txt',git(['branch','--show-current'])+git(['log','-6','--oneline']));
const fixtures=['scripts/check-r47-dsh-http-protocol.py','scripts/prepare-r47-dsh-http-protocol.cjs','scripts/verify-r47-dsh-http-protocol.cjs','scripts/fixtures/r47-dsh-http-lease-child.py','engine/test_r47_dsh_http_protocol.py'].map(file=>({file,sha256:sha(read(path.join(root,file)))}));
write('completion.json',{ok:true,scope:'isolated_rc2_http_protocol_and_minimum_host_permission_validation',sources,runs,uniqueMethods:120,failuresRetained:failures,
  captureReplay:{log:'wire-capture-frozen.log',exit:0,methods:2,additionalUniqueMethods:0},
  protected:{r47PayloadsUnchanged:1606,priorSealedSourcesUnchanged:8,installedVersion:'0.2.1-rc.2',installedPinsUnchanged:14,oldPublicContractsUnchanged:oldPublic.files.length,oldCliUnchanged:true,oldDirtyUntrackedRetained:beforeLines.length,documentsOldBytesRetained:true},
  syntheticPythonLeaseChildren:3,realDshStarts:0,realDshConnections:0,credentialsRead:0,privateDataRead:0,paidApiCalls:0,qqSends:0,userWindowOperations:0,productionPortUsed:false,downloads:0,
  realHttpTransportImplemented:false,realMinimalPluginCompositionVerified:false,realConnectionAllowed:false,realAcceptanceAuthorized:false,
  noNewTaskStoreOrApprovalSystem:true,productionPersonaAndRulesChanged:false,oldCandidateChanged:false,
  offlineEntry:'scripts/check-r47-dsh-http-protocol.py',doc,docSha256:sha(read(path.join(root,doc))),patchSha256:sha(read(path.join(e,'source.patch'))),fixtures});
console.log(JSON.stringify({ok:true,sources:sources.length,uniqueMethods:120,r47Protected:1606,oldDshPins:14,realConnectionAllowed:false}));
