'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
function fixture() {
  // r26-dsh-session 是进程级单例（bind 只允许一次），仓库既有测试（r28-stage-view、
  // r31-history-startup）的做法就是清 require 缓存来隔离每个 fixture。
  for (const name of ['./r26-dsh-session', './ipc-chat']) delete require.cache[require.resolve(name)];
  const { registerChatIpc } = require('./ipc-chat');
  const handlers = new Map(), calls = [];
  registerChatIpc({ handle: (key, fn) => handlers.set(key,fn), on: (key, fn) => handlers.set(key, fn) }, {
    // 真实 main 一定注入 app（ipc-chat.js:22 用 deps.app.on?.(...) 收尾时摘 r37 后台任务，
    // 可选链只挂在 on 上，所以 app 本身必须存在）
    app: { on() {} }, isTrustedMainFrame: event => event === 'own',
    ATTACHMENT_LIMITS: { maxAttachments:4 }, CHAT_SEND_TIMEOUT_MS:90000,
    requestApi: async (url, options) => { calls.push({url,...options,body:JSON.parse(options.body)}); return {ok:true}; } });
  return { send: (payload,event='own') => handlers.get('chat:send')(event,payload), calls };
}
test('one host send freezes exact batch boundaries and original request id', async () => {
  const f=fixture(); const parts=['你好','第二句😀'];
  assert((await f.send({text:parts.join('\n\n'),userParts:parts,quoteId:'msg_1',requestId:'one',mode:'hybrid'})).ok);
  assert.equal(f.calls.length,1); assert.deepEqual(f.calls[0].body.user_parts,parts);
  assert.equal(f.calls[0].body.quote_id,'msg_1'); assert.equal(f.calls[0].body.request_id,'one');
});
test('forged batches, mixed attachments and foreign frames never reach backend', async () => {
  for (const patch of [{userParts:['a']},{userParts:['a',' c']},{userParts:['a',2]},
    {userParts:['a','changed']},{userParts:['x'.repeat(4000),'b'],text:'x'.repeat(4000)+'\n\nb'},
    {attachments:[{data_url:'data:image/png;base64,AA=='}]}]) {
    const f=fixture(); assert.equal((await f.send({text:'a\n\nb',userParts:['a','b'],...patch})).ok,false); assert.equal(f.calls.length,0);
  }
  const f=fixture(); assert.equal((await f.send({text:'a\n\nb',userParts:['a','b']},'foreign')).ok,false); assert.equal(f.calls.length,0);
});
