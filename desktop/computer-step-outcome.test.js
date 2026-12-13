'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { computerStepOutcome, COMPUTER_STEP_OUTCOMES, UNCERTAIN_STATUSES } = require('./computer-step-outcome');

test('the vocabulary stays exactly three words', () => {
  assert.deepEqual([...COMPUTER_STEP_OUTCOMES], ['done', 'not_started', 'uncertain']);
});

test('a verified action is done', () => {
  assert.equal(computerStepOutcome({ ok: true, status: 'ok' }), 'done');
  assert.equal(computerStepOutcome({ ok: true, status: 'input_sent' }), 'done');
  assert.equal(computerStepOutcome({ ok: true, status: 'inspected' }), 'done');
});

test('a refusal that never reached the window is not_started', () => {
  assert.equal(computerStepOutcome({ ok: false, status: 'field_scope_changed', stepConsumed: false }), 'not_started');
  assert.equal(computerStepOutcome({ ok: false, status: 'named_target_missing' }), 'not_started');
  assert.equal(computerStepOutcome({ ok: false, status: 'helper_unavailable' }), 'not_started');
  assert.equal(computerStepOutcome({ ok: false }), 'not_started');
});

test('anything that may have been issued is uncertain', () => {
  for (const status of ['uncertain', 'input_uncertain', 'input_sent', 'cancelled_after_input', 'post_action_observation_failed']) {
    assert.equal(computerStepOutcome({ ok: false, status }), 'uncertain', status);
  }
  assert.equal(computerStepOutcome({ ok: false, status: 'ok', uncertain: true }), 'uncertain');
  assert.equal(computerStepOutcome({ ok: true, uncertain: true }), 'uncertain', 'the doubt wins over ok');
});

test('a missing or hostile result never claims the step finished cleanly', () => {
  assert.equal(computerStepOutcome(null), 'uncertain');
  assert.equal(computerStepOutcome(undefined), 'uncertain');
  assert.equal(computerStepOutcome('ok'), 'uncertain');
  assert.equal(computerStepOutcome({ ok: false, status: 42 }), 'not_started');
  for (const value of [null, undefined, 'x', 7, false]) assert.notEqual(computerStepOutcome(value), 'done');
});

test('the desktop tool pump stamps every computer_ result before it is acknowledged', () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.match(source, /const \{ computerStepOutcome \} = require\('\.\/computer-step-outcome'\);/);
  // The pump moved into desktop-tool-pump.js, so the stamp, its computer_ guard and the
  // acknowledgement have to be found in the module that owns them — and nowhere else.
  const pump = fs.readFileSync(path.join(__dirname, 'desktop-tool-pump.js'), 'utf8');
  const stamp = pump.indexOf('toolResult = { ...toolResult, outcome: deps.computerStepOutcome(toolResult) };');
  assert.ok(stamp > 0, 'the pump must stamp the outcome');
  assert.equal(source.indexOf('toolResult = { ...toolResult, outcome'), -1, 'main.js keeps no copy of the stamp');
  assert.equal(pump.indexOf('toolResult = { ...toolResult, outcome', stamp + 1), -1, 'stamped exactly once');
  const guard = pump.lastIndexOf("if (request.toolName.startsWith('computer_'))", stamp);
  assert.ok(guard > 0 && stamp - guard < 80, 'only computer_ results are stamped');
  const ack = pump.indexOf("'/app/api/tools/respond'", stamp);
  assert.ok(ack > stamp, 'the stamp must happen before the result is acknowledged');
});

test('the uncertain vocabulary matches the host list it came from', () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const match = /STEP_ROLLBACK_ISSUED_STATUSES = new Set\(\[([^\]]*)\]\)/.exec(source);
  assert.ok(match, 'main.js must still declare the issued status list');
  const hostStatuses = [...match[1].matchAll(/'([a-z_]+)'/g)].map(row => row[1]).sort();
  assert.deepEqual(hostStatuses, [...UNCERTAIN_STATUSES].sort(), 'the two lists drifted apart');
});
