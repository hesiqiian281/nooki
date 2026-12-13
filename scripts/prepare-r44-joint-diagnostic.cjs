'use strict';
// Reuse exactly the first owned-copy preparation, in a new diagnostic root.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'prepare-r44-joint-isolated.cjs');
let code=fs.readFileSync(original,'utf8').replaceAll('r44-joint-start-audit-20261114','r44-joint-diagnostic-20261114');
code=code.replace('port};return JSON.stringify(p,null,2);',"port,diagnosticModules:Object.keys(proof)};return JSON.stringify(p,null,2);");
assert(code.includes('diagnosticModules:Object.keys(proof)'));
const copy="fs.copyFileSync(path.join(root,'scripts/fixtures/r44-joint-desktop.cjs'),path.join(app,'desktop/isolated-joint.cjs'));";
assert.equal(code.split(copy).length,2);
code=code.replace(copy,`const bootstrap=fs.readFileSync(path.join(root,'scripts/fixtures/r44-joint-desktop.cjs'),'utf8');
 fs.writeFileSync(path.join(app,'desktop/isolated-joint.cjs'),require('./fixtures/r44-joint-diagnostic-patch.cjs')(bootstrap));
 fs.copyFileSync(path.join(root,'scripts/fixtures/r44-joint-io-diagnostic.cjs'),path.join(app,'desktop/joint-io-diagnostic.cjs'));`);
const proof="appProof['desktop/isolated-joint.cjs']=hash(fs.readFileSync(path.join(app,'desktop/isolated-joint.cjs')));";assert.equal(code.split(proof).length,2);
code=code.replace(proof,proof+"appProof['desktop/joint-io-diagnostic.cjs']=hash(fs.readFileSync(path.join(app,'desktop/joint-io-diagnostic.cjs')));");
code=code.replace('assert(port>=20000);','assert(port>=20000);assert.notEqual(port,60846);');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
