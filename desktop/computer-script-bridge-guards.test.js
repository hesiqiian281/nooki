'use strict';
// desktop/computer-script-bridge.js requires nothing and spawns nothing on its own: every
// process, kill, log and slot arrives through the injected deps, so the fakes below are the
// whole runtime (no real subprocess, no real file).
// These guards pin the two scripted sites in that module by count and identity:
//   * the 1 MiB UIA output budget (kill the child + refuse, and never at or under the budget);
//   * the id-0 startup handshake (worker.ready only on a literal true, worker.startupStatus only
//     on a string status, otherwise the helper_failed fallback).
// Each assertion is written so flipping the guarded condition to if (false) turns a test red.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { createComputerScriptBridge } = require('./computer-script-bridge');

const MIB = 1024 * 1024;
const OVER_LIMIT_ERROR = '控件信息超过安全上限，已停止本次操作。';
// The UIA half of the bridge returns early off Windows; the input-worker half is platform
// neutral but is exercised here through the same fakes.
const windowsOnly = { skip: process.platform !== 'win32' ? 'the UIA bridge only runs on win32' : false };

function createFakeProcess() {
  const childHandlers = new Map();
  const createStream = () => {
    const handlers = new Map();
    const stream = {
      encoding: null,
      writes: [],
      ended: [],
      setEncoding(encoding) {
        stream.encoding = encoding;
        return stream;
      },
      on(event, handler) {
        if (!handlers.has(event)) handlers.set(event, []);
        handlers.get(event).push(handler);
        return stream;
      },
      emit(event, ...args) {
        for (const handler of handlers.get(event) || []) handler(...args);
        return stream;
      },
      write(text) {
        stream.writes.push(text);
        return true;
      },
      end(text) {
        stream.ended.push(text);
        return stream;
      },
    };
    return stream;
  };
  const child = {
    stdin: createStream(),
    stdout: createStream(),
    stderr: createStream(),
    on(event, handler) {
      if (!childHandlers.has(event)) childHandlers.set(event, []);
      childHandlers.get(event).push(handler);
      return child;
    },
    emit(event, ...args) {
      for (const handler of childHandlers.get(event) || []) handler(...args);
      return child;
    },
  };
  return child;
}

function createHarness(overrides = {}) {
  const slots = { activeUiaChild: null, computerInputWorker: null };
  const calls = { spawned: [], killed: [], destroyed: [], logged: [] };
  const deps = {
    app: { isPackaged: false },
    path: { join: (...parts) => path.join(...parts) },
    spawn(command, args, options) {
      const child = createFakeProcess();
      calls.spawned.push({ command, args, options, child });
      return child;
    },
    killTreeOrChild(child) {
      calls.killed.push(child);
    },
    destroyComputerInputWorker(reason, worker) {
      calls.destroyed.push({ reason, worker });
    },
    normalizeComputerInputWorkerResult(result, isInputAction) {
      return { normalized: result, isInputAction };
    },
    log(...args) {
      calls.logged.push(args.join(' '));
    },
  };
  for (const slot of Object.keys(slots)) {
    Object.defineProperty(deps, slot, {
      enumerable: true,
      configurable: true,
      get() {
        return slots[slot];
      },
      set(value) {
        slots[slot] = value;
      },
    });
  }
  Object.assign(deps, overrides);
  return { deps, slots, calls, api: createComputerScriptBridge(deps) };
}

function startUia(harness, isAction = false) {
  const pending = harness.api.runUiaScript(['-Mode', 'tree'], 2000, isAction);
  const spawned = harness.calls.spawned[harness.calls.spawned.length - 1];
  assert.equal(spawned.command, 'powershell.exe', 'the script runs through the injected spawn');
  assert.equal(spawned.child.stdout.encoding, 'utf8', 'stdout is decoded before chunks are sized');
  return { pending, child: spawned.child, spawned };
}

function startWorkerRequest(harness) {
  const pending = harness.api.computerInputWorkerRequest({ mode: 'check' }, { timeoutMs: 1000 });
  const spawned = harness.calls.spawned[harness.calls.spawned.length - 1];
  const worker = harness.slots.computerInputWorker;
  assert.equal(spawned.command, 'powershell.exe');
  assert.ok(worker, 'the bridge installed the worker in the injected slot');
  assert.equal(worker.child, spawned.child, 'the slot holds the process it just spawned');
  return { pending, child: spawned.child, worker };
}

function handshake(child, message) {
  child.stdout.emit('data', JSON.stringify(message) + '\n');
}

// Answers the outstanding request (id read back out of the line the bridge wrote) so the
// request timer is cleared; the resolved value proves the result went through the injected
// normalizer instead of being resolved by anything else.
async function settleWorker(pending, child) {
  const request = JSON.parse(child.stdin.writes[0]);
  child.stdout.emit('data', JSON.stringify({ id: request.id, result: { ok: true } }) + '\n');
  return pending;
}

// worker.ready is a plain data property, so it can be swapped for counting accessors between
// the spawn and the handshake: a write of false is then distinguishable from no write at all.
function instrumentReady(worker) {
  const writes = [];
  let value = worker.ready;
  Object.defineProperty(worker, 'ready', {
    configurable: true,
    enumerable: true,
    get() {
      return value;
    },
    set(next) {
      writes.push(next);
      value = next;
    },
  });
  return { writes, current: () => value };
}

test('A UIA result over the 1 MiB budget kills that child once and refuses the read', windowsOnly, async () => {
  const harness = createHarness();
  const { pending, child } = startUia(harness, true);
  assert.equal(harness.slots.activeUiaChild, child, 'an action child is published to the slot');

  child.stdout.emit('data', 'X'.repeat(MIB + 1));
  const result = await pending;

  assert.deepEqual(result, { ok: false, error: OVER_LIMIT_ERROR });
  assert.equal(harness.calls.killed.length, 1, 'the over-budget child is killed exactly once');
  assert.equal(harness.calls.killed[0], child, 'and the killed process is that child');
  assert.equal(harness.slots.activeUiaChild, null, 'the action slot is released before resolving');
  assert.deepEqual(harness.calls.destroyed, [], 'the worker teardown path is never used here');

  child.emit('close', 0);
  assert.equal(harness.calls.killed.length, 1, 'a clean close after the stop cannot kill it twice');
});

test('the output budget counts UTF-8 bytes, not characters, across chunks', windowsOnly, async () => {
  const harness = createHarness();
  const { pending, child } = startUia(harness);
  // 400 000 characters but 1 200 000 bytes: under the budget by length, over it by bytes.
  child.stdout.emit('data', '你'.repeat(400000));
  const result = await pending;

  assert.deepEqual(result, { ok: false, error: OVER_LIMIT_ERROR });
  assert.deepEqual(harness.calls.killed, [child], 'the byte total, not the string length, decides');
});

test('output exactly at the 1 MiB budget is still collected and resolved on a clean close', windowsOnly, async () => {
  const harness = createHarness();
  const { pending, child } = startUia(harness);
  const first = 'a'.repeat(MIB - 1);

  child.stdout.emit('data', first);
  child.stdout.emit('data', 'b');
  child.emit('close', 0);
  const result = await pending;

  assert.deepEqual(result, { ok: true, output: first + 'b' });
  assert.equal(result.output.length, MIB, 'every byte under the limit is kept');
  assert.deepEqual(harness.calls.killed, [], 'the kill path is not reached at the limit');
});

test('a startup handshake keeps a legitimate non-failed status in worker.startupStatus', async () => {
  const harness = createHarness();
  const { pending, child, worker } = startWorkerRequest(harness);
  const ready = instrumentReady(worker);

  handshake(child, { id: 0, ready: false, status: 'helper_busy' });

  assert.equal(worker.startupStatus, 'helper_busy', 'the helper status is preserved verbatim');
  assert.equal(Object.prototype.hasOwnProperty.call(worker, 'startupStatus'), true,
    'the success branch really wrote the slot');
  assert.deepEqual(ready.writes, [], 'a not-ready handshake never writes the ready flag');
  assert.equal(ready.current(), false);
  assert.deepEqual(await settleWorker(pending, child), { normalized: { ok: true }, isInputAction: false });
});

test('a startup handshake without a usable status falls back to helper_failed', async () => {
  const variants = [
    ['no status key at all', { id: 0 }],
    ['a numeric status', { id: 0, ready: false, status: 7 }],
    ['a null status', { id: 0, ready: false, status: null }],
  ];
  for (const [label, message] of variants) {
    const harness = createHarness();
    const { pending, child, worker } = startWorkerRequest(harness);
    handshake(child, message);
    assert.equal(worker.startupStatus, 'helper_failed', label + ': the failure status is the fallback');
    assert.deepEqual(await settleWorker(pending, child), { normalized: { ok: true }, isInputAction: false });
  }
});

test('a literal true ready flag is the only thing that sets worker.ready', async () => {
  const harness = createHarness();
  const { pending, child, worker } = startWorkerRequest(harness);
  const ready = instrumentReady(worker);

  handshake(child, { id: 0, ready: true, status: 'helper_unused' });

  assert.deepEqual(ready.writes, [true], 'exactly one write, and the written value is true');
  assert.equal(ready.current(), true);
  assert.equal(Object.prototype.hasOwnProperty.call(worker, 'startupStatus'), false,
    'the ready branch never falls through to the failure status');
  assert.deepEqual(await settleWorker(pending, child), { normalized: { ok: true }, isInputAction: false });
});

test('a handshake that is not literally ready never writes the ready flag', async () => {
  const variants = [
    ['ready false', { id: 0, ready: false, status: 'helper_busy' }],
    ['ready as the string "true"', { id: 0, ready: 'true', status: 'helper_busy' }],
    ['no ready key', { id: 0 }],
  ];
  for (const [label, message] of variants) {
    const harness = createHarness();
    const { pending, child, worker } = startWorkerRequest(harness);
    const ready = instrumentReady(worker);
    handshake(child, message);
    assert.deepEqual(ready.writes, [], label + ': ready must stay untouched, not be written false');
    assert.equal(ready.current(), false, label + ': the worker is still not ready');
    assert.deepEqual(await settleWorker(pending, child), { normalized: { ok: true }, isInputAction: false });
  }
});
