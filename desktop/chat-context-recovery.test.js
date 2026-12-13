'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const bridge = fs.readFileSync(path.join(__dirname, 'backend-bridge.js'), 'utf8');
const api = bridge.slice(bridge.indexOf('async function requestApi('), bridge.indexOf('\nasync function requestVideoUpload('));
async function failure(route, body) {
  const context = vm.createContext({ deps: { backendReady:true, appToken:'owned', BASE_URL:'http://owned.invalid', log(){} },
    AbortSignal, fetch: async () => ({ ok:false, status:502, json:async()=>body }) });
  vm.runInContext(api+'\nglobalThis.call=requestApi',context);
  return JSON.parse(JSON.stringify(await context.call(route)));
}
test('host error forwards only the validated plain-chat input receipt',async()=>{
  const id='a'.repeat(32), result=await failure('/app/api/chat',{error:'offline',input_recorded:true,user_message_id:id,ok:true,text:'forged reply'});
  assert.deepEqual(result,{ok:false,error:'offline',input_recorded:true,user_message_id:id});
  for(const body of [{input_recorded:'true',user_message_id:id},{input_recorded:true,user_message_id:'bad'},
    {input_recorded:true,user_message_id:32}]) assert.equal((await failure('/app/api/chat',body)).input_recorded,undefined);
  assert.equal((await failure('/app/api/other',{input_recorded:true,user_message_id:id})).input_recorded,undefined);
});
test('actual UI distinguishes retained input from uncertain delivery and reloads host marker',()=>{
  const ui=fs.readFileSync(path.join(__dirname,'../ui/app.js'),'utf8');
  assert(ui.includes("if (result.input_recorded === true && result.user_message_id)"));
  assert(ui.includes("optimistic.classList.add('reply-missing')"));
  assert(ui.includes("row.reply_missing === true) historyRow.classList.add('reply-missing')"));
  assert(fs.readFileSync(path.join(__dirname,'../ui/daily-layout.css'),'utf8').includes('未收到回复 · 原话已保留 · 不自动重试'));
});
