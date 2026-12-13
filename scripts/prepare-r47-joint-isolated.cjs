'use strict';
// Reuse the reviewed R44 guard and copier. This is NOT the frozen R47 entry.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'prepare-r44-joint-isolated.cjs');
let code=fs.readFileSync(original,'utf8');
function swap(a,b){assert.equal(code.split(a).length,2,a);code=code.replace(a,b);}
code=code.replaceAll('r44-joint-start-audit-20261114','r47-joint-recovery-20261115')
 .replaceAll('candidate-ph1-r44-shared-services','candidate-ph1-r47-sticker-protocol')
 .replaceAll('7d269ab6863159fbd39918041f764637f8ba8a6225b16aad0ca8f62aa9342733','d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907')
 .replaceAll('whalebuddy-r44-shared-services','whalebuddy-r47-sticker-protocol')
 .replaceAll('r44-shared-services-v1','r47-sticker-protocol-v1')
 .replaceAll('whalebuddy-r44-joint-isolated','whalebuddy-r47-joint-isolated')
 .replaceAll('r44-joint-isolated-v1','r47-joint-isolated-v1')
 .replaceAll('WhaleBuddy-R44-Joint-Isolated-20261114','WhaleBuddy-R47-Joint-Isolated-20261115')
 .replaceAll('WhaleBuddy R44 Shared Services','WhaleBuddy R47 Sticker Protocol')
 .replaceAll('WhaleBuddy R44 Joint Isolated','WhaleBuddy R47 Joint Isolated');
swap('assert(port>=20000);','assert(port>=20000&&port!==18298);');
swap('port};return JSON.stringify(p,null,2);','port,diagnosticModules:Object.keys(proof)};return JSON.stringify(p,null,2);');
swap("fs.copyFileSync(path.join(root,'scripts/fixtures/r44-joint-desktop.cjs'),path.join(app,'desktop/isolated-joint.cjs'));",`let bootstrap=fs.readFileSync(path.join(root,'scripts/fixtures/r44-joint-desktop.cjs'),'utf8')
 .replaceAll('whalebuddy-r44-joint-isolated','whalebuddy-r47-joint-isolated')
 .replaceAll('WhaleBuddy-R44-Joint-Isolated-20261114','WhaleBuddy-R47-Joint-Isolated-20261115');
 bootstrap=require('./fixtures/r44-joint-diagnostic-patch.cjs')(bootstrap);
 bootstrap=require('./fixtures/r47-joint-recovery-patch.cjs')(bootstrap);
 fs.writeFileSync(path.join(app,'desktop/isolated-joint.cjs'),bootstrap);
 fs.copyFileSync(path.join(root,'scripts/fixtures/r44-joint-io-diagnostic.cjs'),path.join(app,'desktop/joint-io-diagnostic.cjs'));`);
swap("const python=header+guard+", "guard+=fs.readFileSync(path.join(root,'scripts/fixtures/r47-joint-fake-http.py'),'utf8');\n const python=header+guard+");
swap("(OWN/'python-guard.json').write_text", "(OWN/PHASE/'python-guard.json').write_text");
swap("appProof['desktop/isolated-joint.cjs']=hash(fs.readFileSync(path.join(app,'desktop/isolated-joint.cjs')));", "appProof['desktop/isolated-joint.cjs']=hash(fs.readFileSync(path.join(app,'desktop/isolated-joint.cjs')));appProof['desktop/joint-io-diagnostic.cjs']=hash(fs.readFileSync(path.join(app,'desktop/joint-io-diagnostic.cjs')));");
swap("originalBusinessUnchanged:true,regularEntryWillNotBeRun:true", "originalBusinessUnchanged:true,regularEntryWillNotBeRun:true,fakeHttpOnly:true,phases:['initial','restart']");
swap("addedTestFiles:['desktop/isolated-joint.cjs','resources/engine/isolated_joint.py']", "addedTestFiles:['desktop/isolated-joint.cjs','desktop/joint-io-diagnostic.cjs','resources/engine/isolated_joint.py']");
swap("const owned=path.join(e,'owned-run');fs.mkdirSync(owned);", "const owned=path.join(e,'owned-run');fs.mkdirSync(owned);for(const phase of ['initial','restart'])fs.mkdirSync(path.join(owned,phase));");
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
