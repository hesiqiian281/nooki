'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CHECKER = path.join(__dirname, '..', 'scripts', 'check-undefined-calls.cjs');

function runOver(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'undefined-calls-'));
  try {
    fs.mkdirSync(path.join(root, 'desktop'), { recursive: true });
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(root, 'desktop', name), body);
    const result = spawnSync(process.execPath, [CHECKER], { encoding: 'utf8', env: { ...process.env, UNDEFINED_CALLS_ROOT: root } });
    return { status: result.status, out: (result.stdout || '') + (result.stderr || '') };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a call to a name nothing defines fails the check', () => {
  const { status, out } = runOver({ 'ui-like.js': 'stopNapcatQrPoll();' });
  assert.strictEqual(status, 1);
  assert.match(out, /stopNapcatQrPoll\(\) is never defined anywhere/);
});

test('the same call passes once the real function exists', () => {
  const { status, out } = runOver({ 'ui-like.js': 'function stopNapcatQrPolling() {}' + String.fromCharCode(10) + 'stopNapcatQrPolling();' });
  assert.strictEqual(status, 0, out);
});

test('names inside strings and comments are never counted as calls', () => {
  const body = ['// stopNapcatQrPoll();', "const label = 'stopNapcatQrPoll()';", 'report(label);', 'function report() {}'].join(String.fromCharCode(10));
  const { status, out } = runOver({ 'quiet.js': body });
  assert.strictEqual(status, 0, out);
});

test('a destructured parameter default declares its name', () => {
  const body = ['function start({ publishView = () => {} } = {}) {', '  publishView();', '}', 'start();'].join(String.fromCharCode(10));
  const { status, out } = runOver({ 'options.js': body });
  assert.strictEqual(status, 0, out);
});

test('check-all runs the guard and no longer stops at the first failure', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'check-all.ps1'), 'utf8');
  assert.match(script, /Undefined call check/, 'the guard must be one of the steps');
  assert.match(script, /failedChecks\.Add/, 'failures are collected instead of thrown');
  assert.match(script, /exit 1/, 'a collected failure still fails the run');
});
