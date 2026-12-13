'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {bodyFor}=require('./memory-policy');
const base={personaId:'p_12345678',revision:1,factsRevision:'a'.repeat(64),requestId:'b'.repeat(32),action:'qq_link',confirmed:true,qq_user:'12345'};
test('unified pool upgrade is a confirmed typed option, not arbitrary scope/history authority',()=>{
 const body=JSON.parse(bodyFor({...base,unified:true,scope:'global',history:'all'}));
 assert.equal(body.unified,true);assert.equal(body.scope,undefined);assert.equal(body.history,undefined);
 for(const unified of ['true',1,{},null])assert.throws(()=>bodyFor({...base,unified}));
 assert.throws(()=>bodyFor({...base,unified:true,confirmed:false}));
});
test('unified option cannot leak through a memory write or bypass role validation',()=>{
 const body=JSON.parse(bodyFor({...base,action:'remember',text:'我喜欢咖啡',unified:true}));
 assert.equal(body.unified,undefined);
 assert.throws(()=>bodyFor({...base,personaId:'',unified:true}));
 assert.equal(JSON.parse(bodyFor({...base,qq_user:'',unified:true})).qq_user,'');
});
