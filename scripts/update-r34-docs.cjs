'use strict';
// Prefix current evidence; preserve every byte of the prior handoff bodies.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/r34-reply-protocol-20261113');
const read=name=>JSON.parse(fs.readFileSync(path.join(evidence,name),'utf8'));
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const before=read('source-before.json');
assert(!fs.existsSync(path.join(evidence,'doc-updates.json')),'documentation already recorded');
const pack=JSON.parse(fs.readFileSync(path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r34-reply-protocol/pack-result.json'),'utf8'));
assert.equal(pack.artifactCount,1599);assert.equal(pack.revision,'ph1-r34-reply-protocol');
assert.equal(fs.readFileSync(path.join(evidence,'ui-sealed-final.exit.txt'),'utf8').trim(),'0');
const handoff=`> **2026-11-13 R34统一回复JSON协议修复已独立封包，真实模型待验。** 本轮仅接R33提醒/AI表情共同JSON失败，单一执行者，不恢复11/10旧实验。入口Start-Companion-R34-Reply-Protocol.cmd，标题“鲸鱼娘 R34 · 统一回复协议修复”，实际后端ph1-r34-reply-protocol；同R28资料/18298，R33回退保留。桌面自然记忆分支改用version2外层reply/memory/action/sticker，能力对象不再嵌reply字符串；完整JSON及完成状态先通过，再进入原记忆确认、提醒Router/Journal/SQLite和图库来源核验。坏JSON/截断0执行、0自动重试；折叠诊断仅有限分类/完成状态/数值位置，不存原文或推理。177Node、17包内定向、72/72/36/6相邻、原18项挂载关闭＋5路由场景、最终ASAR隐藏UI通过；1599制品/473映射/19425旧保护，7载荷含1新模块/7ASAR源变化。首败及UI系统提示分支遗漏均已留证并修正。A/N1+B、人设、原历史、参数、QQ旧路径未改；0真实API/凭据/私人数据/QQ操作。无原始真人模型返回，不能指定其错误根因，也不保证模型已稳定服从新协议。手动提醒/表情及回退见[同一整合计划R34](docs/R27-cross-channel-delivery-plan.md)和.runtime-cache/r34-reply-protocol-20261113/delivery-verification.json。

`;
const todo=`> **2026-11-13 当前入口：R34统一回复协议候选；离线完成，真人待验。** 只修R33共同JSON接线，旧模型实验与许可不续跑；保留生产A/N1+B、人设、历史及R33回退。

- [x] 合成实际处理器→ChatService→假HTTP复现同类未转义嵌套JSON，保留首败；没有真人原始响应，不指定供应商/截断根因。
- [x] version2外层类型化action/sticker，原memory确认/来源保护与原提醒、图库服务继续使用；完整JSON/完成状态先通过，坏包不补建、不修复执行、不重试。
- [x] 有限脱敏格式诊断：区分语法与长度截断，只含分类/计数/数值位置；live/恢复/历史及系统提示早退分支均已接好，默认折叠，成功不加面板。
- [x] R33明确本人本机一次提醒直建、真实回执/修改/取消、到期入原聊天、图库/图文顺序/失败回收继续离线回归。
- [x] 独立Start-Companion-R34-Reply-Protocol.cmd；1599载荷、473ASAR映射及19425旧保护通过，旧dirty/untracked保留。实际命令/首败/限制见现有整合计划R34。
- [ ] 用户退出旧工作台后手动启动R34：核对原资料、实际后端，先测一次明确短提醒和一次AI选表情；失败保留脱敏诊断，不重复发送补救。实际到点/重开、原图库真图和真实模型遵守协议仍待验；QQ未验且无需重启。

`;
const plan=`## 2026-11-13 R34：统一回复JSON协议修复，独立候选，真人模型待验

本轮来自会话\`6af69e12-7cf4-8191-976d-db52acde5019\`转交用户“修复吧，我开电脑了”，单一执行者。唯一范围是R33提醒与AI表情共同格式失败；main/dc4eb32，入场1709项dirty/untracked全部保留。旧实验、授权和账本不恢复，不建新调用许可。无真实API/搜索/Fetch/凭据读取/私人聊天记忆读取/QQ发送或用户应用操作，没有下载、commit或push。

### 已知反馈、复现与归因边界

用户在R33说“你发个表情包呢”得到“模型回复不是完整JSON，本轮未登记提醒或执行其他操作；没有自动重试。”；提醒也报同类错误。当前没有当轮原始响应或finish_reason，不能认定真人错误必为引号、截断、模型不服从或供应商故障。

代码确定：桌面自然记忆完整JSON先解析，旧action/sticker又把JSON控制标记嵌在reply字符串，任何未正确转义会先被共同入口拦下。改前实际处理器＋假HTTP可重放同类语法失败，0执行，旧错误缺少结构诊断。它支持协议脆弱性，不能冒充真实用户那次的唯一根因。

### 修改及保持的原服务

| 接线 | R34及边界 |
|---|---|
| 共同信封 | 新data-only \`core/desktop_reply_protocol.py\`：version=2，外层仅version/reply/memory/action/sticker；reply只放自然正文，action为原工具名/args对象或null，sticker为原目录asset_id对象或null。完整JSON、重复字段、类型/范围、宿主完成回执先核对；length/filter/unknown/empty均拒绝。不剥围栏、不修残包、不从用户原话补建、不自动再问模型 |
| 记忆 | 投影为原v1 memory信封，继续原pending.finish与确认/来源/时间/角色/拒存/撤回保护；操作记忆时action/sticker必须null。没有新库或写入权限，历史只在请求装配时包装成v2；不改旧存储正文 |
| 提醒及其它能力 | 类型化action进入原Host→Router→Journal→UnifiedDesktopInbox/SQLite，不以模型字段授予权限。当前明确本人/本机/一次性且字面匹配时仍用R33直接创建；含糊/转述/跨端及未知结果仍不补建。真实业务回执才称成功；重复request、创建后回执落盘失败和重入均不重复创建。原DSH仍需既有原生审核，没有扩展工具 |
| 图库/表情 | 类型化sticker复用原Catalog/Selection/最终resolve，仍核对角色、目录代次、当前视图、来源和文件；代码中的字面旧控制标记原样保留但不能执行。原图库、管理器、授权、文字先于表情、失败/超时与后续输入沿用R33 |
| 诊断 | 宿主只保留有限schema/protocol/phase/code、完成状态、是否有推理布尔值、字符数及语法数值位置；不存原响应、密钥、推理正文或任意错误字符串。界面错误仍可见，详细诊断默认折叠，成功不增加技术面板。实际UI首败找到系统提示早退遗漏，已在同一分支接入，纵向显示，刷新后仍在 |

生产A、N1+B种子、人设处理/公共样例、chat_service/llm、模型/思考/采样/输出上限/零重试、搜索和记忆权限未改。只调整能力数据协议；非自然记忆、附件及QQ旧标记分支默认不变，未宣称QQ已升级到新协议。

### 独立候选、源码与保护

- 唯一入口：\`D:\\chengku2\\codexxm\\qq-deepseek-desktop\\Start-Companion-R34-Reply-Protocol.cmd\`；完整载荷\`.runtime-cache/companion-ph1/candidate-ph1-r34-reply-protocol/bundle/win-unpacked/\`。
- 标题“鲸鱼娘 R34 · 统一回复协议修复”，包与实际后端\`ph1-r34-reply-protocol\`；原聊天管线仍\`ph1-r19-history-preserve\`。同一profile \`WhaleBuddy-R28-Unified-Daily-20261112\`、同一18298；不复制、清理或重导用户资料，旧版不可并开。
- 1599制品/473 ASAR文件；相对R33共7载荷变化：ASAR、5个既有Python（natural_capability_router、r26_capability_host、r28_runtime、r28_sticker_protocol、plugins/desktop_app）及1新增desktop_reply_protocol。原1598中1592不变；19425项旧制品/stage/入口逐项保护。
- ASAR仅7源变化：package.json、desktop/daily-release.js、desktop/runtime-status-export.js、desktop/app-windows.js、ui/index.html、ui/app.js、ui/chat-presentation.js。无新运行时、调度器、资料库或通用实验框架。
- 活跃app.js/插件从R33候选窄改，未覆盖工程根旧monolith。共享模块在根小改后经integrate-r34窄复制；封包后该脚本拒绝再写。完整差异\`candidate-vs-r33.patch\`、原件\`source-before/\`、最终映射/哈希\`delivery-verification.json\`均在本轮证据根。

### 实际离线验证与首败

证据根\`.runtime-cache/r34-reply-protocol-20261113/\`；自有合成角色/资料/图片与假HTTP，已安装Node/venv/自带Python；没有网络或私人资料。以下集合重叠，不相加为拟人化或真人效果证据。

| 工程根实际命令 | 结果与日志 |
|---|---|
| \`node scripts/check-r34-node.cjs\` | exit0，177项，\`node-verified-final.log\`；原171项及6个诊断/接线检查，含实际appendMessage系统提示分支。0skip/fail |
| \`engine/.venv/Scripts/python.exe -I -B scripts/check-r34-offline.py --candidate --repairs\` | exit0，17方法，\`python-typed-final.log\`；实际处理器→ChatService→假HTTP，typed提醒/选图/记忆确认、坏包/截断/重复/未知、字面控制代码、下一轮保形及诊断脱敏 |
| \`R34 bundle/win-unpacked/resources/runtime/python.exe -I -B scripts/check-r34-offline.py --candidate --repairs\` | exit0，同17方法包内复核，\`python-bundled-final.log\`及exit sidecar；非额外17种效果 |
| 上述venv入口分别\`--candidate --adjacent\`、\`--candidate --protocol\`、\`--candidate --management\`、\`--candidate --runtime-keep\` | 分别exit0，72/72/36/6方法，\`python-adjacent.log\`、\`python-memory-guards.log\`、\`python-management.log\`、\`python-r33-runtime.log\`。原来源/时间/撤回/拒存/角色、JSON/Journal/权限、管理与R33到期持久化/重建/磁盘回滚继续通过；两个精确自有SQLite子进程，无真实QQ |
| \`R34 runtime/python.exe -I -B scripts/check-r34-bundle-composition.py\` | exit0，\`bundle-composition-first.log\`；复用原18项实际挂载/关闭检查＋5项路由场景，typed wire进入原Host，原提醒修改/到期/聊天持久化/ACK与原图库/主动授权继续成立；不是完整用户工作台启动 |
| \`node scripts/run-r34-ui-probe.cjs --sealed\` | exit0，\`ui-sealed-final.log\`、\`ui-r34-sealed-liXekE/result.json\`；实际最终ASAR renderer/preload/原IPC，假HTTP。原R33图库/顺序/提醒/重载均保留；普通成功1假请求＋格式失败1假请求分别记录，错误可见/诊断默认收起/展开/历史恢复/输入可用、0自动重发。IPC/console/preload错误0，截图已检查 |
| \`node scripts/pack-companion-r34-reply.cjs\` | exit0，\`pack-first.log\`及sidecar；1599/473/19425，精确7载荷/7ASAR变化 |
| \`Start-Companion-R34-Reply-Protocol.cmd --check-only\` | exit0，\`launch-check-only.log\`及sidecar；完整文件核验后退出，没有启动现有资料 |
| \`node scripts/verify-r34-delivery.cjs\` | 最终哈希、源映射、语法、旧dirty/原文档体保留及证据核对见\`delivery-verification.json\` |

保留首败：\`python-first.log\`改前6方法中4失败/2错误（同类未转义嵌套、无诊断/无v2）；\`python-expanded.log\`及\`python-memory-diagnostic.log\`分别是旧假generate夹具缺完成回执，升级为实际ChatService→假HTTP后通过，没有伪造完成状态或放宽门槛。\`node-first.log\`是嵌套测试readStep路径映射，修runner selector，未删安全断言。\`ui-stage-first.log\`实际发现系统提示提前返回丢诊断，修生产候选该分支并加回归。\`ui-stage-fixed.log\`之后视觉复核发现横排挤压，改为仅该诊断行纵排；\`ui-stage-final.log\`及最终ASAR通过。旧日志不覆盖，不是重复跑到偶然绿。

Python事件循环socketpair/隐藏Electron按正式权限运行同一离线夹具，未改事件循环、跳过异步测试或禁用sandbox。复用的UI夹具保留MaxListenersExceededWarning（同一自有窗口反复注册模拟）于日志；IPC/renderer错误为0，未为了绿而隐藏警告。未跑check:all、真实模型、真实到点、用户完整退出重开、原图库逐图或QQ/群聊。模拟重建/页面重载不冒充完整真人重启验收。

### 用户手动验证与回退

1. **仅退出旧测试工作台**：从托盘正常退出R33/同资料旧版；QQ/NapCat不用退出。启动R34入口，确认标题和设置→图库管理与诊断的实际后端\`ph1-r34-reply-protocol\`。先看原角色/模式/历史，不重导资料。
2. **零模型检查**：图库搜索、预览、选图加入待发/取消仍可用，主题文字可辨，输入可继续。取消附件不会调用模型。
3. **提醒由用户手动发起**：例如“两分钟提醒我去喝水”。完整合法提案应得到真实登记回执/任务时间，列表只有一条；需要时原位修改或取消。保持应用开启，观察到点聊天消息；再由用户正常退出重开核对持久历史。时间沿用原分钟精度取整和轮询延迟，presented不代表已读。
4. **AI表情由用户手动发起**：例如自然请求一张表情；有有效选择时文字后显示实际图，未选图/读取或解码失败仍明确反馈，不阻塞下一条。没有选择不得仅凭模型口头“发了”算成功。
5. **出现格式失败时**：不重复点发送/同任务补建。展开“回复格式诊断”，只反馈候选/实际后端、角色/模式、这段有限JSON及愿意提供的必要原话。\`finish_reason=length\`说明当次长度状态；\`code=json_syntax\`说明语法解析失败，仍不能仅凭它断定具体模型原因。不要粘贴密钥、整库、完整配置或推理正文。
6. **回退**：保留资料/日志，用户退出R34后启动\`Start-Companion-R33-Daily-Experience.cmd\`。不删历史/SQLite/图片、不并开同资料。R34新诊断为附加元数据，R33仍读原正文；R33恢复旧wire，可能仍有原格式风险。QQ调度/配置不改，不为切换重启QQ。

**停止点：本轮统一协议、离线接线及独立候选交付；真实模型遵守协议/自然度、提醒到点、真实选图和完整用户重开均待手动验证。0真实调用不等于真实错误已根治，没有后续自动调用权。**

`;
const updates=[];
for(const [name,text,addition] of [['HANDOFF.md',handoff,'handoff-prefix.md'],['TODO.md',todo,'todo-prefix.md'],['docs/R27-cross-channel-delivery-plan.md',plan,'plan-prefix.md']]){
 const original=fs.readFileSync(path.join(root,name));assert.equal(hash(original),before[name],name+' changed concurrently');
 const prefix=Buffer.from(text.replace(/\r?\n/g,'\r\n'),'utf8');
 const offset=name.startsWith('docs/')?original.indexOf(Buffer.from('\r\n\r\n'))+4:0;
 assert(offset>=0 && (!name.startsWith('docs/')||offset>3));
 fs.writeFileSync(path.join(evidence,addition),prefix,{flag:'wx'});
 fs.writeFileSync(path.join(root,name),Buffer.concat([original.subarray(0,offset),prefix,original.subarray(offset)]));
 updates.push({name,offset,addition,bytes:prefix.length,before:before[name]});
}
fs.writeFileSync(path.join(evidence,'doc-updates.json'),JSON.stringify(updates,null,2),{flag:'wx'});
console.log(JSON.stringify({updated:updates.map(x=>x.name),priorBodiesPreserved:true}));
