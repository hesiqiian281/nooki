'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { analyze } = require('./process-resource-curve.cjs');
const { owned } = require('./run-local-task-fixture-electron.cjs');
const { inspectAuditText } = require('./lib/local-task-audit-journal.contract');
const { launchEnvironment } = require('./start-local-fixture-diagnostic.cjs');
const ROOT = path.resolve(__dirname, '..');
const delay = ms => new Promise(r => setTimeout(r, ms));
function assessSourceEntry(name, detail, curve, code, samplerCode, journals, rendererPids, failure) {
  const expected = name === 'visible-port' ? 8 : 0;
  const expectedCases = name === 'visible-port' ? 5 : 3;
  const rendererCovered = rendererPids.length > 0 && rendererPids.every(pid => curve.processes.some(row => row.pid === pid && row.runningSamples > 0 && row.finalState === 'exited'));
  const d = detail?.cleanup;
  const cleaned = d?.window === 0 && d.hooks === 0 && d.registered === false && d.host?.disposed === true
    && d.host.acceptedRuns === expected && ['inFlight', 'retainedCallers', 'retainedPromises', 'retainedTimers'].every(key => d.host[key] === 0);
  return !failure && code === 0 && samplerCode === 0 && detail?.passed === true && detail.nativeVisibilityViolations === 0
    && detail.cases?.length === expectedCases && detail.cases.every(row => row.passed === true) && cleaned && rendererCovered
    && curve.cleanupVerified === true && curve.queryFailures === 0 && curve.identityChanges === 0
    && journals.length === expected && journals.every(row => row.state === 'terminal_recorded' && row.contractCode === 'completed');
}
async function until(fn, ms = 12000) { const end = Date.now() + ms; while (!fn()) { if (Date.now() >= end) throw new Error('owned_wait_timeout'); await delay(100); } }
function consume(stream, log, rows) {
  let pending = ''; stream.setEncoding('utf8');
  stream.on('data', text => { log.write(text); pending += text; if (pending.length > 1024 * 1024) { pending = ''; return; }
    let index; while ((index = pending.indexOf('\n')) >= 0) { const line = pending.slice(0, index); pending = pending.slice(index + 1);
      try { rows.push(JSON.parse(line)); } catch { /* preserve non-protocol stderr/log output */ }
    }
  });
}
async function lane(root, name) {
  const output = path.join(root, name); fs.mkdirSync(output); const temp = path.join(output, 'temp'); fs.mkdirSync(temp);
  const packets = [], events = [], logs = ['electron.log', 'stderr.log', 'samples.jsonl'].map(file => fs.createWriteStream(path.join(output, file)));
  const child = spawn(require('electron'), [path.join(__dirname, 'local-task-source-entry-probe.cjs'), '--authorized-source-entry', name, output],
    { cwd: ROOT, windowsHide: true, env: launchEnvironment(process.env, temp), stdio: ['ignore', 'pipe', 'pipe'] });
  let closed = false, code = null, sampler, samplerClosed = false, samplerCode = null, failure = null;
  child.on('error', error => { failure = error.code; }); child.on('close', value => { code = value; closed = true; });
  consume(child.stdout, logs[0], events); child.stderr.on('data', chunk => logs[1].write(chunk));
  try {
    await until(() => events.some(row => row.event === 'waiting') || closed); if (closed) throw new Error('early_bootstrap_exit');
    sampler = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'sample-owned-process-tree.ps1'),
      '-RootProcessId', String(child.pid), '-StopFile', path.join(output, 'stop-sampling'), '-IntervalMs', '500', '-DurationSeconds', '120'],
    { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    sampler.on('error', error => { failure ||= error.code; samplerClosed = true; }); sampler.on('close', value => { samplerClosed = true; samplerCode = value; });
    consume(sampler.stdout, logs[2], packets); sampler.stderr.on('data', chunk => logs[1].write(chunk));
    await until(() => packets.some(row => row.event === 'ready') || samplerClosed); if (samplerClosed) throw new Error('sampler_failed');
    fs.writeFileSync(path.join(output, 'sampler-ready'), 'go', { flag: 'wx' });
    await until(() => closed, 105000); await until(() => analyze(packets, []).cleanupVerified, 15000);
  } catch (error) { failure ||= error.message; }
  finally {
    if (!closed) { child.kill(); await until(() => closed, 5000).catch(() => { failure ||= 'owned_main_alive'; }); }
    fs.writeFileSync(path.join(output, 'stop-sampling'), 'stop');
    if (sampler) await until(() => samplerClosed, 10000).catch(() => { sampler.kill(); failure ||= 'sampler_alive'; });
    await Promise.all(logs.map(log => new Promise(resolve => log.end(resolve))));
  }
  const curve = analyze(packets, []); let detail = null;
  try { detail = JSON.parse(fs.readFileSync(path.join(output, 'result.json'), 'utf8')); } catch { failure ||= 'result_missing'; }
  const journals = fs.readdirSync(temp).filter(file => file.startsWith('whale-l0-c1-')).map(file => {
    const directory = owned(temp, path.join(temp, file)); return inspectAuditText(fs.readFileSync(path.join(directory, 'audit.jsonl'), 'utf8'));
  });
  const rendererPids = events.filter(row => row.event === 'renderer-ready').map(row => row.pid);
  const passed = assessSourceEntry(name, detail, curve, code, samplerCode, journals, rendererPids, failure);
  const removedProfiles = [];
  if (passed) for (const file of fs.readdirSync(temp).filter(file => file.startsWith('whale-l0-diagnostic-'))) {
    const directory = owned(temp, path.join(temp, file)); fs.rmSync(directory, { recursive: true }); removedProfiles.push(file);
  }
  const result = { name, passed, failure, electronExitCode: code, samplerExitCode: samplerCode, removedProfiles, journals, detail, resources: curve };
  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(result, null, 2));
  process.stdout.write(JSON.stringify({ name, passed, failure, cases: detail?.cases.length, identities: curve.processes.length, cleanupVerified: curve.cleanupVerified, output }) + '\n');
  return result;
}
async function main(args) {
  if (args.length !== 1 || args[0] !== '--authorized-hidden-fixture' || process.platform !== 'win32') throw new Error('explicit_owned_hidden_fixture_required');
  const root = fs.mkdtempSync(path.join(ROOT, '.runtime-cache', 'source-entry-')), lanes = [];
  for (const name of ['hidden', 'visible-port', 'crash']) { const result = await lane(root, name); lanes.push(result); if (!result.passed) break; }
  const passed = lanes.length === 3 && lanes.every(row => row.passed);
  fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify({ passed, lanes }, null, 2));
  process.stdout.write(JSON.stringify({ passed, evidenceDirectory: root }) + '\n'); return passed ? 0 : 1;
}
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
module.exports = { assessSourceEntry, main };
