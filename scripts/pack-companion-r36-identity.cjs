'use strict';
// Reuse immutable R32 packer with only identity wiring and one Python stamp.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'pack-companion-r32-chat.cjs');let source=fs.readFileSync(original,'utf8');
const names={
 'candidate-ph1-r31-history-startup':'candidate-ph1-r35-shared-settings','candidate-ph1-r32-chat-repairs':'candidate-ph1-r36-build-identity',
 'r32-chat-repairs-20261112':'r36-build-identity-20261113','ph1-r32-chat-repairs':'ph1-r36-build-identity',
 'Start-Companion-R32-Chat-Repairs.cmd':'Start-Companion-R36-Build-Identity.cmd','candidate-vs-r31.patch':'candidate-vs-r35.patch',
 'fromfile="R31/"':'fromfile="R35/"','tofile="R32/"':'tofile="R36/"',
};
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
source=source.replace(new RegExp(Object.keys(names).sort((a,b)=>b.length-a.length).map(escape).join('|'),'g'),x=>names[x]).replaceAll("'R32","'R36");
const once=(a,b)=>{assert.equal(source.split(a).length,2,a.slice(0,90));source=source.replace(a,b);};
let start=source.indexOf('  const engineChanges = new Set('),end=source.indexOf('  for (const name of files(bundle))',start);assert(start>0&&end>start);
source=source.slice(0,start)+"  const engineChanges = new Set(['resources/engine/plugins/desktop_app.py']);\n"+source.slice(end);
const allowed=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','desktop/r28-daily-ipc.js','ui/app.js','ui/index.html'];
start=source.indexOf('  const allowed = new Set(');end=source.indexOf('  const changes = {}, pairs = [];',start);assert(start>0&&end>start);
source=source.slice(0,start)+'  const allowed = new Set('+JSON.stringify(allowed)+');\n'+source.slice(end);
once("  const baseline = read(path.join(candidate, 'baseline-manifest.json'));","  const baseline = read(path.join(candidate, 'baseline-manifest.json'));\n  assert.equal(Object.keys(baseline).length,1599);");
const anchor="  const release = fs.readFileSync(path.join(app, 'desktop/daily-release.js'), 'utf8');";
once(anchor,anchor+`
  const stamp=metadata.whaleExperienceRevision;
  assert.equal(stamp,'ph1-r36-build-identity');
  assert(fs.readFileSync(path.join(app,'ui/index.html'),'utf8').includes('data-build-revision="'+stamp+'"'));
  assert(fs.readFileSync(path.join(app,'ui/app.js'),'utf8').includes('revision: document.documentElement.dataset.buildRevision'));
  const ipc=fs.readFileSync(path.join(app,'desktop/r28-daily-ipc.js'),'utf8');
  assert(ipc.includes("require('../package.json').whaleExperienceRevision"));
  assert(ipc.includes('result?.revision===BUILD_REVISION'));
  assert(!ipc.includes("result?.revision==='ph1-"));
  const plugin=fs.readFileSync(path.join(bundle,'resources/engine/plugins/desktop_app.py'),'utf8');
  assert(plugin.includes('revision='+JSON.stringify(stamp)+', reuse_original_gallery=True'));
`);
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
