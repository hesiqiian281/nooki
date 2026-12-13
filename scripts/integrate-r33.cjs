'use strict';
// Only reviewed R33 files; monolithic app/plugin edits are narrow in-place
// patches against the extracted R32 baseline, never whole root replacements.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r33-daily-experience');
assert(!fs.existsSync(path.join(candidate,'manifest.json')),'R33 sealed');
const app=path.join(candidate,'stage/app'),engine=path.join(candidate,'bundle/win-unpacked/resources/engine');
for(const name of ['ui/r29-gallery-ui.js','ui/r29-gallery.css','ui/r28-daily-ui.js','ui/r26-capabilities.js','ui/r27-daily-ui.js','desktop/r26-capability-ipc.js','desktop/r27-daily-ipc.js'])
 fs.copyFileSync(path.join(root,name),path.join(app,name));
for(const name of ['core/r28_runtime.py','core/r28_delivery_contract.py','core/r26_capability_host.py','core/r27_reminder_cancel.py','core/r28_sticker_protocol.py'])
 fs.copyFileSync(path.join(root,'engine',name),path.join(engine,name));
const plugin=path.join(engine,'plugins/desktop_app.py');let source=fs.readFileSync(plugin,'utf8');
if(source.includes('revision="ph1-r32-chat-repairs"'))source=source.replace('revision="ph1-r32-chat-repairs"','revision="ph1-r33-daily-experience"');
assert(source.includes('revision="ph1-r33-daily-experience"'));fs.writeFileSync(plugin,source);
console.log('R33 reviewed shared modules copied; A/personas/models/QQ stores unchanged.');
