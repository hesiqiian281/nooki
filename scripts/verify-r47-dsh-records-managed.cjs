'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-records-managed-20261115'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
assert(!fs.existsSync(path.join(e,'completion.json')),'already sealed');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),admission=JSON.parse(fs.readFileSync(path.join(e,'admission.json'),'utf8'));
const manifestBytes=fs.readFileSync(path.join(candidate,'manifest.json'));assert.equal(hash(manifestBytes),admission.manifestSha256);
const manifest=JSON.parse(manifestBytes);for(const [file,digest] of Object.entries(manifest))assert.equal(hash(fs.readFileSync(path.join(candidate,'bundle/win-unpacked',file))),digest,file);
const previous=path.join(root,'.runtime-cache/r47-dsh-natural-proposal-20261115');
for(const row of admission.previousOverlay)assert.equal(hash(fs.readFileSync(path.join(previous,'overlay/engine',row.file))),row.overlaySha256);
const names=['shared_dsh_tasks.py','r24_dsh.py','r24_work_history.py','dsh_lifecycle.py','dsh.py','desktop_background_tasks.py'];
const sources=names.map(file=>({file:'core/'+file,baselineSha256:admission.baselines[file]||null,sha256:hash(fs.readFileSync(path.join(e,'candidate-source/engine/core',file)))}));
assert.equal(sources[0].sha256,admission.previousOverlay.find(r=>r.file==='core/shared_dsh_tasks.py').overlaySha256);
fs.writeFileSync(path.join(e,'source-manifest.json'),JSON.stringify({base:'ph1-r47-sticker-protocol',scope:'offline_synthetic_source_candidate_not_deployed',sources},null,2));
const runs=[['baseline-first',1,2],['records-first',0,22],['lifecycle-first',0,20],['bridge-first',1,10],['bridge-reviewed',0,10],['cleanup-counterexample-first',1,1],['bridge-final',0,11],['adjacent-first',0,26],['e2e-first',0,1]].map(([name,status,count])=>{
 assert.equal(Number(fs.readFileSync(path.join(e,name+'.exit'),'utf8').trim()),status,name);
 const log=fs.readFileSync(path.join(e,name+'.log'),'utf8');assert(log.includes('Ran '+count+' test'),name+' count');if(status===0)assert(log.includes('\nOK'),name+' success');
 return{log:name+'.log',exit:status,methods:count,sha256:hash(Buffer.from(log))};});
const _endToEnd=JSON.parse(fs.readFileSync(path.join(e,'host-owned-oau2rp2m/r47-handler-gateway-history.json'),'utf8'));
const doc='docs/数字伙伴_R47_DSH记录修复与假服务托管隔离验收_2026-11-15.md';assert(fs.existsSync(path.join(root,doc)));
const prefixes={
 'HANDOFF.md':'> **2026-11-15 R47 DSH记录修复与最小托管已完成隔离源码验收，未部署/未启动真实DSH。** 六文件candidate-source继承首批保存回执补丁；自然入史以原提交journal/精确scope+request ID复用原用户，结果幂等、同文新请求不吞、拒存/记忆关闭不变。原包两反例失败留证，最终80方法通过：22记录/20假服务生命周期/11原桥与任务接线/26相邻/1实际handler→假HTTP→真实来源journal→原ASGI完成→冷重载。状态不启动，原正文/目录确认后single-flight，自有精确归属/外部只detach、单方言业务一次、未知不重发；新接线close:false被吞的反例已修为保留引用并报未确认。候选仅严格离线入口，未含真实start/probe/stop adapter，不可直接启动或代替R47；当前后端内单实例，跨进程租约待做。R47全部1606载荷及首批补丁不变，0服务/真实API/凭据/QQ/用户窗口/生产端口，0.2.2-rc.3待适配，不接Super Agent。见[修改、首败、测试、隔离入口与回退]('+doc+')；证据.runtime-cache/r47-dsh-records-managed-20261115/completion.json。完成后停止，不把假服务通过当真实验收。\n\n',
 'TODO.md':'## R47 DSH记录与托管：2026-11-15隔离源码候选完成\n\n- [x] 继承首批两文件保存回执修复；自然来源复用原提交journal/用户ID，仅追加结果，同文新request不吞，保存重载/轮数/撤回/取消/角色和身份隔离通过。\n- [x] 最小生命周期与原HTTP/任务管理接线：状态不启动，原确认后single-flight，外部不stop，未知不补发，关闭未确认保留引用并报告。\n- [x] 最终80方法：22记录＋20生命周期＋11桥接＋26相邻＋1实际handler到冷读；原包与本批首败全部保留。六份独立源码覆盖，原R47/旧DSH/原资料不动。\n- [ ] 真实可信服务适配器、跨进程租约、UI有限状态呈现、独立可启动包与实际Windows/HTTP/鉴权/取消/退出，须另定范围；当前仅假服务显式安装owner。\n- [ ] 新版0.2.2-rc.3仍未下载/适配/启动，不更改旧pin，不接Super Agent，不默认任何真实调用授权。\n\n[改动、命令、隔离入口、回退和未验]('+doc+')。本批完成停止；旧未部署状态按最新入口解释，不能把现用R47重启当补丁已生效。\n\n'
};
for(const [file,prefix] of Object.entries(prefixes)){
 const before=fs.readFileSync(path.join(e,file+'.before'));assert(fs.readFileSync(path.join(root,file)).equals(before),file+' changed concurrently');
 fs.writeFileSync(path.join(root,file),Buffer.concat([Buffer.from(prefix),before]));
}
fs.writeFileSync(path.join(e,'edit-notes.json'),JSON.stringify({initialPatch:{applied:false,reason:'exact anchor used url but frozen source uses uri; atomic rejection; corrected after reading'},fixtureFailure:{log:'bridge-first.log',expected:'idle',actual:'absent',correction:'exact inspected-absent state plus inspect_count=1; all no-start/no-network assertions retained'},reviewedDefect:{first:'cleanup-counterexample-first.log',fix:'close receipt must be closed:true or preserve managed reference and report finite error'}},null,2));
const git=cp.spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(git.status,0);fs.writeFileSync(path.join(e,'git-after.txt'),git.stdout);
const lines=t=>t.split(/\r?\n/).filter(Boolean),before=lines(fs.readFileSync(path.join(e,'git-before.txt'),'utf8')),after=lines(git.stdout);assert.deepEqual(before.filter(row=>!after.includes(row)),[]);
for(const [file,prefix] of Object.entries(prefixes))assert(fs.readFileSync(path.join(root,file)).subarray(Buffer.byteLength(prefix)).equals(fs.readFileSync(path.join(e,file+'.before'))));
const result={ok:true,scope:'isolated_source_candidate_fake_services_only',base:'ph1-r47-sticker-protocol',candidatePayloadsUnchanged:Object.keys(manifest).length,sourceFiles:sources,
 previousOverlayUnchanged:true,passingUniqueMethods:80,groups:{records:22,lifecycle:20,bridge:11,adjacent:26,e2e:1},runs,
 actualHandlerEvidence:'host-owned-oau2rp2m/r47-handler-gateway-history.json',actualHandlerEvidenceSha256:hash(fs.readFileSync(path.join(e,'host-owned-oau2rp2m/r47-handler-gateway-history.json'))),
 offlineEntry:'Run-Offline-Checks.cmd',normalLaunchablePackage:false,realServiceAdapterImplemented:false,crossProcessLeaseImplemented:false,
 newVersionAdapted:false,softwareDownloads:0,realDshStarts:0,realDshRpcCalls:0,paidApiCalls:0,credentialsRead:0,privateDataRead:0,qqSends:0,userWindowOperations:0,productionPortUsed:false,
 productionSourceModified:false,productionDataModified:false,oldDirtyUntrackedEntriesRetained:before.length,doc,docSha256:hash(fs.readFileSync(path.join(root,doc)))};
fs.writeFileSync(path.join(e,'completion.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({ok:true,passingUniqueMethods:80,candidatePayloadsUnchanged:result.candidatePayloadsUnchanged,sourceFiles:sources.length,realDshStarts:0,doc}));
