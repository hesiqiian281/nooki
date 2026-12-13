'use strict';
// Reuse the immutable R33 candidate preparation. No user profile or credentials.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'prepare-companion-r33.cjs');let source=fs.readFileSync(original,'utf8');
const changes={
 'candidate-ph1-r32-chat-repairs':'candidate-ph1-r33-daily-experience',
 'candidate-ph1-r33-daily-experience':'candidate-ph1-r34-reply-protocol',
 'r32-chat-repairs-20261112':'r33-daily-experience-20261112',
 'r33-daily-experience-20261112':'r34-reply-protocol-20261113',
 'whalebuddy-r32-chat-repairs':'whalebuddy-r33-daily-experience',
 'whalebuddy-r33-daily-experience':'whalebuddy-r34-reply-protocol',
 'r32-chat-repairs-v1':'r33-daily-experience-v1','r33-daily-experience-v1':'r34-reply-protocol-v1',
 'ph1-r32-chat-repairs':'ph1-r33-daily-experience','ph1-r33-daily-experience':'ph1-r34-reply-protocol',
 'WhaleBuddy R32 Chat Repairs':'WhaleBuddy R33 Daily Experience','WhaleBuddy R33 Daily Experience':'WhaleBuddy R34 Reply Protocol',
 'R32 · 图库提醒与分条修复':'R33 · 提醒与日常体验','R33 · 提醒与日常体验':'R34 · 统一回复协议修复',
 'R32 chat-repairs trial.':'R33 daily-experience trial.','R33 daily-experience trial.':'R34 reply-protocol trial.',
 'exit R28/R29/R30/R31 workbench':'exit R28/R29/R30/R31/R32 workbench',
 'exit R28/R29/R30/R31/R32 workbench':'exit R28/R29/R30/R31/R32/R33 workbench',
 '6af5ce04-d870-8191-81d8-88fb164ec02a':'6af69e12-7cf4-8191-976d-db52acde5019',
 "baseline: 'R32'":"baseline: 'R33'",
 'explicit_local_reminders_durable_chat_overview_gallery_ordered_sticker':'common_json_protocol_structural_diagnostics_typed_capabilities',
};
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
source=source.replace(new RegExp(Object.keys(changes).sort((a,b)=>b.length-a.length).map(escape).join('|'),'g'),match=>changes[match]);
const start=source.indexOf('const sourceFiles = ['),end=source.indexOf('const sourceBefore = {};',start);assert(start>0&&end>start);
source=source.slice(0,start)+'const sourceFiles = '+JSON.stringify(['HANDOFF.md','TODO.md','docs/R27-cross-channel-delivery-plan.md',
 'engine/core/desktop_memory_natural.py','engine/core/desktop_memory_intent.py','engine/core/natural_memory_transport.py',
 'engine/core/r26_capability_host.py','engine/core/r28_runtime.py','engine/core/r28_sticker_protocol.py',
 'engine/core/natural_capability_router.py','engine/core/chat_service.py','engine/core/llm.py','ui/chat-presentation.js'])+';\n'+source.slice(end);
source=source.replaceAll('R33 occupied','R34 occupied');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
