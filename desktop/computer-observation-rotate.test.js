'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createComputerAssistSession } = require('./computer-assist-session');
const { createComputerSessionResources } = require('./computer-session-resources');

// The sixth zero-coverage exit: swapping in a newer frame. It only ever ran on the real machine,
// so nothing pinned what it does to the binding, the token, or the text-observation side.
// 批次 4 第二十刀：函数整段搬进 desktop/computer-session-resources.js，这里不再切 main.js 源码 ——
// scope 既是 deps 视图也是被呼叫的对象，工厂用同一个引用建出来，覆盖照旧在调用时按属性读。

function sandbox(overrides = {}) {
  const calls = { previews: 0, textObservations: 0 };
  const scope = {
    crypto,
    computerRequestIsCurrent: () => (overrides.current === undefined ? true : overrides.current),
    recordComputerTextObservation: () => { calls.textObservations += 1; return overrides.textObservation !== false; },
    publishComputerTaskPreview: () => { calls.previews += 1; },
    desktopToolSnapshots: { clear() {} },
    computerTaskPreview: { clear() {} },
    log: () => {},
  };
  Object.assign(scope, createComputerSessionResources(scope));
  return { scope, calls };
}

const OLD_TOKEN = 'b'.repeat(48);

function context(overrides = {}) {
  const { sessionOptions = {}, ...rest } = overrides;
  const session = createComputerAssistSession({ sessionId: 'a'.repeat(48), targetWindowId: 'window:1:0',
    maxSteps: 8, maxDurationSeconds: 60, observationToken: OLD_TOKEN, ...sessionOptions });
  return {
    session,
    activeRequestId: 'req-1',
    binding: { sourceId: 'window:1:0', title: 'old' },
    mapping: { old: true },
    observation: { dataUrl: 'data:image/jpeg;base64,old' },
    observationToken: OLD_TOKEN,
    ...rest,
  };
}

const captured = () => ({ ok: true, binding: { sourceId: 'window:1:0', title: 'new' },
  mapping: { fresh: true }, observation: { dataUrl: 'data:image/jpeg;base64,new' } });

test('a rotated observation swaps binding, mapping and frame under a fresh one-use token', () => {
  const { scope, calls } = sandbox();
  const h = context();
  assert.equal(scope.rotateComputerObservation(h, captured()), true);
  assert.equal(h.binding.title, 'new');
  assert.deepEqual(h.mapping, { fresh: true });
  assert.equal(h.observation.dataUrl, 'data:image/jpeg;base64,new');
  assert.notEqual(h.observationToken, OLD_TOKEN);
  assert.equal(h.session.get().observationToken, h.observationToken, 'the session and the context agree');
  assert.equal(typeof h.observationCapturedAtMs, 'number');
  assert.equal(calls.previews, 1);
  assert.equal(calls.textObservations, 1);
});

test('a frame that failed, or a request that is no longer current, changes nothing', () => {
  for (const [label, override] of [['captured not ok', { captured: { ok: false } }],
    ['request stale', { captured: captured(), current: false }]]) {
    const { scope } = sandbox({ current: override.current });
    const h = context();
    assert.equal(scope.rotateComputerObservation(h, override.captured), false, label);
    assert.equal(h.binding.title, 'old', label);
    assert.equal(h.observation.dataUrl, 'data:image/jpeg;base64,old', label);
    assert.equal(h.observationToken, OLD_TOKEN, label);
  }
});

test('an expired session will not issue a token and the old frame stays in place', () => {
  let clock = 1000;
  const h = context({ sessionOptions: { now: () => clock } });
  clock += 61 * 1000;
  assert.equal(sandbox().scope.rotateComputerObservation(h, captured()), false);
  assert.equal(h.session.get().status, 'expired', 'the session is what refuses, not the helper');
  assert.equal(h.binding.title, 'old');
  assert.equal(h.observationToken, OLD_TOKEN);
});

test('a refused text observation is reported even though the frame was already swapped', () => {
  // The swap happens before the text flow is asked; the false return is what the three callers
  // treat as "do not use this frame". Pinned so the ordering cannot drift unnoticed.
  const { scope, calls } = sandbox({ textObservation: false });
  const h = context();
  assert.equal(scope.rotateComputerObservation(h, captured()), false);
  assert.equal(h.binding.title, 'new');
  assert.equal(calls.textObservations, 1);
  assert.equal(calls.previews, 0);
});
