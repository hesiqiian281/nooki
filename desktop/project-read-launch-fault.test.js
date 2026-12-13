'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
function transport(fault) {
  const spawned = [], module = { exports: {} };
  const fake = () => { const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = new EventEmitter(); p.pid = 42; return p; };
  const spawn = () => {
    const p = fake(); spawned.push(p);
    if (spawned.length === 1) {
      p.stdin.write = (raw, callback) => { const message = JSON.parse(raw); callback?.();
        setImmediate(() => p.stdout.emit('data', Buffer.from(JSON.stringify(message.op === 'finish' ? { ok: fault === 'watchdog-report', processes: [{ pid: 42, exited: true }], openWitnessHandles: 0 } : { ok: fault !== 'witness-refused' }) + '\n'))); };
      p.stdin.end = () => { p.stdin.writableEnded = true; setImmediate(() => p.emit('close', fault === 'watchdog-report' ? 0 : 3)); };
      p.kill = () => { p.stdin.destroyed = true; p.emit('close', 3); };
      if (fault === 'witness-start') setImmediate(() => { p.emit('error', Error('synthetic start failure')); p.emit('close', -1); });
    } else {
      p.connected = true; p.send = (_message, callback) => { callback?.(); if (fault === 'watchdog-report') setImmediate(() => p.emit('close', 1, null)); };
      p.kill = () => { p.killed = true; p.emit('close', null, 'SIGTERM'); };
      if (fault === 'child-start') setImmediate(() => { p.emit('error', Error('synthetic child start failure')); p.emit('close', -1, null); });
      else setImmediate(() => p.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'owned-metrics', sequence: 1, pids: [42] }) + '\n')));
    }
    return p;
  };
  const nativeRequire = name => {
    if (name === 'node:child_process') return { spawn };
    if (name === '../../desktop/project-read-native-port') return { installedProjectPython: () => process.execPath };
    // Missing-configuration transport tests must stay independent of the host's
    // reviewed source data; this VM-only stub cannot authorize a runtime launch.
    if (name === '../../desktop/project-read-copy-source-config') return Object.freeze({ configuration: null });
    if (name.startsWith('../../desktop/')) return require(path.join(__dirname, path.basename(name)));
    return require(name);
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../scripts/lib/project-read-body-launch.cjs'), 'utf8'), {
    require: nativeRequire, module, __dirname: path.join(__dirname, '../scripts/lib'), process, console, Buffer, AbortSignal,
    setTimeout, clearTimeout,
  });
  return { launch: module.exports.launchBodyUI, launchR3: module.exports.launchR3BodyUI, launchCopy: module.exports.launchCopySource, launchWorkbench: module.exports.launchDevWorkbench, spawned };
}
for (const fault of ['child-start', 'witness-start', 'witness-refused']) test('R2 launcher reaps synthetic failed transport: ' + fault, async () => {
  const f = transport(fault); let stage;
  await assert.rejects(f.launch({ scenario: 'close-idle', quiet: true, onStage: name => { stage = name; } }));
  assert.equal(f.spawned.length, 2);
  assert.equal(f.spawned[0].stdin.writableEnded || f.spawned[0].stdin.destroyed, true);
  const dir = path.join(__dirname, '../.runtime-cache', stage);
  assert.equal(fs.existsSync(path.join(dir, 'launch-failure.json')), true);
  if (fault !== 'child-start') assert.equal(f.spawned[1].killed, true);
});
for (const fault of ['child-start', 'witness-start', 'witness-refused']) test('copy source exact transport reaps failed child/witness: ' + fault, async () => {
  const f = transport(fault); let stage;
  await assert.rejects(f.launchCopy({ scenario: 'close-idle', quiet: true, onStage: name => { stage = name; } }));
  assert.equal(f.spawned.length, 2); assert.match(stage, /^project-read-copy-source-[A-Za-z0-9]+$/);
  assert.equal(f.spawned[0].stdin.writableEnded || f.spawned[0].stdin.destroyed, true);
  if (fault !== 'child-start') assert.equal(f.spawned[1].killed, true);
});
test('copy source transport rejects extra scope and absent real configuration before creating a stage', async () => {
  const f = transport('child-start');
  assert.throws(() => f.launchCopy({ scenario: 'normal', root: 'R:\\Copy' }), /launch_request_invalid/);
  await assert.rejects(f.launchCopy({ scenario: 'interactive' }), /reviewed_scope_not_configured/);
  assert.equal(f.spawned.length, 0);
});
test('outer timeout reaches the actual launcher error/record path with reason, original deadline and nonzero exit', async () => {
  const { classifyWorkbenchClose, classifyWorkbenchRun } = require('./project-read-workbench-verdict');
  const raw = { scenario: 'interactive', termination: 'watchdog', failureCode: 'workbench_watchdog',
    entry: { phase: 'closed', busy: false, outcome: 'body_captured', evidenceComplete: true },
    disposed: true, windows: 0, handlers: 0, networkAllowed: 0, checks: [], passed: false, probeChecksPassed: false,
    syntheticTransport: true };
  raw.closeVerdict = classifyWorkbenchClose(raw); raw.runVerdict = classifyWorkbenchRun(raw);
  const f = transport('watchdog-report'); let stage;
  await assert.rejects(f.launchWorkbench({ scenario: 'interactive', quiet: true, onStage: name => {
    stage = path.join(__dirname, '../.runtime-cache', name); fs.writeFileSync(path.join(stage, 'report.json'), JSON.stringify(raw));
  } }), error => {
    assert.equal(error.code, 'workbench_watchdog'); assert.equal(error.actualExitCode, 1);
    assert.equal(error.diagnostic.cleanupEvidenceComplete, true); assert.equal(error.diagnostic.childOutcome, 'body_captured');
    assert.match(error.message, /原130秒/); assert.match(error.message, /诊断退出码：1/); assert.equal(error.message.includes('own_ui_failed:workbench_closed'), false);
    return true;
  });
  const saved = JSON.parse(fs.readFileSync(path.join(stage, 'launch-failure.json')));
  assert.equal(saved.code, 'workbench_watchdog'); assert.equal(saved.actualExitCode, 1); assert.equal(saved.childClose.exitCode, 1);
  assert.equal(saved.diagnostic.deadlineMs, 130000); assert.equal(saved.witnessCode, 0);
});
test('R3-C missing final report preserves actual nonzero child exit with a bounded diagnostic',async()=>{
  const f=transport('watchdog-report');let stage;
  await assert.rejects(f.launchR3({scenario:'source-root-mismatch',quiet:true,onStage:name=>{stage=path.join(__dirname,'../.runtime-cache',name);}}),error=>{
    assert.equal(error.code,'owned_final_report_unavailable');assert.equal(error.actualExitCode,1);assert.equal(error.message.includes('ENOENT'),false);return true;
  });
  const saved=JSON.parse(fs.readFileSync(path.join(stage,'launch-failure.json')));assert.equal(saved.actualExitCode,1);assert.equal(saved.childClose.exitCode,1);
});
