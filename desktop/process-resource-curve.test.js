'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { analyze, parseArgs, electronCoverage } = require('../scripts/process-resource-curve.cjs');
const stamp = tick => new Date(Date.UTC(2026, 9, 26) + tick * 1000).toISOString();
const sample = (tick, extra = {}) => ({ event: 'sample', tick, ts: stamp(tick), pid: 42, started: '123456789', name: 'python.exe',
  state: 'running', cpuSeconds: tick / 10, workingSetMB: 50, handleCount: 30, gdiObjects: 0, ...extra });
const tick = (n, identities = 1) => ({ event: 'tick', tick: n, ts: stamp(n), identities });

test('owned curves preserve real zero GDI and require two explicit complete exit samples', () => {
  const rows = [sample(1), tick(1), sample(2), tick(2), sample(3, { state: 'exited' }), tick(3), sample(4, { state: 'exited' }), tick(4)];
  const result = analyze(rows, [], 4);
  assert.equal(result.cleanupVerified, true);
  assert.equal(result.processes[0].runningSamples, 2);
  assert.equal(result.processes[0].cpuPercentOfMachine, 2.5);
  assert.equal(result.processes[0].gdiObjects.peak, 0);
  assert.equal(result.curves.at(-1).workingSetMB, 0);
});

for (const state of ['unavailable', 'identity_changed', 'running']) {
  test('a final ' + state + ' process cannot prove recovery', () => {
    const result = analyze([sample(1), tick(1), sample(2, { state }), tick(2)], []);
    assert.equal(result.cleanupVerified, false);
    if (state !== 'running') assert.equal(result.curves.at(-1).handleCount, null);
  });
}

test('missing metrics and missing rows never become zero usage', () => {
  const result = analyze([sample(1, { gdiObjects: null, cpuSeconds: null }), tick(1), tick(2)], []);
  assert.equal(result.curves[0].gdiObjects, null);
  assert.equal(result.curves[1].workingSetMB, null);
  assert.equal(result.processes[0].cpuSeconds, null);
  assert.equal(result.cleanupVerified, false);
  assert.equal(analyze([], []).cleanupVerified, false);
  assert.equal(analyze([tick(1, 0), tick(2, 0)], []).cleanupVerified, false, 'empty identity sets do not prove cleanup');
});

test('PID reuse is separated by creation identity and a live replacement cannot hide behind an old exit', () => {
  const result = analyze([sample(1), tick(1), sample(2, { state: 'exited' }), sample(2, { started: '987654321' }), tick(2, 2)], []);
  assert.equal(result.processes.length, 2);
  assert.equal(result.cleanupVerified, false);
});

test('idle recovery samples are bounded by the next scenario and do not extend task duration', () => {
  const events = [{ curveEvent: 'end', scenario: 'cancel', ts: Date.parse(stamp(1)) },
    { curveEvent: 'begin', scenario: 'fresh', ts: Date.parse(stamp(3)) }];
  const result = analyze([sample(2), tick(2), sample(4), tick(4)], events);
  assert.equal(result.recoveries[0].idleSamples, 1);
  assert.equal(result.recoveries[0].last.ts, stamp(2));
});

test('curve CLI is opt in, fixed lane only and cannot target a user PID or execute an arbitrary program', () => {
  assert.equal(parseArgs(['--authorized-offline-fixture', '--lane', 'browser']), 'browser');
  assert.equal(parseArgs(['--authorized-offline-fixture', '--lane', 'native']), 'native');
  assert.equal(parseArgs(['--authorized-offline-fixture', '--lane', 'electron']), 'electron');
  for (const args of [[], ['--live'], ['--authorized-offline-fixture', '--pid', '42'],
    ['--authorized-offline-fixture', '--lane', 'browser', '--run', 'anything'], ['--authorized-offline-fixture', '--lane', 'user']]) {
    assert.throws(() => parseArgs(args));
  }
});

function electronTrace() {
  const scenarios = ['normal', 'window-destroy', 'renderer-crash', 'scope-cancel', 'normal-recovery'];
  const samples = [sample(1, { pid: 100, name: 'electron.exe' }), sample(2, { pid: 100, name: 'electron.exe' })];
  const events = [{ curveEvent: 'electron-ready', electronPid: 100, ts: Date.parse(stamp(0)) }];
  const stages = scenarios.map((scenario, index) => {
    const rendererPid = 200 + index, start = 3 + index * 4;
    events.push({ curveEvent: 'renderer-ready', scenario, rendererPid, ts: Date.parse(stamp(start)) },
      { curveEvent: 'end', scenario, ts: Date.parse(stamp(start + 3)) });
    samples.push(sample(start + 1, { pid: rendererPid, name: 'electron.exe' }), sample(start + 2, { pid: rendererPid, name: 'electron.exe' }));
    return { scenario, rendererPid, passed: true, shownOrFocused: 0,
      diagnostics: { activeViews: 0, windows: 0, cleaning: 0, pendingNativeCleanup: 0 },
      preview: { frames: 0, timers: 0, retainedDataUrlChars: 0 } };
  });
  events.push({ curveEvent: 'electron-result', result: { passed: true, electronPid: 100, stages,
    quota: { profiles: 8, ninthDenied: true, responses: 8, windowsBefore: 0, windowsAfter: 0 } } });
  return { samples, events, stages };
}

test('Electron coverage requires the real main and every scenario renderer, not a family-name hit', () => {
  const trace = electronTrace();
  assert.equal(electronCoverage(trace.samples, trace.events), true);
  assert.equal(electronCoverage(trace.samples.filter(row => row.pid !== 204), trace.events), false);
  assert.equal(electronCoverage(trace.samples.filter(row => row.pid !== 100), trace.events), false);
});

test('renderer counters from another stage, reused identity or missing GDI do not prove Electron coverage', () => {
  for (const mode of ['other-stage', 'identity-changed', 'missing-gdi']) {
    const { samples, events } = electronTrace();
    const row = samples.find(value => value.pid === 202);
    if (mode === 'other-stage') row.ts = stamp(1);
    else if (mode === 'identity-changed') row.started = 'new-identity';
    else row.gdiObjects = null;
    assert.equal(electronCoverage(samples, events), false, mode);
  }
});

test('pending native cleanup, retained preview or a visible fixture cannot be classified as recovered', () => {
  for (const mode of ['native', 'preview', 'shown', 'no-result']) {
    const trace = electronTrace();
    if (mode === 'native') trace.stages[1].diagnostics.pendingNativeCleanup = 1;
    else if (mode === 'preview') trace.stages[2].preview.retainedDataUrlChars = 500;
    else if (mode === 'shown') trace.stages[3].shownOrFocused = 1;
    else trace.events.pop();
    assert.equal(electronCoverage(trace.samples, trace.events), false, mode);
  }
});

test('Electron quota evidence must show ninth rejection without another response or window', () => {
  for (const change of [{ responses: 9 }, { ninthDenied: false }, { windowsAfter: 1 }, { profiles: 0 }]) {
    const trace = electronTrace();
    Object.assign(trace.events.at(-1).result.quota, change);
    assert.equal(electronCoverage(trace.samples, trace.events), false);
  }
});

test('unapproved curve CLI exits before creating a worker or evidence directory', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'process-resource-curve.cjs'), '--lane', 'browser'],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /usage:/);
  assert.equal(result.stdout, '');
});

test('owned sampler and synthetic resident fixture parse without executing any process query or payload', () => {
  const scripts = ['sample-owned-process-tree.ps1', 'fixtures/resource-resident-fixture.ps1', 'render-resource-curves.ps1', 'render-electron-session-comparison.ps1']
    .map(file => path.join(__dirname, '..', 'scripts', file).replace(/'/g, "''"));
  const command = scripts.map(file => `$t=$null;$e=$null;[System.Management.Automation.Language.Parser]::ParseFile('${file}',[ref]$t,[ref]$e)|Out-Null;if($e.Count){exit 1}`).join(';');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
