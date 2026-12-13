'use strict';
// Two explicitly separated starts: initial then cold restart, never retry.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const phase=process.argv[2];assert.equal(process.argv.length,3);assert(['initial','restart'].includes(phase));
const e=path.resolve(__dirname,'../.runtime-cache/r47-joint-recovery-20261115');
if(phase==='restart')assert.equal(JSON.parse(fs.readFileSync(path.join(e,'initial-result.json'),'utf8')).ok,true,'stop on first failure');
fs.writeFileSync(path.join(e,'owned-run/phase.txt'),phase);
const original=path.join(__dirname,'run-r44-joint-isolated.cjs');
let code=fs.readFileSync(original,'utf8').replaceAll('r44-joint-start-audit-20261114','r47-joint-recovery-20261115')
 .replaceAll('originalR44ArtifactsUnchanged','originalR47ArtifactsUnchanged')
 .replace('assert.equal(process.argv.length,2);','assert.equal(process.argv.length,3);')
 .replaceAll("'launch-once.json'",JSON.stringify(phase+'-launch-once.json'))
 .replaceAll("'native-stderr.log'",JSON.stringify(phase+'-native-stderr.log'))
 .replaceAll("'result.json'",JSON.stringify(phase+'-result.json'))
 .replace("read(path.join(p.owned,n))", "read(path.join(p.owned,"+JSON.stringify(phase)+",n))");
// Exit probe touches only the independent port allocated in preflight.
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
