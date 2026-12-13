'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { assessSourceEntry } = require('../scripts/run-local-task-source-entry.cjs');
function fixture() {
  return { detail: { passed: true, nativeVisibilityViolations: 0, cases: Array.from({ length: 3 }, () => ({ passed: true })),
    cleanup: { window: 0, hooks: 0, registered: false,
      host: { disposed: true, acceptedRuns: 0, inFlight: 0, retainedCallers: 0, retainedPromises: 0, retainedTimers: 0 } } },
  curve: { processes: [{ pid: 42, runningSamples: 2, finalState: 'exited' }], cleanupVerified: true, queryFailures: 0, identityChanges: 0 } };
}
test('C2-3B source entry acceptance requires cases, renderer samples and actual completed cleanup', () => {
  const h = fixture(); assert(assessSourceEntry('hidden', h.detail, h.curve, 0, 0, [], [42], null));
  for (const change of [h => { h.detail.cases = []; }, h => { h.detail.nativeVisibilityViolations = 1; },
    h => { h.detail.cleanup.hooks = 1; }, h => { h.detail.cleanup.registered = true; }, h => { h.detail.cleanup.host.inFlight = 1; },
    h => { h.curve.cleanupVerified = false; }, h => { h.curve.processes[0].finalState = 'running'; }, h => { h.curve.processes[0].runningSamples = 0; },
    h => { h.curve.identityChanges = 1; }, h => { h.curve.queryFailures = 1; }]) {
    const row = fixture(); change(row); assert.equal(assessSourceEntry('hidden', row.detail, row.curve, 0, 0, [], [42], null), false);
  }
  assert.equal(assessSourceEntry('hidden', h.detail, h.curve, 0, 0, [], [], null), false);
  assert.equal(assessSourceEntry('hidden', h.detail, h.curve, 1, 0, [], [42], null), false);
});
test('C2-3B positive visibility-port lane requires exactly eight completed journals and five cases', () => {
  const h = fixture(); h.detail.cases = Array.from({ length: 5 }, () => ({ passed: true })); h.detail.cleanup.host.acceptedRuns = 8;
  const journals = Array.from({ length: 8 }, () => ({ state: 'terminal_recorded', contractCode: 'completed' }));
  assert(assessSourceEntry('visible-port', h.detail, h.curve, 0, 0, journals, [42], null));
  assert.equal(assessSourceEntry('visible-port', h.detail, h.curve, 0, 0, journals.slice(1), [42], null), false);
  journals[0].state = 'uncertain'; assert.equal(assessSourceEntry('visible-port', h.detail, h.curve, 0, 0, journals, [42], null), false);
});
test('C2-3B hidden harness suppresses display explicitly and executes actual reviewed bootstrap', () => {
  const source = fs.readFileSync(path.join(__dirname, '../scripts/local-task-source-entry-probe.cjs'), 'utf8');
  assert(source.includes("require('../desktop/source-launch')")); assert(source.includes('this.show = () =>'));
  for (const bad of ['capturePage(', 'desktopCapturer', 'app.focus(', 'sandbox: false', 'nodeIntegration: true']) assert(!source.includes(bad));
  assert(source.includes('visibilitySubstituted')); // Availability substitution must remain explicit in evidence.
});
