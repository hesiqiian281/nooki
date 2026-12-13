'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { showComputerNativeConfirmation } = require('./computer-native-confirmation');
function fixture() {
  const events = [], owner = new EventEmitter(), abort = new AbortController(); let destroyed = false, live = true;
  Object.assign(owner, { loadURL: async url => { assert.match(url, /^data:text\/html/); events.push('load'); },
    setAlwaysOnTop: value => events.push('top:' + value), show: () => events.push('show'), moveTop: () => events.push('raise'),
    focus: () => events.push('focus'), hide: () => events.push('hide'), isDestroyed: () => destroyed,
    destroy: () => { if (!destroyed) { destroyed = true; events.push('destroy'); owner.emit('closed'); } } });
  return { events, owner, abort, stop: () => { live = false; }, deps: {
    current: () => live, createOwner: config => { assert.equal(config.show, false); assert.equal(config.alwaysOnTop, true);
      assert.equal(config.webPreferences.nodeIntegration, false); assert.equal(config.webPreferences.sandbox, true); return owner; } } };
}
test('confirmation has a small temporary topmost owner, native default-refuse is sole approval, owner closes before return', async () => {
  for (const response of [0, 1, 2, null]) {
    const h = fixture();
    h.deps.showMessageBox = async (owner, options) => {
      assert.equal(owner, h.owner); assert.equal(options.defaultId, 0); assert.equal(options.cancelId, 0);
      assert.deepEqual(h.events, ['load', 'top:true', 'show', 'raise', 'focus']); h.events.push('dialog'); return { response };
    };
    const answer = await showComputerNativeConfirmation(h.deps, { signal: h.abort.signal, defaultId: 1, cancelId: 1 });
    assert.equal(answer.response, response === 1 ? 1 : 0);
    assert.deepEqual(h.events.slice(-3), ['dialog', 'hide', 'destroy']);
  }
});
test('abort, owner close, or task change during native wait cannot return a late positive response', async () => {
  for (const mode of ['abort', 'close', 'stale', 'close-throws']) {
    const h = fixture(); h.deps.showMessageBox = async (_owner, options) => {
      if (mode === 'abort') h.abort.abort(); else if (mode.startsWith('close')) h.owner.destroy(); else h.stop();
      if (mode !== 'stale') assert.equal(options.signal.aborted, true);
      if (mode === 'close-throws') throw Error('native aborted after owner closed');
      return { response: 1 };
    };
    assert.equal((await showComputerNativeConfirmation(h.deps, { signal: h.abort.signal })).response, 0);
    assert.equal(h.owner.isDestroyed(), true);
  }
});
test('stale entry and cancellation during owner loading never open native approval', async () => {
  for (const mode of ['stale', 'aborted', 'loading']) {
    const h = fixture(); let calls = 0;
    if (mode === 'stale') h.stop(); if (mode === 'aborted') h.abort.abort();
    if (mode === 'loading') h.owner.loadURL = async () => h.abort.abort();
    h.deps.showMessageBox = async () => { calls++; return { response: 1 }; };
    assert.equal((await showComputerNativeConfirmation(h.deps, { signal: h.abort.signal })).response, 0);
    assert.equal(calls, 0);
  }
});
test('native failure cleans the owner and does not create an approval fallback', async () => {
  const h = fixture(); h.deps.showMessageBox = async () => { throw Error('fixture failure'); };
  await assert.rejects(showComputerNativeConfirmation(h.deps, { signal: h.abort.signal }), /fixture failure/);
  assert.equal(h.owner.isDestroyed(), true);
});
