'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { restoreComposer, install } = require('../ui/chat-interactions');

function composer(value = '') {
  const frames = [], changed = [], body = {}, button = {}, document = { body, activeElement: button };
  let scope = 'whale|hybrid', blocked = false;
  const input = { value, disabled: false, readOnly: false, isConnected: true,
    focus() { document.activeElement = this; },
    setSelectionRange(start, end) { this.selection = [start, end]; } };
  return { document, input, frames, changed, button,
    options: { input, text: '撤回原文', document, scope, origin: button, currentScope: () => scope,
      blocked: () => blocked, changed: text => changed.push(text), schedule: fn => frames.push(fn) },
    scope: value => { scope = value; }, block: () => { blocked = true; } };
}

test('re-edit restores text and caret without a confirmation or automatic send', () => {
  const f = composer();
  assert.equal(restoreComposer(f.options), true);
  assert.equal(f.input.value, '撤回原文');
  assert.equal(f.document.activeElement, f.input);
  assert.deepEqual(f.input.selection, [4, 4]);
  // Simulate a late menu/click focus restoration, then the scheduled repair.
  f.document.activeElement = f.document.body; f.frames.shift()();
  assert.equal(f.document.activeElement, f.input);
  assert.deepEqual(f.changed, ['撤回原文']);
});

test('existing draft survives re-edit, repeats do not duplicate it, draft keeps batching paused', () => {
  const f = composer('未发草稿');
  restoreComposer(f.options); restoreComposer(f.options);
  assert.equal(f.input.value, '未发草稿\n撤回原文');
  assert(f.changed.every(value => value === f.input.value));
  assert.deepEqual(f.input.selection, [9, 9]);
});

test('deferred focus never steals another control, a new draft, or another role', () => {
  for (const change of [f => { f.document.activeElement = {}; }, f => { f.input.value = '用户继续输入'; },
    f => f.scope('cat|hybrid'), f => f.block(), f => { f.input.isConnected = false; },
    f => { f.input.disabled = true; }, f => { f.input.readOnly = true; }]) {
    const f = composer(); restoreComposer(f.options); change(f);
    const before = f.document.activeElement; f.frames.shift()();
    assert.equal(f.document.activeElement, before);
  }
});

test('disabled, busy, wrong-role and disconnected composer are unchanged', () => {
  for (const change of [f => f.block(), f => f.scope('cat|hybrid'),
    f => { f.input.disabled = true; }, f => { f.input.readOnly = true; }, f => { f.input.isConnected = false; }]) {
    const f = composer('原草稿'); change(f);
    assert.equal(restoreComposer(f.options), false);
    assert.equal(f.input.value, '原草稿'); assert.equal(f.changed.length, 0); assert.equal(f.frames.length, 0);
  }
});

function recalledFixture() {
  const elements = [], row = { isConnected: true, dataset: {}, replaceChildren() {}, append() {} };
  const document = { createElement() { const x = { addEventListener(_, fn) { this.click = fn; } }; elements.push(x); return x; } };
  let scope = 'whale', calls = 0, finish, busy = false;
  const edits = [];
  const ui = install({ document, currentScope: () => scope, busy: () => busy, toast() {},
    edit: (...args) => edits.push(args), recall: () => { calls++; return new Promise(r => { finish = r; }); } });
  ui.recalled(row, 'whale', 'owned-id');
  return { button: elements[1], edits, calls: () => calls, finish: value => finish(value),
    scope: value => { scope = value; }, block: () => { busy = true; } };
}

test('double re-edit during old-text lookup performs one lookup and retains the clicked scope', async () => {
  const f = recalledFixture(), pending = f.button.click();
  await f.button.click(); assert.equal(f.calls(), 1);
  f.finish({ ok: true, edit_text: '原话' }); await pending;
  assert.deepEqual(f.edits, [['原话', 'whale', f.button]]);
});

test('late old-text lookup cannot fill a newly selected role or an occupied composer', async () => {
  for (const change of [f => f.scope('cat'), f => f.block()]) {
    const f = recalledFixture(), pending = f.button.click(); change(f);
    f.finish({ ok: true, edit_text: '原话' }); await pending;
    assert.equal(f.edits.length, 0);
  }
});
