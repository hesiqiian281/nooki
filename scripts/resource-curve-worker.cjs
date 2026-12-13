'use strict';
// An owned Node harness, NOT the Electron main process or a real model.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const fs = require('node:fs');
const { createResidentProbe } = require('../desktop/native-resident-probe');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const emit = (event, fields = {}) => process.stdout.write(JSON.stringify({ curveEvent: event, ts: Date.now(), ...fields }) + '\n');

async function resident() {
  let starts = 0;
  const probe = createResidentProbe({ timeoutMs: 3000, idleMs: 400,
    spawnFn: (...args) => { starts++; return spawn(...args); } });
  const script = path.join(__dirname, 'fixtures', 'resource-resident-fixture.ps1');
  try {
    for (const mode of ['ok', 'abort', 'timeout', 'invalid', 'ok']) {
      emit('begin', { scenario: 'resident-' + mode });
      const controller = new AbortController();
      let timer;
      try {
        if (mode === 'abort') timer = setTimeout(() => controller.abort(), 1500);
        const result = await probe.request(script, { mode: ['abort', 'timeout'].includes(mode) ? 'hang' : mode }, controller.signal);
        if (mode === 'ok') assert.equal(result.value?.ok, true);
        else if (mode === 'invalid') assert.equal(result.failed, true);
        else assert.equal(result.value, null);
      } finally { clearTimeout(timer); }
      await delay(1500);
      assert.equal(probe.status(), null);
      emit('end', { scenario: 'resident-' + mode, passed: true });
      await delay(1800);
    }
    assert.equal(starts, 5, 'faults cannot cause automatic retries');
    return { passed: true, starts, adapter: 'actual-native-resident-probe', helperPayload: 'synthetic-no-UIA' };
  } finally { probe.stop(); }
}

async function resourceHost() {
  emit('begin', { scenario: 'resource-pins' });
  const child = spawn(process.execPath, [path.join(__dirname, 'computer-resource-host-probe.cjs'), '--resource-curve-hold'],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '';
  child.stdout.on('data', value => { output += value; });
  child.stderr.on('data', value => { errors = (errors + value).slice(-4000); });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  assert.equal(code, 0, errors);
  const result = JSON.parse(output.trim().split(/\r?\n/).at(-1));
  assert.equal(result.passed, true);
  emit('end', { scenario: 'resource-pins', passed: true });
  return result;
}

async function run(lane, comparison = null) {
  if (lane === 'electron') {
    const output = fs.mkdtempSync(path.join(__dirname, '..', '.runtime-cache', 'electron-curve-'));
    const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE;
    const child = spawn(require('electron'), [path.join(__dirname, 'resource-electron-fixture.cjs'), '--authorized-hidden-fixture', output,
      ...(comparison ? ['--comparison', comparison] : [])],
      { cwd: path.resolve(__dirname, '..'), env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '', result;
    child.stdout.setEncoding('utf8'); child.stdout.on('data', value => {
      process.stdout.write(value); buffer += value;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        try { const row = JSON.parse(line); if (row.curveEvent === 'electron-result') result = row.result; } catch { /* native log */ }
      }
    });
    child.stderr.pipe(process.stderr, { end: false });
    try {
      const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
      assert.equal(code, 0, 'owned Electron fixture failed'); assert.equal(result?.passed, true);
      return { ...result, fixtureDirectory: output };
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); }
  }
  if (lane === 'browser') {
    const { main } = require('./browser-main-owned-offline-probe.cjs');
    const results = [];
    for (const scenario of ['submit', 'submit-stop', 'submit-budget', 'submit']) {
      emit('begin', { scenario });
      const result = await main(['--authorized-offline-fixture', '--scenario', scenario], { sampleHoldMs: 2200 });
      assert.equal(result.status, 'passed');
      emit('end', { scenario, passed: true }); results.push(result);
      await delay(3000);
    }
    return { passed: true, results, rendererAndDialog: 'substitutes', realModelCalls: 0 };
  }
  assert.equal(lane, 'native');
  const pins = await resourceHost(); await delay(3000);
  return { passed: true, pins, resident: await resident() };
}

if (require.main === module) {
  const lane = process.argv[2];
  assert(['browser', 'native', 'electron'].includes(lane));
  const { comparisonMode } = require('./electron-session-comparison.cjs');
  const comparison = comparisonMode(process.argv.slice(3), lane);
  const input = readline.createInterface({ input: process.stdin });
  let started = false;
  emit('ready', { pid: process.pid });
  input.on('line', command => {
    if (command !== 'go' || started) return;
    started = true;
    run(lane, comparison).then(async result => {
      emit('result', { result }); await delay(2000); input.close(); process.stdin.destroy();
    }, error => {
      emit('failure', { reason: error.message.slice(0, 500) }); process.exitCode = 1;
      input.close(); process.stdin.destroy();
    });
  });
}
module.exports = { run };
