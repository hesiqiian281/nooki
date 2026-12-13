'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { hasExited, settleExpectedExit, stopChildProcess } = require('./backend-shutdown');

test('signal-terminated backend counts as stopped for data migration', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {
    child.signalCode = 'SIGTERM';
    child.emit('exit', null, 'SIGTERM');
  };
  assert.equal(await stopChildProcess(child, () => { throw new Error('unexpected force'); }), true);
  assert.equal(hasExited(child), true);
});

test('expected-exit marker survives a stop timeout until the process exit event arrives', () => {
  const child = {};
  assert.equal(settleExpectedExit(child, child, false), child);
  assert.equal(settleExpectedExit(child, child, true), null);
  const otherChild = {};
  assert.equal(settleExpectedExit(child, otherChild, true), child);
});

test('unresponsive backend times out instead of claiming a successful migration', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {};
  let forced = false;
  assert.equal(await stopChildProcess(child, () => { forced = true; }, {
    forceAfterMs: 5, timeoutMs: 18,
  }), false);
  assert.equal(forced, true);
});

test('a failed graceful kill still reaches the bounded force-stop path', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => { throw new Error('access denied'); };
  let forced = false;
  assert.equal(await stopChildProcess(child, () => { forced = true; }, {
    forceAfterMs: 5, timeoutMs: 18,
  }), false);
  assert.equal(forced, true);
});

test('the polite kill runs first and the forced tree kill only after the grace period', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => { throw new Error('the direct kill must not run when a gentle kill is supplied'); };
  const order = [];
  const stopped = stopChildProcess(child, () => { order.push('force'); return null; }, {
    forceAfterMs: 10, timeoutMs: 40,
    gentleKill: () => { order.push('gentle'); },
  });
  assert.deepEqual(order, ['gentle']);
  assert.equal(await stopped, false);
  assert.deepEqual(order, ['gentle', 'force']);
});

test('a gentle kill that throws still reaches the forced tree kill', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {};
  let forced = false;
  const stopped = await stopChildProcess(child, () => { forced = true; return null; }, {
    forceAfterMs: 5, timeoutMs: 30, gentleKill: () => { throw new Error('denied'); },
  });
  assert.equal(forced, true);
  assert.equal(stopped, false);
});

test('tree termination is launched before Windows parent exit can cancel the timer', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => { throw new Error('direct kill must not run first'); };
  let treeKillStarted = false;
  const killer = new EventEmitter();
  const stopped = stopChildProcess(child, () => {
    treeKillStarted = true;
    child.signalCode = 'SIGTERM';
    child.emit('exit', null, 'SIGTERM');
    setImmediate(() => killer.emit('close', 0));
    return killer;
  }, { forceImmediately: true });

  assert.equal(await stopped, true);
  assert.equal(treeKillStarted, true);
});

test('failed Windows tree termination can stop the parent but never claims the process tree was cleaned', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  let directKill = false;
  child.kill = () => {
    directKill = true;
    child.signalCode = 'SIGTERM';
    child.emit('exit', null, 'SIGTERM');
  };
  const killer = new EventEmitter();
  const stopped = stopChildProcess(child, () => killer, { forceImmediately: true });
  killer.emit('close', 1);

  assert.equal(await stopped, false);
  assert.equal(directKill, true);
});

test('parent exit cannot bypass an unfinished or timed out Windows tree cleanup', async () => {
  const child = new EventEmitter(), killer = new EventEmitter();
  child.exitCode = null; child.signalCode = null;
  const stopped = stopChildProcess(child, () => {
    child.exitCode = 0; child.emit('exit', 0, null); return killer;
  }, { forceImmediately: true, timeoutMs: 10 });
  assert.equal(await stopped, false);
});
