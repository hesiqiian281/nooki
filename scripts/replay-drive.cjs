#!/usr/bin/env node
'use strict';
// replay-drive.cjs - drives the real app through CDP into its renderer context.
// The engine app token never leaves the app (desktop/main.js:1181-1204), so the only way to
// start a computer task from outside is window.whaleApp (desktop/preload.js:27-140).
// Flow: settings -> discover -> whitelist -> wechat-check -> approver -> configure -> start.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const EXIT = { ok: 0, appNotReady: 11, windowMissing: 12, configureFailed: 20, startFailed: 21, approvalUnconfirmed: 22 };
const proofJudge = require('./replay-approval-proof.cjs');

function parseArgs(argv) {
  const out = { debugPort: 0, runId: '', scenario: 'baseline', scenarioFile: '', state: '', approverLog: '', timeoutSeconds: 240, taskBase64: '',
    // Approval proof is off by default: without the switch this file queues exactly the approver
    // invocation it always queued and never judges the dialog. Production paths never set it.
    approvalProof: process.env.WHALE_REPLAY_APPROVAL_PROOF === '1', approvalProofMs: 8000 };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]; const value = argv[i + 1];
    if (key === '--debug-port') { out.debugPort = Number(value); i += 1; }
    else if (key === '--run-id') { out.runId = value; i += 1; }
    else if (key === '--scenario') { out.scenario = value; i += 1; }
    else if (key === '--scenario-file') { out.scenarioFile = value; i += 1; }
    else if (key === '--state') { out.state = value; i += 1; }
    else if (key === '--approver-log') { out.approverLog = value; i += 1; }
    else if (key === '--timeout-seconds') { out.timeoutSeconds = Number(value); i += 1; }
    else if (key === '--task-base64') { out.taskBase64 = value; i += 1; }
    else if (key === '--approval-proof') { out.approvalProof = true; }
    else if (key === '--approval-proof-ms') { out.approvalProofMs = Number(value); i += 1; }
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const repoRoot = path.resolve(__dirname, '..');
const scenarioFile = args.scenarioFile || path.join(__dirname, 'replay-scenarios.json');
const table = JSON.parse(fs.readFileSync(scenarioFile, 'utf8'));
const scenario = (table.scenarios || {})[args.scenario];
if (!scenario) { console.error('unknown scenario: ' + args.scenario); process.exit(2); }

function b64(text) { return Buffer.from(String(text), 'utf8').toString('base64'); }
function fill(text) { return String(text == null ? '' : text).split('{{runId}}').join(args.runId); }
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

// ---- diagnostics + retry gate (parent requirements 1 and 3) ----
// A failure has to name its own cause: "WeChat is not running", "process alive but no enumerable
// window (minimised to the tray)" and "window exists but the conversation is not open" need three
// different human actions. And a retry is only legal while this run has delivered no input at all.
const PWSH = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function processCount(names) {
  const list = (names || []).map(name => String(name).replace(/\.exe$/i, '')).filter(Boolean);
  if (!list.length) return 0;
  const expression = '(' + list.map(name => "@(Get-Process -Name '" + name + "' -ErrorAction SilentlyContinue).Count").join(' + ') + ')';
  const run = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', expression], { encoding: 'utf8', timeout: 20000 });
  const count = Number(String((run && run.stdout) || '').trim());
  return Number.isFinite(count) ? count : 0;
}

// Every desktop.log line starts with an ISO-8601 UTC stamp and those compare lexicographically, so
// this counts only the input_sent rows written after sinceIso (this run's own start).
function inputSentCount(logPath, sinceIso) {
  if (!logPath || !fs.existsSync(logPath)) return 0;
  let count = 0;
  for (const line of fs.readFileSync(logPath, 'utf8').split('\n')) {
    if (line.indexOf('"status":"input_sent"') < 0) continue;
    if (sinceIso && line.slice(0, 24) < sinceIso) continue;
    count += 1;
  }
  return count;
}

// The cross-display scenario moves the window at a tool boundary, so the watcher needs this run's
// tool_result rows in order. Same stamp comparison as inputSentCount: the run window is ours only.
function toolResultRows(logPath, sinceIso) {
  const out = [];
  if (!logPath || !fs.existsSync(logPath)) return out;
  for (const line of fs.readFileSync(logPath, 'utf8').split('\n')) {
    if (line.indexOf('Computer diagnostic ') < 0 || line.indexOf('"event":"tool_result"') < 0) continue;
    const stamp = line.slice(0, 24);
    if (sinceIso && stamp < sinceIso) continue;
    let row = null;
    try { row = JSON.parse(line.slice(line.indexOf('Computer diagnostic ') + 'Computer diagnostic '.length)); } catch { continue; }
    if (!row || typeof row !== 'object') continue;
    out.push({ stamp, tool: String(row.tool || ''), status: String(row.status || ''), ok: row.ok, row });
  }
  return out;
}

// The parent has to be able to re-read the exact log slice of a failed run without grepping the whole
// file, so every artifact carries the path and the line range that belongs to this run.
function describeLogWindow(logPath, fromIso, toIso) {
  if (!logPath || !fs.existsSync(logPath)) return { path: logPath || '', fromLine: 0, toLine: 0, totalLines: 0, rows: 0 };
  const lines = fs.readFileSync(logPath, 'utf8').split('\n');
  let fromLine = 0;
  let toLine = 0;
  let rows = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const stamp = lines[index].slice(0, 24);
    if (stamp.length < 24 || stamp.charAt(10) !== 'T') continue;
    if (stamp < fromIso || stamp > toIso) continue;
    rows += 1;
    if (!fromLine) fromLine = index + 1;
    toLine = index + 1;
  }
  return { path: logPath, fromLine, toLine, totalLines: lines.length, rows };
}
function httpJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        try { resolve({ statusCode: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch { reject(new Error('invalid JSON from ' + url)); }
      });
    });
    request.setTimeout(timeoutMs || 5000, () => request.destroy(new Error('timeout reading ' + url)));
    request.on('error', reject);
  });
}

class Cdp {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.nextId = 1; this.pending = new Map(); this.ws = null; }
  connect(timeoutMs) {
    return new Promise((resolve, reject) => {
      const socket = new globalThis.WebSocket(this.wsUrl);
      const timer = setTimeout(() => { try { socket.close(); } catch {} reject(new Error('CDP connect timeout')); }, timeoutMs || 10000);
      socket.addEventListener('open', () => { clearTimeout(timer); this.ws = socket; resolve(); });
      socket.addEventListener('error', event => { clearTimeout(timer); reject(new Error('CDP socket error: ' + (event && event.message || 'unknown'))); });
      socket.addEventListener('message', event => {
        let payload = null;
        try { payload = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch { return; }
        if (!payload || typeof payload.id !== 'number') return;
        const slot = this.pending.get(payload.id);
        if (!slot) return;
        this.pending.delete(payload.id);
        clearTimeout(slot.timer);
        if (payload.error) slot.reject(new Error('CDP error ' + JSON.stringify(payload.error)));
        else slot.resolve(payload.result);
      });
      socket.addEventListener('close', () => {
        for (const slot of this.pending.values()) { clearTimeout(slot.timer); slot.reject(new Error('CDP closed')); }
        this.pending.clear();
      });
    });
  }
  send(method, params, timeoutMs) {
    const id = this.nextId += 1;
    const socket = this.ws;
    if (!socket) return Promise.reject(new Error('CDP not connected'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, timeoutMs || 30000);
      this.pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async evaluate(expression, timeoutMs) {
    const result = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: true, timeout: timeoutMs || 30000
    }, (timeoutMs || 30000) + 5000);
    if (result && result.exceptionDetails) {
      const detail = result.exceptionDetails;
      throw new Error('renderer exception: ' + String((detail.exception && (detail.exception.description || detail.exception.value)) || detail.text));
    }
    return result && result.result ? result.result.value : undefined;
  }
  close() { try { if (this.ws) this.ws.close(); } catch {} }
}

const evidence = { runId: args.runId, scenario: args.scenario, steps: [], started: new Date().toISOString() };
let approver = null;
let cdp = null;
let taskStarted = false;
// The approver writes its verdict while the renderer call is still in flight, so the first read can
// miss approval_confirmed by a few milliseconds. Only the codes that can still change are retried;
// a delivered-click-with-open-dialog verdict is final and returns at once.
async function judgeApprovalProof(logPath, budgetMs, allowList) {
  const entries = (Array.isArray(allowList) ? allowList : []).map(entry => ({
    kind: String(entry.kind || ''), title: String(entry.title || ''), button: String(entry.button || '')
  })).filter(entry => entry.title);
  const expectation = {
    required: entries.filter(entry => entry.kind === 'configure'),
    optional: entries.filter(entry => entry.kind !== 'configure')
  };
  const deadline = Date.now() + (Number(budgetMs) || 0);
  let verdict = null;
  for (;;) {
    let text = '';
    try { text = fs.readFileSync(String(logPath || ''), 'utf8'); } catch { text = ''; }
    verdict = proofJudge.judgeText(text, expectation);
    const retryable = !verdict.ok && (verdict.code === proofJudge.CODES.notObserved
      || verdict.code === proofJudge.CODES.notClicked || verdict.code === proofJudge.CODES.unconfirmed);
    if (verdict.ok || !retryable || Date.now() >= deadline) return verdict;
    await sleep(500);
  }
}

let exitCode = EXIT.ok;

function record(name, payload) {
  evidence.steps.push(Object.assign({ step: name, at: new Date().toISOString() }, payload));
  // Persist incrementally: if the harness kills this process mid-wait the partial
  // evidence is still on disk and says which precondition was in flight.
  try { writeState({ inProgress: true }); } catch {}
}
function writeState(extra) {
  if (!args.state) return;
  let state = {};
  try { state = JSON.parse(fs.readFileSync(args.state, 'utf8')); } catch { state = {}; }
  state.drive = Object.assign({}, evidence, extra || {});
  fs.mkdirSync(path.dirname(args.state), { recursive: true });
  fs.writeFileSync(args.state, JSON.stringify(state, null, 2));
}
function killApprover() {
  if (!approver || approver.killed) return;
  try { approver.kill(); } catch {}
}
async function cancelTask(reason) {
  if (!cdp) return null;
  try {
    const result = await cdp.evaluate('window.whaleApp.stopComputerAssist(' + JSON.stringify('replay-drive') + ')', 15000);
    record('cancel', { reason, result });
    return result;
  } catch (error) {
    record('cancel_failed', { reason, error: String(error.message || error) });
    return null;
  }
}
function runNative(check) {
  const powershell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(repoRoot, 'scripts', 'replay-native.ps1')]
    .concat(check.args), { encoding: 'utf8', timeout: check.timeoutMs || 120000, windowsHide: true });
  return { status: result.status, stdout: String(result.stdout || '').trim(), stderr: String(result.stderr || '').trim() };
}

function loadState() {
  if (!args.state) return {};
  try { return JSON.parse(fs.readFileSync(args.state, 'utf8')); } catch { return {}; }
}

// ---- target resolution: whitelist by process name, then prove the conversation is open ----
// Fail closed and name the cause. record('discover')/record('window_check') keep the raw shape;
// evidence.wechat carries the human-facing diagnosis the verdict quotes verbatim.
async function resolveTargetOnce(round) {
  const wechat = { round, processes: 0, runningWindows: 0, matched: 0 };
  const discover = await cdp.evaluate('window.whaleApp.computerV2Discover()', 60000);
  const candidates = (discover && discover.candidates) || [];
  const allowedNames = (scenario.app.processNames || []).map(name => String(name).toLowerCase());
  const running = candidates.filter(row => row && row.kind === 'running');
  const matched = running.filter(row => allowedNames.indexOf(String(row.name || '').toLowerCase()) >= 0);
  wechat.processes = processCount(scenario.app.processNames);
  wechat.runningWindows = running.length;
  wechat.matched = matched.length;
  wechat.windows = running.map(row => ({ name: row.name, windowTitle: row.windowTitle })).slice(0, 6);
  record('discover', { round, ok: discover && discover.ok, candidates: candidates.length,
    matched: matched.map(row => ({ name: row.name, windowTitle: row.windowTitle, ref: row.ref })) });
  if (!discover || discover.ok !== true) {
    wechat.code = 'discover_failed';
    wechat.hint = '应用没能枚举窗口（computerV2Discover 失败）：先确认工作台本体可用，再重跑。';
    evidence.wechat = wechat;
    exitCode = EXIT.appNotReady;
    return null;
  }
  if (matched.length !== 1) {
    if (wechat.processes === 0) {
      wechat.code = 'target_process_missing';
      wechat.hint = '微信没有运行：先手动打开微信并登录，再重跑。';
    } else if (matched.length === 0) {
      wechat.code = 'target_window_missing';
      wechat.hint = '微信进程在（' + wechat.processes + ' 个），但枚举不到顶层窗口——多半最小化到了托盘：把微信窗口恢复到桌面后再重跑。';
    } else {
      wechat.code = 'target_ambiguous';
      wechat.hint = '枚举到 ' + matched.length + ' 个微信窗口：只留一个（关掉多余的）再重跑。';
    }
    evidence.wechat = wechat;
    exitCode = EXIT.windowMissing;
    return null;
  }
  const picked = matched[0];
  const check = runNative({ args: ['-Action', 'wechat-check',
    '-ProcessNamesBase64', b64(JSON.stringify(scenario.app.processNames || [])),
    '-TitleBase64', b64(picked.windowTitle || scenario.app.windowTitle),
    '-NeedleBase64', b64(scenario.app.conversationNeedle)] });
  let checkJson = null;
  try { checkJson = JSON.parse(check.stdout); } catch {
    // Fallback for pretty-printed output: the last balanced object on its own line wins.
    try { checkJson = JSON.parse(check.stdout.split('\n').filter(line => line.trim().startsWith('{')).pop()); } catch { checkJson = null; }
  }
  const sessionFound = Boolean(checkJson && checkJson.sessionFound);
  wechat.sessionFound = sessionFound;
  wechat.sessionName = (checkJson && checkJson.sessionName) || '';
  // The move action takes the HWND the check just proved, never a title: re-finding the window by
  // title would be a second, weaker identity check on a window that is already approved.
  wechat.targetHandle = (checkJson && Number(checkJson.targetHandle)) || 0;
  record('window_check', { round, status: check.status, result: checkJson, stderr: check.stderr.slice(0, 400) });
  if (check.status !== 0 || !checkJson || checkJson.ok !== true) {
    wechat.code = sessionFound ? 'target_check_failed' : 'target_conversation_missing';
    wechat.hint = sessionFound
      ? '微信窗口在，但本机窗口校验失败：看本轮 artifact 的 window_check.stderr（' + String(check.stderr || '').trim().slice(0, 120) + '）。'
      : '微信窗口在，但会话列表里找不到「' + String(scenario.app.conversationNeedle || '') + '」：先在微信里打开该会话再重跑。';
    evidence.wechat = wechat;
    exitCode = EXIT.windowMissing;
    return null;
  }
  wechat.code = 'ok';
  evidence.wechat = wechat;
  exitCode = EXIT.ok;
  return picked;
}

// ---- cross-display move ----
// startComputerTask is one blocking call, so the move has to come from a parallel watch. Waiting for a
// tool_result row is what makes it safe: the app has already finished that step and holds no capture
// lease, so a move there means "another screen", not "the target vanished mid-step".
async function watchMoveWindow(plan) {
  const afterTool = String(plan.afterTool || 'computer_click');
  const displayIndex = Number(plan.displayIndex) || 2;
  const deadlineMs = (Number(plan.deadlineSeconds) || 120) * 1000;
  const startedAt = Date.now();
  let seen = null;
  while (Date.now() - startedAt < deadlineMs) {
    if (evidence.taskResult) break;
    seen = toolResultRows(evidence.logPath, evidence.started).find(row => row.tool === afterTool) || null;
    if (seen) break;
    await sleep(400);
  }
  if (!seen) {
    record('move_window_skipped', {
      reason: evidence.taskResult ? 'task_settled_first' : 'after_tool_never_observed',
      afterTool, waitedMs: Date.now() - startedAt
    });
    return null;
  }
  const handle = Number((evidence.wechat && evidence.wechat.targetHandle) || 0);
  if (!handle) {
    record('move_window_skipped', { reason: 'target_handle_missing', afterTool });
    return null;
  }
  const move = runNative({ args: ['-Action', 'move-window',
    '-TargetHandle', String(handle), '-DisplayIndex', String(displayIndex)], timeoutMs: 30000 });
  let payload = null;
  try { payload = JSON.parse(String(move.stdout || '').split('\n').filter(line => line.trim().startsWith('{')).pop()); } catch { payload = null; }
  evidence.moveWindow = {
    displayIndex, handle, afterTool, atRow: seen.stamp,
    status: move.status,
    ok: Boolean(payload && payload.ok === true),
    reason: (payload && payload.reason) || (move.status === 0 ? 'ok' : 'native_failed'),
    from: payload && payload.from, to: payload && payload.to, requested: payload && payload.requested,
    displays: payload && Array.isArray(payload.displays) ? payload.displays.length : 0,
    stderr: String(move.stderr || '').slice(0, 400),
    at: new Date().toISOString()
  };
  record('move_window', Object.assign({}, evidence.moveWindow));
  return evidence.moveWindow;
}

async function main() {
  const launchState = loadState();
  evidence.appPid = launchState.appPid || 0;
  evidence.stubBaseUrl = launchState.stubBaseUrl || '';
  evidence.logPath = launchState.logPath || '';
  // ---- 1. renderer target ----
  let targets = null;
  for (let attempt = 0; attempt < 40 && targets === null; attempt += 1) {
    try { targets = await httpJson('http://127.0.0.1:' + args.debugPort + '/json/list', 4000); }
    catch { await sleep(500); }
  }
  if (!targets || !Array.isArray(targets.json)) {
    record('target_missing', { debugPort: args.debugPort });
    exitCode = EXIT.appNotReady;
    return;
  }
  const pages = targets.json.filter(row => row && row.type === 'page' && typeof row.webSocketDebuggerUrl === 'string');
  const page = pages.find(row => /\/ui\/index\.html$/.test(String(row.url || ''))) || pages[0];
  if (!page) { record('target_missing', { targets: targets.json.map(row => row && row.type) }); exitCode = EXIT.appNotReady; return; }
  record('target', { title: page.title, url: page.url });

  cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.connect(15000);
  await cdp.send('Runtime.enable', {}, 10000);

  // ---- 2. settings / readiness ----
  const settings = await cdp.evaluate('window.whaleApp.computerV2Settings()', 20000);
  record('settings', { ok: settings && settings.ok, enabled: settings && settings.enabled, ready: settings && settings.ready,
    recipient: settings && settings.recipient, model: settings && settings.model,
    apps: settings && (settings.apps || []).map(row => row && row.name) });
  // A freshly launched app can still report readiness='busy' (desktop/computer-task-protocol.js:72, fed by
  // desktop/ipc-computer.js:36 from activeComputerAssist / computerV2Entry.isBusy()). Discovering in that
  // state answers ok:false with zero candidates — the failure of run a5d0b1dcb50c, 0.8 s after launch —
  // so wait the transient state out instead of reporting a phantom "no windows".
  let diagnostics = null;
  let readinessWaitedMs = 0;
  const readyBy = Date.now() + 90000;
  while (Date.now() < readyBy) {
    diagnostics = await cdp.evaluate('window.whaleApp.computerV2Diagnostics()', 20000);
    const readiness = diagnostics && diagnostics.readiness;
    if (readiness !== 'busy' && readiness !== 'backend_unavailable') break;
    await sleep(2000);
    readinessWaitedMs += 2000;
  }
  record('diagnostics', { readiness: diagnostics && diagnostics.readiness, canStart: diagnostics && diagnostics.canStart,
    message: diagnostics && diagnostics.message, waitedMs: readinessWaitedMs });
  if (!settings || settings.ok !== true || settings.enabled !== true) { exitCode = EXIT.appNotReady; return; }
  if (diagnostics && (diagnostics.readiness === 'busy' || diagnostics.readiness === 'backend_unavailable')) {
    record('app_not_ready', { readiness: diagnostics.readiness, waitedMs: readinessWaitedMs });
    exitCode = EXIT.appNotReady;
    return;
  }
  const expectedRecipient = String(evidence.stubBaseUrl || '').replace(/\/+$/, '');
  const actualRecipient = String((settings && settings.recipient) || '').replace(/\/+$/, '');
  if (!expectedRecipient || actualRecipient !== expectedRecipient) {
    record('recipient_mismatch', { expectedRecipient, actualRecipient });
    exitCode = EXIT.appNotReady;
    return;
  }

  // ---- 3./4. resolve the target window, then prove the conversation is open ----
  // Retried once (parent requirement 3): everything here happens before any input, and every retry is
  // gated on this run's input_sent row count still being 0.
  let candidate = null;
  for (let round = 1; round <= 2; round += 1) {
    if (round > 1) {
      await sleep(3000);
      record('target_retry', { round, inputSentRows: inputSentCount(evidence.logPath, evidence.started) });
    }
    candidate = await resolveTargetOnce(round);
    if (candidate) break;
    if (exitCode !== EXIT.windowMissing) break;
    if (inputSentCount(evidence.logPath, evidence.started) > 0) { record('retry_blocked', { stage: 'target' }); break; }
  }
  if (!candidate) { exitCode = exitCode || EXIT.windowMissing; return; }

  // ---- 5. approver for the explicit native dialogs ----
  // Run 36514bb51cc8 proved the real input-purpose box is titled 额外确认这一步电脑操作？ with the
  // buttons 拒绝并停止 / 仅允许这一步, not the 确认输入框用途 wording the flow tests use; the wrong
  // entry made the approver log 'blocked' and the typing step starved until the task deadline.
  // The third entry carries gate 'type_draft': replay-native.ps1 only answers it when the app's own
  // newest step audit is computer_type_text AND the newest field_policy is field_draft, so
  // "仅允许这一步" can never approve a click- or send-kind step.
  const allowList = [
    { kind: 'configure', title: '允许应用中的低风险电脑协助', button: '允许并启用自动开始' },
    { kind: 'input-purpose', title: '确认输入框用途', button: '允许本任务此框普通编辑' },
    { kind: 'step-confirm', title: '额外确认这一步电脑操作？', button: '仅允许这一步', gate: 'type_draft' }
  ];
  const powershell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const ownerPid = evidence.appPid;
  if (!ownerPid) { exitCode = EXIT.appNotReady; return; }
  const approverArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(repoRoot, 'scripts', 'replay-native.ps1'),
    '-Action', 'approve', '-OwnerPid', String(ownerPid), '-AllowBase64', b64(JSON.stringify(allowList)),
    '-LogPath', args.approverLog || '', '-GateLog', evidence.logPath || '', '-TimeoutSeconds', '240',
    '-ProcessNamesBase64', b64(JSON.stringify(scenario.app.processNames || []))];
  // The proof switch also changes the approver: it then logs approval_confirmed/approval_unconsumed
  // around the dialog and raises the target up to three times instead of once.
  if (args.approvalProof) approverArgs.push('-ApprovalProof', '1');
  approver = spawn(powershell, approverArgs, { windowsHide: true, stdio: 'ignore' });
  record('approver', { pid: approver.pid, ownerPid, log: args.approverLog });

  // ---- 6. configure (re-approve the app for the current model revision) ----
  const configure = await cdp.evaluate('window.whaleApp.computerV2Configure(' + JSON.stringify(candidate.ref) + ', false, '
    + JSON.stringify(scenario.app.alias || candidate.name) + ')', 90000);
  record('configure', configure);
  // ---- 6b. did the native consent box really get answered? (opt-in) ----
  // The box deps.confirm awaits is desktop/main.js:896-916 dialog.showMessageBox, i.e. a native #32770
  // with real button HWNDs, so nothing in the renderer can witness it closing. The approver's log can:
  // detected -> approved (click delivered) -> approval_confirmed (the #32770 is gone). Judged before the
  // configure verdict so a failing configure still carries the approval state as evidence.
  let approvalProofVerdict = null;
  if (args.approvalProof) {
    approvalProofVerdict = await judgeApprovalProof(args.approverLog, args.approvalProofMs, allowList);
    record('approval_proof', approvalProofVerdict);
  }
  if (!configure || configure.ok !== true) { exitCode = EXIT.configureFailed; return; }
  if (approvalProofVerdict && !approvalProofVerdict.ok) {
    record('approval_proof_failed', { code: approvalProofVerdict.code, log: args.approverLog || '' });
    exitCode = EXIT.approvalUnconfirmed;
    return;
  }
  // Run c29550f84556 started 1 ms after configure resolved and the task was cancelled during
  // preparation; keep the modal-close boundary out of the picture with a short settle.
  await sleep(1500);

  // ---- 7. start the task ----
  // The orchestrator expands the task once and shares the same bytes with the stub model, because
  // engine/core/computer_task_state.py:87 rejects a plan whose goal differs from the task string.
  const task = args.taskBase64 ? Buffer.from(args.taskBase64, 'base64').toString('utf8') : fill(scenario.task.template);
  const maxSteps = Number(scenario.task.maxSteps) || 4;
  const maxDurationSeconds = Number(scenario.task.maxDurationSeconds) || 150;
  const payload = { protocolVersion: 2, mode: 'operate', task, maxSteps, maxDurationSeconds };
  record('task_payload', Object.assign({}, payload));
  taskStarted = true;
  // Only a scenario that names a display gets a watcher; baseline never reaches this branch.
  const moveWatch = scenario.moveWindow
    ? watchMoveWindow(scenario.moveWindow).catch(error => {
      record('move_window_failed', { error: String((error && error.message) || error).slice(0, 300) });
      return null;
    })
    : null;
  const budgetMs = (maxDurationSeconds + 60) * 1000;
  // activation_denied is a host-side transient, not a safety verdict: desktop/windows-app-host.ps1:142
  // demands that SetForegroundWindow really took effect, and Windows refuses that whenever another
  // process owns the foreground (observed in run 16dbe9b3b410 while a second agent was active on the
  // same desktop). The refusal happens BEFORE any input is delivered, so re-issuing the very same task
  // is safe; three attempts bound the cost and everything else still fails closed.
  const transientCodes = new Set(['activation_denied', 'busy']);
  let result = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (attempt > 1) {
      // Parent requirement 3: exactly one retry, and only while this run has delivered no input at all.
      const delivered = inputSentCount(evidence.logPath, evidence.started);
      record('retry_gate', { attempt, code: String((result && (result.code || result.status)) || ''), inputSentRows: delivered });
      if (delivered > 0) { record('retry_blocked', { stage: 'start', inputSentRows: delivered }); break; }
      await sleep(1500);
    }
    const started = Date.now();
    evidence.startRequestedAt = new Date(started).toISOString();
    result = await cdp.evaluate('window.whaleApp.startComputerTask(' + JSON.stringify(payload) + ')', budgetMs);
    evidence.startSettledAt = new Date().toISOString();
    evidence.taskResult = result;
    evidence.taskDurationMs = Date.now() - started;
    evidence.taskElapsedMs = evidence.taskDurationMs;
    evidence.taskAttempts = attempt;
    record(attempt === 1 ? 'task_result' : 'task_retry', { attempt, ok: result && result.ok,
      code: (result && result.code) || '', status: result && result.status, reason: result && result.reason,
      message: String((result && (result.message || result.error)) || '').slice(0, 160),
      startRequestedAt: evidence.startRequestedAt, startSettledAt: evidence.startSettledAt,
      durationMs: evidence.taskDurationMs });
    if (result && result.ok === true) break;
    if (!result || !transientCodes.has(String(result.code || result.status || ''))) break;
  }
  // The watcher has to settle before the run is allowed to end: a move still in flight would leave
  // the evidence half-written and the verdict would read a torn log.
  if (moveWatch) await moveWatch;
  if (!result || result.ok !== true) { exitCode = EXIT.startFailed; return; }
}

main()
  .catch(async error => {
    record('exception', { message: String(error && error.message || error) });
    exitCode = exitCode === EXIT.ok ? EXIT.appNotReady : exitCode;
    await cancelTask('drive exception').catch(() => {});
  })
  .then(async () => {
    if (exitCode !== EXIT.ok && taskStarted) await cancelTask('drive failed with exit ' + exitCode).catch(() => {});
    killApprover();
    evidence.exitCode = exitCode;
    evidence.finished = new Date().toISOString();
    // Parent requirement 3: a failed run must be re-readable without grepping the whole log.
    evidence.logWindow = describeLogWindow(evidence.logPath, evidence.started, evidence.finished);
    writeState({});
    if (cdp) cdp.close();
    console.log(JSON.stringify(Object.assign({ ok: exitCode === EXIT.ok, exitCode }, evidence.taskResult || {})));
    process.exit(exitCode);
  });
