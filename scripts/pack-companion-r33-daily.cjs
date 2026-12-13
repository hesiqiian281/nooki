'use strict';
// Reuse the prior immutable candidate packer, with explicit new allowlists.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'pack-companion-r32-chat.cjs');let source=fs.readFileSync(original,'utf8');
const replacements={
 'candidate-ph1-r31-history-startup':'candidate-ph1-r32-chat-repairs',
 'candidate-ph1-r32-chat-repairs':'candidate-ph1-r33-daily-experience',
 'r32-chat-repairs-20261112':'r33-daily-experience-20261112',
 'ph1-r32-chat-repairs':'ph1-r33-daily-experience',
 'Start-Companion-R32-Chat-Repairs.cmd':'Start-Companion-R33-Daily-Experience.cmd',
 'candidate-vs-r31.patch':'candidate-vs-r32.patch',
 'fromfile="R31/"':'fromfile="R32/"',
 'tofile="R32/"':'tofile="R33/"',
};
const escape=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
assert.equal(escape('a.b'),'a\\.b');
source=source.replace(new RegExp(Object.keys(replacements).sort((a,b)=>b.length-a.length).map(escape).join('|'),'g'),match=>replacements[match]);
source=source.replaceAll("'R32", "'R33");
const engine=['core/r28_runtime.py','core/r28_delivery_contract.py','core/r26_capability_host.py','core/r27_reminder_cancel.py','core/r27_reminder_overview.py','core/r28_sticker_protocol.py','plugins/desktop_app.py'];
let start=source.indexOf('  const engineChanges = new Set('),end=source.indexOf('  for (const name of files(bundle))',start);
assert(start>0&&end>start);source=source.slice(0,start)+'  const engineChanges = new Set('+JSON.stringify(engine.map(n=>'resources/engine/'+n))+');\n'+source.slice(end);
const allowed=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js',
 'desktop/preload.js','desktop/r26-capability-ipc.js','desktop/r27-daily-ipc.js','ui/app.js','ui/index.html','ui/chat-delivery.js',
 'ui/r26-capabilities.js','ui/r27-daily-ui.js','ui/r28-daily-ui.js','ui/r29-gallery-ui.js','ui/r29-gallery.css'];
start=source.indexOf('  const allowed = new Set(');end=source.indexOf('  const changes = {}, pairs = [];',start);
assert(start>0&&end>start);source=source.slice(0,start)+'  const allowed = new Set('+JSON.stringify(allowed)+');\n'+source.slice(end);
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
