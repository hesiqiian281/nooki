'use strict';
// Reuse R35's exact-prefix/preflight/body-preservation helper.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'update-r35-docs.cjs');let source=fs.readFileSync(original,'utf8');
source=source.replaceAll('r35-shared-settings-20261113','r36-build-identity-20261113').replaceAll('candidate-ph1-r35-shared-settings','candidate-ph1-r36-build-identity')
 .replaceAll('ph1-r35-shared-settings','ph1-r36-build-identity').replaceAll('ui-sealed-offscreen-layout.exit.txt','ui-sealed-settings.exit.txt');
const remove="['AGENTS.md','agents-prefix.md'],";assert.equal(source.split(remove).length,2);source=source.replace(remove,'');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
