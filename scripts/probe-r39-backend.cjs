'use strict';
// Exact inherited two-cycle lifecycle, with this batch's R38 history regression seed.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r38-backend.cjs');
const source=fs.readFileSync(original,'utf8').replaceAll('r38-message-boundaries-20261114','r39-inline-receipts-20261114')
 .replaceAll('candidate-ph1-r38-qq-message-boundaries','candidate-ph1-r39-inline-receipts').replaceAll('r38_backend_offline.py','r39_backend_offline.py').replaceAll('target-final.log','media-adjacent.log');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
