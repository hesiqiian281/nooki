'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const original=path.join(__dirname,'check-r44-joint-admission.cjs');
let code=fs.readFileSync(original,'utf8').replaceAll('r44-joint-start-audit-20261114','r47-joint-recovery-20261115')
 .replaceAll('7d269ab6863159fbd39918041f764637f8ba8a6225b16aad0ca8f62aa9342733','d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907')
 .replaceAll('originalR44Untouched','originalR47Untouched');
const e=path.resolve(__dirname,'../.runtime-cache/r47-joint-recovery-20261115'),p=JSON.parse(fs.readFileSync(path.join(e,'preflight.json'),'utf8'));
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
assert.equal(hash(fs.readFileSync(path.join(p.app,'desktop/main.js'))),p.appProof['desktop/main.js'],'R47 main unchanged');
assert.equal(hash(fs.readFileSync(path.join(p.app,'desktop/preload.js'))),p.appProof['desktop/preload.js'],'R47 preload unchanged');
const fixture=fs.readFileSync(path.join(p.bundle,'resources/engine/isolated_joint.py'),'utf8');
for(const token of ['httpx.AsyncClient.post=fake_post',"assert PHASE=='initial'",'assert len(POSTS)==2',"config.API_KEY='owned-synthetic-not-a-credential'"])assert(fixture.includes(token));
const guard=fs.readFileSync(path.join(p.app,'desktop/isolated-joint.cjs'),'utf8');
for(const token of ['assert.deepEqual(rows.messages,before)','timeoutInputRecovered:true','noAutomaticModelOrResend:true','assert.equal(observed.privateIoDenied,1)'])assert(guard.includes(token));
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
