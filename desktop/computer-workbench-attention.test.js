'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const { createWorkbenchAttention } = require('./computer-workbench-attention');
const { sliceBetween } = require('../scripts/test-slice.cjs');
function fixture({ minimized = false, top = false, focused = true, current = true } = {}) {
  const calls = []; let destroyed = false;
  const window = { isDestroyed: () => destroyed, isMinimized: () => minimized, isAlwaysOnTop: () => top,
    isFocused: () => focused, restore() { calls.push('restore'); minimized = false; }, show() { calls.push('show'); },
    moveTop() { calls.push('moveTop'); }, focus() { calls.push('focus'); },
    setAlwaysOnTop(value) { calls.push(['top', value]); top = value; }, flashFrame: value => calls.push(['flash', value]),
    webContents: { send: (...args) => calls.push(args) } };
  const controller = createWorkbenchAttention({ getWindow: () => window, current: () => current });
  return { controller, calls, window, destroy: () => { destroyed = true; }, top: () => top };
}
test('pending question restores and shows own workbench above the app, navigates once, clears topmost on answer', () => {
  const h = fixture({ minimized: true }); assert(h.controller.present('question', 'a'.repeat(48)));
  assert.equal(h.calls[0], 'restore'); assert(h.calls.includes('focus'));
  assert(h.calls.some(row => row[0] === 'navigate' && row[1] === 'computer'));
  const count = h.calls.length; h.controller.present('question', 'a'.repeat(48)); assert.equal(h.calls.length, count);
  assert.equal(h.top(), true); h.controller.clear('question'); assert.equal(h.top(), false);
  assert.equal(h.controller.diagnostics().pending, 0);
});
test('question/review leases share bounded presentation and retain original topmost preference', () => {
  for (const top of [false, true]) {
    const h = fixture({ top }); h.controller.present('question', 'a'.repeat(48)); h.controller.present('review', 'b'.repeat(48));
    h.controller.clear('question'); assert.equal(h.top(), true);
    h.controller.clear('review'); assert.equal(h.top(), top); assert.equal(h.controller.diagnostics().presenting, false);
  }
});
test('denied focus still shows a taskbar cue, invalid/stopped/destroyed presentations cause no window action', () => {
  const h = fixture({ focused: false }); assert(h.controller.present('question', 'a'.repeat(48)));
  assert(h.calls.some(row => row[0] === 'flash' && row[1] === true)); h.controller.dispose(); assert.equal(h.top(), false);
  for (const extra of [{ current: false }, {}]) {
    const h = fixture(extra); if (extra.current !== false) h.destroy();
    assert.equal(h.controller.present('question', 'a'.repeat(48)), false); assert.equal(h.calls.length, 0);
  }
  assert.equal(h.controller.present('other', 'a'.repeat(48)), false);
});
test('presentation errors cannot grant or leave permanent topmost, even when diagnostic sink throws', () => {
  const h = fixture(); h.window.focus = () => { throw Error('blocked'); };
  const controller = createWorkbenchAttention({ getWindow: () => h.window, current: () => true,
    onFailure: () => { throw Error('sink'); } });
  assert.equal(controller.present('question', 'a'.repeat(48)), false);
  assert.equal(h.top(), false); assert.equal(controller.diagnostics().pending, 0);
});
test('actual main question publication presents attention but preview never presents it', () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'), calls = [], send = [];
  const context = vm.createContext({ createComputerClarifications: options => options, normalizeClarification: () => {},
    require: () => ({ createWorkbenchAttention: () => ({ present: (...args) => calls.push(['present', ...args]),
      clear: kind => calls.push(['clear', kind]) }) }),
    mainWindow: { isDestroyed: () => false, webContents: { send: (...args) => send.push(args) } } });
  vm.runInContext(sliceBetween(source, "const { createWorkbenchAttention }", "const { createComputerActionReviews")
    + '\nglobalThis.publishQuestion=computerClarifications.publish;', context);
  context.publishQuestion({ ref: 'a'.repeat(48) }); context.publishQuestion(null);
  assert.deepEqual(calls, [['present', 'question', 'a'.repeat(48)], ['clear', 'question']]);
  assert.equal(send.length, 2);
  assert.doesNotMatch(source, /computerWorkbenchAttention\.present\('review', review\.ref\)/);
  assert.match(source, /computerWorkbenchAttention\.clear\('review'\)/);
});

test('actual main read-only preview callback cannot show, focus, flash or raise the workbench', () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'), calls = [], sent = []; let publish;
  const context = vm.createContext({ createComputerActionReviews: options => { publish = options.publish; return {}; },
    computerWorkbenchAttention: { present: () => calls.push('present'), clear: kind => calls.push(['clear', kind]) },
    pendingSubmitEvidence: null,
    mainWindow: { isDestroyed: () => false, isFocused: () => false, flashFrame: () => calls.push('flash'),
      show: () => calls.push('show'), focus: () => calls.push('focus'),
      webContents: { send: (...args) => sent.push(args) } } });
  vm.runInContext(sliceBetween(source, 'const computerActionReviews =', 'const { createComputerTaskTelemetry }'), context);
  publish({ ref: 'a'.repeat(48) }); assert.deepEqual(calls, []); assert.equal(sent.length, 2);
  publish(null); assert.deepEqual(calls, [['clear', 'review']]);
});
test('actual decoration callback does not revoke an unchanged target just because our own question took focus', () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  const start = source.indexOf('  onTargetChanged: native => {'), end = source.indexOf('\n});', start);
  const geometry = { x: 10, y: 20, width: 700, height: 500 }, calls = [];
  const context = vm.createContext({ computerTaskPreview: { clear() {} }, computerNativeDialogDepth: 0,
    activeComputerAssist: { questionWait: true, cancelled: false, windowLease: {},
      binding: { windowRect: geometry, clientRect: geometry, dpi: 96 }, session: { get: () => ({ status: 'active' }) } },
    sameRect: (a, b) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b),
    refreshComputerWindowLease: () => calls.push('refresh'), cancelComputerAssist: () => calls.push('cancel'),
    pauseComputerAssist: () => calls.push('pause') });
  vm.runInContext('globalThis.changed=({' + source.slice(start, end) + '}).onTargetChanged;', context);
  const native = { alive: true, visible: true, locked: false, foreground: false, dpi: 96, windowRect: geometry, clientRect: geometry };
  context.changed(native); assert.equal(calls.length, 0);
  context.activeComputerAssist.questionWait = false; context.activeComputerAssist.reviewWait = true;
  context.changed(native); assert.equal(calls.length, 0);
  context.changed({ ...native, locked: true }); assert.deepEqual(calls, ['cancel']); calls.length = 0;
  context.changed({ ...native, windowRect: { ...geometry, x: 40 } }); assert.deepEqual(calls, ['refresh']); calls.length = 0;
  context.activeComputerAssist.reviewWait = false;
  context.changed(native); assert.deepEqual(calls, ['refresh']);
});
