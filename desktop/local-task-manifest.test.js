'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const fixture = require('../scripts/fixtures/local-task-capability.fixture.json');
const { CONTRACT, getAdvertisedCapabilities } = require('./local-task-tool-registry');
const { createLocalTaskScope, createLocalTaskRequest } = require('./local-task-scope.contract');
const handlersModule = require('./local-task-handlers.contract');

// 本文件不 patch 任何东西：它盯的就是**出厂状态**。要 patch 的合成路径在
// desktop/local-task-contract.test.js（那里把清单换成「关闭态替身」，因为
// desktop/local-task-scope.contract.js:41 的 DP-3-C 让产品清单开启后合成作用域必抛）。
const ROOT = path.resolve(__dirname, '..');
const FIXTURE = path.join(ROOT, 'scripts', 'fixtures', 'local-task-capability.fixture.json');
const FIXED_HANDLERS = handlersModule.handlers;

// 非合成作用域：目录与 handler 都只能来自模块自身，调用方一个都不传。
function liveScope({ callBudget = 4 } = {}) {
  let token = 0;
  return createLocalTaskScope({ rootVersion: 'root-v1', recipientVersion: 'recipient-v1',
    expiresAtMs: Date.now() + 60000, callBudget, tokenFactory: () => (++token).toString(16).padStart(32, '0') });
}

function call(scope, { requestId, capability = 'local_read', args = {} }) {
  return scope.dispatch(createLocalTaskRequest(scope, { requestId, capability, arguments: args }));
}

test('L0 出厂清单：enabled 为 true，恰好广告一条 local_read，五个字段逐个对得上', () => {
  assert.equal(CONTRACT.enabled, true);
  assert.equal(Array.isArray(CONTRACT.capabilities), true);
  assert.deepEqual(CONTRACT.capabilities, [{ name: 'local_read', domain: 'local',
    effect: 'read', evidence: 'host-observation', authorization: 'task-scope',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } }]);

  const advertised = getAdvertisedCapabilities();
  assert.equal(advertised.length, 1);
  const [descriptor] = advertised;
  assert.equal(descriptor.name, 'local_read');
  assert.equal(descriptor.effect, 'read');
  assert.equal(descriptor.evidence, 'host-observation');
  assert.equal(descriptor.authorization, 'task-scope');
  // parameters 是空对象 schema：四个键都在、properties 没有任何字段 → 任何参数都非法。
  assert.deepEqual(Object.keys(descriptor.parameters).sort(),
    ['additionalProperties', 'properties', 'required', 'type']);
  assert.equal(descriptor.parameters.type, 'object');
  assert.equal(descriptor.parameters.additionalProperties, false);
  assert.deepEqual(Object.keys(descriptor.parameters.properties), []);
  assert.deepEqual(descriptor.parameters.required, []);
  assert.equal(Object.isFrozen(descriptor), true);
});

test('L0 DP-3-C 产品级证明：出厂清单开启之下，合成作用域必抛 scope_invalid', () => {
  const build = overrides => () => createLocalTaskScope({ rootVersion: 'root-v1',
    recipientVersion: 'recipient-v1', expiresAtMs: Date.now() + 30000, ...overrides });
  // 注入全给齐也照样红：能红只可能来自 DP-3-C（scope 第 41 行），不是 handler 来源判断。
  assert.throws(build({ syntheticTestOnly: true, capabilities: [fixture.capability],
    handlers: { [fixture.capability.name]: async () => null } }), { message: 'scope_invalid' });
  // 一个注入参数都不给也红：排除「恰好被别的分支挡下」的巧合。
  assert.throws(build({ syntheticTestOnly: true }), { message: 'scope_invalid' });
  // 同一个工厂、去掉 syntheticTestOnly 就建得起来：红点是标志位，不是工厂坏了。
  assert.equal(typeof build({})().snapshot().taskRef, 'string');
});

test('L0 出厂清单 + 非合成作用域：local_read 派发到固定表的 readFixture', async () => {
  const scope = liveScope({ callBudget: 3 });
  assert.deepEqual(scope.advertisedCapabilities(), ['local_read']);
  const result = await call(scope, { requestId: 'manifest-read-1' });
  assert.equal(result.ok, true);
  // 2026-10-22 起回执 code 依模式取值：非合成派发是 completed，合成派发仍是 synthetic_completed。
  assert.equal(result.code, 'completed');
  assert.deepEqual(result.evidence, { kind: 'host-observation', reference: 'manifest-read-1' });
  assert.equal(result.remainingCalls, 2);
  assert.deepEqual(Object.keys(result), ['ok', 'code', 'evidence', 'output', 'remainingCalls']);

  // output 恰好是 host 适配层的五键，bytes 是正文本身（不是摘要、不是路径）。
  assert.deepEqual(Object.keys(result.output).sort(), ['bytes', 'dev', 'ino', 'mtimeMs', 'sha256']);
  const raw = fs.readFileSync(FIXTURE);
  assert.equal(result.output.bytes, raw.toString('utf8'));
  assert.equal(result.output.bytes.includes('local_fixture_echo'), true);
  assert.equal(result.output.sha256, crypto.createHash('sha256').update(raw).digest('hex'));
  assert.equal(Number.isInteger(result.output.dev), true);
  assert.equal(Number.isInteger(result.output.ino), true);
  assert.equal(typeof result.output.mtimeMs, 'number');
  assert.equal(Object.isFrozen(result.output), true);
});

test('L0 非合成作用域：未知能力是 capability_unavailable，非空参数是 arguments_invalid', async () => {
  const scope = liveScope({ callBudget: 4 });
  // local_write 本身是合法名字形状，只是没被广告 → 落在 capability_unavailable，不是 request_invalid。
  assert.deepEqual(await call(scope, { requestId: 'cap-unknown', capability: 'local_write' }),
    { ok: false, code: 'capability_unavailable' });
  // parameters.properties 为空 → 任何键都不在 schema 里（含看起来无害的布尔键）。
  assert.deepEqual(await call(scope, { requestId: 'arg-path', args: { path: 'C:\\Users\\private' } }),
    { ok: false, code: 'arguments_invalid' });
  assert.deepEqual(await call(scope, { requestId: 'arg-bool', args: { dryRun: true } }),
    { ok: false, code: 'arguments_invalid' });
  // 三次拒绝都不烧预算：随后一次正常派发的 remainingCalls 仍是满额减一。
  assert.equal((await call(scope, { requestId: 'after-denials' })).remainingCalls, 3);
});

test('L0 反向缺口的守卫：固定表每个键都必须在出厂清单里被广告，键集合恰好 { local_read }', () => {
  const advertised = new Set(getAdvertisedCapabilities().map(item => item.name));
  const tableKeys = Object.keys(FIXED_HANDLERS).sort();
  assert.deepEqual(tableKeys, ['local_read']);
  for (const name of tableKeys) {
    assert.equal(advertised.has(name), true, name + ' 在固定表里，但出厂清单没广告它');
    assert.equal(typeof FIXED_HANDLERS[name], 'function', name + ' 不是函数');
  }
  assert.equal(Object.isFrozen(handlersModule), true);
  assert.equal(Object.isFrozen(FIXED_HANDLERS), true);
  assert.deepEqual(Object.keys(handlersModule), ['handlers']);
});
