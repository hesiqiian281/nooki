'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {freezeSourceProtection}=require('./project-read-source-policy'),{sourceResult}=require('./project-read-source-result');
const {rootAllowed}=require('./project-read-copy-contract');
const config=()=>({enabled:true,projectRoot:'R:\\App',homeRoot:'C:\\Users\\Synthetic',systemRoot:'C:\\Windows',profileRoots:['R:\\App\\.runtime-cache\\own-profile']});
test('R3-C protection default off and metadata-free pure path preparation',()=>{
  assert.equal(freezeSourceProtection({enabled:false,get homeRoot(){throw Error('not read');}}),null);
  const c=config(),p=freezeSourceProtection(c);assert(Object.isFrozen(p));assert(p.length<=32);
  assert.equal(rootAllowed('R:\\App\\owned-copy-fixtures\\project-read-r3c-owned-abc',p),true);
  for(const root of ['R:\\App','r:\\APP\\engine','C:\\Users\\Synthetic\\copy','C:\\Windows\\copy','C:\\Program Files\\copy'])assert.equal(rootAllowed(root,p),false);
  c.profileRoots.push('R:\\Other');assert(!p.includes('r:\\other'));
});
for(const kind of ['extra','UNC','profile-getter','profile-many','missing','boolean'])test('R3-C protection rejects incomplete/authority-bearing host configuration: '+kind,()=>{
  const c=config();if(kind==='extra')c.approved=true;if(kind==='UNC')c.homeRoot='\\\\host\\share';
  if(kind==='profile-getter')Object.defineProperty(c.profileRoots,'0',{enumerable:true,get(){throw Error('getter');}});
  if(kind==='profile-many')c.profileRoots=Array(5).fill('R:\\Profile');if(kind==='missing')delete c.systemRoot;if(kind==='boolean')c.enabled='true';
  assert.throws(()=>freezeSourceProtection(c),/source_policy_invalid/);
});
test('R3-C public messages never echo an unknown reason, raw path or exception',()=>{
  assert.equal(sourceResult({reason:'R:\\Sensitive\\secret.txt'}),null);assert.equal(sourceResult({reason:'none'}),null);
  for(const reason of ['root_mismatch','parent_invalidated','revision_changed','detail_invalid','picker_result_invalid','selection_cancelled','selection_failed','binding_invalid','released']){
    const r=sourceResult({reason});assert.equal(r.code,reason);assert(Object.isFrozen(r));assert(r.message.length<100);
  }
});
test('R3-C native probe cases have fixed failure exits; unknown cases cannot become authority',()=>{
  const {R3_CASES,expectedR3Exit}=require('./project-read-r3-probe-contract');assert.equal(R3_CASES.length,22);assert(Object.isFrozen(R3_CASES));
  for(const name of ['candidate-before-body','candidate-after-capture'])assert.equal(expectedR3Exit(name),0);
  assert.equal(expectedR3Exit('source-death'),3);assert.equal(expectedR3Exit('source-root-mismatch'),1);assert.equal(expectedR3Exit('source-cancel'),0);
  assert.equal(expectedR3Exit('source-approval-denied'),1);assert.equal(expectedR3Exit('source-approval-error'),1);assert.equal(expectedR3Exit('late-source-approval-cancel'),0);
  assert.throws(()=>expectedR3Exit('../real-directory'),/launch_request_invalid/);
});
