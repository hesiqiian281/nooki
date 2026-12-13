'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r37-natural-background-stickers-20261113');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const short='**2026-11-13 R37三项已独立封包，真人待验。** 来源6af72183-cbc4-8191-827a-617c223b402f。入口Start-Companion-R37-Natural-Background.cmd，标题“鲸鱼娘 R37 · 自然回执与后台通知”，修订ph1-r37-natural-background，仍同R28资料/18298；R36回退及原资料不变。原提醒回执增加默认关闭的有界本次角色转述，复用原permit/账本（回执＋主动共用滚动24h最多2次/1200/约¥4.22风险，非硬扣费限额），到点复用模板不再调用；主进程后台泵及三类隐私通知，先入史后通知/不代表已读；QQ/桌面共享原389图描述关键词检索≤12相关候选和结构化选图，真实发送回执/角色/版本仍校验。生产规则、人设处理、参数及原服务保持；没有读取凭据、真实API/QQ操作或恢复11/10旧实验。29纯模块＋26实际定向＋72相邻＋23挂载、10新Node、12最终ASAR构建检查；包内空白后端ready/稳定/正常退出、最终ASAR隐藏真实renderer/preload/IPC与通知替身通过。1602制品/475映射/1636旧保护核验；首次失败留证。尚未启动现用资料/核实现用OneBot；Windows真通知、真实模型自然转述/选图及QQ真人仍待验。详见[本批交付与最短真机步骤](docs/数字伙伴_R37自然回执后台通知与共享表情_2026-11-13.md)，证据.runtime-cache/r37-natural-background-stickers-20261113/。';
const additions={
 'HANDOFF.md':'> '+short+'\r\n\r\n',
 'TODO.md':'> '+short+'\r\n\r\n- [x] R37三组原框架接线、独立制品与隔离离线验证；旧候选/资料/关系/账本保留。\r\n- [ ] 用户退出旧同profile工作台后，手动启动R37核对实际后端，再验后台通知、单条提醒、独立自然回执许可、两端相关选图；QQ/NapCat不代操作。\r\n- [ ] Windows真实通知、模型效果/正常帮助退化、真实QQ与群聊单列验收；当前角色以外的后台覆盖不冒称已验。\r\n\r\n',
 'docs/R27-cross-channel-delivery-plan.md':'## 2026-11-13 R37本轮交付入口\r\n\r\n'+short.replace('(docs/','(')+'\r\n\r\n',
 '.runtime-cache/r37-natural-background-stickers-20261113/CURRENT.md':'# R37 delivered; stop before real API or user-profile startup\r\n\r\nAll three scoped features implemented and sealed. Start-Companion-R37-Natural-Background.cmd; ph1-r37-natural-background; original R28 profile/18298. See docs/数字伙伴_R37自然回执后台通知与共享表情_2026-11-13.md and delivery-verification.json. No old experiment resume, credential reads, real API, QQ sends, user profile startup or fee authorization reused. Human/real Windows/QQ/model acceptance pending. Older notes below describe intermediate states only.\r\n\r\n',
};
const proof={};for(const [name,prefix]of Object.entries(additions)){
 const file=path.join(root,name),before=fs.readFileSync(file);assert(!before.toString('utf8').startsWith(prefix),'already prefixed');
 const bytes=Buffer.concat([Buffer.from(prefix,'utf8'),before]);fs.writeFileSync(file,bytes);assert(fs.readFileSync(file).subarray(Buffer.byteLength(prefix)).equals(before));proof[name]={before:hash(before),after:hash(bytes),priorBodyPreserved:true};
}fs.writeFileSync(path.join(e,'docs-update.json'),JSON.stringify(proof,null,2),{flag:'wx'});console.log(JSON.stringify({updated:Object.keys(proof),priorBodiesPreserved:true}));
