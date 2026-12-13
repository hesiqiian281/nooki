'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { formatLocalTaskAudit } = require('./local-task-audit');

const base = () => ({ contractVersion: 'local-task-v0', capability: 'host-read', requestId: 'req_1', code: 'request-invalid' });
const BASE_LINE = 'contractVersion=local-task-v0 capability=host-read requestId=req_1 code=request-invalid';

test('the five whitelisted fields come out as one line in a fixed order', () => {
  assert.equal(formatLocalTaskAudit(base()), BASE_LINE);
  assert.equal(formatLocalTaskAudit({ ...base(), atMs: 1730000000000 }), BASE_LINE + ' atMs=1730000000000');
});

test('the request body never reaches the log', () => {
  const secret = 'secret-text-123';
  const line = formatLocalTaskAudit({ ...base(), arguments: { text: secret } });
  assert.equal(line, BASE_LINE);
  assert.equal(line.includes(secret), false, 'typed text leaked');
  assert.equal(line.includes('arguments'), false, 'the argument object leaked');
});

test('payload, output and result are dropped like any other unlisted field', () => {
  const line = formatLocalTaskAudit({ ...base(), payload: 'PAYLOAD-SENTINEL', output: 'OUTPUT-SENTINEL', result: 'RESULT-SENTINEL' });
  assert.equal(line, BASE_LINE);
  for (const sentinel of ['PAYLOAD-SENTINEL', 'OUTPUT-SENTINEL', 'RESULT-SENTINEL']) assert.equal(line.includes(sentinel), false, sentinel);
});

test('a Windows path in requestId or contractVersion is normalised away', () => {
  const line = formatLocalTaskAudit({ ...base(), requestId: 'C:\\Users\\private\\req_1', contractVersion: 'D:/Users/private' });
  assert.equal(line, 'contractVersion=invalid capability=host-read requestId=invalid code=request-invalid');
  assert.equal(line.includes('\\'), false, 'a backslash reached the log');
  assert.equal(line.includes('/'), false, 'a slash reached the log');
  assert.equal(line.includes(':'), false, 'a drive colon reached the log');
  assert.equal(line.includes('Users'), false, 'a user path reached the log');
  assert.equal(line.includes('private'), false, 'a user path reached the log');
});

test('requestId and contractVersion are length-capped, so a pathological value cannot flood the log', () => {
  assert.equal(formatLocalTaskAudit({ ...base(), requestId: 'a'.repeat(80) }), BASE_LINE.replace('req_1', 'a'.repeat(80)));
  const capped = formatLocalTaskAudit({ ...base(), requestId: 'a'.repeat(81), contractVersion: 'b'.repeat(4000) });
  assert.equal(capped, 'contractVersion=invalid capability=host-read requestId=invalid code=request-invalid');
  assert.ok(capped.length < 200, 'the audit line stayed short');
});

test('fields outside the whitelist are dropped instead of copied through', () => {
  const line = formatLocalTaskAudit({ ...base(), taskRef: 'deadbeef', scopeRef: 'deadbeef', note: 'hello', at_ms: 1, extra: { a: 1 } });
  assert.equal(line, BASE_LINE);
});

test('atMs is dropped unless it is a positive integer', () => {
  for (const atMs of [0, -1, 1.5, NaN, Infinity, '1730000000000', null, undefined, true]) {
    const line = formatLocalTaskAudit({ ...base(), atMs });
    assert.equal(line, BASE_LINE, 'atMs=' + String(atMs) + ' should be dropped');
  }
  assert.equal(formatLocalTaskAudit({ ...base(), atMs: 1 }), BASE_LINE + ' atMs=1');
});

test('a capability or code outside the closed shape is reported as other', () => {
  const withCapability = (capability) => formatLocalTaskAudit({ ...base(), capability });
  for (const good of ['host-read', 'a', 'a'.repeat(41), 'read1', 'host_read']) assert.equal(withCapability(good), BASE_LINE.replace('host-read', good), good);
  for (const bad of ['', 'A', '1abc', '-abc', 'has space', 'a'.repeat(42), 'host.read', 42, null, undefined]) {
    assert.equal(withCapability(bad), BASE_LINE.replace('host-read', 'other'), String(bad));
  }
  const withCode = (code) => formatLocalTaskAudit({ ...base(), code });
  assert.equal(withCode('budget-exhausted'), BASE_LINE.replace('request-invalid', 'budget-exhausted'));
  assert.equal(withCode('BUDGET_EXHAUSTED'), BASE_LINE.replace('request-invalid', 'other'));
  assert.equal(withCode('scope_invalid'), BASE_LINE.replace('request-invalid', 'scope_invalid'));
});

test('the real snake_case codes survive instead of being flattened to other', () => {
  // The whole point of the underscore: a line that says code=other when the code was
  // host_result_invalid tells nobody what happened.
  for (const code of ['scope_cancelled', 'scope_closed', 'scope_expired', 'request_invalid',
    'scope_mismatch', 'request_replayed', 'capability_unavailable', 'arguments_invalid',
    'budget_exhausted', 'host_result_invalid', 'synthetic_completed', 'completed', 'host_failed']) {
    assert.equal(formatLocalTaskAudit({ ...base(), code }), BASE_LINE.replace('request-invalid', code), code);
  }
});

test('an empty or non-object entry still returns one usable line', () => {
  const empty = 'contractVersion=invalid capability=other requestId=invalid code=other';
  for (const value of [undefined, null, '', 'a string', 42, true, []]) assert.equal(formatLocalTaskAudit(value), empty, String(value));
  assert.equal(formatLocalTaskAudit({}), empty);
});

test('key insertion order does not change the line, and newlines cannot spoof a field', () => {
  const a = formatLocalTaskAudit({ code: 'request-invalid', requestId: 'req_1', capability: 'host-read', contractVersion: 'local-task-v0' });
  const b = formatLocalTaskAudit(base());
  assert.equal(a, b);
  const spoofed = formatLocalTaskAudit({ ...base(), requestId: 'req_1' + String.fromCharCode(10) + 'capability=other' });
  assert.equal(spoofed, BASE_LINE.replace('req_1', 'invalid'));
});

test('no production entry point requires the audit formatter', () => {
  const requireForms = ["require('./local-task-audit')", "require('./local-task-audit.js')"];
  for (const file of ['main.js', 'tool-dispatcher.js', 'preload.js']) {
    const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
    for (const form of requireForms) assert.equal(source.includes(form), false, file + ' contains ' + form);
    assert.equal(source.includes('formatLocalTaskAudit'), false, file + ' names the formatter');
  }
  const scope = fs.readFileSync(path.join(__dirname, 'local-task-scope.contract.js'), 'utf8');
  assert.equal(scope.includes('local-task-audit'), false, 'local-task-scope.contract.js mentions local-task-audit');
});
