'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-adapter-boundary-20261115'),p=path.join(root,'.runtime-cache/r47-dsh-records-managed-20261115'),r47=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
assert(!fs.existsSync(path.join(e,'completion.json')),'already sealed');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),admission=JSON.parse(fs.readFileSync(path.join(e,'admission.json'),'utf8'));
const manifestBytes=fs.readFileSync(path.join(r47,'manifest.json'));assert.equal(hash(manifestBytes),admission.r47ManifestSha256);const manifest=JSON.parse(manifestBytes);
for(const [file,digest] of Object.entries(manifest))assert.equal(hash(fs.readFileSync(path.join(r47,'bundle/win-unpacked',file))),digest,file);
assert.equal(hash(fs.readFileSync(path.join(p,'completion.json'))),admission.previousCompletionSha256);
for(const row of admission.previousSources)assert.equal(hash(fs.readFileSync(path.join(p,'candidate-source/engine',row.file))),row.sha256);
const runtime=JSON.parse(fs.readFileSync(path.join(r47,'stage/app/desktop/r24-dsh-runtime.json'),'utf8'));
assert.equal(JSON.parse(fs.readFileSync(path.join(runtime.installed,'package.json'),'utf8')).version,'0.2.1-rc.2');
for(const [file,digest] of Object.entries(runtime.pin.files))assert.equal(hash(fs.readFileSync(path.join(runtime.installed,file))),digest,file);
assert.equal(hash(fs.readFileSync(path.join(runtime.installed,'lib/bin.js'))),admission.installedPublic.publicFiles.find(r=>r.file==='lib/bin.js').sha256);
const publicNames=['node_modules/@deepseek-ai/dsh-client-connection/README.md','node_modules/@deepseek-ai/dsh-client-connection/lib/index.js',
 'node_modules/@deepseek-ai/dsh-api-gateway/lib/index.js','node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js',
 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/types.d.ts','node_modules/@deepseek-ai/dsh-home-paths/README.md',
 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js','node_modules/@deepseek-ai/dsh-web-app/presets/minimal.patch.yml'];
const publicFiles=publicNames.map(file=>{const target=path.join(runtime.installed,file);return{file,present:fs.existsSync(target),sha256:fs.existsSync(target)?hash(fs.readFileSync(target)):null};});
assert(publicFiles.every(row=>row.present),'reviewed public contract file missing');
fs.writeFileSync(path.join(e,'public-runtime-contract.json'),JSON.stringify({version:'0.2.1-rc.2',method:'public_code_static_only_no_config_or_service',files:publicFiles,
 wireReady:false,knownDifferences:['events.mux versus remote.mux','socket-ready versus logical $events ready','approval/requested versus waterfall approval/request','$events/result versus old respond','server-returned session identity'],
 promptFieldsAlreadyMatch:true,officialTag:'dsh-v0.2.1-rc.2',officialSources:[
 'https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.1-rc.2/apps/cli/README.md',
 'https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.1-rc.2/packages/client/connection/README.md',
 'https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.1-rc.2/packages/api/gateway/README.md']},null,2));
const names=['shared_dsh_tasks.py','r24_dsh.py','r24_work_history.py','dsh.py','desktop_background_tasks.py','dsh_lifecycle.py','dsh_service_lease.py','dsh_runtime_adapter.py'];
const sources=names.map(name=>{const prior=admission.previousSources.find(r=>r.file==='core/'+name);const digest=hash(fs.readFileSync(path.join(e,'candidate-source/engine/core',name)));if(prior&&name!=='dsh_lifecycle.py')assert.equal(digest,prior.sha256,name+' inherited repair changed');return{file:'core/'+name,priorSha256:prior?.sha256||null,sha256:digest};});
fs.writeFileSync(path.join(e,'source-manifest.json'),JSON.stringify({scope:'synthetic_only_not_real_runtime_ready',base:'R47+P1P2',sources,realAdmission:false},null,2));
const runs=[['prepare-resumed',0,null],['adapter-first',0,17],['lease-first',0,13],['lease-process-first',0,2],['integration-first',0,5],['wire-first',0,4],['adapter-storage-counterexample',1,5],['adapter-storage-fixed',0,5],['adapter-final',0,17],['integration-final',0,5],['records-first',0,22],['e2e-first',0,1]].map(([name,status,count])=>{
 assert.equal(Number(fs.readFileSync(path.join(e,name+'.exit'),'utf8').trim()),status,name);const bytes=fs.readFileSync(path.join(e,name+'.log')),log=bytes.toString('utf8');
 if(count){assert(log.includes('Ran '+count+' test'),name+' count');if(status===0)assert(log.includes('\nOK'),name+' pass');}
 return{log:name+'.log',exit:status,methods:count,sha256:hash(bytes)};});
assert(fs.readFileSync(path.join(e,'lease-process-first.log'),'utf8').includes('exact lease fixture children: 3'));
for(const file of ['host-owned-dj4b__1a/r47-lease-real-child-race.json','host-owned-dj4b__1a/r47-lease-real-child-crash.json','host-owned-zlwgg50i/r47-handler-gateway-history.json'])JSON.parse(fs.readFileSync(path.join(e,file),'utf8'));
const doc='docs/数字伙伴_R47_DSH运行适配边界与跨进程互斥隔离验收_2026-11-15.md';assert(fs.existsSync(path.join(root,doc)));
const prefixes={
 'HANDOFF.md':'> **2026-11-15 DSH运行适配边界与跨进程互斥隔离交付；真实HTTP仍未准入。** 基于P1/P2新八文件源码候选，新增synthetic-only RuntimeAdapter和端点OS租约；同owned根跨进程一赢一busy，崩溃active/orphan不按PID/TTL偷锁，外部只detach，未知不重送。65功能/相邻＋4局限核对通过（重复重放不累计），实际仅3个固定Python锁夹具子进程、0DSH。已留5存储故障首败并修复FD/已知句柄/错误成功缓存，原记录修复22＋实际handler冷读1通过。重要确定差异：已装rc.2为remote.mux+$events ready/waterfall/$events-result，旧桥events.mux/server-request/respond及create返回ID未迁移；prompt字段原本正确。完整wire/最小profile超本批，不只改URL冒称兼容；默认Web/minimal含额外权限不可使用。真实start/connect/auth/stop仍缺省，候选不可真机启动。R47全部1606、P1/P2六源及旧DSH/14pins/CLI不变，0凭据/私人数据/付费API/QQ/窗口/生产端口。见[合同、修改、首败、测试与待授权最小真实方案]('+doc+')；证据.runtime-cache/r47-dsh-adapter-boundary-20261115/completion.json。完成停止，0.2.2-rc.3后续，不接Super Agent。\n\n',
 'TODO.md':'## DSH运行边界与跨进程互斥：2026-11-15隔离交付\n\n- [x] 本机rc.2公开CLI/权限/认证/会话与关停合同核对；14pins只覆盖原ACP选定依赖，不当HTTP兼容证据。\n- [x] 新独立八源候选保留P1/P2记录修复；synthetic-only适配器、OS跨进程租约与原桥/任务管理接线。65功能回归＋4局限核对，3固定Python child、0真实DSH。\n- [x] 存储故障5首败保留后修FD/已知句柄/错误成功缓存；旧资料不清，租约orphan/unknown不接管/重试。\n- [ ] 另定离线HTTP wire完整适配：remote.mux逻辑$events ready/Peer/client/event/agent关联、waterfall审批与$events/result、create回传ID/rpcId核验。旧prompt字段已匹配，不重写凑数。\n- [ ] 审查真实最小custom profile/env/无公网守卫及真实adapter，再请用户确认1自有rc.2进程/新端口/隔离认证/空session/退出范围；当前不许直接启动模板。\n- [ ] 0.2.2-rc.3下载/适配/启动仍后续；不改R47/现用DSH，不接Super Agent，不复用旧模型额度。\n\n[证据、未验与回退]('+doc+')。离线源码候选不是已发布试用版，普通R47不含本批；完成后停止。\n\n'
};
for(const [file,prefix] of Object.entries(prefixes)){const old=fs.readFileSync(path.join(e,file+'.before'));assert(fs.readFileSync(path.join(root,file)).equals(old),file+' changed concurrently');fs.writeFileSync(path.join(root,file),Buffer.concat([Buffer.from(prefix),old]));}
const git=cp.spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(git.status,0);fs.writeFileSync(path.join(e,'git-after.txt'),git.stdout);
const lines=t=>t.split(/\r?\n/).filter(Boolean),before=lines(fs.readFileSync(path.join(e,'git-before.txt'),'utf8')),after=lines(git.stdout);assert.deepEqual(before.filter(row=>!after.includes(row)),[]);
for(const [file,prefix] of Object.entries(prefixes))assert(fs.readFileSync(path.join(root,file)).subarray(Buffer.byteLength(prefix)).equals(fs.readFileSync(path.join(e,file+'.before'))));
const result={ok:true,scope:'adapter_boundary_and_os_lease_synthetic_only',sourceFiles:sources,runs,functionalAndRegressionMethods:65,knownLimitChecks:4,
 candidateR47PayloadsUnchanged:Object.keys(manifest).length,P1P2OriginalSourcesUnchanged:6,oldDshPublicPinsUnchanged:14,oldDshCliUnchanged:true,
 syntheticPythonChildren:3,realDshStarts:0,realDshRpcCalls:0,realHttpWireAdapted:false,realMinimalProfileReviewed:false,realRuntimeReady:false,
 softwareDownloads:0,credentialsRead:0,privateDataRead:0,paidApiCalls:0,qqSends:0,userWindowOperations:0,productionPortUsed:false,
 oldDirtyUntrackedRetained:before.length,offlineEntry:'Run-Offline-Checks.cmd',realAcceptanceAuthorized:false,doc,docSha256:hash(fs.readFileSync(path.join(root,doc))),
 fixtureSha256:hash(fs.readFileSync(path.join(root,'scripts/fixtures/r47-dsh-lease-child.py')))};
fs.writeFileSync(path.join(e,'completion.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({ok:true,functionalAndRegressionMethods:65,knownLimitChecks:4,sourceFiles:8,unchangedR47Payloads:result.candidateR47PayloadsUnchanged,realRuntimeReady:false,realDshStarts:0}));
