'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createNamedLookupAudit } = require('./computer-named-lookup-audit');

test('lookup audit separates attempted work from receipts and measures rejection without swallowing it', async () => {
  let time = 0;
  const logs = [], audit = createNamedLookupAudit((...v) => logs.push(v.join(' ')), {
    now: () => time, runId: 'c22abea01d41', requestId: 'PRIVATE contact',
  });
  await audit.track('lookup', async () => { time += 12; return { ok: false }; });
  await audit.track('scroll', async () => { time += 7; return true; });
  await audit.track('scroll', async () => { time += 5; return false; });
  const abort = new Error('PRIVATE input and title');
  await assert.rejects(audit.track('search', async () => { time += 9; throw abort; }), error => error === abort);
  await audit.track('settle', async () => { time += 2; });
  assert.match(audit.recoveryDescription(), /查找 1 次（尝试 2 次）/);
  assert.match(audit.recoveryDescription(), /未取得查询投递回执/);
  audit.finish(); audit.finish();
  assert.equal(logs.length, 1);
  assert.match(logs[0], /lookup=1\/0\/12ms; scroll=2\/1\/12ms; search=1\/0\/9ms/);
  assert.match(logs[0], /run=c22abea01d41; request=unavailable/);
  assert.match(logs[0], /settle=1\/1\/2ms/);
  assert.doesNotMatch(logs[0], /PRIVATE/);
});

test('audit failures cannot change native results and independent requests never inherit counters', async () => {
  const audit = createNamedLookupAudit(() => { throw new Error('logger unavailable'); }, { now: () => { throw new Error('clock unavailable'); } });
  const receipt = { ok: true };
  assert.equal(await audit.track('lookup', () => receipt), receipt);
  assert.doesNotThrow(() => audit.finish());
  const next = createNamedLookupAudit(() => {});
  assert.match(next.recoveryDescription(), /查找 0 次（尝试 0 次）；未尝试窗口搜索/);
});
