'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createDelivery, waiting, delay } = require('../ui/chat-delivery');
function fixture(reduced = false) {
  const tasks = new Map(); let seq = 0;
  const delivery = createDelivery({ schedule(fn, ms) { tasks.set(++seq, { fn, ms }); return seq; },
    clear(id) { tasks.delete(id); }, reduced: () => reduced });
  const row = { isConnected: true }, actions = { hidden: false };
  const bubbles = ['第一条原话。', '<script>第二条仍是原话。</script>', '第三条。'].map(textContent => ({ textContent, hidden: false }));
  const tick = () => { const [id, task] = tasks.entries().next().value; tasks.delete(id); task.fn(); };
  return { delivery, row, actions, bubbles, tasks, tick };
}
test('three bubbles appear serially without changing canonical content; actions appear last', () => {
  const f = fixture(), original = f.bubbles.map(b => b.textContent);
  f.delivery.present(f.row, f.bubbles, f.actions);
  assert.deepEqual(f.bubbles.map(b => b.hidden), [false, true, true]); assert(f.actions.hidden);
  assert.equal(f.tasks.size, 1); f.tick();
  assert.deepEqual(f.bubbles.map(b => b.hidden), [false, false, true]); assert(f.actions.hidden);
  f.tick(); assert(f.bubbles.every(b => !b.hidden)); assert.equal(f.actions.hidden, false);
  assert.deepEqual(f.bubbles.map(b => b.textContent), original); assert.equal(f.delivery.pending(), 0); assert.equal(f.tasks.size, 0);
});
test('history/role disposal clears scheduled delivery and cannot reveal a stale reply', () => {
  for (const change of ['cancel', 'disconnected', 'identity']) {
    const f = fixture(); let current = true;
    f.delivery.present(f.row, f.bubbles, f.actions, { current: () => current });
    if (change === 'cancel') f.delivery.cancelAll();
    else { if (change === 'disconnected') f.row.isConnected = false; else current = false; f.tick(); }
    assert.deepEqual(f.bubbles.map(b => b.hidden), [false, true, true]); assert.equal(f.tasks.size, 0); assert.equal(f.delivery.pending(), 0);
  }
});
test('background/page departure flushes existing content without another request; reduced motion needs no timer', () => {
  for (const reduced of [false, true]) {
    const f = fixture(reduced); f.delivery.present(f.row, f.bubbles, f.actions); f.delivery.flushAll();
    assert(f.bubbles.every(b => !b.hidden)); assert.equal(f.actions.hidden, false); assert.equal(f.tasks.size, 0); assert.equal(f.delivery.pending(), 0);
  }
});
test('bounded pacing does not scale to an unbounded wait', () => {
  assert.equal(delay(''), 1500); assert.equal(delay('字'.repeat(5000)), 3500); assert(delay('字'.repeat(50)) > 1500);
});
test('waiting bubble is accessible DOM text, without fabricated reasoning or HTML', () => {
  function node(tag) { return { tag, children: [], attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, append(...items) { this.children.push(...items); } }; }
  const list = node('list'), row = waiting({ createElement: node }, list, '<角色>');
  assert.equal(list.children[0], row); assert.equal(row.attrs['aria-busy'], 'true');
  const bubble = row.children[1].children[0];
  assert.equal(bubble.children[0].textContent, '正在回复'); assert.equal(bubble.children[1].children.length, 3);
  assert.equal(row.innerHTML, undefined); assert(!JSON.stringify(row).includes('正在分析你的心理'));
});
test('starting a new real send flushes previous delivery before changing history generation', async () => {
  const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  const start = source.indexOf('async function sendMessage('), end = source.indexOf('  state.busy = true;', start);
  const f = fixture(); let generation = 1;
  f.delivery.present(f.row, f.bubbles, f.actions, { current: () => generation === 1 });
  const state = { attachments: [] }, input = { value: '下一句' };
  const context = vm.createContext({ state, $: () => input, window: { whaleChatDelivery: f.delivery }, showToast() {} });
  vm.runInContext(source.slice(start, end) + '\n}', context);
  await context.sendMessage(); generation++;
  assert(f.bubbles.every(b => !b.hidden)); assert.equal(f.tasks.size, 0);
});
