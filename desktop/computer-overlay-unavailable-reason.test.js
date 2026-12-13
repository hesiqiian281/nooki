'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { EventEmitter } = require('node:events');
const { createComputerOverlay } = require('./computer-overlay');
const { sliceBetween, sliceBetweenAfter } = require('../scripts/test-slice.cjs');

// 真机 run 23dc606c5479：跨屏重锚成功 2.1 秒后只剩一句 decoration_unavailable，
// 五个触发点在 desktop.log 里长得一模一样，现场无法分辨是哪一处。下面的形状断言全部从
// 真实源码切片，锚点找不到由 sliceBetween 直接抛错（静默切成空串的断言比红色更危险）。
const source = fs.readFileSync(require.resolve('./computer-overlay'), 'utf8');
// 一个源码行（到行尾为止，含锚点本身）；锚点找不到时 sliceBetweenAfter 直接抛错。
const line = anchor => sliceBetweenAfter(source, anchor, '\n');

const triggers = [
  ['catch { if (current === row) reportUnavailable', 'render_failed'],
  ["window.webContents.on('render-process-gone'", 'render_process_gone'],
  ["window.on('closed'", 'window_closed'],
  ["window.on('focus'", 'overlay_focused'],
  ['onFailure: () => {', 'watch_failed'],
];

test('each unavailable trigger names its own reason on its own source line', () => {
  for (const [anchor, reason] of triggers) {
    const text = line(anchor);
    assert.ok(text.includes("reportUnavailable('" + reason + "')"), reason + ' 必须带着自己的 reason 调用: ' + text);
    assert.ok(!text.includes('dispose()'), reason + ' 只能走 reportUnavailable，不许自己再 dispose 一次: ' + text);
  }
  // 五个值互不相同，也不再有任何一处绕过 reportUnavailable 直接调 onUnavailable。
  const reasons = [...source.matchAll(/reportUnavailable\('([a-z_]+)'\)/g)].map(match => match[1]);
  assert.deepEqual(reasons.slice().sort(), ['overlay_focused', 'render_failed', 'render_process_gone', 'watch_failed', 'window_closed']);
  assert.equal(new Set(reasons).size, 5, '两个触发点写成同一个 reason 时，真机日志又会分不清');
  assert.equal((source.match(/onUnavailable\?\.\(\)/g) || []).length, 1, 'onUnavailable 只许从 reportUnavailable 里调用一次');
});

test('reportUnavailable logs one grep-able line before dispose and onUnavailable', () => {
  const body = sliceBetween(source, '  function reportUnavailable(reason) {', '\n  function render()');
  assert.ok(body.includes("'Computer decoration unavailable reason=' + field(reason)"), 'reason 必须紧跟固定前缀，便于 grep');
  assert.ok(body.includes("'; phase=' + field(row?.phase ?? 'unknown')"), 'phase 取 row.phase，缺失写 unknown');
  assert.ok(body.includes("'; dpi=' + field(row?.binding?.dpi ?? 'unknown') + '->' + field(row?.native?.dpi ?? 'unknown')"), 'dpi 左边绑定值、右边实测值');
  assert.ok(body.includes("'; alive=' + field(row?.native ? (row.native.alive ? '1' : '0') : 'unknown')"), 'alive 只有 0/1/unknown');
  // 换行绝不能被值带进日志：先 String() 压平控制字符，再截断到 64 字符。
  assert.match(body, /String\(value\)\.replace\(\/\[.*?\]\+\/g, ' '\)\.slice\(0, 64\)/, '值必须先 String() 再压平换行并截断到 64 字符');
  // 行为不变：先 dispose 再 onUnavailable，且全程不碰 lastFailure。
  assert.ok(body.indexOf('dispose();') > 0 && body.indexOf('dispose();') < body.indexOf('deps.onUnavailable?.()'), 'dispose 必须先于 onUnavailable');
  assert.ok(!body.includes('lastFailure'), '暂停理由不许改写 failureReason() 的返回值');
});

test('start() refusals keep their bare return path and never report unavailable', () => {
  const quiet = [
    ['if (current !== row || !loaded) { lastFailure', '\n      row.watch = deps.watchTarget'],
    ["if (current !== row) { lastFailure = 'overlay_superseded'", '\n      const observed'],
    ["lastFailure = current !== row ? 'overlay_superseded' : 'target_unavailable'", '\n      }'],
    ['if (layoutFailure) { lastFailure', '\n'],
    ["catch { lastFailure = 'overlay_init_failed'", '\n'],
  ];
  for (const [from, to] of quiet) {
    const text = sliceBetweenAfter(source, from, to);
    assert.ok(text.includes('return false'), '每条拒绝路径仍然以 false 收场: ' + text);
    assert.ok(!text.includes('reportUnavailable'), '这条路径不是 onUnavailable 触发点，不许顺手报 unavailable: ' + text);
  }
});

const binding = { sourceId: 'window:25:0', processId: 25, title: 'Fixture', dpi: 96,
  windowRect: { x: 100, y: 100, width: 400, height: 300 }, clientRect: { x: 100, y: 130, width: 400, height: 270 } };
const native = { alive: true, visible: true, foreground: true, locked: false, windowRect: binding.windowRect, clientRect: binding.clientRect, dpi: 96 };

function harness({ emitState = true, prepare } = {}) {
  const lines = [], calls = [], rows = [];
  class OverlayWindow extends EventEmitter {
    constructor() { super(); this.destroyed = false; this.visible = false;
      this.webContents = new EventEmitter(); this.webContents.send = () => {};
      this.webContents.setWindowOpenHandler = () => {}; }
    isDestroyed() { return this.destroyed; } isVisible() { return this.visible; }
    setIgnoreMouseEvents() {} setFocusable() {} setContentProtection() {} setMenu() {} setBounds() {}
    showInactive() { this.visible = true; } hide() { this.visible = false; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    async loadFile() {}
  }
  const deps = { createWindow: () => { const row = new OverlayWindow(); prepare?.(row); rows.push(row); return row; },
    toDipRect: rect => rect, toPhysicalRect: rect => rect,
    workArea: () => ({ x: 0, y: 0, width: 1600, height: 900 }), wait: async () => {},
    log: (...args) => lines.push(args.join(' ')),
    watchTarget: (_binding, _deadline, callbacks) => { if (emitState) callbacks.onState({ ...native });
      return { ready: Promise.resolve(true), stop() {} }; },
    onUnavailable: () => calls.push({ windows: overlay.windows().length }) };
  const overlay = createComputerOverlay(deps);
  return { overlay, lines, calls, rows };
}

test('a focused decoration reports overlay_focused as one whole line before the pause', async () => {
  const h = harness();
  assert.equal(await h.overlay.start(binding, Date.now() + 60000), true);
  h.rows[0].emit('focus');
  assert.equal(h.lines.length, 1, '一次触发只写一行');
  assert.equal(h.lines[0], 'Computer decoration unavailable reason=overlay_focused; phase=observing; dpi=96->96; alive=1');
  assert.doesNotMatch(h.lines[0], /[\r\n]/);
  assert.deepEqual(h.calls, [{ windows: 0 }], 'onUnavailable 必须看到已经 dispose 完的 overlay');
  assert.equal(h.overlay.windows().length, 0);
  assert.equal(h.overlay.failureReason(), '', '这条路径不碰 lastFailure');
  h.rows[0].emit('focus');
  assert.equal(h.lines.length, 1, '同一行不会重复上报');
});

test('a window closed before the first state still names window_closed and marks unknowns', async () => {
  let resolveLoad;
  const h = harness({ emitState: false, prepare: row => { row.loadFile = () => new Promise(resolve => { resolveLoad = resolve; }); } });
  const starting = h.overlay.start(binding, Date.now() + 60000);
  h.rows[0].emit('closed');
  assert.deepEqual(h.lines, ['Computer decoration unavailable reason=window_closed; phase=observing; dpi=96->unknown; alive=unknown']);
  assert.deepEqual(h.calls, [{ windows: 0 }]);
  resolveLoad();
  assert.equal(await starting, false);
  assert.equal(h.overlay.failureReason(), 'overlay_superseded', 'lastFailure 语义保持原样');
});

test('values are stringified flattened and cut at 64 characters so one trigger stays one line', async () => {
  const noisy = { ...binding, dpi: '96\r\ninjected ' + 'x'.repeat(80) };
  const h = harness();
  assert.equal(await h.overlay.start(noisy, Date.now() + 60000), true);
  h.rows[0].emit('focus');
  assert.equal(h.lines.length, 1);
  assert.doesNotMatch(h.lines[0], /[\r\n]/, '值里的换行会把一行日志拆成两行');
  assert.match(h.lines[0], /^Computer decoration unavailable reason=overlay_focused; phase=observing; dpi=96 injected x{52}->96; alive=1$/);
});
