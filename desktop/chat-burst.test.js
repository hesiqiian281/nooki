'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createBurst } = require('../ui/chat-burst');
function fixture(dispatch = async () => true) {
  let now = 0, seq = 0, allowed = true; const tasks = new Map(), calls = [];
  const burst = createBurst({ dispatch: async items => { calls.push(items.map(x => x.text)); return dispatch(items); },
    canSend: () => allowed, schedule: (fn, ms) => { tasks.set(++seq, { fn, at: now + ms }); return seq; }, clear: id => tasks.delete(id) });
  async function tick(ms) { now += ms; for (const [id,t] of [...tasks]) if (t.at <= now) { tasks.delete(id); t.fn(); } for(let i=0;i<6;i++) await Promise.resolve(); }
  return { burst, calls, tasks, tick, allow: x => { allowed = x; burst.touch(); } };
}
test('quiet window coalesces exact messages into one request', async () => {
  const f = fixture(); f.burst.enqueue('你好'); await f.tick(1000); f.burst.enqueue('我刚下课');
  await f.tick(1799); assert.equal(f.calls.length, 0); await f.tick(1);
  assert.deepEqual(f.calls, [['你好', '我刚下课']]); assert.equal(f.burst.state().count, 0);
});
test('draft and IME hold until input is sent or cleared', async () => {
  const f = fixture(); f.burst.enqueue('第一句'); f.burst.input('ni', true); await f.tick(10000);
  f.burst.input('你', false); await f.tick(10000); await f.burst.flush(); assert.equal(f.calls.length, 0);
  f.burst.enqueue('你说呢'); f.burst.input('', false); await f.tick(1800); assert.deepEqual(f.calls, [['第一句', '你说呢']]);
});
test('during generation the next batch waits and gets a new quiet period', async () => {
  let resolve; const f = fixture(() => new Promise(r => { resolve = r; }));
  f.burst.enqueue('A'); await f.tick(1800); f.burst.enqueue('B'); await f.tick(20000); assert.deepEqual(f.calls, [['A']]);
  resolve(true); await f.tick(0); await f.tick(1799); assert.equal(f.calls.length, 1);
  await f.tick(1); assert.deepEqual(f.calls, [['A'], ['B']]); resolve(true); await f.tick(0);
});
test('uncertain transport pauses remaining batch without retrying original', async () => {
  let resolve; const f = fixture(() => new Promise(r => { resolve = r; }));
  f.burst.enqueue('A'); await f.tick(1800); f.burst.enqueue('B'); resolve(false); await f.tick(0);
  await f.tick(50000); assert.deepEqual(f.calls, [['A']]); assert(f.burst.state().paused);
  f.burst.resume(); const pending = f.burst.flush(); assert.deepEqual(f.calls, [['A'], ['B']]); resolve(true); await pending;
});
test('cancel, dispose and hidden context do not dispatch', async () => {
  const f = fixture(); f.allow(false); f.burst.enqueue('A'); await f.tick(10000); assert.equal(f.calls.length,0);
  assert.equal(f.burst.cancel()[0].text,'A'); f.allow(true); await f.tick(10000); assert.equal(f.calls.length,0);
  f.burst.enqueue('B'); f.burst.dispose(); await f.tick(10000); assert.equal(f.calls.length,0); assert.equal(f.burst.enqueue('C'),false);
});
test('eight messages and 4000 characters reject overflow without losing accepted text', () => {
  const f=fixture(); for(let i=0;i<8;i++) assert(f.burst.enqueue(String(i))); assert(!f.burst.enqueue('9'));
  assert.equal(f.burst.cancel().length,8); assert(f.burst.enqueue('x'.repeat(4000))); assert(!f.burst.enqueue('y'));
});

test('image-only and mixed drafts share the queue; running batch stays frozen', async () => {
  let release; const batches = [];
  const burst = createBurst({ dispatch: batch => { batches.push(batch); return new Promise(resolve => { release = resolve; }); } });
  const image = { kind: 'image', data_url: 'owned-a', size: 3 };
  assert(burst.enqueue('第一段', { attachments: [image] }));
  image.data_url = 'changed-after-enqueue';
  const first = burst.flush();
  assert(burst.enqueue('', { attachments: [{ kind: 'image', data_url: 'owned-b', size: 4 }] }));
  assert(burst.enqueue('下一批的文字'));
  assert.equal(batches.length, 1); assert.equal(batches[0].length, 1);
  assert.equal(batches[0][0].attachments[0].data_url, 'owned-a');
  release(true); await first;
  const second = burst.flush(); assert.equal(batches.length, 2);
  assert.deepEqual(batches[1].map(item => item.text), ['', '下一批的文字']);
  assert.equal(batches[1][0].attachments[0].data_url, 'owned-b');
  release(true); await second; burst.dispose();
});

test('attachment policy and persona changes cannot expand or redirect a batch', async () => {
  let persona = 'A', calls = 0;
  const burst = createBurst({ context: () => persona, canSend: () => false,
    accept: items => items.flatMap(item => item.attachments).length <= 4,
    dispatch: async () => { calls++; return true; } });
  assert(burst.enqueue('', { attachments: Array.from({ length: 4 }, () => ({ kind: 'image' })) }));
  assert(!burst.enqueue('额外图片', { attachments: [{ kind: 'image' }] }));
  persona = 'B'; assert(!burst.enqueue('其它角色'));
  await burst.flush(); assert.equal(calls, 0);
  const cancelled = burst.cancel(); assert.equal(cancelled[0].attachments.length, 4);
  assert.equal(burst.state().count, 0); burst.dispose();
});
