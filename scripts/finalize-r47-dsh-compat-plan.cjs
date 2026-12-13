'use strict';
// Finalize documentation and read-only evidence; no runtime/service import.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-compat-plan-20261115');
assert(!fs.existsSync(path.join(e,'completion.json')),'batch already finalized');
const doc='docs/数字伙伴_R47_DSH新版兼容核对与单实例托管方案_2026-11-15.md';
const prefixes={
 'HANDOFF.md':'> **2026-11-15 DSH新版兼容与单实例托管方案已交付，尚未升级或实施托管。** 官方rc.3预发布/tag38a6a5c已核，旧本机仍0.2.1-rc.2/14pins匹配，Node24.19.0满足新版声明最低24.9；不据此称运行兼容。ACP运行中model/effort配置生效时机明确变化，HTTP精确字段/鉴权/Windows回收及内部mount仍待隔离验证；stdio认证不能替代HTTP cookie，未证实无敏感版本健康端点，不探私人session/list。全内存冻结helper反例确认自然任务重复写同文不同ID用户并重复增轮数；非完整DSH/UI实测、未改旧历史。首批两文件落盘修复与自然入史最小修复纳入后续候选计划，均未修入R47；先建议原HTTP桥单所有者/假服务验证，外部只连不接管，未知不重送，不把ACP权限移给Web默认profile。仅文档及窄审计脚本，0下载/服务/凭据/付费API/QQ/用户窗口/生产端口，无生产A/人设/R47/原资料改动。见[兼容矩阵、实施顺序、隔离用例及授权边界]('+doc+')；证据.runtime-cache/r47-dsh-compat-plan-20261115/completion.json。完成后停止。\n\n',
 'TODO.md':'## DSH新版兼容与托管方案：2026-11-15只读交付\n\n- [x] 官方rc.3预发布与旧本机rc.2/14文件固定检查重核；Node24.19.0，未下载、升级或启动DSH。\n- [x] 启动/HTTP与ACP/鉴权/审批/工具/取消/回执矩阵；确认ACP模型配置生效时机变化，运行兼容/精确HTTP形状尚未验。\n- [x] 全内存原函数反例确认自然成功任务追加同文不同ID用户，第二次work仍幂等；不等于完整UI/DSH实测，不改旧数据。\n- [ ] 后续先在独立覆盖层纳入首批两文件保存回执修复，并最小修复自然来源复用原用户；保留旧直接入口、角色/撤回/拒存/存储失败保护。\n- [ ] 实施原HTTP桥唯一托管所有者及假child/假服务回归；不接管用户进程、不新建设置/任务库，不转移ACP权限，不因断线补发。\n- [ ] 用户另批新版独立下载/依赖静态审查、隔离服务启动/无公网协议验证；真实鉴权、文件、QQ和模型费用另定。\n\n[兼容矩阵、单实例方案与停止点]('+doc+')。R47、旧DSH、生产A、人设、资料、旧账本及回退保留；本批不实施、不打包、不恢复旧授权。\n\n'
};
// Concurrency check: never replace another task's edits. Prefix exact old bytes.
for(const [name,prefix] of Object.entries(prefixes)){
 const before=fs.readFileSync(path.join(e,name+'.before')),current=fs.readFileSync(path.join(root,name));assert(current.equals(before),name+' changed since admission');
 fs.writeFileSync(path.join(root,name),Buffer.concat([Buffer.from(prefix,'utf8'),before]));
}
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const baseline=JSON.parse(fs.readFileSync(path.join(e,'local-public-baseline.json'),'utf8'));
const candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const manifestBytes=fs.readFileSync(path.join(candidate,'manifest.json'));assert.equal(hash(manifestBytes),baseline.manifestSha256);
const manifest=JSON.parse(manifestBytes),extra=['resources/engine/core/chatlog.py','resources/app.asar'];
for(const file of [...baseline.backendFiles.map(f=>'resources/engine/'+f),...extra])assert.equal(hash(fs.readFileSync(path.join(candidate,'bundle/win-unpacked',file))),manifest[file],file);
const historyFile=path.join(e,'history-helper-first.json'),history=JSON.parse(fs.readFileSync(historyFile,'utf8'));
assert.equal(Number(fs.readFileSync(path.join(e,'history-helper-first.exit'),'utf8').trim()),0);
assert.equal(history.user_turns,2);assert.equal(history.second_append_added_rows,0);assert.equal(history.private_config_imports,0);
const stat=cp.spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(stat.status,0);fs.writeFileSync(path.join(e,'git-after.txt'),stat.stdout);
const rows=t=>t.split(/\r?\n/).filter(Boolean),before=rows(fs.readFileSync(path.join(e,'git-before.txt'),'utf8')),after=rows(stat.stdout);
assert.deepEqual(before.filter(r=>!after.includes(r)),[],'old dirty/untracked entry disappeared');
for(const name of Object.keys(prefixes))assert(fs.readFileSync(path.join(root,name)).subarray(Buffer.byteLength(prefixes[name])).equals(fs.readFileSync(path.join(e,name+'.before'))));
const official=[
 ['release','https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.3'],
 ['cli','https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.2-rc.3/apps/cli/package.json'],
 ['new_acp','https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.2-rc.3/packages/acp/acp/README.md'],
 ['old_acp','https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.1-rc.2/packages/acp/acp/README.md'],
 ['http_connection','https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.2-rc.3/packages/client/connection/README.md'],
 ['session','https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.2-rc.3/packages/api/session-controller/README.md']
].map(([topic,url])=>({topic,url,evidence:'official_public_tag_document_only_not_downloaded_runtime'}));
fs.writeFileSync(path.join(e,'official-source-index.json'),JSON.stringify({checkedDate:'2026-11-15',target:'dsh-v0.2.2-rc.3',commit:'38a6a5c',releaseUtc:'2026-11-13 07:56',sources:official,
 limitations:['No release tarball or dependency installation','Some public followup pages connection failed; guessed packages/dsh/src/cli.ts was 404','Exact HTTP types/rpc schema and full internal exports not fully audited','No established public no-private-data health/version endpoint']},null,2));
const result={ok:true,scope:'compatibility_review_and_managed_singleton_plan_only',installed:baseline.installedPublic.version,node:baseline.installedPublic.node,matchingPins:14,
 newRelease:{version:'0.2.2-rc.3',prerelease:true,commit:'38a6a5c',runtimeCompatibilityVerified:false},
 candidateManifestUnchanged:true,candidateAsarUnchanged:true,checkedEngineFiles:9,previousReceiptOverlayIntact:true,receiptOverlayDeployed:false,
 historyReplay:{command:'R47 runtime/python.exe -I -B scripts/check-r47-dsh-history-duplicate.py',exit:0,method:history.method,duplicateUserRows:2,secondAppendAddedRows:0,fullHandlerOrRealDshVerified:false,file:'history-helper-first.json',sha256:hash(fs.readFileSync(historyFile))},
 managedSingletonImplemented:false,softwareDownloads:0,dshStarts:0,dshRpcCalls:0,credentialsRead:0,privateDataRead:0,paidApiCalls:0,qqSends:0,userWindowOperations:0,productionPortUsed:false,
 beforeStatusEntries:before.length,oldDirtyUntrackedEntriesRetained:true,doc,docSha256:hash(fs.readFileSync(path.join(root,doc)))};
fs.writeFileSync(path.join(e,'completion.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
