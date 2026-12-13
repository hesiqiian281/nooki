'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { analyze } = require('./process-resource-curve.cjs');
const { inspectAuditText } = require('./lib/local-task-audit-journal.contract');
const ROOT = path.resolve(__dirname, '..');
const delay = ms => new Promise(r => setTimeout(r, ms));
function parseArgs(args) {
  if (args.length !== 1 || args[0] !== '--authorized-hidden-fixture') throw new Error('usage: node scripts/run-local-task-fixture-electron.cjs --authorized-hidden-fixture');
}
function owned(root, target) {
  const actual = path.resolve(target);
  if (path.dirname(actual) !== fs.realpathSync(root) || fs.realpathSync(actual) !== actual || fs.lstatSync(actual).isSymbolicLink()) throw new Error('unknown_cleanup_target');
  return actual;
}
function assessLane(lane, detail, curve, code, samplerCode, journals, failure) {
  const rendererCoverage = Boolean(detail?.rendererPids?.length) && [...new Set(detail.rendererPids)].every(pid =>
    curve.processes.some(p => p.pid === pid && p.runningSamples > 0 && p.finalState === 'exited'));
  const count = { disabled: 1, public: 4, lifecycle: 8 }[lane];
  const expected = lane === 'disabled' ? 0 : 8;
  const journalVerified = journals.length === expected && journals.every(j => j.state === 'terminal_recorded' && j.contractCode === 'completed');
  const counts = detail?.cleanup?.host;
  const cleanup = detail?.cleanup?.windows === 0 && detail.cleanup.hooks === 0 && detail.cleanup.channels === 0
    && detail.cleanup.getWindowCleared === true && counts?.disposed === true && counts.acceptedRuns === expected
    && ['inFlight', 'retainedCallers', 'retainedPromises', 'retainedTimers'].every(key => counts[key] === 0);
  const passed = !failure && code === 0 && samplerCode === 0 && detail?.passed === true
    && detail.cases?.length === count && detail.cases.every(row => row.passed === true)
    && detail.shownOrFocused === 0 && detail.networkAllowed === 0 && cleanup && journalVerified
    && curve.cleanupVerified === true && curve.queryFailures === 0 && curve.identityChanges === 0 && rendererCoverage;
  return { passed, rendererCoverage, journalVerified };
}
async function until(fn, ms = 12000) {
  const deadline = Date.now() + ms;
  while (!fn()) { if (Date.now() >= deadline) throw new Error('owned_wait_timeout'); await delay(100); }
}
function readLines(stream, accept, log) {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    log.write(chunk); pending += chunk;
    if (pending.length > 1024 * 1024) { pending = ''; return; }
    let index;
    while ((index = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, index); pending = pending.slice(index + 1);
      try { accept(JSON.parse(line)); } catch { /* Raw errors remain in the log. */ }
    }
  });
}
async function runLane(root, lane) {
  const output = path.join(root, lane); fs.mkdirSync(output); fs.mkdirSync(path.join(output, 'temp'));
  const stopFile = path.join(output, 'stop-sampling'), packets = [], events = [];
  const env = { ...process.env, TEMP: path.join(output, 'temp'), TMP: path.join(output, 'temp') };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [path.join(__dirname, 'local-task-fixture-electron-probe.cjs'), '--owned-c2-fixture', lane, output],
    { cwd: ROOT, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let closed = false, code = null, samplerClosed = false, samplerCode = null, sampler, failure = null;
  const logs = ['electron.log', 'stderr.log', 'samples.jsonl'].map(name => fs.createWriteStream(path.join(output, name)));
  child.on('error', error => { failure = error.code || 'spawn_failed'; });
  child.stdin.on('error', () => { failure ||= 'owned_input_closed'; });
  child.on('close', exitCode => { code = exitCode; closed = true; });
  readLines(child.stdout, row => events.push(row), logs[0]); child.stderr.on('data', chunk => logs[1].write(chunk));
  try {
    await until(() => events.some(e => e.event === 'waiting') || closed);
    if (closed || failure) throw new Error(failure || 'electron_boot_failed');
    sampler = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'sample-owned-process-tree.ps1'),
      '-RootProcessId', String(child.pid), '-StopFile', stopFile, '-IntervalMs', '500', '-DurationSeconds', '140'],
    { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    sampler.on('error', error => { failure ||= error.code || 'sampler_failed'; samplerClosed = true; });
    sampler.on('close', exitCode => { samplerCode = exitCode; samplerClosed = true; });
    readLines(sampler.stdout, row => packets.push(row), logs[2]); sampler.stderr.on('data', chunk => logs[1].write(chunk));
    await until(() => packets.some(row => row.event === 'ready') || samplerClosed);
    if (samplerClosed) throw new Error('sampler_not_ready');
    fs.writeFileSync(path.join(output, 'sampler-ready'), 'go', { flag: 'wx' });
    await until(() => closed, 115000);
    await until(() => analyze(packets, []).cleanupVerified, 15000);
  } catch (error) { failure ||= error.message; }
  finally {
    if (!closed) { child.kill(); await until(() => closed, 5000).catch(() => { failure ||= 'owned_main_not_exited'; }); }
    fs.writeFileSync(stopFile, 'stop');
    if (sampler) await until(() => samplerClosed, 10000).catch(() => { sampler.kill(); failure ||= 'sampler_not_exited'; });
    await Promise.all(logs.map(log => new Promise(resolve => log.end(resolve))));
  }
  const curve = analyze(packets, []);
  let detail = null;
  try { detail = JSON.parse(fs.readFileSync(path.join(output, 'result.json'), 'utf8')); } catch { failure ||= 'fixture_result_missing'; }
  const journals = [];
  for (const name of fs.readdirSync(path.join(output, 'temp')).filter(n => /^whale-l0-c1-/.test(n))) {
    const dir = owned(path.join(output, 'temp'), path.join(output, 'temp', name));
    const inspected = inspectAuditText(fs.readFileSync(path.join(dir, 'audit.jsonl'), 'utf8'));
    journals.push(inspected); // No request IDs, paths, bytes or file identities in portable result.
  }
  const { passed, rendererCoverage, journalVerified } = assessLane(lane, detail, curve, code, samplerCode, journals, failure);
  let removedProfile = false;
  // No recursive removal before all observed owned process identities exited. Retain failures for diagnosis.
  if (passed) {
    fs.rmSync(owned(output, path.join(output, 'profile')), { recursive: true }); removedProfile = true;
  }
  const result = { lane, passed, failure, electronExitCode: code, samplerExitCode: samplerCode,
    rendererCoverage, journalVerified, removedProfile, journals, detail, resources: curve,
    boundary: 'Self-owned hidden windows and observed descendants only. Short-lived processes may fall between samples; not whole app, installed version or long-term leak acceptance.' };
  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(result, null, 2));
  process.stdout.write(JSON.stringify({ lane, passed, failure, cases: detail?.cases.length, identities: curve.processes.length,
    cleanupVerified: curve.cleanupVerified, rendererCoverage, output }) + '\n');
  return result;
}
async function main(args) {
  parseArgs(args); if (process.platform !== 'win32') throw new Error('Windows-only owned fixture');
  const root = fs.mkdtempSync(path.join(ROOT, '.runtime-cache', 'c2-electron-'));
  const lanes = [];
  for (const lane of ['disabled', 'public', 'lifecycle']) {
    const result = await runLane(root, lane); lanes.push(result); if (!result.passed) break;
  }
  const passed = lanes.length === 3 && lanes.every(row => row.passed);
  fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify({ passed, lanes }, null, 2));
  process.stdout.write(JSON.stringify({ passed, evidenceDirectory: root }) + '\n');
  return passed ? 0 : 1;
}
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
  process.stderr.write(error.stack + '\n'); process.exitCode = 1;
});
module.exports = { parseArgs, owned, assessLane, main };
