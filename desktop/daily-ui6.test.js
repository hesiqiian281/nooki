'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {bodyFor}=require('./memory-policy');
const base={personaId:'p_12345678',revision:1,factsRevision:'a'.repeat(64),requestId:'b'.repeat(32),action:'qq_link',confirmed:true,qq_user:'12345'};
test('private memory link IPC projects only explicit numeric account and confirmation',()=>{
 assert.deepEqual(JSON.parse(bodyFor({...base,scope:'group:12345',history:true})),{persona_id:base.personaId,revision:1,facts_revision:base.factsRevision,request_id:base.requestId,action:'qq_link',qq_user:'12345',confirmed:true});
 for(const change of [{personaId:''},{qq_user:'group:12345'},{qq_user:12345},{confirmed:false},{qq_user:'12345/other'}])assert.throws(()=>bodyFor({...base,...change}));
 assert.equal(JSON.parse(bodyFor({...base,qq_user:''})).qq_user,'');
});
