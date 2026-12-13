'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const base=path.resolve(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r42-reply-diagnostics/stage/app');
const {settings}=require(path.join(base,'desktop/r27-daily-ipc'));const pid='p_12345678';
const codes=['reply_json','reply_duplicate_key','reply_keys','reply_unconfirmed_due','reply_response_shape','reply_finish','reply_tools','reply_content','reply_sensitive_echo',...['registered','due'].flatMap(s=>['type','length','controls','slots','characters','claim','promise'].map(k=>'reply_'+s+'_'+k))];
const packet=lastReason=>({ok:true,personaId:pid,policy:{enabled:false,epoch:1},generation:{runtime_permit:false},reminderNarration:{mode:'automatic',processOnly:true,entered:1,providerStarted:1,httpStarted:1,completed:0,lastReason}});
test('all 23 finite causes cross existing IPC with no new payload fields',()=>{
 for(const code of codes){const raw=packet(code);raw.reminderNarration.rawResponse='PRIVATE-DO-NOT-PUBLISH';const value=settings(raw,pid);
 assert.equal(value.settings.reminderNarration.lastReason,code);assert(!JSON.stringify(value).includes('PRIVATE'));assert.equal(value.settings.runtimeAuthorized,false);}
});
test('arbitrary reasons and wrong-role queries remain filtered',()=>{
 for(const code of ['reply_due_claim:PRIVATE','SYNTHETIC-FAKE-KEY','unknown_reason'])assert(!settings(packet(code),pid).settings.reminderNarration);
 assert.equal(settings(packet('reply_json'),'p_87654321').ok,false);
 assert.equal(settings(packet('reply_invalid'),pid).settings.reminderNarration.lastReason,'reply_invalid');
});
test('existing automatic reminder behavior and retired permission remain in candidate',()=>{
 const code=fs.readFileSync(path.join(base,'ui/app.js'),'utf8'),meta=JSON.parse(fs.readFileSync(path.join(base,'package.json'),'utf8'));
 assert.equal(meta.whaleExperienceRevision,'ph1-r42-reply-diagnostics');assert(code.includes('核对提醒表达状态'));assert(!code.includes('r40-maxCalls'));
 assert(fs.readFileSync(path.join(base,'desktop/r37-native-consent.js'),'utf8').includes("if(purpose==='receipt')return"));
});
