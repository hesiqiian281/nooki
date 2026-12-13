'use strict';
// One independent successor; reuse R34 resources and the existing R28 profile.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'prepare-companion-r33.cjs');let source=fs.readFileSync(original,'utf8');
const replacements={
 'candidate-ph1-r32-chat-repairs':'candidate-ph1-r34-reply-protocol','candidate-ph1-r33-daily-experience':'candidate-ph1-r35-shared-settings',
 'r32-chat-repairs-20261112':'r34-reply-protocol-20261113','r33-daily-experience-20261112':'r35-shared-settings-20261113',
 'whalebuddy-r32-chat-repairs':'whalebuddy-r34-reply-protocol','whalebuddy-r33-daily-experience':'whalebuddy-r35-shared-settings',
 'r32-chat-repairs-v1':'r34-reply-protocol-v1','r33-daily-experience-v1':'r35-shared-settings-v1',
 'ph1-r32-chat-repairs':'ph1-r34-reply-protocol','ph1-r33-daily-experience':'ph1-r35-shared-settings',
 'WhaleBuddy R32 Chat Repairs':'WhaleBuddy R34 Reply Protocol','WhaleBuddy R33 Daily Experience':'WhaleBuddy R35 Shared Settings',
 'R32 · 图库提醒与分条修复':'R34 · 统一回复协议修复','R33 · 提醒与日常体验':'R35 · 日常设置整合',
 'R32 chat-repairs trial.':'R34 reply-protocol trial.','R33 daily-experience trial.':'R35 shared-settings trial.',
 'exit R28/R29/R30/R31 workbench':'exit R28/R29/R30/R31/R32/R33 workbench','exit R28/R29/R30/R31/R32 workbench':'exit R28/R29/R30/R31/R32/R33/R34 workbench',
 '6af5ce04-d870-8191-81d8-88fb164ec02a':'6af6af02-af34-8191-8938-ea8b2cff1032',"baseline: 'R32'":"baseline: 'R34'",
 'explicit_local_reminders_durable_chat_overview_gallery_ordered_sticker':'shared_existing_settings_reminder_service_no_sticker_changes',
};
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
source=source.replace(new RegExp(Object.keys(replacements).sort((a,b)=>b.length-a.length).map(escape).join('|'),'g'),x=>replacements[x]);
const start=source.indexOf('const sourceFiles = ['),end=source.indexOf('const sourceBefore = {};',start);assert(start>0&&end>start);
source=source.slice(0,start)+'const sourceFiles = '+JSON.stringify(['HANDOFF.md','TODO.md','AGENTS.md','docs/R27-cross-channel-delivery-plan.md',
 'engine/core/reminders.py','engine/core/r28_delivery_contract.py','engine/core/r28_runtime.py','engine/core/desktop_daily_delivery.py',
 'engine/core/desktop_relation.py','engine/core/relation.py','engine/plugins/reminder_cmd.py','engine/plugins/console.py',
 'ui/r26-capabilities.js','ui/chat-interactions.js','desktop/chat-context-menu.js'])+';\n'+source.slice(end);
source=source.replaceAll('R33 occupied','R35 occupied');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
