'use strict';
// Reuse the reviewed R33 independent-copy preparation; R35 stays immutable.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'prepare-companion-r33.cjs');let source=fs.readFileSync(original,'utf8');
const names={
 'candidate-ph1-r32-chat-repairs':'candidate-ph1-r35-shared-settings','candidate-ph1-r33-daily-experience':'candidate-ph1-r36-build-identity',
 'r32-chat-repairs-20261112':'r35-shared-settings-20261113','r33-daily-experience-20261112':'r36-build-identity-20261113',
 'whalebuddy-r32-chat-repairs':'whalebuddy-r35-shared-settings','whalebuddy-r33-daily-experience':'whalebuddy-r36-build-identity',
 'r32-chat-repairs-v1':'r35-shared-settings-v1','r33-daily-experience-v1':'r36-build-identity-v1',
 'ph1-r32-chat-repairs':'ph1-r35-shared-settings','ph1-r33-daily-experience':'ph1-r36-build-identity',
 'WhaleBuddy R32 Chat Repairs':'WhaleBuddy R35 Shared Settings','WhaleBuddy R33 Daily Experience':'WhaleBuddy R36 Build Identity',
 'R32 · 图库提醒与分条修复':'R35 · 日常设置整合','R33 · 提醒与日常体验':'R36 · 后端版本核对修复',
 'R32 chat-repairs trial.':'R35 shared-settings trial.','R33 daily-experience trial.':'R36 build-identity trial.',
 'exit R28/R29/R30/R31 workbench':'exit R28/R29/R30/R31/R32/R33/R34 workbench',
 'exit R28/R29/R30/R31/R32 workbench':'exit R28/R29/R30/R31/R32/R33/R34/R35 workbench',
 '6af5ce04-d870-8191-81d8-88fb164ec02a':'6af6e0a3-cab8-8191-9df6-fd7c8bd0b038',"baseline: 'R32'":"baseline: 'R35'",
 'explicit_local_reminders_durable_chat_overview_gallery_ordered_sticker':'strict_release_build_identity_only_no_sticker_changes',
};
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
source=source.replace(new RegExp(Object.keys(names).sort((a,b)=>b.length-a.length).map(escape).join('|'),'g'),x=>names[x]);
const start=source.indexOf('const sourceFiles = ['),end=source.indexOf('const sourceBefore = {};',start);assert(start>0&&end>start);
source=source.slice(0,start)+"const sourceFiles = ['HANDOFF.md','TODO.md','docs/R27-cross-channel-delivery-plan.md','AGENTS.md'];\n"+source.slice(end);
source=source.replaceAll('R33 occupied','R36 occupied');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
