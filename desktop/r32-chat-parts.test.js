'use strict';
// Extend the existing real-composer fixture, not another queue implementation.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const from = path.join(__dirname, 'r30-chat-queue.test.js');
const existing = fs.readFileSync(from, 'utf8');
const fixture = existing.slice(0, existing.indexOf("test('actual composer"))
  .replaceAll('candidate-ph1-r30-daily-integration', 'candidate-ph1-r32-chat-repairs');
const tests = `
test('three separate submits preserve the image-only bubble and both text boundaries in ONE model send', async () => {
  const f = fixture(); f.submit('', [image('one')]); f.submit('这是什么啊'); f.submit('你觉得像什么');
  const running = f.state.chatBurst.flush();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].text, '这是什么啊\\n\\n你觉得像什么');
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0].userParts)), [
    {text:'',images:[0],files:[]}, {text:'这是什么啊',images:[],files:[]}, {text:'你觉得像什么',images:[],files:[]},
  ]);
  assert.equal(f.calls[0].attachments.length, 1);
  f.finish(0); await running; assert.equal(f.calls.length, 1);
});
test('separate image and file submissions keep indices local to their original bubbles', async () => {
  const f = fixture(); f.submit('图一', [image('one')]);
  f.submit('文件二', [{kind:'document',name:'owned.txt',size:2,attachment_id:'owned-file'}]);
  const running = f.state.chatBurst.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0].userParts)), [
    {text:'图一',images:[0],files:[]}, {text:'文件二',images:[],files:[0]},
  ]);
  f.finish(0); await running;
});
`;
const compiled = new Module(from, module); compiled.filename = from; compiled.paths = module.paths;
compiled._compile(fixture + tests, from);
