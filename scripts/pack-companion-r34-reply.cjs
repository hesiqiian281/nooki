'use strict';
// Reuse the immutable R32 packer. The single new data-only module is explicit.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'pack-companion-r32-chat.cjs');let source=fs.readFileSync(original,'utf8');
const names={
 'candidate-ph1-r31-history-startup':'candidate-ph1-r33-daily-experience',
 'candidate-ph1-r32-chat-repairs':'candidate-ph1-r34-reply-protocol',
 'r32-chat-repairs-20261112':'r34-reply-protocol-20261113',
 'ph1-r32-chat-repairs':'ph1-r34-reply-protocol',
 'Start-Companion-R32-Chat-Repairs.cmd':'Start-Companion-R34-Reply-Protocol.cmd',
 'candidate-vs-r31.patch':'candidate-vs-r33.patch',
 'fromfile="R31/"':'fromfile="R33/"',
 'tofile="R32/"':'tofile="R34/"',
};
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');assert.equal(escape('a.b'),'a\\.b');
source=source.replace(new RegExp(Object.keys(names).sort((a,b)=>b.length-a.length).map(escape).join('|'),'g'),match=>names[match]);
source=source.replaceAll("'R32", "'R34");
const once=(a,b)=>{assert.equal(source.split(a).length,2,a.slice(0,90));source=source.replace(a,b);};
const engine=['core/desktop_reply_protocol.py','core/natural_capability_router.py','core/r26_capability_host.py','core/r28_runtime.py','core/r28_sticker_protocol.py','plugins/desktop_app.py'];
let start=source.indexOf('  const engineChanges = new Set('),end=source.indexOf('  for (const name of files(bundle))',start);
assert(start>0&&end>start);source=source.slice(0,start)+'  const engineChanges = new Set('+JSON.stringify(engine.map(n=>'resources/engine/'+n))+');\n'+source.slice(end);
const allowed=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/app.js','ui/index.html','ui/chat-presentation.js'];
start=source.indexOf('  const allowed = new Set(');end=source.indexOf('  const changes = {}, pairs = [];',start);
assert(start>0&&end>start);source=source.slice(0,start)+'  const allowed = new Set('+JSON.stringify(allowed)+');\n'+source.slice(end);
once("  const baseline = read(path.join(candidate, 'baseline-manifest.json'));",`  const baseline = read(path.join(candidate, 'baseline-manifest.json'));
  assert.equal(Object.keys(baseline).length,1598);
  const added='resources/engine/core/desktop_reply_protocol.py';
  assert(!Object.hasOwn(baseline,added));assert(!fs.existsSync(path.join(prior,'bundle/win-unpacked',added)));`);
once("    const before = fs.readFileSync(path.join(prior, 'bundle/win-unpacked', name));", "    const before = name===added ? Buffer.alloc(0) : fs.readFileSync(path.join(prior, 'bundle/win-unpacked', name));");
once('  assert.deepEqual(Object.keys(manifest).sort(), Object.keys(baseline).sort());',"  assert.deepEqual(Object.keys(manifest).sort(), [...Object.keys(baseline),added].sort());\n  assert.equal(Object.keys(manifest).length,1599);");
once('    profile: \'WhaleBuddy-R28-Unified-Daily-20261112\', port: 18298,',"    addedPayloads:[added],protocolVersion:2,rawRealFailureCause:'unknown',\n    profile: 'WhaleBuddy-R28-Unified-Daily-20261112', port: 18298,");
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
