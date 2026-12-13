'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');

function fixture() {
  const timers = new Map(), writes = [], listeners = target => {
    target.events = {};
    target.addEventListener = (name, fn) => (target.events[name] ||= []).push(fn);
    target.fire = (name, event = {}) => { for (const fn of target.events[name] || []) fn(event); };
    return target;
  };
  const classes = () => { const set = new Set(); return { add: x => set.add(x), remove: x => set.delete(x) }; };
  const group = listeners({ dataset: { orderGroup: 'daily' }, children: [], classList: classes() });
  group.getBoundingClientRect = () => ({ top: 0, bottom: 150, left: 0, right: 200 });
  group.append = node => { group.children.splice(group.children.indexOf(node), 1); group.children.push(node); };
  for (const id of ['chat', 'memory', 'pet']) {
    const node = { tagName: 'BUTTON', dataset: { page: id }, style: {}, classList: classes(), parentNode: group,
      isConnected: true, closest() { return this; }, setAttribute() {}, focus() {}, setPointerCapture() {}, hasPointerCapture: () => false };
    node.getBoundingClientRect = () => {
      const offset = Number(/translateY\(([-.\d]+)px\)/.exec(node.style.transform || '')?.[1] || 0);
      const top = group.children.indexOf(node) * 50 + offset;
      return { top, bottom: top + 50, height: 50, left: 0, right: 200 };
    };
    node.animate = frames => { node.frames = frames; return { cancel() {} }; };
    group.children.push(node);
  }
  const document = listeners({ querySelectorAll: () => [group] });
  const window = listeners({ setTimeout(fn, delay) { const id = timers.size + 1; timers.set(id, { fn, delay }); return id; },
    clearTimeout: id => timers.delete(id), matchMedia: () => ({ matches: false }) });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../ui/sidebar-order.js'), 'utf8'), { window });
  const host = window.whaleSidebarOrder.install({ document, storage: { getItem: () => null, setItem: (_, value) => writes.push(value) } });
  const event = (node, y, pointerId = 7) => ({ target: node, button: 0, pointerId, clientX: 50, clientY: y,
    preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } });
  const hold = () => { for (const [id, timer] of [...timers]) if (timer.delay === 450) { timers.delete(id); timer.fn(); } };
  return { group, document, window, host, event, hold, writes, order: () => group.children.map(n => n.dataset.page) };
}

test('middle drag up/down commits once; drop animation starts at visible preview, not original slot', () => {
  for (const [y, expected] of [[40, ['memory', 'chat', 'pet']], [110, ['chat', 'pet', 'memory']]]) {
    const f = fixture(), middle = f.group.children[1];
    f.group.fire('pointerdown', f.event(middle, 75)); f.hold();
    f.document.fire('pointermove', f.event(middle, y));
    const visible = middle.getBoundingClientRect().top;
    assert.deepEqual(f.order(), ['chat', 'memory', 'pet'], 'capture keeps DOM stable while dragging');
    f.document.fire('pointerup', f.event(middle, y));
    assert.deepEqual(f.order(), expected); assert.equal(f.writes.length, 1);
    const finalTop = middle.getBoundingClientRect().top;
    assert.equal(middle.frames[0].transform, `translateY(${visible - finalTop}px)`);
  }
});

test('ordinary click, hold without movement and foreign pointer release never persist order', () => {
  const f = fixture(), node = f.group.children[1];
  f.group.fire('pointerdown', f.event(node, 75));
  f.document.fire('pointerup', f.event(node, 75)); f.hold();
  assert.equal(f.writes.length, 0);
  f.group.fire('pointerdown', f.event(node, 75)); f.hold();
  f.document.fire('pointermove', f.event(node, 140));
  f.document.fire('pointerup', f.event(node, 140, 9)); assert.equal(f.writes.length, 0);
  f.document.fire('keydown', { key: 'Escape' }); assert.equal(f.writes.length, 0);
  assert.deepEqual(f.order(), ['chat', 'memory', 'pet']);
});

test('release before hold outside group clears timer; cancelled drag never leaks a delayed commit', () => {
  const f = fixture(), node = f.group.children[0];
  f.group.fire('pointerdown', f.event(node, 25));
  f.document.fire('pointerup', f.event(node, 250)); f.hold();
  f.document.fire('pointermove', f.event(node, 140));
  assert.equal(node.style.transform, undefined); assert.equal(f.writes.length, 0);
});

test('refresh during drag keeps capture and plain refresh never replays an animation', () => {
  const f = fixture(), node = f.group.children[1];
  f.group.fire('pointerdown', f.event(node, 75)); f.hold();
  f.document.fire('pointermove', f.event(node, 140)); f.host.refresh();
  f.document.fire('pointerup', f.event(node, 140));
  assert.deepEqual(f.order(), ['chat', 'pet', 'memory']);
  const frames = node.frames; f.host.refresh(); assert.equal(node.frames, frames);
});

test('post-drag synthetic click is swallowed before it can select another persona', () => {
  const f = fixture(), node = f.group.children[1];
  f.group.fire('pointerdown', f.event(node, 75)); f.hold();
  f.document.fire('pointermove', f.event(node, 140)); f.document.fire('pointerup', f.event(node, 140));
  const click = f.event(f.group, 140); f.document.fire('click', click);
  assert.equal(click.prevented, true); assert.equal(click.stopped, true);
  const normal = f.event(node, 25); f.document.fire('click', normal); assert.equal(normal.prevented, undefined);
});
