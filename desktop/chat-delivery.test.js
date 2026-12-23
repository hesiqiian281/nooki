'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createDelivery, createStreamSplitter, waiting, delay, popFromRect } = require('../ui/chat-delivery');
function fixture(reduced = false) {
  const tasks = new Map(); let seq = 0;
  const delivery = createDelivery({ schedule(fn, ms) { tasks.set(++seq, { fn, ms }); return seq; },
    clear(id) { tasks.delete(id); }, reduced: () => reduced });
  const row = { isConnected: true }, actions = { hidden: false };
  const bubbles = ['第一条原话。', '<script>第二条仍是原话。</script>', '第三条。'].map(textContent => ({ textContent, hidden: false }));
  const tick = () => { const [id, task] = tasks.entries().next().value; tasks.delete(id); task.fn(); };
  return { delivery, row, actions, bubbles, tasks, tick };
}
function domFixture(reduced = false) {
  const tasks = new Map(); let seq = 0;
  const delivery = createDelivery({ schedule(fn, ms) { tasks.set(++seq, { fn, ms }); return seq; },
    clear(id) { tasks.delete(id); }, reduced: () => reduced });
  const createElement = (tag) => {
    const classes = new Set();
    const vars = {};
    const el = {
      tag, children: [], attrs: {}, parentNode: null, hidden: false, textContent: '', isConnected: true,
      className: '',
      classList: {
        add(...names) { names.forEach(n => classes.add(n)); },
        remove(...names) { names.forEach(n => classes.delete(n)); },
        contains(name) { return classes.has(name); },
      },
      style: {
        setProperty(k, v) { vars[k] = v; },
        getPropertyValue(k) { return vars[k] || ''; },
      },
      setAttribute(k, v) { this.attrs[k] = v; },
      append(...items) {
        for (const item of items) { item.parentNode = this; this.children.push(item); }
      },
      insertBefore(item, ref) {
        item.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, item);
        else this.children.push(item);
      },
      remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        this.parentNode = null;
      },
      getBoundingClientRect() {
        if (this.className.includes('is-continuation')) return { width: 56, height: 36 };
        return { width: 240, height: 52 };
      },
    };
    return el;
  };
  const doc = { createElement };
  const row = createElement('article'); row.ownerDocument = doc;
  const wrap = createElement('div'); wrap.ownerDocument = doc;
  const bubbles = ['第一句。', '第二句。', '第三句。'].map(t => {
    const b = createElement('div'); b.ownerDocument = doc; b.className = 'bubble'; b.textContent = t; return b;
  });
  const actions = createElement('div'); actions.ownerDocument = doc;
  wrap.append(...bubbles, actions);
  row.append(wrap);
  const tick = () => { const [id, task] = tasks.entries().next().value; tasks.delete(id); task.fn(); };
  return { delivery, row, wrap, bubbles, actions, tasks, tick };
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
test('continuation typing pill sits between sequential bubbles, morphs scale vars, and cleans up on finish/cancel/flush', () => {
  const f = domFixture();
  f.delivery.present(f.row, f.bubbles, f.actions, { fromRect: { width: 114, height: 42 } });
  assert.equal(f.bubbles[0].classList.contains('bubble-arriving'), true);
  assert.notEqual(f.bubbles[0].style.getPropertyValue('--pop-sx'), '');
  assert.notEqual(f.bubbles[0].style.getPropertyValue('--pop-sy'), '');
  const cont1 = f.wrap.children.find(c => c.className.includes('is-continuation'));
  assert(cont1, 'continuation typing pill should be inserted before bubble 2');
  assert.equal(f.wrap.children.indexOf(cont1), 1);
  f.tick();
  assert.equal(f.bubbles[1].hidden, false);
  assert.equal(f.bubbles[1].classList.contains('bubble-arriving'), true);
  const cont2 = f.wrap.children.find(c => c.className.includes('is-continuation'));
  assert(cont2 && cont2 !== cont1, 'continuation pill should advance before bubble 3');
  assert.equal(f.wrap.children.indexOf(cont2), 2);
  f.tick();
  assert.equal(f.wrap.children.some(c => c.className.includes('is-continuation')), false);
  assert.equal(f.actions.hidden, false);
  assert.equal(f.actions.classList.contains('actions-arriving'), true);

  // Also ensure flushAll and cancelAll always remove any pending continuation pill.
  for (const mode of ['flush', 'cancel']) {
    const g = domFixture();
    g.delivery.present(g.row, g.bubbles, g.actions);
    assert.equal(g.wrap.children.some(c => c.className.includes('is-continuation')), true);
    if (mode === 'flush') g.delivery.flushAll(); else g.delivery.cancelAll();
    assert.equal(g.wrap.children.some(c => c.className.includes('is-continuation')), false);
  }
});
test('popFromRect computes bounded harmonious scale factors from typing-box dimensions', () => {
  const vars = {}, classes = new Set();
  const bubble = {
    style: { setProperty(k, v) { vars[k] = v; } },
    classList: { add(c) { classes.add(c); }, remove(c) { classes.delete(c); } },
    getBoundingClientRect: () => ({ width: 400, height: 60 }),
  };
  popFromRect(bubble, { width: 112, height: 42 });
  const sx = Number(vars['--pop-sx']), sy = Number(vars['--pop-sy']);
  assert(sx >= 0.58 && sx <= 0.88, `sx out of bounds: ${sx}`);
  assert(sy >= 0.66 && sy <= 0.90, `sy out of bounds: ${sy}`);
  assert(Math.abs(sx - sy) <= 0.141, `aspect delta too large: ${sx} vs ${sy}`);
  assert(classes.has('bubble-arriving'));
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
test('snappy bounded pacing scales moderately with length without feeling sluggish', () => {
  assert.equal(delay(''), 420);
  assert.equal(delay('字'.repeat(5000)), 1150);
  const mid = delay('字'.repeat(25));
  assert(mid > 420 && mid < 1150, `unexpected mid delay: ${mid}`);
});
test('waiting bubble is accessible DOM text, without fabricated reasoning or HTML', () => {
  function node(tag) { return { tag, children: [], attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, append(...items) { this.children.push(...items); } }; }
  const list = node('list'), row = waiting({ createElement: node }, list, '<角色>');
  assert.equal(list.children[0], row); assert.equal(row.attrs['aria-busy'], 'true');
  const bubble = row.children[1].children[0];
  assert.equal(bubble.children[0].textContent, '正在回复'); assert.equal(bubble.children[1].children.length, 3);
  assert.equal(row.innerHTML, undefined); assert(!JSON.stringify(row).includes('正在分析你的心理'));
});
test('shouldRevealLiveStream holds casual splittable replies and reveals structured/long/work replies immediately', () => {
  const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  const start = source.indexOf('function shouldRevealLiveStream('), end = source.indexOf('function pulseSendButton(', start);
  let splitEnabled = true;
  const ctx = vm.createContext({ isChatBubbleSplitEnabled: () => splitEnabled });
  vm.runInContext(source.slice(start, end), ctx);
  assert.equal(ctx.shouldRevealLiveStream('第一句。第二句。', 'companion'), false);
  assert.equal(ctx.shouldRevealLiveStream('第一句\n\n第二句', 'hybrid'), false);
  assert.equal(ctx.shouldRevealLiveStream('第一段很正常。\n\n' + '字'.repeat(340), 'hybrid'), false);
  assert.equal(ctx.shouldRevealLiveStream('第一句。', 'work'), true);
  assert.equal(ctx.shouldRevealLiveStream('```js\nconsole.log(1)\n```', 'hybrid'), true);
  assert.equal(ctx.shouldRevealLiveStream('- 第一条\n- 第二条', 'companion'), true);
  assert.equal(ctx.shouldRevealLiveStream('字'.repeat(286), 'companion'), true);
  assert.equal(ctx.shouldRevealLiveStream('嗯\n\n' + '字'.repeat(286), 'companion'), true);
  assert.equal(ctx.shouldRevealLiveStream('第一段正常。\n\n' + '字'.repeat(600), 'companion'), true);
  splitEnabled = false;
  assert.equal(ctx.shouldRevealLiveStream('短句', 'companion'), true);
});
test('createStreamSplitter pops paragraphs progressively up to 2 live bubbles and holds bubble 3 for done', () => {
  const committed = [], fallbacks = [], updates = [];
  let clock = 1000;
  const splitter = createStreamSplitter({
    now: () => clock,
    minGapMs: 360,
    onCommitBubble: (text, idx) => committed.push({ text, idx }),
    onFallbackLive: (text, count) => fallbacks.push({ text, count }),
    onLiveUpdate: (text, count) => updates.push({ text, count }),
  });
  splitter.feed('第一段先说结论。');
  assert.equal(committed.length, 0);
  splitter.feed('\n\n第二段');
  assert.equal(committed.length, 0);
  splitter.feed('继续解释原因。\n\n');
  assert.deepEqual(committed, [{ text: '第一段先说结论。', idx: 0 }]);
  clock += 400;
  splitter.feed('第三段给出建议。');
  assert.deepEqual(committed, [
    { text: '第一段先说结论。', idx: 0 },
    { text: '第二段继续解释原因。', idx: 1 },
  ]);
  splitter.feed('\n\n第四段并入结尾。');
  assert.equal(committed.length, 2);
  assert.deepEqual(splitter.committedParts(), ['第一段先说结论。', '第二段继续解释原因。']);
  assert.equal(splitter.isLiveFallback(), false);
  assert.equal(fallbacks.length, 0);
  assert.equal(updates.length, 0);
});
test('createStreamSplitter throttles burst chunks with minGapMs and dispose cancels timers cleanly', () => {
  const timers = new Map(); let seq = 0; let clock = 2000;
  const committed = [];
  const splitter = createStreamSplitter({
    now: () => clock,
    minGapMs: 360,
    schedule: (fn, ms) => { timers.set(++seq, { fn, ms }); return seq; },
    clear: (id) => { timers.delete(id); },
    onCommitBubble: (text, idx) => committed.push({ text, idx }),
  });
  splitter.feed('第一段够长了。\n\n第二段也已经写完啦。\n\n第三段开头也来了。');
  assert.equal(committed.length, 1);
  assert.equal(timers.size, 1);
  const firstTimer = timers.entries().next().value;
  assert.equal(firstTimer[1].ms, 360);
  clock += 360;
  timers.delete(firstTimer[0]);
  firstTimer[1].fn();
  assert.equal(committed.length, 2);
  assert.equal(timers.size, 0);

  const timers2 = new Map(); let seq2 = 0;
  const committed2 = [];
  const splitter2 = createStreamSplitter({
    now: () => clock,
    minGapMs: 360,
    schedule: (fn, ms) => { timers2.set(++seq2, { fn, ms }); return seq2; },
    clear: (id) => { timers2.delete(id); },
    onCommitBubble: (text, idx) => committed2.push({ text, idx }),
  });
  splitter2.feed('第一段够长了。\n\n第二段也已经写完啦。\n\n第三段开头也来了。');
  assert.equal(committed2.length, 1);
  assert.equal(timers2.size, 1);
  splitter2.dispose();
  assert.equal(timers2.size, 0);
  assert.deepEqual(splitter2.committedParts(), ['第一段够长了。']);
});
test('createStreamSplitter bails out to live fallback on structured content, >600 chars, or short first paragraph', () => {
  for (const sample of ['说明\n\n```js\nalert(1)\n```', '说明\n\n- 条目一', '看这里 https://example.com', '嗯\n\n' + '字'.repeat(290), '第一段正常。\n\n' + '字'.repeat(600)]) {
    const committed = [], fallbacks = [], updates = [];
    const splitter = createStreamSplitter({
      minGapMs: 0,
      onCommitBubble: (text, idx) => committed.push({ text, idx }),
      onFallbackLive: (text, count) => fallbacks.push({ text, count }),
      onLiveUpdate: (text, count) => updates.push({ text, count }),
    });
    splitter.feed(sample);
    assert.equal(committed.length, 0, `should not commit before bailout: ${sample.slice(0, 16)}`);
    assert.equal(fallbacks.length, 1);
    assert.equal(fallbacks[0].count, 0);
    assert.equal(splitter.isLiveFallback(), true);
    splitter.feed('追加');
    assert.equal(updates.length, 1);
  }

  // Bailout AFTER bubble #1 has already committed keeps bubble #1 and streams only the tail.
  const committed = [], fallbacks = [];
  const splitter = createStreamSplitter({
    minGapMs: 0,
    onCommitBubble: (text, idx) => committed.push({ text, idx }),
    onFallbackLive: (text, count) => fallbacks.push({ text, count }),
  });
  splitter.feed('第一段纯聊天没问题。\n\n第二段正常开头先说一句');
  assert.deepEqual(committed, [{ text: '第一段纯聊天没问题。', idx: 0 }]);
  splitter.feed('\n\n- 突然列清单');
  assert.equal(fallbacks.length, 1);
  assert.equal(fallbacks[0].count, 1);
  assert.equal(fallbacks[0].text, '第二段正常开头先说一句\n\n- 突然列清单');
});
test('createStreamSplitter ignores leading blank newlines safely', () => {
  const committed = [];
  const splitter = createStreamSplitter({
    minGapMs: 0,
    onCommitBubble: (text, idx) => committed.push({ text, idx }),
  });
  splitter.feed('\n\n第一段正常内容\n\n第二段正常内容');
  assert.deepEqual(committed, [{ text: '第一段正常内容', idx: 0 }]);
});
test('present handles alreadyShownCount and initialDelayMs with steady continuation pill', () => {
  // alreadyShownCount: 2 leaves bubbles 0 & 1 untouched and pops bubble 2 synchronously
  const f = domFixture();
  f.delivery.present(f.row, f.bubbles, f.actions, { alreadyShownCount: 2, fromRect: { width: 56, height: 36 } });
  assert.equal(f.bubbles[0].classList.contains('bubble-arriving'), false);
  assert.equal(f.bubbles[1].classList.contains('bubble-arriving'), false);
  assert.equal(f.bubbles[2].classList.contains('bubble-arriving'), true);
  assert.notEqual(f.bubbles[2].style.getPropertyValue('--pop-sx'), '');
  assert.equal(f.actions.hidden, false);
  assert.equal(f.tasks.size, 0);

  // alreadyShownCount: 1 with initialDelayMs: 220 mounts steady pill before bubble 1
  const g = domFixture();
  g.delivery.present(g.row, g.bubbles, g.actions, { alreadyShownCount: 1, initialDelayMs: 220 });
  assert.equal(g.bubbles[0].classList.contains('bubble-arriving'), false);
  assert.equal(g.bubbles[1].hidden, true);
  assert.equal(g.bubbles[2].hidden, true);
  assert.equal(g.actions.hidden, true);
  const steadyPill = g.wrap.children.find(c => c.className.includes('is-continuation'));
  assert(steadyPill && steadyPill.className.includes('is-steady'), 'should mount steady continuation pill');
  assert.equal(g.wrap.children.indexOf(steadyPill), 1);
  assert.equal(g.tasks.entries().next().value[1].ms, 220);
  g.tick();
  assert.equal(g.bubbles[1].hidden, false);
  assert.equal(g.bubbles[1].classList.contains('bubble-arriving'), true);
  assert.equal(g.bubbles[2].hidden, true);
  const nextPill = g.wrap.children.find(c => c.className.includes('is-continuation'));
  assert(nextPill && !nextPill.className.includes('is-steady'), 'subsequent pill should use normal entrance');
  g.tick();
  assert.equal(g.bubbles[2].hidden, false);
  assert.equal(g.actions.hidden, false);
  assert.equal(g.wrap.children.some(c => c.className.includes('is-continuation')), false);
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
