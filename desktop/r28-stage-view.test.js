'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{EventEmitter}=require('node:events');
const app=path.resolve(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/stage/app'),pid='p_12345678';
const view=require(path.join(app,'desktop/r28-host-view'));
function fixture({delayInvalidateNumber=0,delayViewNumber=0}={}){
 delete require.cache[require.resolve(path.join(app,'desktop/r26-dsh-session'))];
 const handlers=new Map(),calls=[],win=new EventEmitter();let visible=true,modelResolve,releaseInvalidate,releaseView,viewNumber=0;
 win.isDestroyed=()=>false;win.isVisible=()=>visible;win.webContents={send:()=>{}};
 const deps={mainWindow:win,app:new EventEmitter(),dialog:{showErrorBox:()=>{}},isTrustedMainFrame:e=>e?.trusted===true,
  ATTACHMENT_LIMITS:{maxAttachments:3,maxImageBytes:10000,maxImageTotalBytes:20000},CHAT_SEND_TIMEOUT_MS:2000,
  requestApi:async(route,options)=>{const body=options?.body?JSON.parse(options.body):null;calls.push({route,body});
   if(route==='/app/api/r28/view'&&++viewNumber===delayViewNumber)await new Promise(resolve=>{releaseView=resolve;});
   if(route==='/app/api/chat')return new Promise(resolve=>{modelResolve=resolve;});
   return{ok:true,items:[]};}};
 const bridgeModule=require(path.join(app,'desktop/r26-dsh-chat-bridge')),originalCreate=bridgeModule.create;
 bridgeModule.create=options=>{const bridge=originalCreate(options);let n=0;return{...bridge,invalidate:async()=>{
  if(++n===delayInvalidateNumber)await new Promise(resolve=>{releaseInvalidate=resolve;});return bridge.invalidate();
 }};};
 try{require(path.join(app,'desktop/ipc-chat')).registerChatIpc({handle:(n,f)=>{assert(!handlers.has(n));handlers.set(n,f);}},deps);}
 finally{bridgeModule.create=originalCreate;}
 return{handlers,calls,win,hide(){visible=false;win.emit('hide');},resolveChat(){modelResolve({ok:true,text:'synthetic'});},
  releaseInvalidate(){assert.equal(typeof releaseInvalidate,'function');releaseInvalidate();},releaseView(){assert.equal(typeof releaseView,'function');releaseView();}};
}
const event={trusted:true};
test('trusted history selects actual host persona; r28 renderer cannot invent persona/busy',async()=>{
 const f=fixture();await f.handlers.get('chat:history')(event,pid,'hybrid');assert.equal(view.current().personaId,pid);assert.equal(view.current().busy,false);
 const before=f.calls.length;assert.equal((await f.handlers.get('r28:view')(event,'p_87654321')).ok,false);assert.equal(f.calls.length,before);
 assert.equal((await f.handlers.get('r28:view')({},pid)).ok,false);assert.equal(f.calls.length,before);
 const receipt=await f.handlers.get('r28:view')(event,pid);assert.equal(receipt.ok,true);assert.equal(receipt.chatting,false);
 assert.deepEqual(Object.keys(f.calls.at(-1).body).sort(),['chatting','personaId','viewEpoch','visible']);
});
test('ordinary chat is marked busy before model and settled after response',async()=>{
 const f=fixture();await f.handlers.get('chat:history')(event,pid,'hybrid');
 const pending=f.handlers.get('chat:send')(event,{text:'合成日常',personaId:pid,requestId:'view_test',mode:'hybrid'});
 await new Promise(r=>setImmediate(r));assert.equal(view.current().busy,true);
 assert(f.calls.filter(c=>c.route==='/app/api/r28/view').some(c=>c.body.chatting===true));
 f.resolveChat();assert.equal((await pending).ok,true);assert.equal(view.current().busy,false);
 assert.equal(f.calls.filter(c=>c.route==='/app/api/r28/view').at(-1).body.chatting,false);
});
test('native hide invalidates view without renderer heartbeat or user-window control',async()=>{
 const f=fixture();await f.handlers.get('chat:history')(event,pid,'hybrid');const before=view.current().epoch;f.hide();await new Promise(r=>setImmediate(r));
 assert(view.current().epoch>before);assert.equal(f.calls.at(-1).body.visible,false);
 assert.equal((await f.handlers.get('r28:tick')(event,pid)).ok,false);
});
test('reverse-completed A-B-A history does not reselect stale B after its delayed invalidation',async()=>{
 const f=fixture({delayInvalidateNumber:2}),other='p_87654321';
 await f.handlers.get('chat:history')(event,pid,'hybrid');
 const old=f.handlers.get('chat:history')(event,other,'hybrid');
 const newest=await f.handlers.get('chat:history')(event,pid,'hybrid');assert.equal(newest.ok,true);assert.equal(view.current().personaId,pid);
 f.releaseInvalidate();const stale=await old;
 assert.equal(view.current().personaId,pid);assert.equal(stale.ok,false);
 assert.equal(f.calls.some(call=>call.route.startsWith('/app/api/history?persona_id='+other)),false);
});
test('accepted send invalidates a delayed older history selection without reselecting it',async()=>{
 const f=fixture({delayInvalidateNumber:2}),other='p_87654321';
 await f.handlers.get('chat:history')(event,pid,'hybrid');
 const old=f.handlers.get('chat:history')(event,other,'hybrid');
 const sending=f.handlers.get('chat:send')(event,{text:'合成新消息',personaId:pid,requestId:'new_send',mode:'hybrid'});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(view.current().personaId,pid);assert.equal(view.current().busy,true);
 f.releaseInvalidate();const stale=await old;assert.equal(view.current().personaId,pid);assert.equal(stale.ok,false);
 assert.equal(f.calls.some(call=>call.route.startsWith('/app/api/history?persona_id='+other)),false);
 f.resolveChat();assert.equal((await sending).ok,true);assert.equal(view.current().busy,false);
});
test('a history whose private view response arrives after a newer role never loads old history',async()=>{
 const f=fixture({delayViewNumber:1}),other='p_87654321';
 const old=f.handlers.get('chat:history')(event,other,'hybrid');await new Promise(resolve=>setImmediate(resolve));
 assert.equal((await f.handlers.get('chat:history')(event,pid,'hybrid')).ok,true);
 f.releaseView();assert.equal((await old).ok,false);assert.equal(view.current().personaId,pid);
 assert.equal(f.calls.some(call=>call.route.startsWith('/app/api/history?persona_id='+other)),false);
});
