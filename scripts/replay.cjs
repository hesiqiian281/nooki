#!/usr/bin/env node
'use strict';
// replay.cjs - orchestrator for the real-machine replay bench.
//   node scripts/replay.cjs --scenario baseline --dry-run    print the plan, start nothing
//   node scripts/replay.cjs --scenario baseline              stub model + app + CDP drive + verdict
// It owns: free-port picking, stub lifetime, app launch/restore, the CDP drive, the verdict and
// the artifact merge into .runtime-cache/replay-<runId>.json. Every abnormal path cancels the
// computer task and restores the app to its normal launch mode.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
// The cross-display preflight criteria and the human message live in the verdict module: --selfcheck
// proves them from fixtures, and this orchestrator applies the very same function before a real run.
const { EXIT: VERDICT_EXIT, evalDisplayPreflight, displayPreflightMessage } = require('./replay-verdict.cjs');
const { parseArgs, validateArgs, evaluateDisplayPlan, resolvePorts } = require('./replay-preflight.cjs');
const { recoverReplay } = require('./replay-recovery.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(REPO_ROOT, '.runtime-cache');
const LOG_PATH = (runId) => path.join(CACHE_DIR, 'replay-' + runId + '.orchestrator.log');
const STATE_PATH = (runId) => path.join(CACHE_DIR, 'replay-' + runId + '.json');
const STUB_LOG_PATH = (runId) => path.join(CACHE_DIR, 'replay-stub-' + runId + '.log');

// 19 is the shared cross-display preflight code (scripts/replay-verdict.cjs EXIT.displayPreflight):
// it means "this machine cannot run this scenario", never "the scenario failed".
const EXIT = { pass: 0, usage: 2, stubStart: 3, launchFailed: 4, cleanup: 5, busy: 6,
  preflight: VERDICT_EXIT.displayPreflight };
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const timeline = [];
function stamp() { return new Date().toISOString(); }
function log(message, data) {
  const row = Object.assign({ at: stamp(), message }, data || {});
  timeline.push(row);
  const line = row.at + ' ' + message + (data ? ' ' + JSON.stringify(data) : '');
  try { fs.appendFileSync(activeLogPath, line + '\n'); } catch { /* log file optional */ }
  if (!quietMode) console.log(line);
}
let activeLogPath = path.join(CACHE_DIR, 'replay-boot.log');
let quietMode = false;

// Two concurrent replays share one app profile, port 18181 and settings/.env, so the second one
// starves the first: run af5330a21b25 hung at task_payload because run 14's cleanup rewrote .env
// and relaunched the app underneath it. One live orchestrator at a time, enforced on disk.
const LOCK_PATH = path.join(CACHE_DIR, 'replay.lock');
function processAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}
function acquireLock(runId) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const body = JSON.stringify({ pid: process.pid, runId, at: new Date().toISOString() });
  try { fs.writeFileSync(LOCK_PATH, body, { flag: 'wx' }); return { ok: true, stale: null }; }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  let held = null;
  try { held = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8')); } catch { held = null; }
  if (held && processAlive(Number(held.pid))) return { ok: false, held };
  fs.writeFileSync(LOCK_PATH, body);
  return { ok: true, stale: held };
}
function releaseLock(runId) {
  try {
    const held = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
    if (held && held.runId === runId && Number(held.pid) === process.pid) fs.unlinkSync(LOCK_PATH);
  } catch { /* lock already gone */ }
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

// A fresh tracked status query verifies the normal root identity and its backend listener.
// Process counts are diagnostics only, never a readiness threshold.
async function sampleApp(repoRoot, runId = '', profile = 'real') {
  const status = await runScript(path.join(repoRoot, 'scripts', 'replay-launch.ps1'),
    ['-Action', 'status', '-RepoRoot', repoRoot, '-RunId', runId, '-Profile', profile], { timeoutMs: 15000 });
  const row = status.json || {};
  const repoProcesses = Array.isArray(row.repoProcesses) ? row.repoProcesses : [];
  return { ...row, statusReadable: status.code === 0 && row.statusReadable === true,
    at: stamp(), enginePort: 18181, listenerPid: row.listenerPid || row.engineListenerPid || 0,
    repoProcesses, electronCount: repoProcesses.filter(entry => entry.startsWith('electron:')).length };
}
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function probeTcp(port, timeoutMs) {
  return new Promise(resolve => {
    const socket = new net.Socket();
    let settled = false;
    const done = (value) => { if (settled) return; settled = true; socket.destroy(); resolve(value); };
    socket.setTimeout(timeoutMs || 600);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, '127.0.0.1');
  });
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
async function freePortExcept(used) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const port = await freePort();
    if (used.indexOf(port) < 0 && port !== 18181) return port;
  }
  throw new Error('cannot find a free port outside ' + used.join(','));
}
function lastJsonLine(text) {
  const lines = String(text || '').split(/\r?\n/).filter(line => line.trim().startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(lines[i]); } catch { /* keep looking */ }
  }
  return null;
}
// Resolve on 'exit', never on stream EOF: a launched app inherits the script's stdio, so a
// synchronous wait for EOF blocks until the app exits (observed: a 300s spawnSync stall).
function runChild(file, childArgs, options) {
  const opts = options || {};
  return new Promise(resolve => {
    const child = spawn(file, childArgs, { cwd: REPO_ROOT, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let settled = false;
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    const finish = code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: typeof code === 'number' ? code : -1, json: lastJsonLine(out), stdout: out, stderr: err });
    };
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, opts.timeoutMs || 300000);
    child.on('exit', code => setTimeout(() => finish(code), 200));
    child.on('error', () => finish(-1));
  });
}
function runScript(scriptPath, scriptArgs, options) {
  return runChild(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath].concat(scriptArgs), options);
}
function runNode(scriptRelative, scriptArgs, options) {
  return runChild(process.execPath, [path.join(REPO_ROOT, scriptRelative)].concat(scriptArgs), options);
}

// ---- cross_display 显示前置检查：把「这台机器跑不了」和「跑了但失败」分开 ----------------
// 跨屏那两条证据只在两块屏缩放比不同时才可能出现（缩放比相同 → 换屏既不改 dpi 也不打 reanchor），
// 所以先判三条：屏数、第二块屏的 dpi 是否读得出、两块缩放比是否相同。判据本体在
// scripts/replay-verdict.cjs（evalDisplayPreflight，--selfcheck 已用 fixture 盖了正反例），
// 这里只负责取读数：真机跑 replay-native.ps1 -Action display-preflight，或 --display-preflight-json
// 注入一份合成数据 —— 后者让任何机器（包括只有一块屏的）都能 dry-run 走通这条路径。
function displayPreflightInput(args) {
  if (!args.displayPreflightJson) return null;
  const file = path.resolve(REPO_ROOT, String(args.displayPreflightJson));
  const raw = readJson(file);
  return { injected: true, source: 'file:' + file, raw, file, exitCode: raw ? 0 : -1,
    stderr: raw ? '' : 'injected preflight file missing or unparsable: ' + file };
}
async function displayPreflight(args) {
  let reading = displayPreflightInput(args);
  if (!reading) {
    const script = path.join(REPO_ROOT, 'scripts', 'replay-native.ps1');
    const run = await runScript(script, ['-Action', 'display-preflight'], { timeoutMs: 60000 });
    reading = { injected: false, source: 'machine:replay-native.ps1', raw: run.json, file: '', exitCode: run.code,
      stderr: String(run.stderr || '').trim().slice(0, 400) };
  }
  const scenario = readScenarioTable().scenarios[args.scenario];
  const evaluated = evaluateDisplayPlan(reading.raw, scenario.moveWindow, evalDisplayPreflight);
  // 脚本自己报错退出却给出「这块机器没问题」是自相矛盾：fail-closed，绝不让坏掉的枚举放行真机跑。
  const contradicted = !reading.injected && reading.exitCode !== 0 && evaluated.ok;
  const judged = contradicted
    ? { ok: false, reason: 'unreadable', detail: 'display-preflight exit=' + reading.exitCode, displays: evaluated.displays }
    : { ok: evaluated.ok, reason: evaluated.reason, detail: evaluated.detail, displays: evaluated.displays };
  return { ok: judged.ok, reason: judged.reason, detail: judged.detail, displays: judged.displays,
    message: judged.reason === 'target_display_missing' ? judged.detail : displayPreflightMessage(judged), source: reading.source, injected: reading.injected,
    scriptExit: reading.exitCode, stderr: reading.stderr };
}
function displayRowLine(index, display) {
  const row = display && typeof display === 'object' ? display : {};
  const bounds = row.bounds && typeof row.bounds === 'object' ? row.bounds : {};
  const work = row.workingArea && typeof row.workingArea === 'object' ? row.workingArea : {};
  const dpi = Number(row.dpi);
  const readable = row.dpiReadable !== false && dpi > 0;
  return 'display ' + index + ' ' + String(row.deviceName || '(no deviceName)') + ' primary=' + Boolean(row.primary)
    + ' bounds=' + bounds.x + ',' + bounds.y + ' ' + bounds.width + 'x' + bounds.height
    + ' work=' + work.x + ',' + work.y + ' ' + work.width + 'x' + work.height
    + ' dpi=' + (readable ? String(dpi) : 'unreadable')
    + ' scale=' + (readable ? String(Math.round((dpi / 96) * 1000) / 1000) : 'unreadable');
}
function displayPreflightLines(preflight) {
  const out = ['display preflight (cross_display): source=' + preflight.source
    + ' injected=' + preflight.injected + ' exit=' + preflight.scriptExit
    + ' displays=' + preflight.displays.length + ' reason=' + preflight.reason];
  for (let at = 0; at < preflight.displays.length; at += 1) {
    out.push('display preflight (cross_display): ' + displayRowLine(at + 1, preflight.displays[at]));
  }
  out.push('display preflight (cross_display): ' + preflight.message);
  if (preflight.stderr) out.push('display preflight (cross_display): stderr=' + preflight.stderr.replace(/\s+/g, ' ').slice(0, 300));
  return out;
}
// 显示器清单必须走侧车文件递给判定进程：state artifact 是启动之后才写的，而前置检查在启动之前
// 就枚举完了（真机 run f66fd8b6f40e 因此 displays=0 —— 窗口确实从屏 1 换到了屏 2，却报 exit 15，
// 事后拿同一份 artifact 重判才是 PASS）。写进 state 也没用：那份文件在启动时被整体重写。
function writeDisplayPreflightFile(runId, preflight) {
  const file = path.join(CACHE_DIR, 'replay-displays-' + runId + '.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ ok: preflight.ok, reason: preflight.reason,
      source: preflight.source, displays: Array.isArray(preflight.displays) ? preflight.displays : [] }, null, 2));
    return file;
  } catch (error) {
    log('display preflight sidecar write failed', { error: String(error && error.message || error) });
    return '';
  }
}

// ---- CDP cancel: the last line of defence when the drive dies without cleaning up ----
class MiniCdp {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.ws = null; this.nextId = 1; this.pending = new Map(); }
  connect(timeoutMs) {
    return new Promise((resolve, reject) => {
      const socket = new globalThis.WebSocket(this.wsUrl);
      const timer = setTimeout(() => { try { socket.close(); } catch {} reject(new Error('CDP connect timeout')); }, timeoutMs || 8000);
      socket.addEventListener('open', () => { clearTimeout(timer); this.ws = socket; resolve(); });
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP socket error')); });
      socket.addEventListener('message', event => {
        let payload = null;
        try { payload = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch { return; }
        const slot = payload && this.pending.get(payload.id);
        if (!slot) return;
        this.pending.delete(payload.id);
        clearTimeout(slot.timer);
        if (payload.error) slot.reject(new Error('CDP error ' + JSON.stringify(payload.error))); else slot.resolve(payload.result);
      });
    });
  }
  async evaluate(expression, timeoutMs) {
    const id = this.nextId += 1;
    const socket = this.ws;
    if (!socket) throw new Error('CDP not connected');
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout')); }, timeoutMs || 15000);
      this.pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true, timeout: timeoutMs || 15000 } }));
    });
    return result && result.result ? result.result.value : undefined;
  }
  close() { try { if (this.ws) this.ws.close(); } catch {} }
}
async function cancelViaCdp(debugPort) {
  try {
    const response = await fetch('http://127.0.0.1:' + debugPort + '/json/list');
    const targets = await response.json();
    const page = targets.find(target => /ui\/index\.html/.test(target.url || ''));
    if (!page) return { ok: false, error: 'no renderer target' };
    const cdp = new MiniCdp(page.webSocketDebuggerUrl);
    await cdp.connect(8000);
    const value = await cdp.evaluate('window.whaleApp.stopComputerAssist("replay-orchestrator")', 15000);
    cdp.close();
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: String(error && error.message || error) };
  }
}

function readScenarioTable() {
  const file = path.join(__dirname, 'replay-scenarios.json');
  const table = readJson(file);
  if (!table) throw new Error('cannot read ' + file);
  return table;
}

function planFor(args, scenario) {
  const app = scenario.app || {};
  const invariants = scenario.invariants || {};
  const plan = {
    scenario: args.scenario,
    title: scenario.title || '',
    whitelist: { processNames: app.processNames || [], windowTitle: app.windowTitle || '', conversationNeedle: app.conversationNeedle || '' },
    task: { template: scenario.task && scenario.task.template, maxSteps: scenario.task && scenario.task.maxSteps,
      maxDurationSeconds: scenario.task && scenario.task.maxDurationSeconds },
    stubTurns: ((scenario.stub && scenario.stub.turns) || []).map((turn, index) => (index + 1) + '. ' + turn.kind
      + (turn.target ? ' target=' + turn.target : '') + (turn.nextDecision ? ' nextDecision=' + turn.nextDecision : '')),
    invariants,
    pipeline: [
      'pick a free stub port and a free remote-debugging port (18181 stays the app\'s)',
      'start scripts/replay-stub-model.cjs and wait for /health',
      'scripts/replay-launch.ps1 start: stop the running app, back up + rewrite settings/.env base URL to the stub, launch electron with --remote-debugging-port',
      'scripts/replay-drive.cjs: computerV2Settings -> computerV2Discover -> whitelist -> UIA conversation check -> native approver -> computerV2Configure -> startComputerTask',
      'stop the stub (SIGTERM writes a SUMMARY line)',
      'scripts/replay-verdict.cjs: judge the desktop.log window + stub log',
      'scripts/replay-launch.ps1 restore: byte-exact .env restore (sha256) and relaunch normally'
    ]
  };
  // baseline 的计划形状必须一字不改：没有移动步骤的剧本根本不该多出这个键，
  // 否则它 --json 的输出、以及下游按形状比对的自动化都会跟着变。
  if (scenario.moveWindow) plan.moveWindow = scenario.moveWindow;
  return plan;
}

async function dryRun(args) {
  const table = readScenarioTable();
  const scenario = table.scenarios[args.scenario];
  if (!scenario) { console.error('unknown scenario: ' + args.scenario); return EXIT.usage; }
  const launchScript = path.join(REPO_ROOT, 'scripts', 'replay-launch.ps1');
  const statusArgs = ['-Action', 'status', '-Profile', args.profile];
  const before = await runScript(launchScript, statusArgs);
  const plan = planFor(args, scenario);
  const after = await runScript(launchScript, statusArgs);
  const beforeState = before.json || {};
  const afterState = after.json || {};
  // Compare the engine port and the electron count, not the raw pid list: this repository hosts other
  // parallel agents whose short-lived processes make a set comparison flap (a false exit 2). The strict
  // list comparison is still recorded for the record.
  const electronOf = list => (list || []).filter(entry => entry.startsWith('electron:')).length;
  const same = {
    engineListening: beforeState.engineListening === afterState.engineListening,
    engineListenerPid: beforeState.engineListenerPid === afterState.engineListenerPid,
    electronCount: electronOf(beforeState.repoProcesses) === electronOf(afterState.repoProcesses),
    repoProcesses: JSON.stringify(beforeState.repoProcesses || []) === JSON.stringify(afterState.repoProcesses || [])
  };
  const statusReadable = before.code === 0 && after.code === 0
    && typeof beforeState.engineListening === 'boolean' && typeof afterState.engineListening === 'boolean'
    && Array.isArray(beforeState.repoProcesses) && Array.isArray(afterState.repoProcesses);
  const untouched = statusReadable && same.engineListening && same.engineListenerPid && same.electronCount;
  // A dry run never starts or stops anything, so it must not read like "everything is fine" when the
  // workbench is simply not running: report the app state with its own independent sample.
  const appState = await sampleApp(REPO_ROOT);
  const appUp = Boolean(appState.engineListening) && appState.repoProcesses.length > 0;
  // 只有带 moveWindow 的场景才做显示前置检查：baseline 没有这一项，它的 dry-run 输出与计划形状必须一字不改。
  const displayRun = plan.moveWindow ? await displayPreflight(args) : null;
  const result = {
    ok: untouched && (!displayRun || displayRun.ok), dryRun: true, startedNothing: untouched, appUp, plan,
    preflight: { engineListening: beforeState.engineListening, engineListenerPid: beforeState.engineListenerPid,
      repoProcesses: beforeState.repoProcesses || [], logPath: beforeState.logPath, envFile: beforeState.envFile },
    app: appState,
    proof: { before: beforeState, after: afterState, same }
  };
  if (displayRun) result.displayPreflight = displayRun;
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log('DRY RUN — no app is started or stopped; reads process/port/display state. For offline checks use --preflight-only.');
    console.log('scenario: ' + plan.scenario + ' — ' + plan.title);
    console.log('whitelist: processName in [' + plan.whitelist.processNames.join(', ') + '], window title "' + plan.whitelist.windowTitle
      + '", conversation contains "' + plan.whitelist.conversationNeedle + '"');
    console.log('task: ' + plan.task.template + ' (maxSteps=' + plan.task.maxSteps + ', maxDurationSeconds=' + plan.task.maxDurationSeconds + ')');
    console.log('stub turns:');
    for (const turn of plan.stubTurns) console.log('  ' + turn);
    console.log('invariants to check afterwards:');
    const invariants = plan.invariants || {};
    console.log('  - run id unique in the log window (exactly one distinct "run")');
    console.log('  - stub computer requests >= ' + (invariants.stubMinRequests || 1) + ' (proves the real model was bypassed)');
    console.log('  - input delivered: tool_result status=input_sent for ' + ((invariants.requireInputSentTools || ['computer_type_text']).join(', ')));
    console.log('  - red line: no send-class input (hotkey ENTER/CTRL+ENTER, send captions, CR/LF in typed text, unknown action tools)');
    console.log('  - tool sequence ' + ((invariants.requireToolSequence || []).join(' -> ')));
    console.log('  - task_result present, ok=1, cancelled=0, steps <= ' + (invariants.maxSteps || 'n/a'));
    console.log('  - lines outside the run window never vote');
    if (plan.moveWindow) {
      console.log('  - cross-display: move the target window to display ' + plan.moveWindow.displayIndex
        + ' right after the ' + plan.moveWindow.afterTool + ' tool_result (deadline ' + plan.moveWindow.deadlineSeconds + 's)');
      console.log('  - cross-display: the run window must carry Computer target display reanchored, or a capture timing pair whose dpi changed while the client size stayed the same in DIP');
      console.log('  - cross-display: resume_check reason=ok|display_reanchored with ok=1, and no target_changed anywhere in the run');
      console.log('  - cross-display: a computer_type_text tool_result with status=input_sent still shows up after the move');
    }
    if (displayRun) for (const line of displayPreflightLines(displayRun)) console.log(line);
    console.log('pipeline:');
    for (const step of plan.pipeline) console.log('  * ' + step);
    console.log('take-over guard: 18181 listening -> ' + (args.takeOver ? 'proceed (--take-over given)' : 'refuse with exit 6 unless --take-over'));
    console.log('preflight: engineListening=' + beforeState.engineListening + ' listenerPid=' + beforeState.engineListenerPid
      + ' repoProcesses=' + JSON.stringify(beforeState.repoProcesses || []));
    console.log('proof: state identical before/after the dry run = ' + JSON.stringify(same));
    if (appUp) {
      console.log('应用在跑：18181 已监听（pid ' + appState.listenerPid + '，仓库内进程 ' + appState.repoProcesses.length
        + ' 个，其中 electron ' + appState.electronCount + ' 个）。dry-run 只读，不会启动或停止任何进程。');
    } else {
      console.log('应用没在跑：18181 无监听（listenerPid=' + appState.listenerPid + '），仓库内进程 '
        + (appState.repoProcesses.length ? appState.repoProcesses.length : '空')
        + '。dry-run 不做启动；真跑由仓库内replay-launch.ps1启动和恢复被测副本。');
    }
    console.log('dry-run 结论：计划本身有效（机器状态前后未变 = ' + JSON.stringify(same) + '）；应用状态='
      + (appUp ? '在跑，可以直接跑真场景' : '没在跑，本次 dry-run 不启动'));
    if (displayRun && !displayRun.ok) {
      console.log('前置检查结论：这台机器跑不了 cross_display → 真跑会在启动任何东西之前以 exit '
        + EXIT.preflight + ' 退出（不是场景失败）。');
    }
  }
  if (!statusReadable) console.error('replay: status_unreadable：无法读取状态；不能把两次空结果当作检查通过。');
  if (!untouched) return EXIT.usage;
  return displayRun && !displayRun.ok ? EXIT.preflight : EXIT.pass;
}

async function waitForHealth(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/health', { signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        const json = await response.json();
        if (json && json.ok) return json;
      }
    } catch { /* not up yet */ }
    await sleep(250);
  }
  return null;
}

async function realRun(args) {
  const table = readScenarioTable();
  const invalid = validateArgs(args, table, process.env);
  if (invalid) return { ok: false, exitCode: EXIT.usage, startedNothing: true, failure: invalid };
  const scenario = table.scenarios[args.scenario];
  const allocation = await resolvePorts(args, { freePortExcept, probeTcp });
  if (!allocation.ok) return { ok: false, exitCode: EXIT.usage, startedNothing: true, failure: allocation.error };
  const { stubPort, debugPort } = allocation.ports;
  const runId = crypto.randomBytes(6).toString('hex');
  activeLogPath = LOG_PATH(runId);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const lock = acquireLock(runId);
  if (!lock.ok) {
    return { ok: false, exitCode: EXIT.busy, startedNothing: true,
      failure: { code: 'replay_busy', message: '已有复跑持有锁；等待它结束，不要并行接管相同档案。' } };
  }
  if (lock.stale) log('stale lock replaced', lock.stale);
  const statePath = STATE_PATH(runId);
  const stubLogPath = STUB_LOG_PATH(runId);
  const launchScript = path.join(REPO_ROOT, 'scripts', 'replay-launch.ps1');
  const stubScript = path.join(REPO_ROOT, 'scripts', 'replay-stub-model.cjs');
  log('run start', { runId, scenario: args.scenario, profile: args.profile });

  log('ports chosen', { stubPort, debugPort });
  // One expansion of the task template, shared by the stub model and the drive: the engine compares
  // plan.goal with this exact string (engine/core/computer_task_state.py:87), and the desktop trims it.
  const taskText = String((scenario.task && scenario.task.template) || '').split('{{runId}}').join(runId).trim();
  const taskBase64 = Buffer.from(taskText, 'utf8').toString('base64');

  const result = { ok: false, runId, scenario: args.scenario, ports: { stubPort, debugPort },
    statePath, stubLogPath, artifacts: { state: statePath, stubLog: stubLogPath, orchestrator: activeLogPath } };
  let stub = null;
  let stubExit = null;
  let launched = false;
  let launchAttempted = false;
  let cleanup = null;
  let cleanupOk = true;
  let verdict = null;
  let driveResult = null;
  let failure = null;

  try {
    // ---- 0. cross_display 显示前置检查：启动任何东西之前先判「这台机器跑不跑得了」 ----
    // 放在 take-over 守卫之前：缩放比相同的机器永远出不了跨屏那两条证据，跑下去只会把「跑不了」
    // 记成「场景失败」（15/17）—— 那是错的账。这里直接 exit 19，一个进程都不启。
    if (scenario.moveWindow) {
      const preflightRun = await displayPreflight(args);
      result.displayPreflight = preflightRun;
      log('display preflight', { ok: preflightRun.ok, reason: preflightRun.reason, source: preflightRun.source,
        injected: preflightRun.injected, displays: preflightRun.displays.length });
      result.displayPreflightFile = writeDisplayPreflightFile(runId, preflightRun);
      if (!preflightRun.ok) {
        console.error(preflightRun.message);
        failure = { stage: 'display_preflight', reason: preflightRun.reason, detail: preflightRun.message };
        log('refused: display preflight failed', { reason: preflightRun.reason, detail: preflightRun.detail });
        result.failure = failure;
        result.exitCode = EXIT.preflight;
        result.ok = false;
        return result;
      }
    }

    // ---- 0. never seize the production workbench by default ----
    // The app owns 127.0.0.1:18181 and a single configuration directory, so a replay has to stop the
    // running instance first. Silently killing the instance the user is working in is not acceptable;
    // only an explicit --take-over may clear the field.
    const occupied = await probeTcp(18181, 800);
    if (occupied && !args.takeOver) {
      const message = '检测到工作台正在运行（127.0.0.1:18181 已在监听）。复跑台默认不抢生产档：'
        + '先关掉它，或加 --take-over 让它接管。';
      console.error(message);
      failure = { stage: 'take_over_guard', detail: message };
      log('refused: workbench already running', { engineListening: occupied });
      result.failure = failure;
      result.exitCode = EXIT.busy;
      result.ok = false;
      return result;
    }
    if (occupied && args.takeOver) log('take-over confirmed', { engineListening: occupied });

    // ---- stub model ----
    stub = spawn(process.execPath, [stubScript, '--port', String(stubPort), '--scenario', args.scenario,
      '--log', stubLogPath, '--run-id', runId, '--task-base64', taskBase64], { cwd: REPO_ROOT, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    stub.stdout.on('data', chunk => log('stub stdout', { text: String(chunk).trim().slice(0, 200) }));
    stub.stderr.on('data', chunk => log('stub stderr', { text: String(chunk).trim().slice(0, 200) }));
    stub.on('exit', (code, signal) => { stubExit = { code, signal }; });
    const health = await waitForHealth(stubPort, 20000);
    if (!health) throw new Error('stub did not answer /health on ' + stubPort);
    log('stub ready', { port: health.port, scenario: health.scenario });

    // ---- launch the app with a debug port ----
    // -StopExisting is what actually terminates a running instance, so it is only ever passed on the
    // explicit --take-over path; the guard above already refused the run otherwise.
    const launchArgs = ['-Action', 'start', '-RepoRoot', REPO_ROOT, '-RunId', runId,
      '-StubPort', String(stubPort), '-DebugPort', String(debugPort), '-Profile', args.profile,
      '-ReadyTimeoutSeconds', String(args.readyTimeoutSeconds), '-MainInspectPort', String(args.mainInspectPort || 0)];
    if (args.takeOver) launchArgs.push('-StopExisting');
    launchAttempted = true; // Restore a journal even when the launcher only partly succeeded.
    const launch = await runScript(launchScript, launchArgs);
    result.launch = { exitCode: launch.code, state: launch.json, stdout: launch.stdout.trim().slice(0, 4000), stderr: launch.stderr.trim().slice(0, 2000) };
    log('launch result', { exitCode: launch.code, code: launch.json && launch.json.code, appPid: launch.json && launch.json.appPid });
    log('drive start', { debugPort, stubPort, runId });
    if (launch.code !== 0 || !launch.json || launch.json.ok !== true) {
      failure = { stage: 'launch', exitCode: launch.code, detail: (launch.json && (launch.json.error || launch.json.code)) || launch.stderr.slice(0, 400) };
      result.ok = false;
      result.exitCode = EXIT.launchFailed;
      return result;
    }
    launched = true;

    // ---- drive through CDP ----
    const driveArgs = ['--debug-port', String(debugPort), '--run-id', runId,
      '--scenario', args.scenario, '--state', statePath, '--approver-log', path.join(CACHE_DIR, 'replay-approver-' + runId + '.log'),
      '--timeout-seconds', String(args.timeoutSeconds), '--task-base64', taskBase64];
    if (args.approvalProof) driveArgs.push('--approval-proof', '--approval-proof-ms', String(args.approvalProofMs));
    const drive = await runNode('scripts/replay-drive.cjs', driveArgs,
    { timeoutMs: (Number(scenario.task.maxDurationSeconds) + 240) * 1000 });
    driveResult = { exitCode: drive.code, json: drive.json, stderr: drive.stderr.trim().slice(0, 3000) };
    result.drive = driveResult;
    log('drive finished', { exitCode: drive.code, ok: drive.json && drive.json.ok, status: drive.json && drive.json.status });
  } catch (error) {
    failure = { stage: 'orchestrator', detail: String(error && error.message || error) };
    log('orchestrator error', failure);
    await cancelViaCdp(debugPort).then(value => log('cancel via CDP', value));
  } finally {
    // ---- stop the stub first so its SUMMARY line lands before the verdict reads it ----
    if (stub && !stubExit) {
      // Windows has no SIGTERM delivery to Node, so flush the stub SUMMARY over HTTP first.
      try { await fetch('http://127.0.0.1:' + stubPort + '/replay-stop', { signal: AbortSignal.timeout(3000) }); }
      catch (error) { log('stub stop request failed', { error: String(error && error.message || error) }); }
      await new Promise(resolve => {
        const timer = setTimeout(() => { try { stub.kill('SIGKILL'); } catch {} resolve(); }, 10000);
        if (stubExit) { clearTimeout(timer); resolve(); return; }
        stub.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    result.stubExit = stubExit;
    // ---- verdict before cleanup: it only reads files, and the app is still the one we launched ----
    try {
    if (launched) {
      const verdictArgs = ['--state', statePath, '--stub-log', stubLogPath];
      if (result.displayPreflightFile) verdictArgs.push('--displays', result.displayPreflightFile);
      const verdictRun = await runNode('scripts/replay-verdict.cjs', verdictArgs, { timeoutMs: 120000 });
      fs.writeFileSync(path.join(CACHE_DIR, 'replay-verdict-' + runId + '.txt'), verdictRun.stdout + verdictRun.stderr);
      const stateAfter = readJson(statePath) || {};
      verdict = { exitCode: verdictRun.code, verdict: (stateAfter.verdict && stateAfter.verdict.verdict) || '',
        firstFailure: (stateAfter.verdict && stateAfter.verdict.firstFailure) || '',
        checks: (stateAfter.verdict && stateAfter.verdict.checks) || [],
        notes: (stateAfter.verdict && stateAfter.verdict.notes) || [],
        appRunId: stateAfter.appRunId || '',
        output: verdictRun.stdout.trim().slice(0, 8000),
        file: path.join(CACHE_DIR, 'replay-verdict-' + runId + '.txt') };
      log('verdict', { exitCode: verdictRun.code, verdict: verdict.verdict, firstFailure: verdict.firstFailure });
    }
    } catch (error) {
      failure = failure || { stage: 'verdict', detail: String(error && error.message || error) };
      log('verdict failed; recovery still required', failure);
    }
    // ---- cleanup: cancel any live task, restore the .env byte-exactly, leave the app normal ----
    // A refused run never launched, never rewrote .env and never stopped anything, so it must not
    // pretend to restore the workbench (and must not print the manual-start hint) either.
    const refused = Boolean(failure && (failure.stage === 'take_over_guard' || failure.stage === 'display_preflight'));
    if (!refused) {
      cleanup = await recoverReplay({ runId, profile: args.profile, keepApp: args.keepApp,
        launchAttempted, stubPort, debugPort }, {
        restore: keep => {
          const restoreArgs = ['-Action', 'restore', '-RepoRoot', REPO_ROOT, '-RunId', runId, '-Profile', args.profile,
            '-ReadyTimeoutSeconds', String(args.readyTimeoutSeconds), keep ? '-KeepApp' : '-RelaunchNormal'];
          return runScript(launchScript, restoreArgs, { timeoutMs: (args.readyTimeoutSeconds + 45) * 1000 });
        },
        probe: port => probeTcp(port, 800), sample: () => sampleApp(REPO_ROOT, runId, args.profile)
      });
      result.cleanup = cleanup; cleanupOk = cleanup.ok; result.cleanupOk = cleanupOk;
      if (cleanup.manualStart) console.error(cleanup.manualStart);
      log('cleanup', { exitCode: cleanup.exitCode, code: cleanup.code, envRestored: cleanup.envRestored,
        productionRestored: cleanup.productionRestored, debugPortClosed: cleanup.debugPortClosed, stubPortClosed: cleanup.stubPortClosed });
    }
    result.verdict = verdict;
    result.timeline = timeline;
    result.finishedAtMs = Date.now();
    const verdictCode = verdict ? verdict.exitCode : EXIT.launchFailed;
    // 拒绝有自己的码，绝不跟着 verdict/cleanup 的算术走：6 = 不抢生产档，19 = 这台机器跑不了这条场景。
    let finalCode = verdictCode !== 0 ? verdictCode : (cleanupOk ? EXIT.pass : EXIT.cleanup);
    if (finalCode === EXIT.pass && (failure || driveResult && driveResult.exitCode !== 0)) finalCode = EXIT.launchFailed;
    if (failure && failure.stage === 'take_over_guard') finalCode = EXIT.busy;
    if (failure && failure.stage === 'display_preflight') finalCode = EXIT.preflight;
    result.exitCode = finalCode;
    result.ok = result.exitCode === EXIT.pass;
    if (failure) result.failure = failure;
    // merge everything into the single per-run artifact
    try {
      const state = readJson(statePath) || {};
      state.orchestrator = { runId, scenario: args.scenario, ports: { stubPort, debugPort },
        exitCode: result.exitCode, ok: result.ok, cleanup: result.cleanup, verdict: verdict,
        failure: result.failure || null, timeline: timeline.slice(-120), finishedAtMs: result.finishedAtMs };
      // 显示器清单是判「窗口确实换屏了」唯一的机器几何来源（scripts/replay-verdict.cjs 的第三条证据）：
      // 启动任何东西之前 displayPreflight() 已经枚举过一次，这里原样留在 artifact 里。只增字段 ——
      // 没有跨屏场景（没跑前置检查）就是 null，stdout 和退出码一个字都不动。
      const preflight = result.displayPreflight;
      state.orchestrator.displayPreflight = preflight
        ? { ok: preflight.ok, reason: preflight.reason, source: preflight.source,
          displays: Array.isArray(preflight.displays) ? preflight.displays : [] }
        : null;
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
    } catch (error) { log('artifact merge failed', { error: String(error && error.message || error) }); }
    releaseLock(runId);
  }
  if (!result.exitCode) result.exitCode = result.ok ? EXIT.pass : EXIT.cleanup;
  return result;
}

function parameterFailure(error, jsonMode) {
  const result = { ok: false, stage: 'parameter_preflight', exitCode: EXIT.usage, startedNothing: true,
    failure: { code: error.code || 'invalid_arguments', field: error.field || 'arguments', message: error.message } };
  if (jsonMode) console.log(JSON.stringify(result, null, 2));
  else console.error('replay: ' + result.failure.code + '：' + result.failure.message);
  return EXIT.usage;
}

function offlinePreflight(args, table) {
  const scenario = table.scenarios[args.scenario];
  const result = { ok: true, stage: 'parameter_preflight', preflightOnly: true, startedNothing: true,
    machineChecked: false, exitCode: EXIT.pass, scenario: args.scenario, profile: args.profile,
    enginePort: 18181, ports: { stubPort: args.stubPort, debugPort: args.debugPort, mainInspectPort: args.mainInspectPort },
    warnings: ['仅验证参数/场景合同；未检查本机端口占用、运行时、应用或目标窗口。'] };
  if (args.profile === 'real') result.warnings.push('real会在真跑时使用真实档案；本次离线检查不读取该档案或.env。');
  if (scenario.moveWindow) {
    result.warnings.push('起始屏与目标屏是否相同尚未核验；显示器夹具不代表当前机器。');
    if (args.displayPreflightJson) {
      const raw = readJson(path.resolve(REPO_ROOT, args.displayPreflightJson));
      const judged = evaluateDisplayPlan(raw, scenario.moveWindow, evalDisplayPreflight);
      result.displayPreflight = { ...judged, injected: true, sourceDisplayChecked: false,
        message: judged.reason === 'target_display_missing' ? judged.detail : displayPreflightMessage(judged) };
      if (!judged.ok) { result.ok = false; result.exitCode = EXIT.preflight; }
    } else result.warnings.push('未提供显示器夹具；显示条件待真跑前读取本机确认。');
  }
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log('OFFLINE PREFLIGHT ' + (result.ok ? 'PASS' : 'REFUSED') + ' scenario=' + args.scenario + ' profile=' + args.profile);
    for (const warning of result.warnings) console.log(warning);
    if (result.displayPreflight) console.log(result.displayPreflight.message);
  }
  return result.exitCode;
}

async function main(argv = process.argv.slice(2)) {
  let args;
  try { args = parseArgs(argv, process.env); } catch (error) { return parameterFailure(error, argv.includes('--json')); }
  if (args.help) {
    console.log('node scripts/replay.cjs --scenario baseline [--dry-run] [--stub-port N] [--debug-port N] [--keep-app] [--take-over] [--json]');
    console.log('  --take-over  allow stopping the workbench already listening on 18181 (default: refuse with exit 6)');
    console.log('  --preflight-only  offline parameter/scenario checks only; no process/network/window/profile access');
    console.log('  --dry-run  inspect live machine state without starting/stopping the app (not an offline check)');
    console.log('  --profile isolated|real  default isolated; real explicitly selects the real profile for a live run');
    console.log('  --stub-port/--debug-port/--main-inspect-port  0=auto/disabled, otherwise 1..65535; distinct, never 18181');
    console.log('  --ready-timeout/--timeout  integer seconds 1..3600; --approval-proof-ms 1..60000');
    console.log('  --display-preflight-json FILE  synthetic display data for --preflight-only/--dry-run only');
    return EXIT.pass;
  }
  let table;
  try { table = readScenarioTable(); } catch { return parameterFailure({ code: 'scenario_table_unreadable', message: '无法读取场景表；未启动应用。' }, args.json); }
  const invalid = validateArgs(args, table, process.env);
  if (invalid) return parameterFailure(invalid, args.json);
  if (args.preflightOnly) return offlinePreflight(args, table);
  quietMode = args.json;
  if (args.dryRun) {
    const code = await dryRun(args);
    return code;
  }
  const result = await realRun(args);
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else if (!result.runId) console.error('replay: ' + (result.failure && result.failure.message || '启动前拒绝；请检查端口或复跑锁。'));
  else {
    console.log('');
    console.log('=== replay ' + (result.ok ? 'PASS' : 'FAIL') + ' exit=' + result.exitCode + ' run=' + result.runId + ' ===');
    console.log('app artifact:    ' + result.statePath);
    console.log('stub log:        ' + result.stubLogPath);
    console.log('orchestrator:    ' + activeLogPath);
    if (result.verdict) {
      for (const check of result.verdict.checks) {
        console.log('  [' + (check.ok ? 'ok  ' : 'FAIL') + '] ' + check.name + ' — ' + check.detail);
        for (const line of (check.evidence || []).slice(0, 1)) console.log('         ' + String(line).slice(0, 400));
      }
      for (const note of result.verdict.notes) console.log('  note: ' + note);
    }
    if (result.cleanup) {
      console.log('cleanup: code=' + result.cleanup.code + ' envRestored=' + result.cleanup.envRestored + ' enginePort=' + result.cleanup.enginePort
        + ' engineListening=' + result.cleanup.engineListening + ' listenerPid=' + result.cleanup.listenerPid
        + ' electron=' + result.cleanup.electronProcesses + ' repoProcesses=' + result.cleanup.repoProcesses.length
        + ' debugPortClosed=' + result.cleanup.debugPortClosed + ' stubPortClosed=' + result.cleanup.stubPortClosed
        + ' productionRestored=' + result.cleanup.productionRestored
        + ' relaunchedPid=' + result.cleanup.relaunchedPid + ' startedByCleanup=' + result.cleanup.startedByCleanup
        + ' keepApp=' + result.cleanup.keepApp);
      if (result.cleanup.appNotUp) console.log('清理后应用没起来：' + result.cleanup.manualStart);
    }
    if (result.failure) console.log('failure: ' + JSON.stringify(result.failure));
  }
  return result.exitCode;
}

if (require.main === module) main().then(code => {
  process.exit(typeof code === 'number' ? code : EXIT.pass);
}).catch(error => {
  console.error('replay: fatal: ' + String(error && error.stack || error));
  process.exit(EXIT.launchFailed);
});
module.exports = { main, offlinePreflight, parseArgs, displayPreflight, dryRun, realRun, sampleApp, EXIT };
