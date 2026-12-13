'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'check-r36-build.cjs');
let source=fs.readFileSync(original,'utf8').replaceAll('r36-build-identity-20261113','r38-message-boundaries-20261114')
 .replaceAll('candidate-ph1-r36-build-identity','candidate-ph1-r38-qq-message-boundaries').replaceAll('ph1-r36-build-identity','ph1-r38-qq-message-boundaries')
 .replaceAll('r36-build-capture','r38-build-capture').replace("(baseline?'baseline':'candidate')+'-routes.log'","'composition-first.log'")
 .replace("{revision:'ph1-r999-unknown'}","{revision:'ph1-r37-natural-background'},{revision:'ph1-r999-unknown'}");
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
