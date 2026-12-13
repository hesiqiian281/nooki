'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter, getEventListeners } = require('node:events');
const { runWindowsResourceHost, getWindowsResourceHostDiagnostics } = require('./windows-resource-host');
const turn = () => new Promise(resolve => setImmediate(resolve));
function harness(options = {}) {
  const child = new EventEmitter(), controller = new AbortController(), writes = [], timers = new Set(); let kills = 0;
  child.stdin = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
  child.stdin.write = value => { if (options.writeThrows) throw Error('write_failure'); writes.push(JSON.parse(value)); };
  child.stdin.end = () => { if (options.endThrows) throw Error('end_failure'); };
  child.kill = () => { kills++; if (options.killThrows) throw Error('kill_failure'); if (!options.hangClose) child.emit('close'); };
  const raw = { imagePath: 'C:\\fixture\\notepad++.exe', imageSha256: 'a'.repeat(64), filePath: 'C:\\fixture\\note.txt',
    fileSha256: 'b'.repeat(64), bytes: 12, authorizeUntilMs: Date.now() + 50000, holdUntilMs: Date.now() + 120000 };
  const before = getWindowsResourceHostDiagnostics();
  const pending = runWindowsResourceHost(options.mode || 'open', raw, { signal: controller.signal, platform: 'win32',
    spawnImpl: () => child, current: () => true, beforeIssue: options.beforeIssue || (async () => true),
    setTimer(fn, ms) { const handle = { fn, ms, unref() {} }; timers.add(handle); return handle; }, clearTimer: handle => timers.delete(handle) });
  const send = extra => child.stdout.emit('data', JSON.stringify({ ...writes[0], ok: true, pinned: true, ...extra }) + '\n');
  return { child, controller, writes, timers, before, pending, send, kills: () => kills,
    ready: () => send({ event: options.mode === 'inspect' ? 'inspected' : 'ready' }),
    launched: () => send({ event: 'launched', processId: 17, processStarted: '133000000000000000', readOnlyRequested: true }) };
}
function released(h) {
  assert.deepEqual(getWindowsResourceHostDiagnostics(), h.before); assert.equal(h.timers.size, 0);
  assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0); assert.equal(h.child.stdout.listenerCount('data'), 0);
  for (const emitter of [h.child, h.child.stdin, h.child.stdout]) assert.equal(emitter.listenerCount('error'), 0);
}
test('B6f abort with synchronous helper close preserves cancelled classification and releases all resources', async () => {
  const h = harness(); h.child.stdout.emit('data', '{"partial":'); h.controller.abort();
  const result = await h.pending; assert.equal(result.status, 'cancelled'); assert.equal(result.uncertain, false);
  assert.equal(h.kills(), 1); released(h);
});
test('B6f kill failure cannot break cancellation and pending child is reported until real close', async () => {
  const h = harness({ killThrows: true }); h.controller.abort(); assert.equal((await h.pending).status, 'cancelled');
  assert.equal(getWindowsResourceHostDiagnostics().activeHosts, h.before.activeHosts);
  assert.equal(getWindowsResourceHostDiagnostics().pendingChildren, h.before.pendingChildren + 1);
  assert.equal(h.timers.size, 0); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
  for (const emitter of [h.child, h.child.stdin, h.child.stdout]) emitter.emit('error', Error('late_error'));
  h.child.emit('close'); released(h);
});
test('B6f stdin end/write and stdout failures all settle without retry or retained task listeners', async () => {
  for (const mode of ['end', 'write', 'stdout']) {
    const h = harness({ endThrows: mode === 'end', writeThrows: mode === 'write' });
    if (mode === 'stdout') h.child.stdout.emit('error', Error('stdout_failure'));
    if (mode === 'end') h.controller.abort();
    assert.equal((await h.pending).ok, false); assert.equal(h.kills(), 1); released(h);
  }
});
test('B6f child death before GO reports failure without trying to kill an already closed process', async () => {
  const h = harness(); h.child.emit('close'); assert.equal((await h.pending).status, 'helper_failed');
  assert.equal(h.kills(), 0); released(h);
});
test('B6f launched host retains only live pins until release and no post-success output buffer', async () => {
  const h = harness(); h.ready(); await turn(); h.launched(); const result = await h.pending;
  assert.equal(result.live(), true); assert.equal(h.timers.size, 1); assert.equal(h.child.stdout.listenerCount('data'), 0);
  h.child.stdout.emit('data', 'private'.repeat(3000)); assert.equal(getWindowsResourceHostDiagnostics().bufferedBytes, h.before.bufferedBytes);
  result.release(); result.release(); assert.equal(result.live(), false); assert.equal(h.kills(), 1); released(h);
});
test('B6f cancelled awaited approval cannot send GO on late allow', async () => {
  let allow; const h = harness({ beforeIssue: () => new Promise(resolve => { allow = resolve; }) });
  h.ready(); await turn(); h.controller.abort(); assert.equal((await h.pending).status, 'cancelled');
  allow(true); await turn(); assert.equal(h.writes.length, 1); released(h);
});
test('B6f hold expiry after GO releases pins but never starts another host or input', async () => {
  const h = harness(); h.ready(); await turn(); h.launched(); const result = await h.pending;
  [...h.timers][0].fn(); assert.equal(result.live(), false); assert.equal(h.writes.length, 2); released(h);
});
test('B6f repeated inspection releases counters timers streams and signal listeners', async () => {
  for (let i = 0; i < 200; i++) {
    const h = harness({ mode: 'inspect' }); h.ready(); assert.equal((await h.pending).inspected, true);
    assert.equal(h.writes.length, 1); released(h); assert.equal(h.child.listenerCount('close'), 0);
  }
});
