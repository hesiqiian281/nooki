'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {create,PERSONA}=require('./trial-chat-session');
test('trial history uses only model memory and rejects another persona',()=>{
 let calls=0;const session=create({history:()=>{calls++;return {ok:true,messages:[{content:'synthetic'}]};}});
 assert.equal(session.history(PERSONA).messages[0].content,'synthetic');
 assert.equal(session.history('').ok,true);
 assert.equal(session.history('p_12345678').ok,false);assert.equal(calls,2);
});
test('trial status cannot restart requests; personas fixed',()=>{
 const session=create({history:()=>{throw Error('unexpected')}});
 assert.equal(session.status().status,'expired');
 assert.deepEqual(session.personas().personas.map(x=>x.id),[PERSONA]);
});