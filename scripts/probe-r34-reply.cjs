'use strict';
// Retain R33 gallery, reminder and delivery exercises. Add only error metadata UI.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'probe-r33-daily.cjs');let wrapper=fs.readFileSync(original,'utf8');
wrapper=wrapper.replaceAll('candidate-ph1-r33-daily-experience','candidate-ph1-r34-reply-protocol')
  .replaceAll('r33-daily-experience-20261112','r34-reply-protocol-20261113').replaceAll("'ui-r33'","'ui-r34'")
  .replaceAll('R33 owned UI','R34 owned UI');
const anchor='const compiled=new Module(original,module);';assert.equal(wrapper.split(anchor).length,2);
function extend(){
  const replace=(before,after)=>{assert.equal(source.split(before).length,2,before.slice(0,100));source=source.replace(before,after);};
  replace('  let dueReady=false,reminderAcks=0,editCalls=0;',`  let dueReady=false,reminderAcks=0,editCalls=0;
  const diagnosticChats=[];
  const safeDiagnostic={schema:1,protocol:2,phase:'decode',code:'json_syntax',finish_reason:'stop',content_state:'nonempty',has_reasoning:false,content_chars:123,json_offset:26,json_line:1,json_column:27};
  const failureText='模型回复的JSON语法不完整或转义错误；本轮未执行提醒、表情或记忆操作，没有自动重试。';`);
  replace('    const result=await originalRequest(route,options);',`    if(route==='/app/api/chat' && JSON.parse(options.body).text==='合成格式错误检查'){
      calls.push({route,syntheticProtocolError:true});diagnosticChats.push(JSON.parse(options.body));
      const userId='7'.repeat(32),messageId='8'.repeat(32);
      historyRows.push({role:'user',content:'合成格式错误检查',message_id:userId,ts:1700000010},
        {role:'assistant',content:failureText,message_id:messageId,ts:1700000011,reply_protocol:safeDiagnostic,memory_notice:'chat:failed'});
      return {ok:true,text:failureText,user_message_id:userId,message_id:messageId,created_at:1700000011,
        memory_notice:'chat:failed',memory_warning:failureText,reply_protocol:safeDiagnostic};
    }
    const result=await originalRequest(route,options);`);
  replace('      assert.deepEqual(errors, []); assert.deepEqual(diagnostics, []);',`      assert.equal(await evaluate("document.querySelectorAll('.reply-protocol-diagnostic').length"),0,'ordinary success has no format panel');
      await capture('synthetic-ordinary-success.png');
      await evaluate("document.getElementById('chat-input').value='合成格式错误检查';submitChatInput();state.chatBurst.flush()");
      await until("!state.busy && document.querySelector('.reply-protocol-diagnostic')!==null",'protocol error missing after actual IPC send');
      assert.equal(diagnosticChats.length,1);assert.equal(fakeChats.length,1);
      assert.equal(await evaluate("document.querySelector('.reply-protocol-diagnostic').open"),false);
      const diagnosticLayout=await evaluate("(() => {const d=document.querySelector('.reply-protocol-diagnostic'),r=d.parentElement,b=r.querySelector('span').getBoundingClientRect(),x=d.getBoundingClientRect();return {direction:getComputedStyle(r).flexDirection,below:x.top>=b.bottom,width:x.width};})()");
      assert.equal(diagnosticLayout.direction,'column');assert.equal(diagnosticLayout.below,true);assert(diagnosticLayout.width>400);
      assert.equal(await evaluate("document.querySelector('.reply-protocol-diagnostic pre').textContent"),JSON.stringify(safeDiagnostic,null,2));
      assert.equal(await evaluate("document.querySelector('[data-message-id=\\\"'+'8'.repeat(32)+'\\\"]').textContent.includes('没有自动重试')"),true);
      assert.equal(await evaluate("document.getElementById('chat-input').disabled"),false);
      await evaluate("document.querySelector('.reply-protocol-diagnostic').scrollIntoView({block:'center'})");
      await capture('synthetic-protocol-error-folded.png');
      await evaluate("document.querySelector('.reply-protocol-diagnostic summary').click()");
      await capture('synthetic-protocol-error-expanded.png');
      await evaluate('loadHistory()');
      assert.equal(await evaluate("document.querySelectorAll('.reply-protocol-diagnostic').length"),1);
      assert.equal(await evaluate("document.querySelector('.reply-protocol-diagnostic').open"),false);
      assert.equal(diagnosticChats.length,1);assert.equal(fakeChats.length,1);
      await capture('synthetic-protocol-error-reload.png');
      assert.deepEqual(errors, []); assert.deepEqual(diagnostics, []);`);
  replace('        themes,reminderAcks,editCalls,orderedSticker:true,','        diagnosticChats,safeDiagnostic,diagnosticLayout,errorDiagnosticReloaded:true,errorNeverRetried:true,ordinarySuccessUncluttered:true,themes,reminderAcks,editCalls,orderedSticker:true,');
}
// extend is injected where R33 has produced its R32/R31 scaffold source.
wrapper=wrapper.replace(anchor,'('+extend.toString()+')();\n'+anchor);
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(wrapper,original);
