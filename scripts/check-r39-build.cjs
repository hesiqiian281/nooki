'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'check-r36-build.cjs');
const source=fs.readFileSync(original,'utf8').replaceAll('r36-build-identity-20261113','r39-inline-receipts-20261114')
 .replaceAll('candidate-ph1-r36-build-identity','candidate-ph1-r39-inline-receipts').replaceAll('ph1-r36-build-identity','ph1-r39-inline-receipts')
 .replaceAll('r36-build-capture','r39-build-capture').replace("(baseline?'baseline':'candidate')+'-routes.log'","'composition-first.log'")
 .replace("{revision:'ph1-r999-unknown'}","{revision:'ph1-r38-qq-message-boundaries'},{revision:'ph1-r999-unknown'}");
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
