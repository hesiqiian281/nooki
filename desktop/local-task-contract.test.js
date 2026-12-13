'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('../scripts/fixtures/local-task-capability.fixture.json');

// ── 测试清单接缝（必须留在第一次 require scope / registry 之前）────────────────────
// TEST_MANIFEST 不是产品清单，是「清单关闭态的替身」：本文件每一条用例都建立在
// syntheticTestOnly:true 上，而 desktop/local-task-scope.contract.js:41 的 DP-3-C 规定
// 产品清单一旦 enabled:true，合成作用域一律 scope_invalid —— 不换清单这条文件会全红。
// 产品清单（engine/core/local_task_contract.json）真实取值的等价断言不在这里，
// 在 desktop/local-task-manifest.test.js —— 那个文件不 patch 任何东西。
// 固定 handler 表同样换成空表替身：清单关闭态下它必须为空，否则 scope 第 55-57 行的
// 「固定表里有、清单没广告」判据会让「清单关闭 + 非合成」那一格直接 scope_invalid
// （产品表今天登记了 local_read）。两个替身都只在内存里，磁盘上的模块不受影响。
const registryPath = require.resolve('./local-task-tool-registry');
const handlersPath = require.resolve('./local-task-handlers.contract');
const realRegistry = require(registryPath);
const realHandlersModule = require(handlersPath);
const TEST_MANIFEST = Object.freeze({ ...realRegistry.CONTRACT, enabled: false, capabilities: [] });
const TEST_HANDLERS = Object.freeze({ handlers: Object.freeze({}) });
require.cache[registryPath].exports = { ...realRegistry, CONTRACT: TEST_MANIFEST,
  getAdvertisedCapabilities: () => Object.freeze([]) };
require.cache[handlersPath].exports = TEST_HANDLERS;

const { CONTRACT, getAdvertisedCapabilities, normalizeCapabilityDescriptor, validateArguments } = require('./local-task-tool-registry');
const { createLocalTaskScope, createLocalTaskRequest } = require('./local-task-scope.contract');
const { createSyntheticHost } = require('../scripts/fixtures/local-task-synthetic-host.cjs');

function harness({ callBudget = 4, ttlMs = 60000 } = {}) {
  let time = 1000, token = 0;
  const host = createSyntheticHost();
  const scope = createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1',
    expiresAtMs: time + ttlMs, callBudget, now: () => time, tokenFactory: () => (++token).toString(16).padStart(32, '0'),
    capabilities: [fixture.capability], handlers: host.handlers, syntheticTestOnly: true });
  return { scope, host, tick: value => { time = value; } };
}

test('L0 测试清单（清单关闭态替身）默认关闭、不发布任何本地工具', () => {
  // 断言对象是接缝里的替身，不是产品清单：产品清单与这条等价的断言看
  // desktop/local-task-manifest.test.js（item a）。
  assert.equal(CONTRACT, TEST_MANIFEST);
  assert.equal(CONTRACT.enabled, false);
  assert.deepEqual(CONTRACT.capabilities, []);
  assert.deepEqual(getAdvertisedCapabilities(), []);
  const scope = createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1',
    expiresAtMs: Date.now() + 30000 });
  assert.deepEqual(scope.advertisedCapabilities(), []);
});

test('L0 JS and Python share a strict capability descriptor and reject unknown fields', () => {
  const descriptor = normalizeCapabilityDescriptor(fixture.capability);
  assert.ok(descriptor);
  assert.equal(validateArguments(descriptor, fixture.validArguments), true);
  assert.equal(validateArguments(descriptor, { ...fixture.validArguments, path: 'C:\\Users\\private' }), false);
  assert.equal(normalizeCapabilityDescriptor({ ...fixture.capability, hidden: true }), null);
  assert.equal(validateArguments(descriptor, { text: '' }), false);
});

test('L0 synthetic host dispatch binds task, root, recipient and returns only synthetic evidence', async () => {
  const h = harness(), request = createLocalTaskRequest(h.scope,
    { requestId: 'call-1', capability: fixture.capability.name, arguments: fixture.validArguments });
  const result = await h.scope.dispatch(request);
  assert.deepEqual(result, { ok: true, code: 'synthetic_completed',
    evidence: { kind: 'synthetic-record', reference: 'call-1' },
    output: { recordId: 'fixture-1', acceptedText: 'fixture-only' }, remainingCalls: 3 });
  assert.deepEqual(h.host.records(), [{ id: 'fixture-1', text: 'fixture-only' }]);
  for (const patch of [{ taskRef: 'f'.repeat(32) }, { rootRef: 'e'.repeat(32) }, { rootVersion: 'root-v2' },
    { recipientVersion: 'recipient-v2' }]) {
    const denied = await h.scope.dispatch({ ...request, ...patch, requestId: `bad-${Object.keys(patch)[0]}` });
    assert.equal(denied.code, 'scope_mismatch');
  }
  assert.equal(h.host.records().length, 1);
});

test('L0 rejects unknown envelope and argument fields, unavailable capabilities and budget overflow', async () => {
  const h = harness({ callBudget: 1 });
  const base = createLocalTaskRequest(h.scope, { requestId: 'one', capability: fixture.capability.name, arguments: fixture.validArguments });
  assert.equal((await h.scope.dispatch({ ...base, extra: true })).code, 'request_invalid');
  assert.equal((await h.scope.dispatch({ ...base, arguments: { ...fixture.validArguments, extra: true } })).code, 'arguments_invalid');
  assert.equal((await h.scope.dispatch({ ...base, capability: 'local_not_implemented' })).code, 'capability_unavailable');
  assert.equal((await h.scope.dispatch(base)).ok, true);
  assert.equal((await h.scope.dispatch({ ...base, requestId: 'two' })).code, 'budget_exhausted');
  assert.equal(h.host.records().length, 1);
});

test('L0 never advertises a registered descriptor without an implemented synthetic handler', async () => {
  let time = 1000, token = 0;
  const scope = createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: 5000,
    now: () => time, tokenFactory: () => (++token).toString(16).padStart(32, '0'),
    capabilities: [fixture.capability], handlers: {}, syntheticTestOnly: true });
  assert.deepEqual(scope.advertisedCapabilities(), []);
  const request = createLocalTaskRequest(scope, { requestId: 'no-handler', capability: fixture.capability.name, arguments: fixture.validArguments });
  assert.equal((await scope.dispatch(request)).code, 'capability_unavailable');
});

test('L0 consumes once before awaiting; concurrent duplicate and replay cannot dispatch twice', async () => {
  const h = harness();
  const request = createLocalTaskRequest(h.scope, { requestId: 'same', capability: fixture.capability.name, arguments: fixture.validArguments });
  const results = await Promise.all([h.scope.dispatch(request), h.scope.dispatch(request)]);
  assert.deepEqual(results.map(item => item.code).sort(), ['request_replayed', 'synthetic_completed']);
  assert.equal(h.host.records().length, 1);
});

test('L0 cancellation, expiry, invalid lifetime and failed host are finite and non-replayable', async () => {
  const cancelled = harness();
  cancelled.scope.cancel();
  assert.equal((await cancelled.scope.dispatch(createLocalTaskRequest(cancelled.scope,
    { requestId: 'cancelled', capability: fixture.capability.name, arguments: fixture.validArguments }))).code, 'scope_cancelled');
  const expired = harness({ ttlMs: 100 }); expired.tick(1100);
  assert.equal((await expired.scope.dispatch(createLocalTaskRequest(expired.scope,
    { requestId: 'expired', capability: fixture.capability.name, arguments: fixture.validArguments }))).code, 'scope_expired');
  assert.throws(() => createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: 999 }), /scope_invalid/);

  let time = 1000, token = 0;
  const failed = createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: 5000,
    now: () => time, tokenFactory: () => (++token).toString(16).padStart(32, '0'), capabilities: [fixture.capability],
    handlers: { [fixture.capability.name]: async () => { throw new Error('private detail'); } }, syntheticTestOnly: true });
  const call = createLocalTaskRequest(failed, { requestId: 'host-fail', capability: fixture.capability.name, arguments: fixture.validArguments });
  assert.equal((await failed.dispatch(call)).code, 'host_failed');
  assert.equal((await failed.dispatch(call)).code, 'request_replayed');
  time = 6000;
  assert.equal((await failed.dispatch(createLocalTaskRequest(failed, { requestId: 'late', capability: fixture.capability.name, arguments: fixture.validArguments }))).code, 'scope_expired');
});

test('L0 cancellation during an in-flight synthetic call withholds the receipt and blocks replay', async () => {
  let token = 0, release;
  const scope = createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: Date.now() + 30000,
    tokenFactory: () => (++token).toString(16).padStart(32, '0'), capabilities: [fixture.capability],
    handlers: { [fixture.capability.name]: async (_args, { signal }) => new Promise(resolve => {
      release = resolve; signal.addEventListener('abort', () => resolve({ recordId: 'late' }), { once: true });
    }) }, syntheticTestOnly: true });
  const request = createLocalTaskRequest(scope, { requestId: 'in-flight', capability: fixture.capability.name, arguments: fixture.validArguments });
  const pending = scope.dispatch(request);
  await Promise.resolve();
  scope.cancel();
  assert.equal((await pending).code, 'scope_cancelled');
  release?.({ recordId: 'ignored' });
  assert.equal((await scope.dispatch(request)).code, 'scope_cancelled');
});

test('L0 closing during an in-flight synthetic call aborts it and withholds the receipt', async () => {
  let token = 0;
  const scope = createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: Date.now() + 30000,
    tokenFactory: () => (++token).toString(16).padStart(32, '0'), capabilities: [fixture.capability],
    handlers: { [fixture.capability.name]: async (_args, { signal }) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve({ recordId: 'late' }), { once: true });
    }) }, syntheticTestOnly: true });
  const request = createLocalTaskRequest(scope, { requestId: 'closing', capability: fixture.capability.name, arguments: fixture.validArguments });
  const pending = scope.dispatch(request);
  await Promise.resolve();
  scope.close();
  assert.equal((await pending).code, 'scope_closed');
  assert.equal((await scope.dispatch(request)).code, 'scope_closed');
});

function resultScope(handler, callBudget = 1) {
  let token = 0;
  return createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: 5000,
    now: () => 1000, tokenFactory: () => (++token).toString(16).padStart(32, '0'), callBudget,
    capabilities: [fixture.capability], handlers: { [fixture.capability.name]: handler }, syntheticTestOnly: true });
}

function send(scope, requestId = 'result') {
  return scope.dispatch(createLocalTaskRequest(scope,
    { requestId, capability: fixture.capability.name, arguments: fixture.validArguments }));
}

const parityFixture = require('../scripts/fixtures/local-task-parity.fixture.json');
function parityValue(kind) {
  if (kind === 'throws') throw new Error('private clock detail');
  return { string: '1000', boolean: true, null: null, object: {}, array: [], nan: NaN,
    infinity: Infinity, 'negative-infinity': -Infinity }[kind];
}
function parityScope(now, handler = async args => args, extra = {}) {
  let token = 0;
  return createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: 5000,
    callBudget: 2, now, tokenFactory: () => (++token).toString(16).padStart(32, '0'),
    capabilities: [fixture.capability], handlers: { [fixture.capability.name]: handler }, syntheticTestOnly: true, ...extra });
}

test('L0 parity invalid clock values and throwing providers reject construction inside scope_invalid', () => {
  for (const kind of parityFixture.badClockKinds) {
    let tokens = 0;
    assert.throws(() => parityScope(() => parityValue(kind), undefined, { tokenFactory: () => { tokens++; return 'a'.repeat(32); } }),
      { message: 'scope_invalid' }, kind);
    assert.equal(tokens, 0, kind);
  }
});

test('L0 parity rejects invalid deadlines and takes one coherent finite clock sample at construction', () => {
  for (const kind of parityFixture.badDeadlineKinds) {
    assert.throws(() => parityScope(() => 1000, undefined, { expiresAtMs: parityValue(kind) }), { message: 'scope_invalid' }, kind);
  }
  let reads = 0;
  const scope = parityScope(() => { reads++; return 1000.5; });
  assert.equal(scope.snapshot().expiresAtMs, 5000);
  assert.equal(reads, 1);
});

test('L0 parity runtime clock corruption blocks dispatch without budget use and cannot recover by changing time back', async () => {
  for (const kind of parityFixture.badClockKinds) {
    let bad = false, calls = 0;
    const scope = parityScope(() => bad ? parityValue(kind) : 1000, async () => { calls++; return null; });
    bad = true;
    assert.deepEqual(await send(scope), { ok: false, code: 'scope_invalid' }, kind);
    assert.equal(scope.snapshot().usedCalls, 0);
    bad = false;
    assert.deepEqual(await send(scope, 'after-clock-recovery'), { ok: false, code: 'scope_invalid' }, kind);
    assert.equal(calls, 0);
  }
});

test('L0 parity clock corruption after host execution withholds results, aborts cooperative host and keeps used budget', async () => {
  for (const kind of parityFixture.badClockKinds) {
    let bad = false, calls = 0, hostSignal;
    const scope = parityScope(() => bad ? parityValue(kind) : 1000, async (_args, { signal }) => {
      calls++; hostSignal = signal; bad = true; return { private: 'must-not-publish' };
    });
    assert.deepEqual(await send(scope), { ok: false, code: 'scope_invalid' }, kind);
    assert.equal(hostSignal.aborted, true);
    assert.equal(scope.snapshot().usedCalls, 1);
    bad = false;
    assert.deepEqual(await send(scope, 'late'), { ok: false, code: 'scope_invalid' });
    assert.equal(calls, 1);
  }
});

test('L0 parity non-JSON host values cannot silently turn into a successful altered result', async () => {
  let evaluated = 0;
  const getter = Object.defineProperty({}, 'value', { enumerable: true, get() { evaluated++; return 'hidden'; } });
  const outputs = [new Number(NaN), { n: new Number(Infinity) }, { n: new Number(-Infinity) }, new Set([1]), new Map([['x', 1]]),
    /x/, new Date(0), { value: undefined }, { value: () => 1 }, [undefined], Array(2), getter,
    { toJSON() { evaluated++; return { fake: true }; } }];
  for (const [index, output] of outputs.entries()) {
    const scope = resultScope(async () => output);
    assert.deepEqual(await send(scope, 'non-json-' + index), { ok: false, code: 'host_result_invalid' });
    assert.equal(scope.snapshot().usedCalls, 1);
    assert.equal((await send(scope, 'non-json-' + index)).code, 'request_replayed');
  }
  assert.equal(evaluated, 0, 'do not evaluate result accessors or toJSON code');
});

test('L0 parity common JSON outputs keep the shared receipt shape and existing deep freeze', async () => {
  for (const output of parityFixture.jsonOutputs) {
    const receipt = await send(resultScope(async () => output), 'shared-json');
    assert.equal(receipt.ok, true);
    assert.equal(receipt.code, 'synthetic_completed');
    assert.deepEqual(receipt.output, output);
    if (output && typeof output === 'object') {
      assert.notEqual(receipt.output, output);
      assert.equal(Object.isFrozen(receipt.output), true);
    }
  }
});

test('L0 parity ASCII identifiers already reject all four final line terminators', async () => {
  for (const suffix of parityFixture.lineTerminators) {
    assert.throws(() => parityScope(() => 1000, undefined, { rootVersion: 'root-v1' + suffix }), /scope_invalid/);
    assert.throws(() => parityScope(() => 1000, undefined, { tokenFactory: () => 'a'.repeat(32) + suffix }), /scope_invalid/);
    assert.equal(normalizeCapabilityDescriptor({ ...fixture.capability, name: fixture.capability.name + suffix }), null);
    const name = 'text' + suffix;
    assert.equal(normalizeCapabilityDescriptor({ ...fixture.capability, parameters: { ...fixture.capability.parameters,
      properties: { [name]: fixture.capability.parameters.properties.text }, required: [name] } }), null);
    const scope = resultScope(async () => null);
    const request = createLocalTaskRequest(scope, { requestId: 'call', capability: fixture.capability.name, arguments: fixture.validArguments });
    assert.equal((await scope.dispatch({ ...request, requestId: 'call' + suffix })).code, 'request_invalid');
    assert.equal((await scope.dispatch({ ...request, taskRef: request.taskRef + suffix })).code, 'request_invalid');
    for (const field of ['taskRef', 'scopeRef', 'rootRef']) {
      assert.equal((await scope.dispatch({ ...request, [field]: [request[field]] })).code, 'request_invalid');
    }
    assert.equal(scope.snapshot().usedCalls, 0);
  }
});

test('L0 parity string limits preserve UTF16 units and refuse malformed Unicode without extending budget', () => {
  const one = { ...fixture.capability, parameters: { ...fixture.capability.parameters,
    properties: { text: { type: 'string', minLength: 1, maxLength: 1 } } } };
  for (const row of parityFixture.stringsAtOneUtf16Unit) assert.equal(validateArguments(one, { text: row.text }), row.valid);
  for (const text of parityFixture.badUnicodeStrings) assert.equal(validateArguments(fixture.capability, { text }), false);
  assert.equal(validateArguments(fixture.capability, { text: '😀' }), true);
});

test('L0 parity integer descriptor bounds share the JS safe integer domain', () => {
  const numeric = maximum => ({ ...fixture.capability, parameters: { ...fixture.capability.parameters,
    properties: { text: { type: 'integer', minimum: Math.min(-Number.MAX_SAFE_INTEGER, maximum), maximum } } } });
  for (const bound of parityFixture.unsafeIntegerBounds) assert.equal(normalizeCapabilityDescriptor(numeric(bound)), null);
  assert.notEqual(normalizeCapabilityDescriptor(numeric(Number.MAX_SAFE_INTEGER)), null);
});

test('L0 parity host strings and object keys with lone surrogates are invalid like Python UTF8 encoding', async () => {
  for (const text of parityFixture.badUnicodeStrings) {
    assert.equal((await send(resultScope(async () => ({ text })))).code, 'host_result_invalid');
    assert.equal((await send(resultScope(async () => ({ [text]: 'value' })))).code, 'host_result_invalid');
  }
});

test('L0 CE-04/CE-05 the envelope must carry every field and the exact contract version', async () => {
  const h = harness();
  const base = createLocalTaskRequest(h.scope, { requestId: 'envelope', capability: fixture.capability.name, arguments: fixture.validArguments });
  const missing = { ...base }; delete missing.rootVersion;
  assert.deepEqual(await h.scope.dispatch(missing), { ok: false, code: 'request_invalid' });
  assert.deepEqual(await h.scope.dispatch({ ...base, contractVersion: 'local-task-v9' }), { ok: false, code: 'request_invalid' });
  assert.equal((await h.scope.dispatch(base)).ok, true);
  assert.equal(h.host.records().length, 1);
});

test('L0 CE-07 a swapped scopeRef alone is a mismatch that burns no identity and no budget', async () => {
  const h = harness();
  const base = createLocalTaskRequest(h.scope, { requestId: 'scope-ref', capability: fixture.capability.name, arguments: fixture.validArguments });
  assert.deepEqual(await h.scope.dispatch({ ...base, scopeRef: 'd'.repeat(32) }), { ok: false, code: 'scope_mismatch' });
  assert.equal(h.host.records().length, 0);
  const accepted = await h.scope.dispatch(base);
  assert.equal(accepted.code, 'synthetic_completed');
  assert.equal(accepted.remainingCalls, 3);
});

test('L0 CE-09 requestId stays inside 1-80 characters of [A-Za-z0-9_-]', async () => {
  const h = harness();
  const base = createLocalTaskRequest(h.scope, { requestId: 'r'.repeat(80), capability: fixture.capability.name, arguments: fixture.validArguments });
  assert.equal((await h.scope.dispatch({ ...base, requestId: 'r'.repeat(81) })).code, 'request_invalid');
  for (const requestId of ['call 1', 'call!', '', 7]) {
    assert.deepEqual(await h.scope.dispatch({ ...base, requestId }), { ok: false, code: 'request_invalid' });
  }
  assert.equal((await h.scope.dispatch(base)).ok, true);
  assert.equal(h.host.records().length, 1);
});

test('L0 CE-16 a rootVersion that is a Windows path with a backslash is scope_invalid', () => {
  const build = rootVersion => createLocalTaskScope({ rootVersion, recipientVersion: 'recipient-v1',
    expiresAtMs: 5000, now: () => 1000 });
  assert.throws(() => build('C:\\Users\\private'), { message: 'scope_invalid' });
  assert.throws(() => build('C:\\Users\\private\\AppData'), { message: 'scope_invalid' });
  assert.equal(build('root-v1').snapshot().rootVersion, 'root-v1');
});

test('L0 CE-24/CE-25/CE-26 registration refuses a bad name, a duplicate name and non-synthetic evidence', () => {
  let token = 0;
  const build = options => createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: 5000,
    now: () => 1000, tokenFactory: () => (++token).toString(16).padStart(32, '0'),
    handlers: { [fixture.capability.name]: async () => null }, syntheticTestOnly: true, ...options });
  assert.throws(() => build({ capabilities: [{ ...fixture.capability, name: 'Local_Bad' }] }), /scope_invalid/);
  assert.throws(() => build({ capabilities: [fixture.capability, { ...fixture.capability }] }), /scope_invalid/);
  assert.throws(() => build({ capabilities: [{ ...fixture.capability, evidence: 'host-record' }] }), /scope_invalid/);
  assert.equal(build({ capabilities: [fixture.capability] }).advertisedCapabilities().length, 1);
});

test('L0 CE-27 a handler without a descriptor, or a descriptor entry that is not a function, is scope_invalid', () => {
  let token = 0;
  const build = handlers => createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: 5000,
    now: () => 1000, tokenFactory: () => (++token).toString(16).padStart(32, '0'),
    capabilities: [fixture.capability], handlers, syntheticTestOnly: true });
  assert.throws(() => build({ local_not_implemented: async () => null }), /scope_invalid/);
  assert.throws(() => build({ [fixture.capability.name]: 'not-a-function' }), /scope_invalid/);
  assert.throws(() => build({ [fixture.capability.name]: async () => null, local_not_implemented: async () => null }), /scope_invalid/);
});

test('L0 CE-28 a handler exception stays host_failed and never leaks the exception body', async () => {
  const result = await send(resultScope(async () => { throw new Error('private detail'); }), 'host-failed');
  assert.deepEqual(result, { ok: false, code: 'host_failed' });
  assert.equal(Object.hasOwn(result, 'message'), false);
  assert.doesNotMatch(JSON.stringify(result), /private detail|Error|stack/);
});

test('L0 CE-29 a non-finite number at any depth is host_result_invalid like Python allow_nan=False', async () => {
  const outputs = [{ a: { b: { c: NaN } } }, [Infinity], { v: -Infinity }, { list: [1, { deep: [-Infinity] }] },
    { nested: { toJSON: () => NaN } }];
  for (const output of outputs) {
    assert.deepEqual(await send(resultScope(async () => output)), { ok: false, code: 'host_result_invalid' });
  }
  // Finite numbers, including the largest/smallest, still pass.
  const finite = await send(resultScope(async () => ({ big: Number.MAX_VALUE, small: Number.MIN_VALUE, zero: -0 })), 'finite');
  assert.equal(finite.ok, true);
  assert.deepEqual(finite.output, { big: Number.MAX_VALUE, small: Number.MIN_VALUE, zero: 0 });
});

test('L0 CE-30 a result over maxPayloadBytes is host_result_invalid while the exact limit is accepted', async () => {
  const limit = CONTRACT.limits.maxPayloadBytes;
  const wrapper = '{"s":""}'.length;
  const accepted = await send(resultScope(async () => ({ s: 'x'.repeat(limit - wrapper) })), 'at-limit');
  assert.equal(accepted.ok, true);
  assert.equal(Buffer.byteLength(JSON.stringify(accepted.output), 'utf8'), limit);
  assert.deepEqual(await send(resultScope(async () => ({ s: 'x'.repeat(limit - wrapper + 1) }))), { ok: false, code: 'host_result_invalid' });
});

test('L0 CE-31 BigInt, top-level undefined/function/symbol and circular results are host_result_invalid, never host_failed', async () => {
  const circular = {}; circular.self = circular;
  const outputs = [{ n: 1n }, undefined, function unnamed() {}, Symbol('s'), circular];
  for (const output of outputs) {
    assert.deepEqual(await send(resultScope(async () => output)), { ok: false, code: 'host_result_invalid' });
  }
  assert.deepEqual(await send(resultScope(async () => () => 'nested function')), { ok: false, code: 'host_result_invalid' });
});

test('L0 CE-32 a null result is accepted and the receipt keeps output null', async () => {
  const result = await send(resultScope(async () => null), 'null-result');
  assert.deepEqual(result, { ok: true, code: 'synthetic_completed',
    evidence: { kind: 'synthetic-record', reference: 'null-result' }, output: null, remainingCalls: 0 });
});

test('L0 the accepted receipt keeps its shape and a deep-frozen copy of the result', async () => {
  const h = harness();
  const result = await send(h.scope, 'shape');
  assert.deepEqual(result, { ok: true, code: 'synthetic_completed',
    evidence: { kind: 'synthetic-record', reference: 'shape' },
    output: { recordId: 'fixture-1', acceptedText: 'fixture-only' }, remainingCalls: 3 });
  assert.deepEqual(Object.keys(result), ['ok', 'code', 'evidence', 'output', 'remainingCalls']);
  const nested = await send(resultScope(async () => ({ nested: { list: [1, { deep: 'v' }] } })), 'frozen');
  assert.equal(Object.isFrozen(nested.output), true);
  assert.equal(Object.isFrozen(nested.output.nested), true);
  assert.equal(Object.isFrozen(nested.output.nested.list), true);
  assert.equal(Object.isFrozen(nested.output.nested.list[1]), true);
  assert.throws(() => { nested.output.nested.list[1].deep = 'tampered'; }, TypeError);
});

test('L0 CE-33 a synthetic scope is refused once the manifest is enabled', () => {
  const registryPath = require.resolve('./local-task-tool-registry');
  const scopePath = require.resolve('./local-task-scope.contract');
  const registry = require.cache[registryPath], realExports = registry.exports;
  try {
    registry.exports = { ...realExports, CONTRACT: Object.freeze({ ...CONTRACT, enabled: true }) };
    delete require.cache[scopePath];
    const { createLocalTaskScope: createUnderEnabledContract } = require(scopePath);
    assert.throws(() => createUnderEnabledContract({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1',
      expiresAtMs: 5000, now: () => 1000, capabilities: [fixture.capability],
      handlers: { [fixture.capability.name]: async () => null }, syntheticTestOnly: true }), { message: 'scope_invalid' });
  } finally {
    registry.exports = realExports;
    delete require.cache[scopePath];
  }
  assert.equal(CONTRACT.enabled, false);
});

// CE-33 同款 require.cache 替换法：把 registry 换成「清单开启」的替身（也可替换固定 handlers 模块），
// 再重新 require scope 模块拿到清单开启下的真实构造入口，退出时逐项还原。
async function withEnabledManifest({ advertised = [], handlers = null }, run) {
  const registryPath = require.resolve('./local-task-tool-registry');
  const scopePath = require.resolve('./local-task-scope.contract');
  const handlersPath = require.resolve('./local-task-handlers.contract');
  require(handlersPath);
  const registry = require.cache[registryPath], fixedModule = require.cache[handlersPath];
  const realExports = registry.exports, realHandlers = fixedModule.exports;
  try {
    registry.exports = { ...realExports, CONTRACT: Object.freeze({ ...CONTRACT, enabled: true, capabilities: [] }),
      getAdvertisedCapabilities: () => Object.freeze(advertised.map(item => realExports.normalizeCapabilityDescriptor(item))) };
    if (handlers) fixedModule.exports = handlers;
    delete require.cache[scopePath];
    return await run(require(scopePath).createLocalTaskScope);
  } finally {
    registry.exports = realExports;
    fixedModule.exports = realHandlers;
    delete require.cache[scopePath];
  }
}

function nonSyntheticOptions(overrides = {}) {
  return { rootVersion: 'root-v1', recipientVersion: 'recipient-v1', expiresAtMs: Date.now() + 30000, ...overrides };
}

test('L0 组合表第1行 清单关闭 + 合成：目录与 handlers 都来自调用方', async () => {
  const h = harness();
  assert.equal(CONTRACT.enabled, false);
  assert.deepEqual(h.scope.advertisedCapabilities(), [fixture.capability.name]);
  const result = await send(h.scope, 'row-1');
  assert.equal(result.ok, true);
  assert.deepEqual(result.output, { recordId: 'fixture-1', acceptedText: 'fixture-only' });
  assert.deepEqual(h.host.records(), [{ id: 'fixture-1', text: 'fixture-only' }]);
});

test('L0 组合表第2行 清单关闭 + 非合成：目录空、handlers 空，派发是 capability_unavailable', async () => {
  const scope = createLocalTaskScope(nonSyntheticOptions());
  assert.deepEqual(scope.advertisedCapabilities(), []);
  assert.deepEqual(await send(scope, 'row-2'), { ok: false, code: 'capability_unavailable' });
});

test('L0 组合表第3行 清单开启 + 合成：scope_invalid，且 DP-3-C 先于 handler 来源判断', async () => {
  await withEnabledManifest({}, async createUnderEnabled => {
    assert.throws(() => createUnderEnabled(nonSyntheticOptions({ syntheticTestOnly: true,
      capabilities: [fixture.capability], handlers: {} })), { message: 'scope_invalid' });
    // 一个参数都不传也照样红：这条只可能来自 DP-3-C，证明它排在最前面。
    assert.throws(() => createUnderEnabled(nonSyntheticOptions({ syntheticTestOnly: true })), { message: 'scope_invalid' });
  });
});

test('L0 组合表第4行 清单开启 + 非合成：handlers 真的来自固定模块并派发到替身实现', async () => {
  const dispatched = [];
  const stub = Object.freeze({ handlers: Object.freeze({ [fixture.capability.name]: async args => {
    dispatched.push(args.text);
    return { echoed: args.text };
  } }) });
  await withEnabledManifest({ advertised: [fixture.capability], handlers: stub }, async createUnderEnabled => {
    const scope = createUnderEnabled(nonSyntheticOptions());
    assert.deepEqual(scope.advertisedCapabilities(), [fixture.capability.name]);
    assert.deepEqual(await send(scope, 'row-4'), { ok: true, code: 'completed',
      evidence: { kind: 'synthetic-record', reference: 'row-4' }, output: { echoed: 'fixture-only' }, remainingCalls: 0 });
  });
  assert.deepEqual(dispatched, ['fixture-only']);
});

test('L0 非合成模式传 handlers 是 scope_invalid，不再静默忽略', () => {
  for (const handlers of [{}, { [fixture.capability.name]: async () => null }]) {
    assert.throws(() => createLocalTaskScope(nonSyntheticOptions({ handlers })), { message: 'scope_invalid' });
  }
});

test('L0 非合成模式传 capabilities 是 scope_invalid，不再静默忽略', () => {
  for (const capabilities of [[], [fixture.capability]]) {
    assert.throws(() => createLocalTaskScope(nonSyntheticOptions({ capabilities })), { message: 'scope_invalid' });
  }
});

test('L0 固定模块里有、manifest 没广告的能力是 scope_invalid', async () => {
  const stub = Object.freeze({ handlers: Object.freeze({ [fixture.capability.name]: async () => null }) });
  await withEnabledManifest({ handlers: stub }, async createUnderEnabled => {
    assert.throws(() => createUnderEnabled(nonSyntheticOptions()), { message: 'scope_invalid' });
  });
});

test('L0 manifest 广告了、固定模块里没有：构造照常，派发维持 capability_unavailable', async () => {
  await withEnabledManifest({ advertised: [fixture.capability] }, async createUnderEnabled => {
    const scope = createUnderEnabled(nonSyntheticOptions());
    assert.deepEqual(scope.advertisedCapabilities(), [fixture.capability.name]);
    assert.deepEqual(await send(scope, 'advertised-only'), { ok: false, code: 'capability_unavailable' });
  });
});

test('L0 清单关闭态下固定 handler 表是替身空表；产品表恰好登记 local_read', () => {
  // 第一条断言的对象是接缝里的空表替身（清单关闭态必须为空，见文件头的接缝注释）。
  const { handlers } = require('./local-task-handlers.contract');
  assert.equal(handlers, TEST_HANDLERS.handlers);
  assert.equal(Object.isFrozen(handlers), true);
  assert.deepEqual(Object.keys(handlers), []);
  // 产品表：接缝之前抓到的真模块，本文件不往它派发，只钉住双层冻结与键集合。
  // 等价断言（每个键都被产品清单广告）在 desktop/local-task-manifest.test.js（item e）。
  assert.equal(Object.isFrozen(realHandlersModule.exports), true);
  assert.equal(Object.isFrozen(realHandlersModule.handlers), true);
  assert.deepEqual(Object.keys(realHandlersModule.handlers), ['local_read']);
});
