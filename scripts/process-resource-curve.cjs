'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { cpuPercentOfMachine } = require('./measure-computer-run.cjs');
const { comparisonMode, summarizeComparison } = require('./electron-session-comparison.cjs');
const ROOT = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function analyze(samples, events, cores = os.cpus().length) {
  const rows = samples.filter(row => row.event === 'sample');
  const ticks = samples.filter(row => row.event === 'tick');
  const processes = new Map();
  for (const row of rows) {
    const key = row.pid + ':' + row.started;
    if (!processes.has(key)) processes.set(key, []);
    processes.get(key).push(row);
  }
  const stats = [...processes.values()].map(values => {
    const running = values.filter(row => row.state === 'running');
    const metric = name => {
      const numbers = running.map(row => row[name]).filter(value => typeof value === 'number' && Number.isFinite(value) && value >= 0);
      return numbers.length ? { first: numbers[0], peak: Math.max(...numbers), last: numbers.at(-1) } : null;
    };
    const first = running[0], last = running.at(-1);
    return { pid: values[0].pid, started: values[0].started, name: values[0].name, samples: values.length,
      runningSamples: running.length, finalState: values.at(-1).state,
      cpuSeconds: metric('cpuSeconds'), workingSetMB: metric('workingSetMB'), handleCount: metric('handleCount'), gdiObjects: metric('gdiObjects'),
      cpuPercentOfMachine: first && last && typeof first.cpuSeconds === 'number' && typeof last.cpuSeconds === 'number'
        ? cpuPercentOfMachine(first.cpuSeconds, last.cpuSeconds, Date.parse(last.ts) - Date.parse(first.ts), cores) : null };
  });
  const curves = ticks.map(tick => {
    const values = rows.filter(row => row.tick === tick.tick);
    const running = values.filter(row => row.state === 'running');
    const sum = name => running.every(row => typeof row[name] === 'number' && Number.isFinite(row[name]) && row[name] >= 0)
      ? running.reduce((total, row) => total + row[name], 0) : null;
    const uncertain = !Number.isSafeInteger(tick.identities) || tick.identities < 1
      || values.length !== tick.identities || values.some(row => !['running', 'exited'].includes(row.state));
    return { tick: tick.tick, ts: tick.ts, observed: values.length, alive: running.length, uncertain,
      workingSetMB: uncertain ? null : sum('workingSetMB'), handleCount: uncertain ? null : sum('handleCount'),
      gdiObjects: uncertain ? null : sum('gdiObjects') };
  });
  const endSamples = curves.slice(-2);
  const cleanupVerified = endSamples.length === 2 && endSamples.every(row => !row.uncertain && row.alive === 0);
  const rootPid = samples.find(row => row.event === 'ready')?.rootPid ?? rows[0]?.pid;
  const recoveries = events.filter(row => row.curveEvent === 'end').map(event => {
    const end = events.find(row => row.curveEvent === 'begin' && row.ts > event.ts);
    const idle = curves.filter(row => Date.parse(row.ts) > event.ts && (!end || Date.parse(row.ts) < end.ts));
    const rootAlive = idle.filter(tick => rows.some(row => row.tick === tick.tick && row.pid === rootPid && row.state === 'running'));
    const idleLastWhileHostAlive = rootAlive.at(-1) || null;
    return { scenario: event.scenario, idleSamples: idle.length, last: idle.at(-1) || null, idleLastWhileHostAlive,
      remainingAtIdle: idleLastWhileHostAlive ? rows.filter(row => row.tick === idleLastWhileHostAlive.tick && row.state === 'running')
        .map(row => ({ name: row.name, pid: row.pid })) : [] };
  });
  return { cleanupVerified, processes: stats, curves, recoveries,
    queryFailures: rows.filter(row => row.state === 'unavailable').length,
    identityChanges: rows.filter(row => row.state === 'identity_changed').length,
    boundary: 'Observed owned descendants only; short-lived processes may fall between samples. Main/renderer roles need separate coverage; not whole-workbench acceptance. Missing counters stay null.' };
}

function parseArgs(args) {
  if (![3, 5].includes(args.length) || args[0] !== '--authorized-offline-fixture' || args[1] !== '--lane' || !['browser', 'native', 'electron'].includes(args[2])) {
    throw Error('usage: node scripts/process-resource-curve.cjs --authorized-offline-fixture --lane browser|native|electron');
  }
  comparisonMode(args.slice(3), args[2]);
  return args[2];
}

function electronCoverage(samples, events) {
  const ready = events.find(row => row.curveEvent === 'electron-ready');
  const result = events.find(row => row.curveEvent === 'electron-result')?.result;
  const scenarios = ['normal', 'window-destroy', 'renderer-crash', 'scope-cancel', 'normal-recovery'];
  if (!ready || !Number.isSafeInteger(ready.electronPid) || ready.electronPid <= 0
      || result?.passed !== true || result.electronPid !== ready.electronPid
      || !Array.isArray(result.stages) || result.stages.length !== scenarios.length
      || result.quota?.profiles !== 8 || result.quota.ninthDenied !== true || result.quota.responses !== 8
      || result.quota.windowsBefore !== 0 || result.quota.windowsAfter !== 0) return false;
  const covered = (pid, start, end) => {
    const rows = samples.filter(row => row.event === 'sample' && row.pid === pid && row.name?.toLowerCase() === 'electron.exe'
      && row.state === 'running' && Date.parse(row.ts) >= start && Date.parse(row.ts) <= end
      && ['cpuSeconds', 'workingSetMB', 'handleCount', 'gdiObjects'].every(key => Number.isFinite(row[key]) && row[key] >= 0));
    return rows.length >= 2 && new Set(rows.map(row => row.started)).size === 1;
  };
  if (!covered(ready.electronPid, ready.ts, Infinity)) return false;
  return scenarios.every((scenario, index) => {
    const stage = result.stages[index];
    const begin = events.find(row => row.curveEvent === 'renderer-ready' && row.scenario === scenario);
    const end = events.find(row => row.curveEvent === 'end' && row.scenario === scenario);
    return stage?.scenario === scenario && stage.passed === true && stage.shownOrFocused === 0
      && ['activeViews', 'windows', 'cleaning', 'pendingNativeCleanup'].every(key => stage.diagnostics?.[key] === 0)
      && ['frames', 'timers', 'retainedDataUrlChars'].every(key => stage.preview?.[key] === 0)
      && begin && end && begin.rendererPid === stage.rendererPid && stage.rendererPid !== ready.electronPid
      && covered(stage.rendererPid, begin.ts, end.ts);
  });
}

async function main(args) {
  const lane = parseArgs(args);
  const comparison = comparisonMode(args.slice(3), lane);
  if (process.platform !== 'win32') throw Error('Windows counters required');
  const directory = fs.mkdtempSync(path.join(ROOT, '.runtime-cache', 'resource-curve-' + lane + '-'));
  const stopFile = path.join(directory, 'stop-sampling');
  const events = [], packets = [];
  let failure = null;
  let sampler, workerClosed = false, samplerClosed = false, workerCode = null, samplerCode = null;
  const worker = spawn(process.execPath, [path.join(__dirname, 'resource-curve-worker.cjs'), lane, ...(comparison ? ['--comparison', comparison] : [])],
    { cwd: ROOT, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  worker.stdin.on('error', () => { failure ||= 'owned_worker_input_closed'; });
  const rawWorker = fs.createWriteStream(path.join(directory, 'worker.log'));
  const rawSamples = fs.createWriteStream(path.join(directory, 'samples.jsonl'));
  const errors = fs.createWriteStream(path.join(directory, 'stderr.log'));
  const consume = (stream, output, accept) => {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      output.write(chunk); buffer += chunk;
      if (buffer.length > 2 * 1024 * 1024) { buffer = ''; return; }
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        try { accept(JSON.parse(line)); } catch { /* Non-protocol fixture log line, retained in raw output. */ }
      }
    });
  };
  consume(worker.stdout, rawWorker, row => { if (row.curveEvent) events.push(row); });
  worker.stderr.pipe(errors, { end: false });
  const workerExit = new Promise(resolve => {
    worker.once('error', () => { workerClosed = true; workerCode = -1; resolve(); });
    worker.once('close', code => { workerClosed = true; workerCode = code; resolve(); });
  });
  const until = async (predicate, seconds) => {
    const end = Date.now() + seconds * 1000;
    while (!predicate() && Date.now() < end) await delay(100);
    if (!predicate()) throw Error('owned_curve_deadline');
  };
  try {
    await until(() => events.some(row => row.curveEvent === 'ready') || workerClosed, 5);
    if (workerClosed) throw Error('owned_worker_start_failed');
    sampler = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      path.join(__dirname, 'sample-owned-process-tree.ps1'), '-RootProcessId', String(worker.pid), '-StopFile', stopFile,
      '-IntervalMs', '500', '-DurationSeconds', '180'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    consume(sampler.stdout, rawSamples, row => packets.push(row));
    sampler.stderr.pipe(errors, { end: false });
    sampler.once('error', () => { samplerClosed = true; samplerCode = -1; });
    sampler.once('close', code => { samplerClosed = true; samplerCode = code; if (code !== 0) failure ||= 'sampler_failed'; });
    await until(() => packets.some(row => row.event === 'ready') || samplerClosed, 12);
    if (samplerClosed) throw Error('sampler_start_failed');
    await delay(2200); // Explicit idle baseline, outside task duration.
    if (workerClosed) throw Error('owned_worker_stopped_before_go');
    worker.stdin.end('go\n');
    await until(() => workerClosed || samplerClosed, 150);
    if (!workerClosed) throw Error('sampler_stopped_early');
    if (workerCode !== 0 || !events.some(row => row.curveEvent === 'result')) throw Error('owned_scenario_failed');
    await until(() => analyze(packets, events).cleanupVerified || samplerClosed, 15);
    if (!analyze(packets, events).cleanupVerified) throw Error('owned_processes_not_reclaimed');
  } catch (error) { failure ||= error.message; }
  finally {
    // Only the ChildProcess we launched is signalled on failure; never kill by name or PID list.
    if (!workerClosed) worker.kill();
    await Promise.race([workerExit, delay(3000)]);
    // Keep observing after failed scenarios too. This never erases the original failure.
    if (sampler && !samplerClosed) {
      try { await until(() => analyze(packets, events).cleanupVerified || samplerClosed, 15); }
      catch { failure ||= 'owned_processes_not_reclaimed'; }
    }
    fs.writeFileSync(stopFile, 'stop');
    if (sampler) {
      try { await until(() => samplerClosed, 8); } catch { sampler.kill(); failure ||= 'sampler_stop_failed'; }
    }
    await Promise.race([workerExit, delay(2000)]);
    await Promise.all([rawWorker, rawSamples, errors].map(stream => new Promise(resolve => stream.end(resolve))));
  }
  const summary = analyze(packets, events);
  const observed = name => summary.processes.some(row => new RegExp(name, 'i').test(row.name) && row.runningSamples >= 2
    && row.cpuSeconds && row.workingSetMB && row.handleCount && row.gdiObjects);
  const comparisonEvidence = comparison ? summarizeComparison(packets, events, comparison) : null;
  const requiredFamiliesObserved = lane === 'browser' ? observed('^msedge.exe$') && observed('^python.exe$')
    : comparison ? comparisonEvidence.covered
    : lane === 'electron' ? electronCoverage(packets, events)
    : observed('^powershell.exe$');
  failure ||= !requiredFamiliesObserved ? 'required_counter_coverage_missing'
    : summary.queryFailures || summary.identityChanges ? 'sampling_uncertain' : null;
  const result = { passed: !failure && summary.cleanupVerified && requiredFamiliesObserved && !summary.queryFailures && !summary.identityChanges,
    lane, comparison, comparisonEvidence, failure, workerExitCode: workerCode, samplerExitCode: samplerCode, requestedIntervalMs: 500,
    requiredFamiliesObserved, ...summary, events,
    actualWindowsCounters: true, realModelCalls: 0, desktopInputs: 0, userWindowScans: 0, evidenceDirectory: directory };
  fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(directory, 'curve.csv'), 'ts,alive,workingSetMB,handles,gdi,uncertain\n' + summary.curves.map(row =>
    [row.ts, row.alive, row.workingSetMB ?? '', row.handleCount ?? '', row.gdiObjects ?? '', row.uncertain].join(',')).join('\n') + '\n');
  fs.writeFileSync(path.join(directory, 'processes.csv'), 'ts,pid,started,name,state,cpuSeconds,workingSetMB,handles,gdi\n'
    + packets.filter(row => row.event === 'sample').map(row => [row.ts, row.pid, row.started, row.name, row.state,
      row.cpuSeconds ?? '', row.workingSetMB ?? '', row.handleCount ?? '', row.gdiObjects ?? ''].join(',')).join('\n') + '\n');
  process.stdout.write(JSON.stringify({ passed: result.passed, lane, failure, requiredFamiliesObserved,
    cleanupVerified: summary.cleanupVerified, processes: summary.processes.length, evidenceDirectory: directory }) + '\n');
  return result.passed ? 0 : 1;
}
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
  process.stderr.write(error.message + '\n'); process.exitCode = 1;
});
module.exports = { analyze, parseArgs, electronCoverage, main };
