'use strict';
// Reuse the R32 immutable-candidate packer. No new runtime, module or store.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'pack-companion-r32-chat.cjs');let source=fs.readFileSync(original,'utf8');
const names={
 'candidate-ph1-r31-history-startup':'candidate-ph1-r34-reply-protocol',
 'candidate-ph1-r32-chat-repairs':'candidate-ph1-r35-shared-settings',
 'r32-chat-repairs-20261112':'r35-shared-settings-20261113',
 'ph1-r32-chat-repairs':'ph1-r35-shared-settings',
 'Start-Companion-R32-Chat-Repairs.cmd':'Start-Companion-R35-Shared-Settings.cmd',
 'candidate-vs-r31.patch':'candidate-vs-r34.patch',
 'fromfile="R31/"':'fromfile="R34/"',
 'tofile="R32/"':'tofile="R35/"',
};
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');assert.equal(escape('a.b'),'a\\.b');
source=source.replace(new RegExp(Object.keys(names).sort((a,b)=>b.length-a.length).map(escape).join('|'),'g'),match=>names[match]);
source=source.replaceAll("'R32", "'R35");
const once=(a,b)=>{assert.equal(source.split(a).length,2,a.slice(0,90));source=source.replace(a,b);};
const engine=['core/reminders.py','core/r28_delivery_contract.py','core/r28_runtime.py','core/desktop_daily_delivery.py',
 'core/desktop_relation.py','core/relation.py','plugins/reminder_cmd.py','plugins/console.py','plugins/desktop_app.py','webadmin/index.html'];
let start=source.indexOf('  const engineChanges = new Set('),end=source.indexOf('  for (const name of files(bundle))',start);
assert(start>0&&end>start);source=source.slice(0,start)+'  const engineChanges = new Set('+JSON.stringify(engine.map(n=>'resources/engine/'+n))+');\n'+source.slice(end);
const allowed=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js',
 'ui/app.js','ui/index.html','ui/r26-capabilities.js','ui/chat-interactions.js','desktop/chat-context-menu.js'];
start=source.indexOf('  const allowed = new Set(');end=source.indexOf('  const changes = {}, pairs = [];',start);
assert(start>0&&end>start);source=source.slice(0,start)+'  const allowed = new Set('+JSON.stringify(allowed)+');\n'+source.slice(end);
once("  const baseline = read(path.join(candidate, 'baseline-manifest.json'));","  const baseline = read(path.join(candidate, 'baseline-manifest.json'));\n  assert.equal(Object.keys(baseline).length,1599);");
once("  const release = fs.readFileSync(path.join(app, 'desktop/daily-release.js'), 'utf8');","  const release = fs.readFileSync(path.join(app, 'desktop/daily-release.js'), 'utf8');\n  assert(release.includes(\"environment.WHALE_SHARED_SETTINGS = '1';\"));");
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
