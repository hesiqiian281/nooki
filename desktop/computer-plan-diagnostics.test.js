'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { PLAN_FAILURE_MESSAGES, isPlanFailureCode } = require('./computer-plan-diagnostics');
test('plan diagnostic catalogue is the same finite engine resource, not a model reason or execution grant', () => {
  const raw = require('../engine/core/computer_plan_diagnostics.json');
  assert.deepEqual(PLAN_FAILURE_MESSAGES, raw.messages); assert.equal(Object.keys(PLAN_FAILURE_MESSAGES).length, 14);
  assert(Object.isFrozen(PLAN_FAILURE_MESSAGES));
  for (const key of Object.keys(raw.messages)) assert.equal(isPlanFailureCode(key), true);
  for (const raw of ['web_plan_PRIVATE', {}, [], null, true, 'toString', '__proto__']) assert.equal(isPlanFailureCode(raw), false);
  const packageConfig = JSON.parse(fs.readFileSync(require.resolve('../package.json'), 'utf8'));
  assert(packageConfig.build.extraResources.some(row => row.from === 'engine'));
});
