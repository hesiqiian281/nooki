'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r46-backend.cjs');
const source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r46-shared-settings-dsh','candidate-ph1-r47-sticker-protocol')
 .replaceAll('r46-shared-proactive-dsh-20261114','r47-sticker-trial-20261115').replaceAll('r46_backend_offline.py','r47_backend_offline.py')
 .replaceAll('ph1-r46-shared-settings-dsh','ph1-r47-sticker-protocol');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
