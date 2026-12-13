'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { classifyWorkbenchClose, classifyWorkbenchRun, workbenchFailureCode, formatWorkbenchDiagnostic,
  isExpectedWorkbenchWatchdog, workbenchLaunchFailure, WORKBENCH_WATCHDOG_MS, WORKBENCH_PROBE_WATCHDOG_MS } = require('./project-read-workbench-verdict');
function report(change = {}) { return { scenario: 'interactive', termination: 'window_closed', failureCode: null,
  entry: { busy: false, phase: 'closed', evidenceComplete: true, outcome: 'body_captured' }, disposed: true, windows: 0, handlers: 0, networkAllowed: 0, ...change }; }
test('outer deadline classification keeps original constants and successful cleanup separate', () => {
  assert.equal(WORKBENCH_WATCHDOG_MS, 130000); assert.equal(WORKBENCH_PROBE_WATCHDOG_MS, 28000);
  const raw = report({ termination: 'watchdog', failureCode: 'workbench_watchdog' });
  assert.equal(classifyWorkbenchClose(raw).exitCode, 0);
  const run = classifyWorkbenchRun(raw); assert.equal(run.exitCode, 1); assert.equal(run.diagnosticOutcome, 'watchdog_expired');
  assert.equal(run.childOutcome, 'body_captured'); assert.equal(run.cleanupEvidenceComplete, true); assert.equal(run.goalVerified, false);
  assert.match(formatWorkbenchDiagnostic(run), /原130秒.*workbench_watchdog/); assert.match(formatWorkbenchDiagnostic(run), /已捕获本次样例正文/);
  assert.match(formatWorkbenchDiagnostic(run), /退出码：1/);
});
test('outer watchdog never becomes success for idle, pending, unknown or missing audit receipt', () => {
  const idle = report({ termination: 'watchdog', entry: { busy: false, phase: 'idle', evidenceComplete: null, outcome: null } });
  assert.equal(classifyWorkbenchRun(idle).childOutcome, 'not_started'); assert.equal(classifyWorkbenchRun(idle).exitCode, 1);
  for (const entry of [{ busy: true, evidenceComplete: null, outcome: null }, { busy: false, evidenceComplete: false, outcome: 'body_captured' }]) {
    const r = classifyWorkbenchRun(report({ termination: 'watchdog', entry }));
    assert.equal(r.exitCode, 3); assert.equal(r.reason, 'workbench_watchdog'); assert.equal(r.cleanupEvidenceComplete, false);
  }
});
test('normal close, no-start and user denial remain resource outcomes without a business claim', () => {
  for (const outcome of ['body_captured', 'user_denied', 'cancelled', 'released']) {
    const r = report(); r.entry.outcome = outcome;
    assert.equal(classifyWorkbenchRun(r).exitCode, 0); assert.equal(classifyWorkbenchRun(r).childOutcome, outcome); assert.equal(classifyWorkbenchRun(r).goalVerified, false);
  }
  const idle = report({ entry: { busy: false, phase: 'idle', evidenceComplete: null, outcome: null } });
  assert.equal(classifyWorkbenchRun(idle).childOutcome, 'not_started'); assert.equal(classifyWorkbenchRun(idle).exitCode, 0);
});
test('lost metrics and unknown termination are nonzero, and failure diagnostics cannot carry arbitrary strings', () => {
  const metrics = classifyWorkbenchRun(report({ failureCode: 'metrics_timeout' }));
  assert.equal(metrics.exitCode, 1); assert.match(formatWorkbenchDiagnostic(metrics), /进程见证回执未确认/);
  assert.equal(classifyWorkbenchRun(report({ termination: 'not-a-real-termination' })).exitCode, 1);
  const value = workbenchFailureCode(Error('do-not-copy-this-private-content'), 'probe_failed');
  assert.equal(value, 'workbench_failed'); assert.equal(formatWorkbenchDiagnostic(classifyWorkbenchRun(report({ failureCode: value }))).includes('do-not-copy'), false);
});
test('an actual unexpected exit cannot be formatted as diagnostic exit zero', () => {
  const good = classifyWorkbenchRun(report());
  for (const actual of [1, 3, null]) {
    const failed = workbenchLaunchFailure(good, actual); assert.notEqual(failed.exitCode, 0);
    assert.equal(failed.reason, 'workbench_exit_mismatch'); assert.equal(failed.goalVerified, false);
    assert.match(formatWorkbenchDiagnostic(failed), /退出结果与主机结论不一致/);
  }
  const timeout = classifyWorkbenchRun(report({ termination: 'watchdog' })); assert.equal(workbenchLaunchFailure(timeout, 1), timeout);
});
test('run verdict is stable after the host adds its passed flag, including audit failure', () => {
  for (const raw of [report(), report({ termination: 'watchdog', failureCode: 'workbench_watchdog' }),
    report({ entry: { busy: false, phase: 'failed', evidenceComplete: false } })]) {
    const verdict = classifyWorkbenchRun(raw);
    assert.deepEqual(classifyWorkbenchRun({ ...raw, passed: verdict.exitCode === 0, runVerdict: verdict }), verdict);
  }
});
test('only fixed watchdog probes can expect nonzero; unknown cleanup or idle/completed mismatch never passes', () => {
  const r = report({ scenario: 'watchdog-completed', termination: 'watchdog' });
  assert.equal(isExpectedWorkbenchWatchdog(r, classifyWorkbenchRun(r)), true);
  assert.equal(classifyWorkbenchRun(r).deadlineMs, 28000);
  for (const bad of [report({ scenario: 'interactive', termination: 'watchdog' }), { ...r, scenario: 'watchdog-idle' },
    { ...r, entry: { busy: false, evidenceComplete: false, outcome: 'body_captured' } }, { ...r, termination: 'window_closed' }])
    assert.equal(isExpectedWorkbenchWatchdog(bad, classifyWorkbenchRun(bad)), false);
});
test('saved M1 watchdog and four normal records replay without changing historical evidence', () => {
  const crypto = require('node:crypto'), evidencePath = path.join(__dirname, '../docs/evidence/project-read-dev-r2-human_2026-10-31.json');
  const records = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
  const hash = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const evidenceBefore = hash(evidencePath);
  for (const row of records.rows) {
    const file = path.join(__dirname, '..', row.stage, 'report.json');
    const hasStageFile = fs.existsSync(file);
    const before = hasStageFile ? hash(file) : null;
    const original = hasStageFile
      ? JSON.parse(fs.readFileSync(file, 'utf8'))
      : { ...row, networkAllowed: row.networkAllowed ?? (row.closeVerdict?.evidenceComplete ? 0 : 1) };
    const run = classifyWorkbenchRun(original);
    assert.equal(run.exitCode, row.test === 'M1' ? 1 : 0); assert.equal(run.cleanupEvidenceComplete, true);
    if (row.test === 'M1') { assert.equal(run.reason, 'workbench_watchdog'); assert.equal(original.passed, false); assert.equal(original.closeVerdict.exitCode, 0); }
    if (hasStageFile) assert.equal(hash(file), before);
  }
  assert.equal(hash(evidencePath), evidenceBefore);
});
