'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs, owned, assessLane } = require('../scripts/run-local-task-fixture-electron.cjs');
const ROOT = path.resolve(__dirname, '..');
test('C2-2 probe requires exact opt-in and has no user-selected path/URL/model arguments', () => {
  assert.doesNotThrow(() => parseArgs(['--authorized-hidden-fixture']));
  for (const args of [[], ['--dev'], ['--authorized-hidden-fixture', '--profile', 'PRIVATE'], ['--authorized-hidden-fixture', '--url', 'https://example.com']]) assert.throws(() => parseArgs(args), /usage:/);
});
test('C2-2 cleanup refuses paths outside the recorded owner and the owner itself', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c2-cleanup-test-'));
  const child = path.join(root, 'profile'); fs.mkdirSync(child);
  try {
    assert.equal(owned(root, child), child);
    assert.throws(() => owned(root, root), /unknown_cleanup/);
    assert.throws(() => owned(root, os.tmpdir()), /unknown_cleanup/);
    assert.throws(() => owned(root, path.join(root, 'missing')));
  } finally { fs.rmdirSync(child); fs.rmdirSync(root); }
});
const fixture = () => ({
  detail: { passed: true, rendererPids: [23], cases: [{ passed: true }], shownOrFocused: 0, networkAllowed: 0,
    cleanup: { windows: 0, hooks: 0, channels: 0, getWindowCleared: true,
      host: { disposed: true, acceptedRuns: 0, inFlight: 0, retainedCallers: 0, retainedPromises: 0, retainedTimers: 0 } } },
  curve: { processes: [{ pid: 23, runningSamples: 2, finalState: 'exited' }], cleanupVerified: true, queryFailures: 0, identityChanges: 0 },
});
test('C2-2 acceptance requires actual process exit, metadata cleanup, all cases and no visible windows', () => {
  const ok = fixture(); assert.equal(assessLane('disabled', ok.detail, ok.curve, 0, 0, [], null).passed, true);
  const changes = [h => { h.curve.cleanupVerified = false; }, h => { h.curve.queryFailures = 1; }, h => { h.curve.identityChanges = 1; },
    h => { h.curve.processes[0].finalState = 'running'; }, h => { h.curve.processes[0].runningSamples = 0; }, h => { h.detail.rendererPids = []; },
    h => { h.detail.cleanup.host.retainedTimers = 1; }, h => { h.detail.cleanup.host.inFlight = 1; }, h => { h.detail.cleanup.getWindowCleared = false; },
    h => { h.detail.cases = []; }, h => { h.detail.shownOrFocused = 1; }, h => { h.detail.networkAllowed = 1; }];
  for (const change of changes) { const h = fixture(); change(h); assert.equal(assessLane('disabled', h.detail, h.curve, 0, 0, [], null).passed, false); }
  assert.equal(assessLane('disabled', ok.detail, ok.curve, 1, 0, [], null).passed, false);
  assert.equal(assessLane('disabled', ok.detail, ok.curve, 0, 1, [], null).passed, false);
  assert.equal(assessLane('disabled', ok.detail, ok.curve, 0, 0, [], 'failure').passed, false);
});
test('C2-2 journal readback cannot substitute for UI delivery or missing cases', () => {
  const h = fixture(); h.detail.cases = Array.from({ length: 8 }, () => ({ passed: true })); h.detail.cleanup.host.acceptedRuns = 8;
  const journals = Array.from({ length: 8 }, () => ({ state: 'terminal_recorded', contractCode: 'completed' }));
  assert.equal(assessLane('lifecycle', h.detail, h.curve, 0, 0, journals, null).passed, true);
  assert.equal(assessLane('lifecycle', h.detail, h.curve, 0, 0, journals.slice(1), null).passed, false);
  journals[0].state = 'uncertain'; assert.equal(assessLane('lifecycle', h.detail, h.curve, 0, 0, journals, null).passed, false);
});
test('C2-2 harness excludes real app main, global scan, screen capture and Node page access', () => {
  const source = fs.readFileSync(path.join(ROOT, 'scripts/local-task-fixture-electron-probe.cjs'), 'utf8');
  for (const bad of ["require('../desktop/main", 'desktopCapturer', 'capturePage(', '.show(', '.focus(', 'nodeIntegration: true', 'sandbox: false']) assert.equal(source.includes(bad), false);
  const page = fs.readFileSync(path.join(ROOT, 'scripts/fixtures/local-task-fixture-diagnostic.html'), 'utf8');
  assert(page.includes("connect-src 'none'")); assert(page.includes("form-action 'none'"));
  assert(!fs.readFileSync(path.join(ROOT, 'scripts/fixtures/local-task-fixture-diagnostic-page.js'), 'utf8').includes('innerHTML'));
});
