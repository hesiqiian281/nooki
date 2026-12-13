'use strict';
// Only the common wire and its existing adapters; old R33 stays immutable.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r34-reply-protocol');
assert(!fs.existsSync(path.join(candidate,'manifest.json')),'R34 sealed');
const engine=path.join(candidate,'bundle/win-unpacked/resources/engine'),app=path.join(candidate,'stage/app');
for(const name of ['core/desktop_reply_protocol.py','core/natural_capability_router.py','core/r26_capability_host.py','core/r28_runtime.py','core/r28_sticker_protocol.py'])fs.copyFileSync(path.join(root,'engine',name),path.join(engine,name));
fs.copyFileSync(path.join(root,'ui/chat-presentation.js'),path.join(app,'ui/chat-presentation.js'));
const plugin=path.join(engine,'plugins/desktop_app.py');let text=fs.readFileSync(plugin,'utf8');
text=text.replace('revision="ph1-r33-daily-experience"','revision="ph1-r34-reply-protocol"');assert(text.includes('revision="ph1-r34-reply-protocol"'));fs.writeFileSync(plugin,text);
console.log('R34 typed JSON -> existing memory/capability/sticker hosts; no provider, budget, role or store replacement.');
