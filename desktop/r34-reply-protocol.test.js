'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const stage=path.resolve(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r34-reply-protocol/stage/app');
const ui=require(path.join(stage,'ui/chat-presentation'));
const good={schema:1,protocol:2,phase:'decode',code:'json_syntax',finish_reason:'stop',content_state:'nonempty',has_reasoning:false,content_chars:100,json_offset:30,json_line:1,json_column:31};
function node(tag){return{tag,children:[],textContent:'',append(...items){this.children.push(...items);}};}
const document={createElement:node};
test('only finite structural diagnostics can enter the renderer',()=>{
  assert.deepEqual(ui.replyProtocol(good),good);
  for(const bad of [{...good,raw:'sk-private'},{...good,field:'private content'},{...good,json_offset:-1},{...good,code:'private'},null])assert.equal(ui.replyProtocol(bad),null);
});
test('error stays visible with closed plain-text diagnostic and no executable HTML',()=>{
  const details=ui.renderReplyProtocol(document,good);assert.equal(details.tag,'details');assert.equal(details.open,false);
  assert.equal(details.children[0].textContent,'回复格式诊断');assert.equal(details.children.at(-1).innerHTML,undefined);
  assert.equal(JSON.parse(details.children.at(-1).textContent).code,'json_syntax');
});
test('successful ordinary replies do not get a diagnostic panel or fixed persona wording',()=>{
  assert.equal(ui.renderReplyProtocol(document,{...good,phase:'accepted',code:'ok'}),null);
  assert.equal(ui.renderReplyProtocol(document,{...good,scope:'forged'}),null);
});
test('truncation remains distinct from JSON syntax and is never a completion receipt',()=>{
  const value={...good,phase:'completion',code:'completion_length',finish_reason:'length'};
  assert.equal(ui.replyProtocol(value).code,'completion_length');
  const text=ui.renderReplyProtocol(document,value).children.at(-1).textContent;assert.match(text,/completion_length/);assert(!text.includes('已登记'));
});
test('actual live, reload and recovery paths carry the host protocol metadata',()=>{
  const source=fs.readFileSync(path.join(stage,'ui/app.js'),'utf8');
  for(const field of ['replyProtocol: result.reply_protocol','replyProtocol: row.reply_protocol','replyProtocol: status.result.reply_protocol'])assert(source.includes(field),field);
  assert(source.includes('renderReplyProtocol(document,options.replyProtocol)'));
  assert(source.includes('result.memory_warning && !result.reply_protocol'));
});

test('actual system-notice early return preserves the error and diagnostic',()=>{
  const source=fs.readFileSync(path.join(stage,'ui/app.js'),'utf8');
  const start=source.indexOf('function appendMessage('),end=source.indexOf('  row.className = `message ',start);
  assert(start>0 && end>start);
  const list=node('list'),welcome=node('welcome');
  const ownDocument={createElement(tag){return {...node(tag),dataset:{},style:{}};}};
  const window={whaleChatScroll:{shouldFollowChatAppend:()=>false},whaleChatPresentation:{...ui,
    renderMemoryNotice(_document,row,text){row.textContent=text;},renderWebLookup:()=>null}};
  const append=new Function('document','window','$','formatTime',source.slice(start,end)+'}\nreturn appendMessage;')
    (ownDocument,window,id=>id==='message-list'?list:welcome,()=>({}));
  const row=append('assistant','合成格式错误，没有自动重试。',1700000000,'a'.repeat(32),null,[],{memoryNotice:'chat:failed',replyProtocol:good});
  assert.equal(row.textContent,'合成格式错误，没有自动重试。');assert.equal(row.dataset.messageId,'a'.repeat(32));
  assert.equal(list.children[0],row);assert.equal(row.children[0].className,'chat-web-lookup reply-protocol-diagnostic');
  assert.equal(row.children[0].open,false);
  assert.equal(row.style.flexDirection,'column');assert.equal(row.style.alignItems,'stretch');
});
