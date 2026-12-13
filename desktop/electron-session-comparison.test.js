'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { comparisonMode, summarizeComparison } = require('../scripts/electron-session-comparison.cjs');
const { parseArgs } = require('../scripts/process-resource-curve.cjs');
const stamp = value => new Date(Date.UTC(2026, 9, 26) + value * 1000).toISOString();
const ts = value => Date.parse(stamp(value));
function trace(mode = 'page') {
  const samples = [], events = [{ curveEvent: 'comparison-ready', mode, electronPid: 100, ts: ts(0) }];
  const row = (time, extra = {}) => ({ event: 'sample', ts: stamp(time), pid: 100, started: 'main-identity',
    name: 'electron.exe', state: 'running', cpuSeconds: time / 10, workingSetMB: 80, handleCount: 100,
    gdiObjects: 12, ...extra });
  for (let time = 1; time <= 51; time++) {
    const profiles = Math.min(8, Math.max(0, Math.floor((time - 7) / 5) + 1));
    samples.push(row(time, { handleCount: 100 + profiles * 10 }));
  }
  const stages = Array.from({ length: 8 }, (_, index) => {
    const start = 4 + index * 5, scenario = mode + '-' + (index + 1), rendererPid = 200 + index;
    events.push({ curveEvent: 'begin', scenario, ts: ts(start) },
      { curveEvent: 'renderer-ready', scenario, rendererPid, ts: ts(start) },
      { curveEvent: 'end', scenario, ts: ts(start + 3) });
    if (mode !== 'session') for (const offset of [1, 2]) samples.push(row(start + offset, { pid: rendererPid, started: 'renderer-' + index }));
    return { scenario, passed: true, windows: 0, cleanupCompleted: true, shownOrFocused: 0, rendererPid: mode === 'session' ? null : rendererPid };
  });
  events.push({ curveEvent: 'comparison-settled', ts: ts(52) },
    { curveEvent: 'electron-result', result: { passed: true, comparison: mode, stages, electronPid: 100, shownOrFocused: 0 } });
  return { samples, events, stages };
}

test('comparison CLI is explicitly opt in, electron only and limited to three fixed modes', () => {
  assert.equal(comparisonMode([], 'electron'), null);
  for (const mode of ['session', 'window', 'page']) {
    assert.equal(comparisonMode(['--comparison', mode], 'electron'), mode);
    assert.equal(parseArgs(['--authorized-offline-fixture', '--lane', 'electron', '--comparison', mode]), 'electron');
  }
  for (const args of [['--comparison', 'anything'], ['--comparison', 'page', 'extra'], ['page'], ['--pid', '1']]) {
    assert.throws(() => comparisonMode(args, 'electron'));
  }
  assert.throws(() => comparisonMode(['--comparison', 'page'], 'browser'));
  assert.throws(() => parseArgs(['--authorized-offline-fixture', '--lane', 'native', '--comparison', 'session']));
});

test('comparison records owned main growth and settled counts without substituting controller or exited rows', () => {
  const { samples, events } = trace();
  samples.push({ ...samples[0], pid: 42, name: 'node.exe', handleCount: 99999 },
    { ...samples[0], ts: stamp(53), state: 'exited', handleCount: 0 });
  const result = summarizeComparison(samples, events, 'page');
  assert.equal(result.covered, true);
  assert.equal(result.points.length, 9);
  assert.equal(result.points[0].handles, 100);
  assert.equal(result.points.at(-1).handles, 180);
  assert.deepEqual(result.deltas, Array(8).fill(10));
  assert.equal(result.settled.handles, 180);
  assert.match(result.boundary, /not proof/);
});

test('missing baseline, stage idle, native metrics or creation identity cannot pass comparison coverage', () => {
  for (const mode of ['baseline', 'idle', 'gdi', 'identity']) {
    const t = trace();
    if (mode === 'baseline') t.samples = t.samples.filter(row => row.pid !== 100 || ![stamp(2), stamp(3)].includes(row.ts));
    if (mode === 'idle') t.samples = t.samples.filter(row => row.pid !== 100 || row.ts !== stamp(8));
    if (mode === 'gdi') t.samples[0].gdiObjects = null;
    if (mode === 'identity') t.samples[0].started = 'reused-pid';
    assert.equal(summarizeComparison(t.samples, t.events, 'page').covered, false, mode);
  }
});

test('pending cleanup, visible windows, wrong mode and absent fixture result preserve failure', () => {
  for (const mode of ['cleanup', 'window', 'shown', 'wrong-mode', 'no-result']) {
    const t = trace();
    if (mode === 'cleanup') t.stages[0].cleanupCompleted = false;
    if (mode === 'window') t.stages[0].windows = 1;
    if (mode === 'shown') t.stages[0].shownOrFocused = 1;
    if (mode === 'wrong-mode') t.events.at(-1).result.comparison = 'session';
    if (mode === 'no-result') t.events.pop();
    assert.equal(summarizeComparison(t.samples, t.events, 'page').covered, false, mode);
  }
});

test('window and page comparisons require every renderer in its actual phase; session mode requires none', () => {
  const s = trace('session');
  assert.equal(summarizeComparison(s.samples, s.events, 'session').covered, true);
  for (const mode of ['window', 'page']) {
    const t = trace(mode);
    assert.equal(summarizeComparison(t.samples, t.events, mode).covered, true);
    t.samples = t.samples.filter(row => row.pid !== 207);
    assert.equal(summarizeComparison(t.samples, t.events, mode).covered, false);
  }
});

test('short or absent final cooldown cannot stand in for delayed native cleanup observation', () => {
  for (const mode of ['short', 'missing', 'sparse']) {
    const t = trace();
    if (mode === 'short') t.events.find(row => row.curveEvent === 'comparison-settled').ts = ts(45);
    if (mode === 'missing') t.events = t.events.filter(row => row.curveEvent !== 'comparison-settled');
    if (mode === 'sparse') t.samples = t.samples.filter(row => row.pid !== 100 || Date.parse(row.ts) < ts(44));
    assert.equal(summarizeComparison(t.samples, t.events, 'page').covered, false);
  }
});
