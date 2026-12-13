'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'check-r36-build.cjs');
const source=fs.readFileSync(original,'utf8').replaceAll('r36-build-identity-20261113','r37-natural-background-stickers-20261113')
 .replaceAll('candidate-ph1-r36-build-identity','candidate-ph1-r37-natural-background').replaceAll('ph1-r36-build-identity','ph1-r37-natural-background')
 .replaceAll('r36-build-capture','r37-build-capture').replace("(baseline?'baseline':'candidate')+'-routes.log'","'composition-first.log'");
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
