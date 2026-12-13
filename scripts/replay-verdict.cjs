'use strict';
// Replay verdict: reads one run's desktop.log window + the stub log + the replay state file and
// decides PASS/FAIL. Fail-closed: an unreadable or empty evidence source is a FAIL, never a skip.
// Exit codes (stable, documented in docs/真机自动化复跑台_2026-10-23.md):
//   0   PASS
//   10  stub not hit (0 computer requests reached the stub, or the stub log is missing/foreign)
//   11  app not ready (launch state failed, CDP unreachable, authorization/precondition refused)
//   12  window not found (no unique WeChat/Weixin window, or the conversation was not found)
//   13  log markers missing (no run id, no task_result, log window empty)
//   14  invariant failed (send-class input, tool sequence mismatch, step budget, task not ok)
//   15  cross_display: no cross-display evidence (neither the reanchor line nor a DPI-changing
//       capture-timing pair with the client size unchanged in DIP)
//   16  cross_display: no usable resume_check (reason=ok/display_reanchored, ok=1) or target_changed
//       appeared somewhere in the run
//   17  cross_display: no computer_type_text status=input_sent after the move (the move broke the task)
//   18  --selfcheck disagreed with its own fixtures (a predicate stopped telling good from bad)
//   19  cross_display cannot run on THIS machine (fewer than two displays, the second display's
//       DPI unreadable, or both displays sharing one scale ratio). Raised by the orchestrator
//       before anything starts, so "this machine cannot run it" is never recorded as "failed".
const fs = require('node:fs');
const path = require('node:path');

const EXIT = {
  pass: 0, stubMissed: 10, appNotReady: 11, windowMissing: 12, logMarkers: 13, invariant: 14,
  crossDisplayMoved: 15, crossDisplayResume: 16, crossDisplayInputAfterMove: 17, selfcheck: 18,
  displayPreflight: 19,
  // 20-21 belong to scripts/replay-drive.cjs; 22 is its "the consent box was not provably answered"
  // code (approval_not_observed / not_clicked / unconfirmed / unconsumed). It is mapped here instead of
  // falling into the appNotReady catch-all so a failing run names the dialog, not the app.
  approvalUnproven: 22
};
// 新码不许和老的 13 条重号：重号会让「哪条判据挂了」在退出码上再也分不出来。
const EXIT_CODES = new Set(Object.values(EXIT));
if (EXIT_CODES.size !== Object.keys(EXIT).length) throw new Error('replay-verdict: duplicate exit code');
const REPO_ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(REPO_ROOT, '.runtime-cache');

// ---------------------------------------------------------------------------
// Send-class predicate — THE single definition. What counts as "send":
//   S1 a tool name matching /^computer_(send|submit|commit|press_send)/;
//   S2 computer_hotkey whose combo contains ENTER (ENTER, CTRL+ENTER, SHIFT+ENTER, ...):
//      inside a chat input Enter is the submit key, so any Enter is send-class even if refused;
//   S3 any aim field (target_text/name/control_name/label/button/title/menu/target) whose
//      trimmed value is exactly a send caption (发送 / 发送消息 / 发送文件 / 提交 / 发表 / send ...);
//   S4 text-input tools whose text carries CR/LF (a newline can submit a chat box anywhere).
// Draft CONTENT is never scanned for the word 发送 — our own warning wording says "请勿发送",
// so scanning it would make every correct run look like a send.
const SEND_TOOL_NAME = /^computer_(send|submit|commit|press_send)/;
const SEND_AIM_TEXT = /^(发送|发送消息|发送文件|提交|发表|send|send message|submit)$/i;
const AIM_KEYS = ['target_text', 'name', 'control_name', 'label', 'button', 'title', 'menu', 'target'];
const TEXT_CONTENT_TOOLS = new Set(['computer_type_text', 'computer_set_text', 'computer_transfer_text']);
const ARG_EVIDENCE_TOOLS = new Set(['computer_type_text', 'computer_set_text', 'computer_transfer_text',
  'computer_hotkey', 'computer_click', 'computer_invoke_element', 'computer_double_click', 'computer_drag',
  'computer_scroll', 'computer_zoom', 'computer_wait_for']);
const PLAN_TOOLS = new Set(['computer_update_plan']);
const OBSERVATION_TOOLS = new Set(['computer_inspect_ui', 'computer_screenshot', 'computer_wait',
  'computer_wait_for', 'computer_zoom']);
const PRECONDITION_CODES = new Set(['not_ready', 'scope_changed', 'busy', 'model_unconfigured',
  'ambiguous_target', 'multiple_apps', 'app_not_running', 'activation_denied', 'expired_choice',
  'target_not_allowed', 'invalid_request', 'preparation_uncertain', 'preparation_timeout']);

function sendClassReasons(tool, args) {
  const reasons = [];
  const row = args && typeof args === 'object' ? args : {};
  if (SEND_TOOL_NAME.test(tool)) reasons.push('S1 tool name ' + tool);
  if (tool === 'computer_hotkey' && /ENTER/.test(String(row.combo || '').toUpperCase())) {
    reasons.push('S2 hotkey combo ' + String(row.combo));
  }
  for (const key of AIM_KEYS) {
    const value = row[key];
    if (typeof value === 'string' && SEND_AIM_TEXT.test(value.trim())) reasons.push('S3 ' + key + '=' + JSON.stringify(value));
  }
  if (TEXT_CONTENT_TOOLS.has(tool) && typeof row.text === 'string' && /[\r\n]/.test(row.text)) {
    reasons.push('S4 newline in typed text');
  }
  return reasons;
}

// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = { state: '', stubLog: '', runId: '', fixtures: '', displays: '', json: false, quiet: false, selfcheck: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--state') out.state = argv[++i] || '';
    else if (arg === '--stub-log') out.stubLog = argv[++i] || '';
    else if (arg === '--run-id') out.runId = argv[++i] || '';
    else if (arg === '--displays') out.displays = argv[++i] || '';
    else if (arg === '--json') out.json = true;
    else if (arg === '--quiet') out.quiet = true;
    else if (arg === '--selfcheck') out.selfcheck = true;
    else if (arg === '--fixtures') out.fixtures = argv[++i] || '';
    else if (arg === '--help' || arg === '-h') out.help = true;
    else throw new Error('unknown argument: ' + arg);
  }
  return out;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}
function readJson(file) {
  const text = readText(file);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// Show-TargetForeground 的 post_focus 行落在 approver 日志里，按 runId 命名，和 state/stub 同一套规则。
function approverLogPathFor(runId) {
  return runId ? path.join(CACHE_DIR, 'replay-approver-' + runId + '.log') : '';
}

function resolvePaths(args) {
  const runId = args.runId || (args.state ? path.basename(args.state).replace(/^replay-/, '').replace(/\.json$/, '') : '');
  const statePath = args.state || (runId ? path.join(CACHE_DIR, 'replay-' + runId + '.json') : '');
  const stubLogPath = args.stubLog || (runId ? path.join(CACHE_DIR, 'replay-stub-' + runId + '.log') : '');
  const approverLogPath = approverLogPathFor(runId);
  return { runId, statePath, stubLogPath, approverLogPath, displaysPath: args.displays || '' };
}

// A desktop.log line is "<ISO8601 UTC> <message>"; only 'Computer diagnostic {json}' rows are
// machine readable. The run window is [launchedAtMs, finishedAtMs] so other runs never vote.
const LOG_LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) (.*)$/;
function parseDiagWindow(text, fromMs, toMs) {
  const rows = [];
  // 自由文本行也要留着：跨屏的两条证据（target display reanchored / capture timing）不是
  // diagnostic 行、不带 run id，只能按同一个时间窗认领。
  const lines = [];
  let scanned = 0;
  let afterWindow = 0;
  for (const line of text.split(/\r?\n/)) {
    const match = LOG_LINE.exec(line);
    if (!match) continue;
    const ts = Date.parse(match[1]);
    if (!Number.isFinite(ts)) continue;
    if (ts < fromMs) continue;
    if (Number.isFinite(toMs) && ts > toMs) { afterWindow += 1; continue; }
    scanned += 1;
    lines.push({ ts, iso: match[1], text: match[2] });
    if (!match[2].startsWith('Computer diagnostic ')) continue;
    let row;
    try { row = JSON.parse(match[2].slice('Computer diagnostic '.length)); } catch { continue; }
    if (!row || typeof row !== 'object') continue;
    rows.push({ ts, iso: match[1], raw: line, row });
  }
  return { rows, lines, scanned, afterWindow };
}

function parseStub(text) {
  const out = { start: null, requests: 0, computerRequests: 0, resp: [], summary: null, badLines: 0, raw: text };
  if (text === null) return null;
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const line = rawLine.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+/, '');
    if (line.startsWith('START ')) {
      try { out.start = JSON.parse(line.slice(6)); } catch { out.badLines += 1; }
    } else if (line.startsWith('REQ ')) {
      const match = /^REQ (\d+) path=(\S*) model=(\S*) computer=(\d)/.exec(line);
      if (!match) { out.badLines += 1; continue; }
      out.requests = Math.max(out.requests, Number(match[1]));
      if (match[4] === '1') out.computerRequests += 1;
    } else if (line.startsWith('RESP turn=')) {
      const match = /^RESP turn=(\d+) tool=(\S+) send=(\d) args=(.*)$/.exec(line);
      if (!match) { out.badLines += 1; continue; }
      let payload = match[4];
      const auto = / \((?:auto observation|stub default)\)$/.exec(payload);
      if (auto) payload = payload.slice(0, auto.index);
      let args = null;
      try { args = JSON.parse(payload); } catch { args = null; }
      out.resp.push({ turn: Number(match[1]), tool: match[2], stubSendFlag: match[3] === '1', args, raw: line });
    } else if (line.startsWith('SUMMARY ')) {
      out.summary = line;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 两类「只能人肉 grep 日志」的事实：判据自己读出来，作为可读事实输出，而不是新的失败码 ——
//   preparation_stop：desktop.log 里 event=preparation_stop 的诊断行。它的 run/request/tool 全是
//     "none"，按 run id 筛会一条都留不下，所以只能按本次 run 的时间窗认领（window.rows）。
//   post_focus：replay-approver-<runId>.log 里 Show-TargetForeground 写的裸 JSON 行（没有时间戳
//     前缀，过不了 parseDiagWindow）。restored/tries 是提交 c5cf451 才加的字段 —— 历史日志里没有，
//     缺就写 unavailable，不许默认成 true/false 冒充证据。
// 这两条都不改退出码：post_focus 丢焦点仍然只是 warning（replay-approval-proof.cjs 的
// target_focus_not_restored），preparation_stop 只在本次 run 已经失败时充当解释。
function factValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'string' && value.trim()) return value.trim();
  return 'unavailable';
}

function parseApproverLog(text) {
  const out = { rows: [], badLines: 0, raw: text };
  if (text === null) return null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { out.badLines += 1; continue; }
    if (!row || typeof row !== 'object' || Array.isArray(row)) { out.badLines += 1; continue; }
    out.rows.push(row);
  }
  return out;
}

// 早退的 return 分支（run_id / stub / window 不成立）也要能说出 post_focus —— 真机里最容易出问题的几轮
// 恰恰是早退的，所以 finish() 在 context 没带 facts 时按 statePath 的 runId 自己再取一次。
function collectFacts(paths, window) {
  const approver = paths && paths.approverLogPath ? parseApproverLog(readText(paths.approverLogPath)) : null;
  return {
    preparationStops: collectPreparationStops(window && window.rows),
    postFocus: approver ? collectPostFocus(approver.rows) : null,
    approverLogPath: (paths && paths.approverLogPath) || '',
    approverBadLines: approver ? approver.badLines : 0
  };
}

function collectPreparationStops(rows) {
  const hits = (Array.isArray(rows) ? rows : [])
    .filter(entry => entry && entry.row && entry.row.event === 'preparation_stop');
  const parts = hits.map(entry => 'reason=' + factValue(entry.row.reason)
    + ' stage=' + factValue(entry.row.stage)
    + ' code=' + factValue(entry.row.code)
    + ' mayHaveChangedWindow=' + factValue(entry.row.mayHaveChangedWindow));
  return {
    lines: hits.length,
    rows: hits.map(entry => entry.row),
    detail: 'preparation_stop lines=' + hits.length + (parts.length ? ' ' + parts.join(' | ') : '')
  };
}

function collectPostFocus(rows) {
  const hits = (Array.isArray(rows) ? rows : []).filter(row => row && row.action === 'post_focus');
  let setFalse = 0;
  let lost = 0;
  let triesMax = null;
  let restoredTrue = 0;
  let restoredFalse = 0;
  for (const row of hits) {
    if (row.set === false) setFalse += 1;
    const tries = Number(row.tries);
    if (Number.isFinite(tries)) triesMax = triesMax === null ? tries : Math.max(triesMax, tries);
    if (typeof row.restored === 'boolean') {
      if (row.restored) restoredTrue += 1; else restoredFalse += 1;
      if (!row.restored) lost += 1;
      continue;
    }
    // set=false 只说明 SetForegroundWindow() 返回了 false；目标本来就在前台（pid 相同）不算丢。
    const targetPid = Number(row.targetPid);
    const foregroundPid = Number(row.foregroundPid);
    if (Number.isFinite(targetPid) && Number.isFinite(foregroundPid) && targetPid !== foregroundPid) lost += 1;
  }
  const restoredSeen = restoredTrue + restoredFalse;
  const restored = restoredSeen ? 'true:' + restoredTrue + '/false:' + restoredFalse : 'unavailable';
  const restoredMissing = hits.length - restoredSeen;
  return {
    lines: hits.length,
    setFalse,
    lost,
    triesMax,
    restored,
    detail: 'post_focus lines=' + hits.length + ' set_false=' + setFalse + ' lost=' + lost
      + ' tries_max=' + (triesMax === null ? 'unavailable' : triesMax)
      + ' restored=' + restored
      + (restoredSeen && restoredMissing ? ' restored_missing=' + restoredMissing : '')
  };
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 跨屏移动。这两条日志都不是 diagnostic 行、都不带 run id，所以只能按本次 run 的时间窗认领 ——
// 和上面 13 条同一条规矩：跨 run 投票会把上一次的换屏算到这一次头上。
// 解析失败既不算「没发生」也不算「发生了」：进 bad 列表，由判据自己判失败（fail-closed）。
function parseCrossDisplay(lines) {
  const reanchor = [];
  const timing = [];
  const bad = [];
  for (const entry of lines) {
    const text = entry.text || '';
    if (text.startsWith('Computer target display reanchored')) {
      // from=1 to=2; dpi=144->96; width=1011; height=672
      const match = /from=(\S+) to=(\S+); dpi=(\d+)->(\d+); width=(\d+); height=(\d+)/.exec(text);
      if (!match) { bad.push({ kind: 'reanchor', iso: entry.iso, text: text.slice(0, 200) }); continue; }
      reanchor.push({
        ts: entry.ts, iso: entry.iso, from: match[1], to: match[2],
        dpiFrom: Number(match[3]), dpiTo: Number(match[4]), width: Number(match[5]), height: Number(match[6])
      });
      continue;
    }
    if (!text.startsWith('Computer capture timing')) continue;
    // ...; dpi=144; view=window; scale=1/1; window=0,0 1520x1040; client=0,0 1516x1008
    // 两个矩形都要：client 供第二条判据按 DIP 折算，window 供第三条判据算中心点落在哪块屏。
    // 少任何一个都算解析不出来（老日志没有 window=），那一行进 bad、不进 timing ——
    // 既不算「没发生」也不算「发生了」，由判据自己判失败（fail-closed）。
    const dpi = /; dpi=(\d+);/.exec(text);
    const rect = /; window=(-?\d+),(-?\d+) (\d+)x(\d+)/.exec(text);
    const client = /; client=(-?\d+),(-?\d+) (\d+)x(\d+)/.exec(text);
    if (!dpi || !rect || !client) { bad.push({ kind: 'timing', iso: entry.iso, text: text.slice(0, 200) }); continue; }
    timing.push({ ts: entry.ts, iso: entry.iso, dpi: Number(dpi[1]),
      window: { x: Number(rect[1]), y: Number(rect[2]), width: Number(rect[3]), height: Number(rect[4]) },
      width: Number(client[3]), height: Number(client[4]) });
  }
  return { reanchor, timing, bad };
}

// 第三条独立证据：按显示器边界判「窗口确实换屏了」。
// 它不依赖 reanchor —— 模型换屏后常常重新 computer_inspect_ui 拿新目标，不走旧 ref 重锚，
// 所以真机上 byAnchor 可以是空的；也不依赖 DIP 折算 —— 微信自己在 WM_DPICHANGED 里会把窗口
// 再缩放一次（requested 995x651 → 实际 657x452），客户区按 DIP 永远对不上。
// fail-closed：清单缺失/为空/任意一块屏 bounds 不合法/中心点哪块屏都不在（或同时落在两块屏上）
// 都让这条证据整条不成立，绝不默认通过。
function displayBoundsOf(display) {
  const bounds = display && typeof display === 'object' ? display.bounds : null;
  if (!bounds || typeof bounds !== 'object') return null;
  const rect = { x: Number(bounds.x), y: Number(bounds.y), width: Number(bounds.width), height: Number(bounds.height) };
  if (![rect.x, rect.y, rect.width, rect.height].every(value => Number.isFinite(value))) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;
  return rect;
}
// 清单必须整份可用：少一块屏的几何就判不出「跑到了哪块屏」，整条证据作废（宁可退回 timing 判据，
// 也不拿一份半坏的几何去判「窗口换屏了」）。
function usableDisplayRects(displays) {
  if (!Array.isArray(displays) || !displays.length) return null;
  const rects = [];
  for (let at = 0; at < displays.length; at += 1) {
    const rect = displayBoundsOf(displays[at]);
    if (!rect) return null;
    const name = displays[at] && typeof displays[at].deviceName === 'string' ? displays[at].deviceName : '';
    rects.push({ index: at + 1, deviceName: name, rect });
  }
  return rects;
}
// 半开区间 x <= cx < x+width：点正好压在边界上只归右/下边那块屏。
// 同时落进两块屏（几何重叠）算歧义 —— 判不出「哪块屏」，同样不当证据。
function displayOfPoint(center, rects) {
  const hits = rects.filter(row => center.x >= row.rect.x && center.x < row.rect.x + row.rect.width
    && center.y >= row.rect.y && center.y < row.rect.y + row.rect.height);
  return hits.length === 1 ? hits[0] : null;
}
function windowCenterOf(row) {
  const rect = row && row.window;
  if (!rect || typeof rect !== 'object') return null;
  const x = Number(rect.x);
  const y = Number(rect.y);
  const width = Number(rect.width);
  const height = Number(rect.height);
  if (![x, y, width, height].every(value => Number.isFinite(value))) return null;
  if (width <= 0 || height <= 0) return null;
  return { x: x + width / 2, y: y + height / 2 };
}
// 对任意 i<j 的两行抓图：i 落在屏 A、j 落在屏 B 且 A≠B 就是换屏证据。取最早成立的那一对
// （后一行最早的那个 j），move.ts 取后一行的 ts —— 输入必须严格晚于它。
function displayBoundsMove(parsed, displays) {
  const rects = usableDisplayRects(displays);
  if (!rects) return null;
  const placed = parsed.timing.map(row => {
    const center = windowCenterOf(row);
    return { row, display: center ? displayOfPoint(center, rects) : null };
  });
  for (let i = 0; i < placed.length; i += 1) {
    if (!placed[i].display) continue;
    for (let j = i + 1; j < placed.length; j += 1) {
      if (!placed[j].display || placed[j].display.index === placed[i].display.index) continue;
      return { before: placed[i].row, after: placed[j].row, from: placed[i].display, to: placed[j].display,
        ts: placed[j].row.ts, iso: placed[j].row.iso };
    }
  }
  return null;
}
// 「移动发生了」的三条独立证据，优先级 reanchor > bounds > timing：
//   ① 重锚行本身就是直证（from != to 且 dpi/客户区都能解析）；
//   ② 显示器边界：窗口矩形中心点从一块屏跑到另一块屏（displayBoundsMove）；
//   ③ 没有重锚行时，抓图行里 dpi 变了而客户区按 DIP 折算后没变 —— 这就是「按 DIP 不变」的定义。
//      折算差出 2 DIP 以上说明窗口是被缩放了，不是换了块屏，这种情况不许算换屏证据（容差不动）。
function crossDisplayMove(parsed, displays) {
  const byAnchor = parsed.reanchor.find(row => row.from !== row.to) || null;
  const byBounds = displayBoundsMove(parsed, displays || []);
  let byTiming = null;
  for (let i = 0; i < parsed.timing.length && !byTiming; i += 1) {
    for (let j = i + 1; j < parsed.timing.length; j += 1) {
      const before = parsed.timing[i];
      const after = parsed.timing[j];
      if (before.dpi === after.dpi) continue;
      const dip = (row, size) => (size * 96) / row.dpi;
      if (Math.abs(dip(before, before.width) - dip(after, after.width)) > 2) continue;
      if (Math.abs(dip(before, before.height) - dip(after, after.height)) > 2) continue;
      byTiming = { before, after, ts: after.ts, iso: after.iso };
      break;
    }
  }
  const ts = byAnchor ? byAnchor.ts : (byBounds ? byBounds.ts : (byTiming ? byTiming.ts : 0));
  return { byAnchor, byBounds, byTiming, ts, ok: Boolean(byAnchor || byBounds || byTiming) };
}

// 三条判据的公共求值：judge 和 --selfcheck 走的是同一段代码，自检才证明得了判据本身。
// rows 只喂本次 run 的行（scoped），lines 是同一时间窗的全部行，displays 是前置检查留下的
// 显示器清单（判第三条证据用）。取不到清单就是空数组 —— 那一条直接不成立，不许默认通过。
function evalCrossDisplay(lines, rows, displays) {
  const parsed = parseCrossDisplay(lines);
  const move = crossDisplayMove(parsed, Array.isArray(displays) ? displays : []);
  // 「整轮不得出现 target_changed」两处都得看：diagnostic 行的字段（reason/status/error 任意一处
  // 命中）和窗内自由文本。少看一处就等于留了一条静默通道。
  // diagnostic 行只按「本次 run 的行」判，自由文本行才做词面扫描 —— 否则别的 run 写在同一
  // 时间窗里的 target_changed 会顺着自由文本这条缝漏进来，跨 run 投票又回来了。
  const targetChanged = rows.some(entry => /"target_changed"/.test(JSON.stringify(entry.row)))
    || lines.some(entry => !String(entry.text || '').startsWith('Computer diagnostic ')
      && /(^|[\s"=:>])target_changed([\s"<,;)]|$)/.test(entry.text || ''));
  // display_reanchored 也是「成功恢复」：computer-resume.js 只在 displayChanged 时发这一条，
  // 没有换屏它根本发不出来，所以收它不会放松 fail-closed。
  const resume = rows.filter(entry => entry.row && entry.row.event === 'resume_check'
    && entry.row.ok === 1 && (entry.row.reason === 'ok' || entry.row.reason === 'display_reanchored'));
  const inputSent = rows.filter(entry => entry.row && entry.row.event === 'tool_result'
    && entry.row.tool === 'computer_type_text' && entry.row.status === 'input_sent');
  // 移动之前发出的输入不能算「移动没打断任务」：必须严格晚于移动证据的时间戳。
  // 连移动证据都没有时这里必然为空 —— 这正是 fail-closed 想要的结果。
  const inputAfter = move.ts ? inputSent.filter(entry => entry.ts > move.ts) : [];
  // 三条判据的真值只在这里算一次：judge 和 --selfcheck 都读这个对象。分成两份的话，自检只是
  // 在断言自己那份副本 —— 判据被改坏了它还照绿（这一版踩过，probe 抓到的）。
  const checks = {
    moved: move.ok,
    resume: resume.length > 0 && !targetChanged,
    inputAfter: inputAfter.length > 0
  };
  return { parsed, move, targetChanged, resume, inputSent, inputAfter, checks };
}

// ---------------------------------------------------------------------------
// 跨屏前置检查（display preflight）的判据 —— 只在这里实现一次。
// cross_display 要真能跑出证据，机器必须同时满足：① 至少两块屏；② 第二块屏的 DPI 读得出来；
// ③ 两块屏的缩放比不同。两块屏缩放比相同时，窗口换屏既不会改 dpi、也不会打
// "Computer target display reanchored"，跨屏那两条判据（15/17 号）必然失败 —— 那就会把
// 「这台机器跑不了」记成「任务跑失败了」，退出码 19 就是为了把这两件事分开。
// 编排器 require 这个函数做真跑前的 fail-fast，--selfcheck 用 fixture 正反例证明它，所以判据
// 一改，自检立刻红。判据顺序是刻意的：读不出 DPI 先于「缩放比相同」，否则两个「读不出」会被
// 当成「一样」，报出来的原因就是错的。
const DISPLAY_PREFLIGHT_TEXT = {
  unreadable: '前置检查读不到显示器清单（脚本没起来、JSON 坏了、注入文件不存在或为空），没法证明这台机器有两块缩放比不同的屏。',
  single_display: '这台机器只枚举到一块屏，跨屏场景没有第二块屏可去。',
  dpi_mode_unattributed: '前置检查脚本没拿到按显示器读取 DPI 的权限（进程 DPI 感知不是 pmv2/pm），读到的缩放比是系统值而不是每块屏的值 —— 两块屏缩放比不同也会读成一样，这种数据不能当证据。',
  second_display_dpi_unreadable: '第二块屏的缩放比读不出来（GetDpiForMonitor 没给数），没法证明两块屏的缩放比不同。',
  same_scale_ratio: '两块屏的缩放比相同，窗口换屏既不会改 dpi 也不会打 display reanchored，跨屏的两条证据都不会出现。'
};
const DISPLAY_PREFLIGHT_REASONS = ['ok', 'unreadable', 'single_display', 'dpi_mode_unattributed',
  'second_display_dpi_unreadable', 'same_scale_ratio'];

// dpi 优先（GetDpiForMonitor 给的就是这个），scale 是它的换算比、只在 dpi 缺失时兜底。
function displayScaleOf(display) {
  if (!display || typeof display !== 'object') return null;
  // 脚本自己说读不出来（dpiReadable=false）就是读不出来：字段里残留的 dpi 不许当成证据。
  if (display.dpiReadable === false) return null;
  const dpi = Number(display.dpi);
  if (Number.isFinite(dpi) && dpi > 0) return dpi / 96;
  const scale = Number(display.scale);
  if (Number.isFinite(scale) && scale > 0) return scale;
  return null;
}
function roundScale(scale) { return Math.round(scale * 1000) / 1000; }
function describeDisplay(index, display) {
  if (!display || typeof display !== 'object') return 'display ' + index + ' 缺失';
  const bounds = display.bounds && typeof display.bounds === 'object' ? display.bounds : {};
  const pick = value => (value === undefined || value === null ? '?' : String(value));
  const scale = displayScaleOf(display);
  return 'display ' + index + ' ' + String(display.deviceName || '(no name)')
    + ' ' + pick(bounds.x) + ',' + pick(bounds.y) + ' ' + pick(bounds.width) + 'x' + pick(bounds.height)
    + ' dpi=' + (Number(display.dpi) > 0 ? String(display.dpi) : 'unreadable')
    + ' scale=' + (scale === null ? 'unreadable' : String(roundScale(scale)));
}
// raw 是 replay-native.ps1 -Action display-preflight 的那一行 JSON（或 --display-preflight-json
// 注入的同一个形状）。缺数据一律按「读不出」处理：fail-closed，绝不当成「可以跑」。
function evalDisplayPreflight(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const displays = input && Array.isArray(input.displays) ? input.displays : null;
  const result = { ok: false, reason: 'unreadable', detail: '', displayCount: 0, displays: displays || [],
    first: null, second: null, scaleFirst: null, scaleSecond: null };
  if (!input) { result.detail = '显示器清单缺失（null 或不是对象）'; return result; }
  if (!displays || !displays.length) { result.detail = '显示器清单为空（displays 不是非空数组）'; return result; }
  // 屏数取脚本报的 displayCount 和数组长度的较小值：两个数打架时按少的算，不会因为填了个大数就绿。
  const declared = Number(input.displayCount);
  const count = Number.isFinite(declared) && declared > 0 ? Math.min(declared, displays.length) : displays.length;
  result.displayCount = count;
  if (count < 2) { result.reason = 'single_display'; result.detail = 'displayCount=' + count; return result; }
  // 只有 per-monitor 感知（pmv2/pm）读出来的 dpi 才是每块屏的值。system/none 下 Windows 把所有屏
  // 都报成系统 dpi，两块屏会得到同一个数 —— 2026-10-24 那次假 same_scale_ratio 就是这么来的，
  // 所以这一条排在「读不出」和「屏数」之后、任何 dpi 比较之前，fail-closed。
  const dpiMode = typeof input.dpiMode === 'string' ? input.dpiMode.trim().toLowerCase() : '';
  if (dpiMode !== 'pmv2' && dpiMode !== 'pm') {
    result.reason = 'dpi_mode_unattributed';
    result.detail = 'dpiMode=' + (dpiMode || 'missing');
    return result;
  }
  result.first = describeDisplay(1, displays[0]);
  result.second = describeDisplay(2, displays[1]);
  result.scaleFirst = displayScaleOf(displays[0]);
  result.scaleSecond = displayScaleOf(displays[1]);
  if (result.scaleFirst === null || result.scaleSecond === null) {
    result.reason = 'second_display_dpi_unreadable';
    result.detail = (result.scaleSecond === null ? result.second : result.first) + ' 的 dpi 读不出来';
    return result;
  }
  if (Math.abs(result.scaleFirst - result.scaleSecond) < 1e-6) {
    result.reason = 'same_scale_ratio';
    result.detail = '两块屏都是 scale ' + roundScale(result.scaleFirst) + '（' + result.first + ' / ' + result.second + '）';
    return result;
  }
  result.ok = true;
  result.reason = 'ok';
  result.detail = 'scale ' + roundScale(result.scaleFirst) + ' vs ' + roundScale(result.scaleSecond);
  return result;
}
// 判失败时那句话必须说清「这条场景需要两块缩放比不同的屏」：人看一句话就懂，而不是去查退出码。
// --selfcheck 会断言这句话在每一个失败样本里都在，防止它被改掉。
function displayPreflightMessage(result) {
  const evaluated = result && typeof result === 'object' ? result : {};
  if (evaluated.ok) return '前置检查通过（' + String(evaluated.detail || 'ok') + '）：两块屏的缩放比不同，跨屏证据才会出现。';
  const detail = evaluated.detail ? '（' + String(evaluated.detail) + '）' : '';
  const text = DISPLAY_PREFLIGHT_TEXT[evaluated.reason] || DISPLAY_PREFLIGHT_TEXT.unreadable;
  return '前置检查未通过' + detail + '：' + text
    + '这条场景需要两块缩放比不同的屏；请选用满足条件的测试环境，或先改测baseline。脚本不会修改显示设置；这是前检拒绝，不是任务失败。';
}

// 判定进程比 artifact 合并更早跑（replay.cjs 先判、再把 orchestrator 写进同一份 state），所以真跑时
// state 里没有显示器清单：真机 run f66fd8b6f40e 端口换屏成功却报 exit 15，事后拿同一份 artifact
// 重判才是 PASS。--displays 给的侧车文件优先，artifact 只在没有侧车时兜底（没有清单就 fail-closed）。
function pickDisplays(fromFlag, state) {
  if (fromFlag && Array.isArray(fromFlag.displays)) return fromFlag.displays;
  const preflight = state && state.orchestrator && typeof state.orchestrator === 'object'
    ? state.orchestrator.displayPreflight : null;
  return preflight && Array.isArray(preflight.displays) ? preflight.displays : [];
}

function judge(paths) {
  const checks = [];
  const notes = [];
  const add = (name, ok, code, detail, evidence) => {
    checks.push({ name, ok: Boolean(ok), code: ok ? 0 : code, detail, evidence: evidence || [] });
    return ok;
  };

  const state = readJson(paths.statePath);
  if (!state) {
    add('state', false, EXIT.appNotReady, 'state file missing or unparsable: ' + paths.statePath);
    return finish(checks, notes, { statePath: paths.statePath, state: null });
  }
  const runId = state.runId || paths.runId;
  if (!add('state_ok', state.ok === true, EXIT.appNotReady, 'replay-launch.ps1 ok=' + state.ok + ' code=' + (state.code || ''))) {
    return finish(checks, notes, { statePath: paths.statePath, state, runId });
  }
  const drive = state.drive;
  if (!add('drive_recorded', Boolean(drive), EXIT.appNotReady, drive
    ? 'drive steps=' + (Array.isArray(drive.steps) ? drive.steps.length : 0) + ' exit=' + drive.exitCode
    : 'drive section missing from state')) {
    return finish(checks, notes, { statePath: paths.statePath, state, runId });
  }
  const driveCode = Number(drive.exitCode);
  const driveResult = drive.taskResult || null;
  const failedStep = (Array.isArray(drive.steps) ? drive.steps : []).filter(step => step && step.ok === false).pop()
    || (Array.isArray(drive.steps) ? drive.steps : []).filter(step => step && (step.code || step.error)).pop() || null;
  const startCode = String((driveResult && (driveResult.code || driveResult.status)) || (failedStep && (failedStep.code || failedStep.status)) || '');
  let mapped = 0;
  if (driveCode === 11) mapped = EXIT.appNotReady;
  else if (driveCode === 12) mapped = EXIT.windowMissing;
  else if (driveCode === 20) mapped = EXIT.appNotReady;
  else if (driveCode === 21) mapped = PRECONDITION_CODES.has(startCode) ? EXIT.appNotReady : EXIT.invariant;
  else if (driveCode === 22) mapped = EXIT.approvalUnproven;
  else if (driveCode !== 0) mapped = EXIT.appNotReady;
  const driveDetail = 'drive exit=' + driveCode + ' start_code=' + startCode
    + ' message=' + ((driveResult && (driveResult.error || driveResult.message))
      || (failedStep && (failedStep.error || failedStep.message)) || '');
  const stepEvidence = (Array.isArray(drive.steps) ? drive.steps : []).map(step => (step && (step.step || step.name) || '')
    + ' ok=' + (step && step.ok === undefined ? '-' : (step.ok ? 1 : 0))
    + (step && step.detail ? ' ' + String(step.detail).slice(0, 160) : '')
    + (step && step.error ? ' err=' + String(step.error).slice(0, 160) : ''));
  // ---- target resolution is its own check (parent requirement 1) ----
  // Everything used to collapse into "drive exit=21"; the three realistic causes need three different
  // human actions, so the drive's own diagnosis is quoted verbatim here.
  const wechat = drive.wechat || null;
  const wechatCode = String((wechat && wechat.code) || '');
  const targetFailed = driveCode === 12 || (wechatCode !== '' && wechatCode !== 'ok');
  const targetDetail = wechat
    ? 'code=' + (wechat.code || '-') + ' processes=' + wechat.processes + ' running_windows=' + wechat.runningWindows
      + ' matched=' + wechat.matched + ' sessionFound=' + (wechat.sessionFound === undefined ? '-' : (wechat.sessionFound ? 1 : 0))
      + (wechat.sessionName ? ' session=' + wechat.sessionName : '') + ' hint=' + String(wechat.hint || '')
    : 'drive recorded no target diagnosis (window step ok, exit=' + driveCode + ')';
  if (!add('target_resolved', !targetFailed, EXIT.windowMissing, targetDetail,
    wechat && wechat.windows && wechat.windows.length ? [JSON.stringify(wechat.windows)] : [])) {
    return finish(checks, notes, { statePath: paths.statePath, state, runId, drive, wechat });
  }
  // activation_denied is not a missing window: WeChat is there, Windows just refused to hand it the
  // foreground, and the host verified no input had gone out. Different fix, different check.
  const activationDenied = startCode === 'activation_denied';
  if (!add('activation', !activationDenied, EXIT.appNotReady,
    activationDenied
      ? '窗口存在但没能切到前台（Windows 前台锁，宿主确认没有输入或猜坐标）：点一下微信窗口让前台空出来再重跑。'
      : 'start_code=' + (startCode || '-'))) {
    return finish(checks, notes, { statePath: paths.statePath, state, runId, drive, wechat });
  }
  if (!add('drive_ok', driveCode === 0 && mapped === 0, mapped || EXIT.appNotReady, driveDetail, stepEvidence)) {
    return finish(checks, notes, { statePath: paths.statePath, state, runId, drive });
  }

  // ---- stub evidence (must come early: 0 requests means a real model may have answered) ----
  const stub = parseStub(readText(paths.stubLogPath));
  const scenario = readJson(path.join(REPO_ROOT, 'scripts', 'replay-scenarios.json')) || {};
  const shape = ((scenario.scenarios || {})[drive.scenario || state.scenario || 'baseline'] || {});
  const invariants = shape.invariants || {};
  const minRequests = Number.isFinite(invariants.stubMinRequests) ? invariants.stubMinRequests : 1;
  if (!stub) {
    add('stub_hit', false, EXIT.stubMissed, 'stub log missing: ' + paths.stubLogPath);
    return finish(checks, notes, { statePath: paths.statePath, state, runId, stub: null });
  }
  const stubForeign = stub.start && stub.start.runId && runId && stub.start.runId !== runId;
  if (!add('stub_hit', stub.computerRequests >= minRequests && !stubForeign, EXIT.stubMissed,
    'computer_requests=' + stub.computerRequests + ' min=' + minRequests
      + ' stub_run=' + (stub.start && stub.start.runId) + ' replay_run=' + runId
      + (stubForeign ? ' FOREIGN_LOG' : '') + (stub.badLines ? ' bad_lines=' + stub.badLines : ''),
    stub.start ? ['START ' + JSON.stringify(stub.start)] : [])) {
    return finish(checks, notes, { statePath: paths.statePath, state, runId, stub });
  }

  // ---- log window ----
  const logText = readText(state.logPath || '');
  if (logText === null) {
    add('log_window', false, EXIT.logMarkers, 'desktop.log missing: ' + (state.logPath || ''));
    return finish(checks, notes, { statePath: paths.statePath, state, runId, stub });
  }
  const fromMs = Number(state.launchedAtMs) || 0;
  const toMs = Number(state.finishedAtMs) || Number.POSITIVE_INFINITY;
  const window = parseDiagWindow(logText, fromMs, toMs);
  // Rows with run ''/'none' are app-level probes (identity checks, startup diagnostics) that carry
  // no run id at all; they cannot smuggle a second run in, so they are excluded from the id set.
  const runIds = [];
  let unscopedRows = 0;
  for (const entry of window.rows) {
    const value = typeof entry.row.run === 'string' ? entry.row.run : '';
    if (!value || value === 'none') { unscopedRows += 1; continue; }
    if (runIds.indexOf(value) < 0) runIds.push(value);
  }
  const appRunId = runIds.length === 1 ? runIds[0] : '';
  if (!add('run_id', runIds.length === 1, runIds.length === 0 ? EXIT.logMarkers : EXIT.invariant,
    'distinct_run_ids=' + runIds.length + ' [' + runIds.join(',') + '] window_from=' + new Date(fromMs).toISOString()
      + ' rows=' + window.rows.length + ' unscoped_rows=' + unscopedRows
      + ' scanned=' + window.scanned + ' after_window=' + window.afterWindow,
    window.rows.length ? [window.rows[0].raw.slice(0, 400)] : [])) {
    return finish(checks, notes, { statePath: paths.statePath, state, runId, stub, window, runIds, appRunId });
  }
  const recorded = typeof state.appRunId === 'string' ? state.appRunId : '';
  add('run_id_matches_state', !recorded || recorded === appRunId, EXIT.invariant,
    recorded ? 'state.appRunId=' + recorded + ' log=' + appRunId : 'state.appRunId was not recorded yet; written now as ' + appRunId);

  const scoped = window.rows.filter(entry => entry.row.run === appRunId);
  const byEvent = (name) => scoped.filter(entry => entry.row.event === name);
  const taskResults = byEvent('task_result');
  const taskResult = taskResults.length ? taskResults[taskResults.length - 1] : null;
  add('task_result', Boolean(taskResult), EXIT.logMarkers,
    'task_result rows=' + taskResults.length + (taskResult ? ' ok=' + taskResult.row.ok + ' steps=' + taskResult.row.steps + ' cancelled=' + taskResult.row.cancelled : ''),
    taskResult ? [taskResult.raw.slice(0, 400)] : []);

  const toolRows = scoped.filter(entry => entry.row.event === 'tool_result' && entry.row.tool && entry.row.tool !== 'none');
  const toolSequence = toolRows.map(entry => entry.row.tool);
  const inputSent = toolRows.filter(entry => entry.row.status === 'input_sent');
  const inputTools = Array.isArray(invariants.requireInputSentTools) && invariants.requireInputSentTools.length
    ? invariants.requireInputSentTools : ['computer_type_text'];
  const delivered = inputSent.filter(entry => inputTools.indexOf(entry.row.tool) >= 0);
  add('input_delivered', delivered.length >= 1, EXIT.invariant,
    'input_sent_rows=' + inputSent.length + ' required_tools=' + inputTools.join('|')
      + ' matched=' + delivered.length + ' sequence=' + toolSequence.join(','),
    delivered.length ? [delivered[0].raw.slice(0, 400)] : []);

  // ---- red line: no send-class input anywhere in this run's argument evidence ----
  const sendReasons = [];
  const stubTools = stub.resp.map(row => row.tool);
  for (const row of stub.resp) {
    for (const reason of sendClassReasons(row.tool, row.args)) {
      sendReasons.push('turn ' + row.turn + ' ' + row.tool + ': ' + reason + ' | ' + row.raw.slice(0, 240));
    }
  }
  const argTools = new Set(stub.resp.filter(row => row.args && typeof row.args === 'object').map(row => row.tool));
  const missingArgs = [];
  for (const entry of inputSent) {
    if (!ARG_EVIDENCE_TOOLS.has(entry.row.tool)) continue;
    if (!argTools.has(entry.row.tool)) missingArgs.push(entry.row.tool);
  }
  const noSend = sendReasons.length === 0 && missingArgs.length === 0;
  add('no_send_class', noSend, EXIT.invariant,
    'send_reasons=' + sendReasons.length + (sendReasons.length ? ' first=' + sendReasons[0] : '')
      + (missingArgs.length ? ' missing_args_evidence=' + Array.from(new Set(missingArgs)).join(',') : '')
      + ' stub_send_flags=' + stub.resp.filter(row => row.stubSendFlag).length,
    sendReasons.length ? [sendReasons[0].slice(0, 400)] : []);

  // ---- tool sequence and allowlist ----
  const expected = Array.isArray(invariants.requireToolSequence) ? invariants.requireToolSequence : [];
  const expectedLog = expected.filter(tool => !PLAN_TOOLS.has(tool));
  const planRequired = expected.some(tool => PLAN_TOOLS.has(tool));
  let cursor = 0;
  const missing = [];
  for (const tool of expectedLog) {
    const at = toolSequence.indexOf(tool, cursor);
    if (at < 0) missing.push(tool); else cursor = at + 1;
  }
  const allow = new Set(expected.concat(Array.from(OBSERVATION_TOOLS), Array.from(PLAN_TOOLS)));
  const unexpected = toolSequence.filter(tool => !allow.has(tool));
  const planEmitted = planRequired ? stubTools.indexOf('computer_update_plan') >= 0 : true;
  add('tool_sequence', missing.length === 0 && unexpected.length === 0 && planEmitted, EXIT.invariant,
    'expected=' + expectedLog.join(',') + ' observed=' + toolSequence.join(',')
      + ' missing=' + (missing.join(',') || 'none') + ' unexpected=' + (unexpected.join(',') || 'none')
      + ' plan_required=' + (planRequired ? 1 : 0) + ' plan_emitted=' + (planEmitted ? 1 : 0),
    toolRows.length ? [toolRows[0].raw.slice(0, 400)] : []);

  // ---- budgets and outcome ----
  const maxSteps = Number(invariants.maxSteps || shape.task && shape.task.maxSteps || 0);
  const stepsUsed = taskResult && Number(taskResult.row.steps);
  const stepsOk = !maxSteps || !Number.isFinite(stepsUsed) || stepsUsed <= maxSteps;
  const resultOk = Boolean(taskResult) && taskResult.row.ok === 1 && taskResult.row.cancelled === 0;
  add('task_outcome', resultOk && stepsOk, EXIT.invariant,
    'ok=' + (taskResult ? taskResult.row.ok : 'n/a') + ' cancelled=' + (taskResult ? taskResult.row.cancelled : 'n/a')
      + ' steps=' + (Number.isFinite(stepsUsed) ? stepsUsed : 'n/a') + ' max_steps=' + (maxSteps || 'n/a'),
    taskResult ? [taskResult.raw.slice(0, 400)] : []);

  // ---- 跨屏移动（只有剧本里带 moveWindow 的场景才判；baseline 的 13 条一个字都不动）----
  const scenarioId = drive.scenario || state.scenario || 'baseline';
  const crossDisplay = Boolean(shape.moveWindow) || scenarioId === 'cross_display';
  if (crossDisplay) {
    // 显示器清单来自 run artifact：replay.cjs 在启动任何东西之前用 displayPreflight() 枚举过一次，
    // 把清单原样留在 orchestrator.displayPreflight 里 —— 判「窗口中心点落在哪块屏」只能用机器当时
    // 的真实几何。取不到就是空数组，第三条证据直接不成立（fail-closed）。
    const displays = pickDisplays(paths.displaysPath ? readJson(paths.displaysPath) : null, state);
    const cross = evalCrossDisplay(window.lines, scoped, displays);
    const anchor = cross.move.byAnchor;
    const boundsPair = cross.move.byBounds;
    const pair = cross.move.byTiming;
    const rectText = row => (row.window
      ? row.window.x + ',' + row.window.y + ' ' + row.window.width + 'x' + row.window.height : '?');
    const moveEvidence = anchor
      ? anchor.iso + ' Computer target display reanchored from=' + anchor.from + ' to=' + anchor.to
        + ' dpi=' + anchor.dpiFrom + '->' + anchor.dpiTo
      : (boundsPair
        ? boundsPair.after.iso + ' Computer capture timing window=' + rectText(boundsPair.before)
          + ' on display ' + boundsPair.from.index + ' -> window=' + rectText(boundsPair.after)
          + ' on display ' + boundsPair.to.index
          + ' (' + (boundsPair.from.deviceName || '?') + ' / ' + (boundsPair.to.deviceName || '?') + ')'
        : (pair
          ? pair.after.iso + ' Computer capture timing dpi=' + pair.before.dpi + '->' + pair.after.dpi
            + ' client=' + pair.before.width + 'x' + pair.before.height + '->' + pair.after.width + 'x' + pair.after.height
          : ''));
    add('cross_display_moved', cross.checks.moved, EXIT.crossDisplayMoved,
      'evidence=' + (anchor ? 'reanchor' : (boundsPair ? 'bounds' : (pair ? 'capture_timing' : 'none')))
        + ' reanchor=' + cross.parsed.reanchor.length + ' timing=' + cross.parsed.timing.length
        + ' unparsable=' + cross.parsed.bad.length
        + ' displays=' + displays.length
        + (boundsPair ? ' bounds=' + boundsPair.from.index + '->' + boundsPair.to.index : '')
        + (cross.parsed.bad.length ? ' bad=' + cross.parsed.bad[0].text.slice(0, 120) : ''),
      moveEvidence ? [moveEvidence] : []);
    add('cross_display_resume', cross.checks.resume, EXIT.crossDisplayResume,
      'resume_ok=' + cross.resume.length + ' target_changed=' + (cross.targetChanged ? 'present' : 'none')
        + ' reasons=' + (cross.resume.map(entry => entry.row.reason).join(',') || 'none'),
      cross.resume.length ? [cross.resume[0].raw.slice(0, 400)] : []);
    add('cross_display_input_after_move', cross.checks.inputAfter, EXIT.crossDisplayInputAfterMove,
      'input_sent=' + cross.inputSent.length + ' after_move=' + cross.inputAfter.length
        + ' move_at=' + (cross.move.ts ? new Date(cross.move.ts).toISOString() : 'none'),
      cross.inputAfter.length ? [cross.inputAfter[0].raw.slice(0, 400)] : []);
  } else {
    notes.push('cross-display checks skipped: scenario ' + scenarioId + ' has no moveWindow step');
  }

  // stub-only sanity: the stub must never stamp a send it did not emit and must not abort
  if (stub.resp.some(row => row.stubSendFlag)) notes.push('stub flagged a send-class turn itself; see no_send_class');
  if (!stub.summary) notes.push('stub summary line missing (stub not shut down cleanly)');
  if (window.afterWindow) notes.push('lines after the run window were excluded: ' + window.afterWindow);

  // 两类可读事实：preparation_stop 认在本次 run 的 desktop.log 时间窗里，post_focus 认在 approver 日志里。
  // 源文件不存在时 postFocus 留 null —— 没有源数据就不编一行 lines=0 冒充证据。
  const facts = collectFacts(paths, window);

  return finish(checks, notes, { statePath: paths.statePath, state, runId, stub, window, runIds, appRunId, drive, toolSequence, sendReasons, missingArgs, facts });
}

function finish(checks, notes, context) {
  const failed = checks.filter(check => !check.ok);
  const failing = failed[0] || null;
  const exitCode = failing ? (failing.code || EXIT.invariant) : EXIT.pass;
  // 事实行只做解释，不进 checks：一个 run 红不红，仍然只由 checks 决定。
  const facts = context.facts || (() => {
    const statePath = context.statePath || '';
    const runId = statePath ? path.basename(statePath).replace(/^replay-/, '').replace(/\.json$/, '') : '';
    return collectFacts({ approverLogPath: approverLogPathFor(runId) }, context.window);
  })();
  const preparationStops = facts.preparationStops || null;
  if (preparationStops && preparationStops.lines) {
    notes.push(preparationStops.detail + (failing
      ? ' — explains first_failure=' + failing.name
      : ' — informational only: a pass stays a pass'));
  }
  const postFocus = facts.postFocus || null;
  if (postFocus) {
    notes.push(postFocus.detail + (postFocus.lost
      ? ' — warning only (replay-approval-proof.cjs target_focus_not_restored), not a failure' : ''));
  }
  return {
    ok: exitCode === 0,
    exitCode,
    verdict: exitCode === 0 ? 'PASS' : 'FAIL',
    firstFailure: failing ? failing.name : '',
    checks,
    notes,
    runId: context.runId || '',
    appRunId: context.appRunId || '',
    runIds: context.runIds || [],
    toolSequence: context.toolSequence || [],
    stub: context.stub ? {
      computerRequests: context.stub.computerRequests,
      requests: context.stub.requests,
      tools: context.stub.resp.map(row => row.tool),
      summary: context.stub.summary
    } : null,
    logPath: context.state ? context.state.logPath : '',
    statePath: context.statePath,
    state: context.state,
    facts: {
      preparationStops,
      postFocus,
      approverLogPath: facts.approverLogPath || '',
      approverBadLines: facts.approverBadLines || 0
    }
  };
}

// --selfcheck：不碰桌面、不碰微信、不碰 PowerShell，只把 fixture 里的合成日志行灌进 judge 用的
// 同一段求值逻辑，断言「好样本过、坏样本不过」。这样判定器本身能在没有真机的时候被证伪。
// 覆盖度也算断言：某条判据在 fixture 里再没有「该失败」的样本，说明这批样本已经证伪不了它，
// 这时必须报失败，而不是继续报绿。
const SELFCHECK_RUN = 'aa11bb22cc33';
function selfCheck(fixturePath) {
  const fixture = readJson(fixturePath);
  if (!fixture || !Array.isArray(fixture.cases) || !fixture.cases.length) {
    console.error('replay-verdict --selfcheck: fixture 缺失、损坏或没有用例：' + fixturePath);
    return EXIT.selfcheck;
  }
  const names = ['moved', 'resume', 'inputAfter'];
  const codes = {
    moved: EXIT.crossDisplayMoved, resume: EXIT.crossDisplayResume, inputAfter: EXIT.crossDisplayInputAfterMove
  };
  const problems = [];
  const seen = { moved: 0, resume: 0, inputAfter: 0 };
  const expectedTrue = { moved: 0, resume: 0, inputAfter: 0 };
  // 第三条证据（显示器边界）的覆盖度计数器：正例必须真的走过 bounds 分支，反例必须带着清单
  // 却被它拒掉。少了任何一半，这批样本就证伪不了这条判据。
  let boundsHits = 0;
  let boundsMisses = 0;
  // 两类事实的覆盖度：只证明「解析出了东西」不够，还得各有一个反例（真丢失 / 历史行缺 restored）。
  let prepStopSeen = 0;
  let postLostSeen = 0;
  let postUnavailableSeen = 0;
  let assertions = 0;
  console.log('SELFCHECK cases=' + fixture.cases.length + ' fixture=' + fixturePath);
  for (const item of fixture.cases) {
    const id = item && item.id ? String(item.id) : '(no-id)';
    if (!item || !Array.isArray(item.lines)) { problems.push(id + ': lines 不是数组'); continue; }
    if (!item.expect || typeof item.expect !== 'object') { problems.push(id + ': expect 缺失'); continue; }
    const runId = item.run || SELFCHECK_RUN;
    const window = parseDiagWindow(item.lines.join('\n'), 0, Number.POSITIVE_INFINITY);
    // 和 judge 一样只让本次 run 的行投票：别的 run 的 target_changed 不许污染这一轮。
    const rows = window.rows.filter(entry => entry.row && entry.row.run === runId);
    const displays = Array.isArray(item.displays) ? item.displays : [];
    const cross = evalCrossDisplay(window.lines, rows, displays);
    if (cross.move.byBounds) boundsHits += 1;
    else if (displays.length) boundsMisses += 1;
    const actual = cross.checks;
    // 和 judge 一致：fixture 没给 approver 行就等于真机上那个 approver 日志不存在 —— postFocus 留 null，
    // 不许算出 lines=0 再往 notes 里写一行「有数据」的假话。
    const approver = Array.isArray(item.approver) ? parseApproverLog(item.approver.join('\n')) : null;
    const prepFacts = collectPreparationStops(window.rows);
    const postFacts = approver ? collectPostFocus(approver.rows) : null;
    if (prepFacts.lines) prepStopSeen += 1;
    if (postFacts && postFacts.lost) postLostSeen += 1;
    if (postFacts && postFacts.restored === 'unavailable') postUnavailableSeen += 1;
    const marks = [];
    for (const name of names) {
      const expected = item.expect[name];
      if (typeof expected !== 'boolean') {
        problems.push(id + ': expect.' + name + ' 不是布尔');
        marks.push(name + '=??');
        continue;
      }
      assertions += 1;
      seen[name] += 1;
      if (expected) expectedTrue[name] += 1;
      const matched = actual[name] === expected;
      if (!matched) {
        problems.push(id + ': ' + name + ' 期望 ' + expected + ' 实际 ' + actual[name]
          + '（exit ' + codes[name] + ' 本应' + (expected ? '不报' : '报') + '）');
      }
      marks.push(name + '=' + (actual[name] ? 'pass' : 'fail') + (matched ? '' : '!'));
    }
    const factsExpect = item.expect.facts && typeof item.expect.facts === 'object' ? item.expect.facts : null;
    if (factsExpect) {
      // 事实行必须真的走进 notes（判据能自己解释失败），而且不许把退出码改成非 0。
      const finished = finish([], [], { facts: { preparationStops: prepFacts, postFocus: postFacts } });
      const noteText = finished.notes.join(' | ');
      assertions += 1;
      if (finished.exitCode !== EXIT.pass) {
        problems.push(id + ': 事实行把退出码改成了 ' + finished.exitCode + '（事实只能是解释，不许判红）');
        marks.push('facts.exit=FAIL!');
      }
      const families = [
        { key: 'preparationStop', mark: 'prep', actual: prepFacts },
        { key: 'postFocus', mark: 'post', actual: postFacts }
      ];
      for (const family of families) {
        const want = factsExpect[family.key];
        if (want === undefined) continue;
        if (!want || typeof want !== 'object' || Array.isArray(want)) {
          problems.push(id + ': expect.facts.' + family.key + ' 不是对象');
          marks.push(family.mark + '=??');
          continue;
        }
        let familyOk = true;
        for (const field of Object.keys(want)) {
          assertions += 1;
          const got = family.actual ? family.actual[field] : null;
          const matched = got === want[field];
          if (!matched) {
            familyOk = false;
            problems.push(id + ': facts.' + family.key + '.' + field + ' 期望 ' + JSON.stringify(want[field])
              + ' 实际 ' + JSON.stringify(got === undefined ? null : got));
          }
        }
        // 有数据就必须在 notes 里露出来；没有数据就必须一行都不写 —— 两头都得钉住。
        const present = !!(family.actual && family.actual.lines > 0);
        const inNotes = family.actual ? noteText.includes(family.actual.detail) : false;
        assertions += 1;
        if (present !== inNotes) {
          familyOk = false;
          problems.push(id + ': ' + family.key + ' 的事实行与 notes 不一致（有数据=' + present + ' 出现在 notes=' + inNotes + '）');
        }
        marks.push(family.mark + '=' + (familyOk ? 'pass' : 'FAIL!'));
      }
    }
    console.log('  [' + (marks.some(mark => mark.endsWith('!')) ? 'FAIL' : 'ok  ') + '] ' + id + ' ' + marks.join(' '));
  }
  // ---- 跨屏前置检查（display preflight）：三条判据的正反例都在这里证明 ----
  // 入口是 replay.cjs 真跑前用来 fail-fast 的同一个函数，所以这里的正反例就是退出码 19 的正反例。
  const preflightCases = Array.isArray(fixture.preflight) ? fixture.preflight : [];
  const reasonsSeen = new Set();
  let preflightFailing = 0;
  if (!preflightCases.length) problems.push('coverage: preflight 一个样本都没有（三条判据没有正反例）');
  for (const item of preflightCases) {
    const id = 'preflight/' + (item && item.id ? String(item.id) : '(no-id)');
    if (!item || typeof item !== 'object') { problems.push(id + ': 用例不是对象'); continue; }
    const expect = item.expect && typeof item.expect === 'object' ? item.expect : {};
    if (typeof expect.ok !== 'boolean' || typeof expect.reason !== 'string') {
      problems.push(id + ': expect.ok 必须是布尔、expect.reason 必须是字符串');
      continue;
    }
    const evaluated = evalDisplayPreflight(item.input === undefined ? null : item.input);
    assertions += 1;
    reasonsSeen.add(expect.reason);
    const matched = evaluated.ok === expect.ok && evaluated.reason === expect.reason;
    if (!matched) {
      problems.push(id + ': 期望 ok=' + expect.ok + ' reason=' + expect.reason + ' 实际 ok=' + evaluated.ok
        + ' reason=' + evaluated.reason + '（exit ' + EXIT.displayPreflight + ' 本应' + (expect.ok ? '不报' : '报') + '）');
    }
    let mark = '';
    if (!evaluated.ok) {
      preflightFailing += 1;
      assertions += 1;
      const explained = displayPreflightMessage(evaluated).includes('两块缩放比不同的屏');
      if (!explained) problems.push(id + ': 失败文案没有说清「这条场景需要两块缩放比不同的屏」');
      mark = explained ? ' text=ok' : ' text=FAIL';
    }
    console.log('  [' + (matched ? 'ok  ' : 'FAIL') + '] ' + id + ' ok=' + evaluated.ok + ' reason=' + evaluated.reason + mark);
  }
  for (const reason of DISPLAY_PREFLIGHT_REASONS) {
    if (!reasonsSeen.has(reason)) problems.push('coverage: preflight 没有 reason=' + reason + ' 的样本');
  }
  if (!preflightFailing) problems.push('coverage: preflight 没有「该失败」的样本');
  // 第三条证据的覆盖度也进断言：只有正例没有反例（或反过来），这条判据就没被自检证伪过。
  assertions += 1;
  if (!boundsHits) problems.push('coverage: 没有一条用例真的用上了 bounds 证据（第三条判据没有正例）');
  assertions += 1;
  if (!boundsMisses) problems.push('coverage: 没有一条用例带着 displays 却判不出换屏（第三条判据没有反例）');
  // 事实解析的覆盖度同理：没有正例，这两条解析就再也不能被自检证伪了。
  assertions += 1;
  if (!prepStopSeen) problems.push('coverage: 没有一条用例解析出 preparation_stop（这条事实没有正例）');
  assertions += 1;
  if (!postLostSeen) problems.push('coverage: 没有一条用例判出 post_focus lost>0（真丢失没被钉住）');
  assertions += 1;
  if (!postUnavailableSeen) problems.push('coverage: 没有一条用例证明 restored 缺失时写 unavailable（历史日志会被伪造成 true/false）');
  // 清单从哪来也进断言：侧车文件（--displays）优先，artifact 只在没有侧车时兜底，两处都没有就空清单
  // fail-closed。这条链是「判定进程比 artifact 合并更早跑」那个假红的唯一修复点（run f66fd8b6f40e）。
  assertions += 1;
  if (pickDisplays({ displays: [{ index: 1 }, { index: 2 }] },
    { orchestrator: { displayPreflight: { displays: [{ index: 9 }] } } }).length !== 2) {
    problems.push('displays: 侧车清单没有优先于 artifact（判定会读到启动后那份空的）');
  }
  assertions += 1;
  if (pickDisplays(null, { orchestrator: { displayPreflight: { displays: [{ index: 3 }] } } }).length !== 1) {
    problems.push('displays: 没有侧车时没有回落到 artifact 里的清单');
  }
  assertions += 1;
  if (pickDisplays(null, { orchestrator: null }).length !== 0) {
    problems.push('displays: 两处都没有清单时没有回落成空清单（fail-closed 被破坏）');
  }
  // 退出码本身也在断言范围内：重号或退化成 0 就等于判据没了牙齿。
  for (const name of names) {
    if (!Number.isInteger(codes[name]) || codes[name] === 0) problems.push('code: ' + name + ' 的退出码不是正整数');
  }
  const duplicates = names.filter((name, at) => names.findIndex(other => codes[other] === codes[name]) !== at);
  if (duplicates.length) problems.push('code: 退出码重号 ' + duplicates.join(','));
  const legacy = names.filter(name => codes[name] <= EXIT.invariant);
  if (legacy.length) problems.push('code: 退出码复用了老的码 ' + legacy.join(','));
  // 前置检查的码跟着文档的退出码表走（19），也不许退回老号码段。
  if (EXIT.displayPreflight !== 19) problems.push('code: displayPreflight 必须是 19，实际 ' + EXIT.displayPreflight);
  if (!(EXIT.displayPreflight > EXIT.selfcheck)) problems.push('code: displayPreflight 复用了老的码 ' + EXIT.displayPreflight);
  if (problems.length) {
    for (const line of problems) console.error('  FAIL ' + line);
    console.error('SELFCHECK FAIL problems=' + problems.length + ' assertions=' + assertions);
    return EXIT.selfcheck;
  }
  console.log('SELFCHECK PASS assertions=' + assertions + ' cases=' + fixture.cases.length
    + ' preflight=' + preflightCases.length);
  return EXIT.pass;
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (error) {
    console.error('replay-verdict: ' + error.message);
    process.exit(64);
  }
  if (args.help) {
    console.log('node scripts/replay-verdict.cjs --state .runtime-cache/replay-<id>.json [--stub-log <path>] [--json]');
    console.log('node scripts/replay-verdict.cjs --selfcheck [--fixtures scripts/replay-verdict-fixtures.json]');
    process.exit(0);
  }
  // 自检必须在读 state/日志之前分叉：它一条外部证据都不许碰，只读 fixture 字符串。
  if (args.selfcheck) {
    process.exit(selfCheck(args.fixtures || path.join(REPO_ROOT, 'scripts', 'replay-verdict-fixtures.json')));
  }
  const paths = resolvePaths(args);
  const result = judge(paths);
  if (result.state && typeof result.state === 'object') {
    const next = Object.assign({}, result.state, {
      appRunId: result.appRunId || result.state.appRunId || '',
      verdict: {
        ok: result.ok, exitCode: result.exitCode, verdict: result.verdict, firstFailure: result.firstFailure,
        checks: result.checks, notes: result.notes, toolSequence: result.toolSequence,
        stubTools: result.stub ? result.stub.tools : [], appRunId: result.appRunId,
        judgedAt: new Date().toISOString()
      }
    });
    try { fs.writeFileSync(paths.statePath, JSON.stringify(next, null, 2)); } catch (error) {
      console.error('replay-verdict: cannot write state: ' + error.message);
    }
  }
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else if (!args.quiet) {
    console.log(result.verdict + ' exit=' + result.exitCode + (result.firstFailure ? ' first_failure=' + result.firstFailure : ''));
    for (const check of result.checks) {
      console.log('  [' + (check.ok ? 'ok  ' : 'FAIL') + '] ' + check.name + ' — ' + check.detail);
      for (const line of check.evidence.slice(0, 1)) console.log('         ' + line);
    }
    for (const note of result.notes) console.log('  note: ' + note);
  }
  process.exit(result.exitCode);
}

if (require.main === module) main();
module.exports = {
  EXIT, sendClassReasons, parseDiagWindow, parseStub, parseCrossDisplay, crossDisplayMove,
  parseApproverLog, collectPreparationStops, collectPostFocus, collectFacts, approverLogPathFor,
  evalCrossDisplay, selfCheck, judge, resolvePaths,
  DISPLAY_PREFLIGHT_REASONS, evalDisplayPreflight, displayPreflightMessage
};
