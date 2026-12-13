'use strict';
// Original hidden renderer/preload fixture, synthetic history and no sends.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'probe-r31-history.cjs');
let code=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r31-history-startup','candidate-ph1-r47-sticker-protocol')
 .replaceAll('r31-history-startup-20261112','r47-joint-recovery-20261115').replaceAll('ui-r31-sealed-','ui-r47-cancel-');
const anchor="    assert.equal(calls.some(call => call.route === '/app/api/chat'), false);";assert.equal(code.split(anchor).length,2);
code=code.replace(anchor,`    const beforeSendCalls=ipcCalls.filter(x=>x==='chat:send').length;
    await evaluate('setPage("chat");document.getElementById("chat-input").value="自有待发取消测试";submitChatInput({preventDefault(){}})');
    assert.equal(await evaluate('state.chatBurst.state().count'),1);
    assert.equal(await evaluate('document.querySelectorAll(".queued-user").length'),1);
    await evaluate('document.getElementById("chat-burst-cancel").click()');
    assert.equal(await evaluate('state.chatBurst.state().count'),0);
    assert.equal(await evaluate('document.querySelectorAll(".queued-user").length'),0);
    assert.equal(await evaluate('document.getElementById("chat-input").disabled'),false);
    await evaluate('document.getElementById("chat-input").value="取消后的自有新草稿";document.getElementById("chat-input").dispatchEvent(new Event("input"))');
    assert.equal((await snapshot()).draft,'取消后的自有新草稿');
    assert.equal(ipcCalls.filter(x=>x==='chat:send').length,beforeSendCalls);
    const queueCancellation={actualUiButton:true,queueEmpty:true,inputEditable:true,noChatSend:true};
${anchor}`);
code=code.replace('hiddenOwnedWindow: true,','hiddenOwnedWindow: true, queueCancellation,');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
