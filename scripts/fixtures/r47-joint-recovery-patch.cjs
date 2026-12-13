'use strict';
const assert=require('node:assert/strict');
module.exports=function(source){
 let code=source;
 const swap=(a,b)=>{assert.equal(code.split(a).length,2,a);code=code.replace(a,b);};
 swap('let app,meta,root,owned,profile,port,', 'let phase;\nlet app,meta,root,owned,profile,port,');
 swap("assert.equal(fs.realpathSync(owned),owned);", "assert.equal(fs.realpathSync(owned),owned);phase=fs.readFileSync(path.join(owned,'phase.txt'),'utf8').trim();assert(['initial','restart'].includes(phase));");
 swap("path.join(owned,'io-denials.json')","path.join(owned,phase,'io-denials.json')");
 swap("path.join(owned,name),JSON.stringify(value,null,2)","path.join(owned,phase,name),JSON.stringify(value,null,2)");
 const anchor="   assert.equal(observed.privateIoDenied,1);";
 swap(anchor,`   const until=async(js,test)=>{let value;for(let i=0;i<60;i++){value=await contents.executeJavaScript(js);if(test(value))return value;await new Promise(r=>setTimeout(r,100));}throw Error('owned_ui_condition_timeout');};
   await until('state.personaId',v=>v==='p_44a00001');
   const snap=()=>contents.executeJavaScript('({busy:state.busy,inputDisabled:document.getElementById("chat-input").disabled,sendDisabled:document.getElementById("send-button").disabled,history:document.querySelectorAll("#message-list > .message:not(.chat-waiting)").length,error:document.getElementById("chat-error").hidden})');
   let recovery;
   if(phase==='initial'){
    await contents.executeJavaScript('document.getElementById("chat-input").value="自有隔离超时测试";sendMessage()');
    const failed=await snap();assert.equal(failed.busy,false);assert.equal(failed.inputDisabled,false);assert.equal(failed.sendDisabled,false);assert.equal(failed.error,false);
    await contents.executeJavaScript('document.getElementById("chat-input").value="自有隔离正常代码测试";sendMessage()');
    await contents.executeJavaScript('window.whaleChatDelivery.flushAll()');
    const success=await snap();assert.equal(success.busy,false);assert.equal(success.inputDisabled,false);assert.equal(success.sendDisabled,false);assert.equal(success.error,true);
    const original=await contents.executeJavaScript('document.querySelector(".chat-code-block code")?.textContent');
    assert.equal(original,'x = "[表情:无语]"\\n\\nprint(x)\\n');
    const rows=await contents.executeJavaScript('window.whaleApp.history(state.personaId,document.getElementById("chat-mode").value)');
    assert(rows.ok);assert.equal(rows.messages.length,3);assert.equal(rows.messages.filter(x=>x.role==='assistant').length,1);
    save('history-snapshot.json',rows.messages);recovery={timeoutInputRecovered:true,nextTextSucceeded:true,codeBodyPreserved:true,messages:rows.messages.length};
   }else{
    await contents.executeJavaScript('loadHistory()');
    const rows=await contents.executeJavaScript('window.whaleApp.history(state.personaId,document.getElementById("chat-mode").value)');
    const before=JSON.parse(fs.readFileSync(path.join(owned,'initial/history-snapshot.json'),'utf8'));
    assert.deepEqual(rows.messages,before);assert.equal(rows.messages.length,3);const current=await snap();assert.equal(current.busy,false);assert.equal(current.inputDisabled,false);assert.equal(current.sendDisabled,false);
    assert(!fs.existsSync(path.join(owned,'restart/fake-http.json')));recovery={restartHistoryExact:true,noDuplicateRows:true,noAutomaticModelOrResend:true,messages:rows.messages.length};
   }
${anchor}`);
 swap("stableMs:1500,profile,observed,", "stableMs:1500,profile,observed,recovery,");
 return code;
};
