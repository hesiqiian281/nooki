'use strict';
// Reuse the eight exact log cases, now executing the sealed R45 source.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r45-startup-log');
const finalMain=asar.extractFile(path.join(candidate,'bundle/win-unpacked/resources/app.asar'),'desktop/main.js').toString('utf8');
const oldMain=asar.extractFile(path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r44-shared-services/bundle/win-unpacked/resources/app.asar'),'desktop/main.js').toString('utf8');
assert.equal(finalMain,require('./fixtures/r44-startup-log-patch.cjs')(oldMain));
const original=path.join(__dirname,'test-r44-startup-log.cjs');let code=fs.readFileSync(original,'utf8');
const anchor='selected=baseline?original:changed;';assert.equal(code.split(anchor).length,2);
code=code.replace(anchor,'selected='+JSON.stringify(finalMain)+';');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
