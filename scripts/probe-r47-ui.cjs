'use strict';
// Original sealed renderer/preload, owned hidden window, finite fake IPC only.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r46-ui.cjs');
const source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r46-shared-settings-dsh','candidate-ph1-r47-sticker-protocol')
 .replaceAll('r46-completion-20261115','r47-sticker-trial-20261115').replaceAll('ui-r46','ui-r47');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
