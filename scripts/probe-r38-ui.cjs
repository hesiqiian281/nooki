'use strict';
// Existing hidden real renderer/preload/IPC probe; no user window or backend.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r37-ui.cjs');
const source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r37-natural-background','candidate-ph1-r38-qq-message-boundaries')
 .replaceAll('r37-natural-background-stickers-20261113','r38-message-boundaries-20261114').replaceAll('ui-r37','ui-r38');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
