'use strict';
// Read-only measurement helper for computer-assist runs.
// It parses desktop.log timing lines and samples process counters with Get-Process
// and user32 GetGuiResources only. It never starts, stops or signals the app,
// the engine or any python process.
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');

const CAPTURE_KEYS = ['sources', 'inspect', 'windowThumb', 'fallback', 'afterInspect', 'total'];
// windowThumb 的拆分子段：thumbFetch（getSources 往返）+ thumbEncode（缩略图编码/缩放）。
// 它们不进「余」的加减（windowThumb 已经是这两段的总额），旧日志缺这两段时记 null ——
// 不补 0，否则「这一次没拆」和「拆了并且是 0ms」就分不开了。
const CAPTURE_BREAKDOWN_KEYS = ['thumbFetch', 'thumbEncode'];
const LIVE_HEADER = 'ts,pid,name,cpuSeconds,workingSetMB,handleCount,gdiObjects';
const MIN_INTERVAL_MS = 200;
const DEFAULT_INTERVAL_MS = 2000;
const DEFAULT_SECONDS = 60;
const DEFAULT_NAME = 'electron';
const WAIT_REASONS = /confirm|review|approval|ask/i;

const USAGE = [
  '用法:',
  '  node scripts/measure-computer-run.cjs --log <desktop.log 路径> [--run <runId>] [--list]',
  '  node scripts/measure-computer-run.cjs --live [--interval 2000] [--seconds 60] [--name electron] [--pid 1234[,5678]]',
  '',
  '参数:',
  '  --log <path>   只读解析 desktop.log，逐 run 输出时间线分解（抓图分段、原生动作、模型往返、等待）',
  '  --run <id>     只看一个 run，支持唯一前缀',
  '  --list         只打印 run 索引表',
  '  --live         只读采样目标进程，输出 CSV 表头 ' + LIVE_HEADER,
  '  --interval <ms> 采样间隔，默认 ' + DEFAULT_INTERVAL_MS + '，最小 ' + MIN_INTERVAL_MS,
  '  --seconds <n>  采样总时长，默认 ' + DEFAULT_SECONDS,
  '  --name <txt>   按可执行文件名子串匹配，默认 ' + DEFAULT_NAME,
  '  --pid <list>   按 pid 采样，可重复或用逗号分隔',
  '  -h, --help     显示本说明',
  '',
  '列说明: 往返ms=相邻两步之间的空闲（模型往返）；动作ms=工具调用总时长（含抓图）；',
  '        空档ms=该步内部相邻两行日志之间的最大间隔（日志不记的确认/等待落在这里）；',
  '        原生ms=native_result mode=execute 的 durationMs；src..total=抓图分段（? 表示日志缺该字段）；',
  '        fetch/enc=windowThumb 的拆分子段（getSources 往返 / 缩略图编码缩放），旧日志这两列是 ?；',
  '        余=total 减去其余各段；等待ms=与暂停/确认窗口重叠的时长。',
  '采样只用 Get-Process 与 user32 GetGuiResources 只读查询，不启动、不停止任何进程。',
].join('\n');

function displayWidth(text) {
  let width = 0;
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    const wide = (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf)
      || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6);
    width += wide ? 2 : 1;
  }
  return width;
}

function formatTable(headers, rows) {
  const cells = [headers, ...rows].map(row => row.map(value => (value === null || value === undefined ? '-' : String(value))));
  const widths = headers.map((_, index) => Math.max(...cells.map(row => displayWidth(row[index]))));
  const render = row => row.map((value, index) => value + ' '.repeat(Math.max(0, widths[index] - displayWidth(value))))
    .join('  ').replace(/\s+$/, '');
  return [render(headers), widths.map(width => '-'.repeat(width)).join('  '), ...cells.slice(1).map(render)].join('\n');
}

function msCell(value) {
  return value === null || value === undefined || !Number.isFinite(value) ? '-' : String(Math.round(value));
}

function parseTimestamp(text) {
  if (typeof text !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(text.trim());
  if (!match) return null;
  const fraction = (match[7] || '').padEnd(3, '0');
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]), Number(fraction || '0'));
  return Number.isFinite(ms) ? ms : null;
}

function splitLine(line) {
  const raw = String(line === null || line === undefined ? '' : line).replace(/\r$/, '');
  if (!raw.trim()) return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)\s+([\s\S]*)$/.exec(raw);
  if (!match) return { ts: null, text: raw.trim() };
  return { ts: parseTimestamp(match[1]), text: match[2] };
}

function parseFields(text) {
  const fields = {};
  for (const part of String(text).split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const key = part.slice(0, index).trim();
    if (key) fields[key] = part.slice(index + 1).trim();
  }
  return fields;
}

// 'sources=552ms' -> 552; a bare number and a missing 'ms' unit are both accepted.
function msValue(fields, key) {
  const raw = fields[key];
  if (typeof raw !== 'string') return null;
  const match = /^(-?\d+(?:\.\d+)?)\s*(?:ms)?$/i.exec(raw);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizeId(value) {
  return typeof value === 'string' && value && value !== 'none' && value.length <= 64 ? value : null;
}

function parseImage(fields) {
  const match = /^(\d+)x(\d+)$/.exec(fields.image || '');
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

function classifyEntry(line, index) {
  const split = splitLine(line);
  if (!split) return null;
  const { ts, text } = split;
  if (text.startsWith('Computer capture timing')) {
    const fields = parseFields(text.slice('Computer capture timing'.length));
    const segments = {};
    for (const key of CAPTURE_KEYS) segments[key] = msValue(fields, key);
    const breakdown = {};
    for (const key of CAPTURE_BREAKDOWN_KEYS) breakdown[key] = msValue(fields, key);
    const missing = CAPTURE_KEYS.filter(key => segments[key] === null);
    const missingBreakdown = CAPTURE_BREAKDOWN_KEYS.filter(key => breakdown[key] === null);
    const known = CAPTURE_KEYS.filter(key => key !== 'total' && segments[key] !== null && segments.total !== null);
    const unaccountedMs = known.length === CAPTURE_KEYS.length - 1
      ? Math.max(0, segments.total - known.reduce((sum, key) => sum + segments[key], 0)) : null;
    return { kind: 'capture', index, ts, run: null, request: null, segments, breakdown, missing, missingBreakdown,
      image: parseImage(fields), unaccountedMs };
  }
  if (text.startsWith('Computer binding timing')) {
    const fields = parseFields(text.slice('Computer binding timing'.length));
    return { kind: 'binding', index, ts, run: null, request: null,
      segments: { identity: msValue(fields, 'identity'), lease: msValue(fields, 'lease'), sources: msValue(fields, 'sources'), inspect: msValue(fields, 'inspect'), total: msValue(fields, 'total') },
      reused: msValue(fields, 'reused') };
  }
  if (text.startsWith('Computer diagnostic ')) {
    let row;
    try {
      row = JSON.parse(text.slice('Computer diagnostic '.length));
    } catch {
      return { kind: 'malformed', index, ts, run: null, request: null, text: text.slice(0, 120) };
    }
    if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.event !== 'string') {
      return { kind: 'malformed', index, ts, run: null, request: null, text: text.slice(0, 120) };
    }
    return { kind: 'diagnostic', index, ts, run: normalizeId(row.run), request: normalizeId(row.request),
      row: { event: row.event, tool: typeof row.tool === 'string' ? row.tool : 'none',
        mode: typeof row.mode === 'string' ? row.mode : 'none',
        reason: typeof row.reason === 'string' ? row.reason : 'unknown',
        status: typeof row.status === 'string' ? row.status : 'unknown',
        durationMs: finiteOrNull(row.durationMs),
        ok: row.ok === 1 ? true : row.ok === 0 ? false : null,
        steps: finiteOrNull(row.steps) } };
  }
  if (text.startsWith('Computer resume requested')) {
    return { kind: 'resume', index, ts, run: null, request: null, fields: parseFields(text) };
  }
  return { kind: 'other', index, ts, run: null, request: null, text: text.slice(0, 120) };
}

function parseLogText(text) {
  const entries = [];
  let malformed = 0;
  let lines = 0;
  for (const line of String(text === null || text === undefined ? '' : text).replace(/^\uFEFF/, '').split('\n')) {
    lines += 1;
    let entry = null;
    try {
      entry = classifyEntry(line, entries.length);
    } catch {
      entry = null;
    }
    if (!entry) continue;
    if (entry.kind === 'malformed') malformed += 1;
    entries.push(entry);
  }
  // Capture and binding lines carry no run/request id, so they inherit the last
  // announced one in file order; that is the session the host was logging for.
  let lastRun = null;
  let lastRequest = null;
  let unscoped = 0;
  for (const entry of entries) {
    if (entry.kind === 'diagnostic') {
      if (entry.run) lastRun = entry.run;
      if (entry.request) lastRequest = entry.request;
    }
    entry.run = entry.run || lastRun;
    entry.request = entry.request || (entry.kind === 'diagnostic' ? null : lastRequest);
    if (!entry.run) unscoped += 1;
  }
  const runs = new Map();
  for (const entry of entries) {
    if (!entry.run) continue;
    let run = runs.get(entry.run);
    if (!run) {
      run = { id: entry.run, entries: [], steps: [], captures: [], waits: [], bindings: 0, taskStartTs: null, taskResult: null, startTs: null, endTs: null };
      runs.set(entry.run, run);
    }
    run.entries.push(entry);
  }
  for (const run of runs.values()) finalizeRun(run);
  return { entries, runs, lines, malformed, unscoped, parsed: entries.length };
}

function finalizeRun(run) {
  const stamped = run.entries.filter(entry => entry.ts !== null).sort((left, right) => left.ts - right.ts || left.index - right.index);
  const unstamped = run.entries.filter(entry => entry.ts === null);
  run.entries = [...stamped, ...unstamped];
  run.startTs = stamped.length ? stamped[0].ts : null;
  run.endTs = stamped.length ? stamped[stamped.length - 1].ts : null;
  const steps = [];
  const openByRequest = new Map();
  for (const entry of run.entries) {
    if (entry.kind === 'diagnostic') {
      if (entry.row.event === 'task_start') { run.taskStartTs = entry.ts; if (run.startTs === null) run.startTs = entry.ts; }
      if (entry.row.event === 'task_result' || entry.row.event === 'task_stop') run.taskResult = entry.row;
      if (entry.row.event === 'tool_start') {
        const step = { request: entry.request, tool: entry.row.tool, startTs: entry.ts, endTs: null,
          toolDurationMs: null, status: null, nativeExecuteMs: null, nativeInspectMs: 0, nativeInspectCount: 0,
          captures: [], waitMs: 0, modelRoundTripMs: null };
        steps.push(step);
        if (entry.request) openByRequest.set(entry.request, step);
      }
      if (entry.row.event === 'tool_result') {
        const step = (entry.request && openByRequest.get(entry.request)) || steps[steps.length - 1] || null;
        if (step) {
          step.endTs = entry.ts !== null ? entry.ts : step.endTs;
          step.toolDurationMs = entry.row.durationMs;
          step.status = entry.row.status;
          if (step.tool === 'none' || !step.tool) step.tool = entry.row.tool;
        }
      }
      if (entry.row.event === 'native_result') {
        const step = (entry.request && openByRequest.get(entry.request)) || steps[steps.length - 1] || null;
        if (!step) continue;
        if (entry.row.mode === 'execute') step.nativeExecuteMs = entry.row.durationMs;
        else if (entry.row.mode === 'inspect' || entry.row.mode === 'focus') {
          step.nativeInspectCount += 1;
          if (entry.row.durationMs !== null) step.nativeInspectMs += entry.row.durationMs;
        }
      }
    }
    if (entry.kind === 'binding') run.bindings += 1;
    if (entry.kind === 'capture') {
      run.captures.push(entry);
      const step = captureStep(entry, steps, openByRequest);
      if (step) step.captures.push(entry);
    }
  }
  // A capture line carries no request id; attach it to the open step for the
  // inherited request, else to the step whose window contains its timestamp.
  function captureStep(entry, list, openMap) {
    const direct = entry.request && openMap.get(entry.request);
    if (direct) return direct;
    if (entry.ts === null) return list[list.length - 1] || null;
    return list.slice().reverse().find(step => step.startTs !== null && entry.ts >= step.startTs && (step.endTs === null || entry.ts <= step.endTs)) || null;
  }
  run.steps = steps;
  run.waits = mergeWaits(buildWaits(run));
  let cursor = run.taskStartTs !== null ? run.taskStartTs : run.startTs;
  for (const step of steps) {
    step.modelRoundTripMs = step.startTs !== null && cursor !== null ? Math.max(0, step.startTs - cursor) : null;
    cursor = step.endTs !== null ? step.endTs : step.startTs !== null ? step.startTs : cursor;
    step.waitMs = overlapMs(step.startTs, step.endTs, run.waits);
    step.maxGapMs = maxGapMs(run.entries, step);
  }
  run.tailMs = cursor !== null && run.endTs !== null ? Math.max(0, run.endTs - cursor) : null;
}

// Largest gap between two log rows inside one step. A review/confirm wait leaves
// no row of its own, so it can only show up here as an unexplained silence.
function maxGapMs(entries, step) {
  if (step.startTs === null || step.endTs === null || step.endTs <= step.startTs) return null;
  const marks = [step.startTs, step.endTs];
  for (const entry of entries) {
    if (entry.ts === null || entry.ts <= step.startTs || entry.ts >= step.endTs) continue;
    if (entry.kind === 'other') continue;
    // pause_state/resume_check rows carry no request id; they still sit on this
    // step's timeline, so only a conflicting id excludes a row.
    if (step.request && entry.request && entry.request !== step.request) continue;
    marks.push(entry.ts);
  }
  const sorted = [...new Set(marks)].sort((left, right) => left - right);
  let widest = 0;
  for (let index = 1; index < sorted.length; index += 1) widest = Math.max(widest, sorted[index] - sorted[index - 1]);
  return widest;
}

function buildWaits(run) {
  const pauses = run.entries.filter(entry => entry.kind === 'diagnostic' && entry.row.event === 'pause_state'
    && entry.row.status === 'paused' && entry.ts !== null);
  if (!pauses.length) return [];
  const resumes = run.entries.filter(entry => entry.ts !== null && entry.kind === 'diagnostic'
    && ((entry.row.event === 'resume_check' && entry.row.ok === true) || entry.row.event === 'tool_start' || entry.row.event === 'task_result'));
  const waits = [];
  for (const pause of pauses) {
    const next = resumes.find(entry => entry.ts > pause.ts);
    const endTs = next ? next.ts : run.endTs;
    if (endTs === null || endTs < pause.ts) continue;
    waits.push({ startTs: pause.ts, endTs, reason: pause.row.reason });
  }
  return waits;
}

function mergeWaits(waits) {
  const sorted = waits.slice().sort((left, right) => left.startTs - right.startTs);
  const merged = [];
  for (const wait of sorted) {
    const last = merged[merged.length - 1];
    if (last && wait.startTs <= last.endTs) {
      last.endTs = Math.max(last.endTs, wait.endTs);
      if (!last.reasons.includes(wait.reason)) last.reasons.push(wait.reason);
    } else merged.push({ startTs: wait.startTs, endTs: wait.endTs, reasons: [wait.reason] });
  }
  return merged.map(wait => ({ ...wait, durationMs: Math.max(0, wait.endTs - wait.startTs),
    kind: wait.reasons.some(reason => WAIT_REASONS.test(reason)) ? 'confirm' : 'pause' }));
}

function overlapMs(startTs, endTs, waits) {
  if (startTs === null || endTs === null || endTs <= startTs) return 0;
  return waits.reduce((sum, wait) => sum + Math.max(0, Math.min(endTs, wait.endTs) - Math.max(startTs, wait.startTs)), 0);
}

function median(values) {
  const clean = values.filter(value => Number.isFinite(value)).sort((left, right) => left - right);
  if (!clean.length) return null;
  const middle = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[middle] : (clean[middle - 1] + clean[middle]) / 2;
}

function summarize(values) {
  const clean = values.filter(value => Number.isFinite(value));
  if (!clean.length) return { count: 0, min: null, median: null, max: null, mean: null };
  return { count: clean.length, min: Math.min(...clean), median: median(clean), max: Math.max(...clean),
    mean: clean.reduce((sum, value) => sum + value, 0) / clean.length };
}

function selectRun(runs, wanted) {
  if (!wanted) return null;
  if (runs.has(wanted)) return runs.get(wanted);
  const matches = [...runs.keys()].filter(id => id.startsWith(wanted));
  return matches.length === 1 ? runs.get(matches[0]) : null;
}

function secondsCell(ts, origin) {
  if (ts === null || origin === null) return '-';
  return ((ts - origin) / 1000).toFixed(2) + 's';
}

function captureCells(capture) {
  const segmentCell = key => (capture.missing.includes(key) ? '?' : msCell(capture.segments[key]));
  const breakdownCell = key => (capture.missingBreakdown.includes(key) ? '?' : msCell(capture.breakdown[key]));
  // 拆分两列紧跟 thumb：windowThumb 是总额，后面两列把它拆开；旧日志缺这两段就是 ?。
  return CAPTURE_KEYS.slice(0, 3).map(segmentCell)
    .concat(CAPTURE_BREAKDOWN_KEYS.map(breakdownCell))
    .concat(CAPTURE_KEYS.slice(3).map(segmentCell))
    .concat(msCell(capture.unaccountedMs));
}

function isoCell(ts) {
  return ts === null || ts === undefined ? '-' : new Date(ts).toISOString();
}

function formatRunReport(run) {
  const span = run.startTs !== null && run.endTs !== null ? ((run.endTs - run.startTs) / 1000).toFixed(3) + 's' : '-';
  const result = run.taskResult ? (run.taskResult.ok === true ? 'ok=1' : run.taskResult.ok === false ? 'ok=0' : '') +
    (run.taskResult.steps !== null ? ' steps=' + run.taskResult.steps : '') : '未结束';
  const lines = ['## run ' + run.id + '  ' + span + '  ' + run.steps.length + ' 步  抓图 ' + run.captures.length + ' 次  ' + result,
    '   起 ' + isoCell(run.startTs) + '  止 ' + isoCell(run.endTs)];
  const waits = run.waits.map(wait => (wait.kind === 'confirm' ? '确认等待 ' : '暂停等待 ')
    + (wait.durationMs / 1000).toFixed(3) + 's (' + wait.reasons.join('+') + ')');
  if (waits.length) lines.push('   等待: ' + waits.join(' | '));
  if (!run.steps.length) {
    lines.push('   无工具步骤（只有任务框架行或未完成的请求）');
    return lines.join('\n');
  }
  const timeline = run.steps.map((step, index) => {
    const finished = step.endTs !== null;
    return [String(index + 1), secondsCell(step.startTs, run.startTs), step.tool || '-', step.request || '-',
      msCell(step.maxGapMs), msCell(step.modelRoundTripMs), msCell(step.toolDurationMs), msCell(step.nativeExecuteMs),
      msCell(step.waitMs), finished ? (step.status || '-') : '未完成'];
  });
  lines.push(formatTable(['#', 't+', 'tool', 'request', '空档ms', '往返ms', '动作ms', '原生ms', '等待ms', '结果'], timeline));
  const captures = [];
  run.steps.forEach((step, index) => {
    step.captures.forEach((capture, offset) => {
      captures.push([(index + 1) + '.' + (offset + 1), secondsCell(capture.ts, run.startTs), step.request || '-',
        ...captureCells(capture), capture.image ? capture.image.width + 'x' + capture.image.height : '-']);
    });
  });
  if (captures.length) {
    lines.push('   抓图分段:');
    lines.push(formatTable(['#', 't+', 'request', 'src', 'insp', 'thumb', 'fetch', 'enc', 'fall', 'after', 'total', '余', '图'], captures));
  }
  return lines.join('\n');
}

function formatRunIndex(runs) {
  const rows = runs.map(run => [run.id, run.startTs === null ? '-' : new Date(run.startTs).toISOString(),
    run.startTs !== null && run.endTs !== null ? ((run.endTs - run.startTs) / 1000).toFixed(1) : '-',
    String(run.steps.length), String(run.captures.length),
    run.taskResult && run.taskResult.ok === true ? 'ok=1' : run.taskResult && run.taskResult.ok === false ? 'ok=0' : '未结束']);
  return formatTable(['run', '起 (UTC)', '时长s', '步数', '抓图', '结果'], rows, 2);
}

function collectStats(runs) {
  const steps = runs.flatMap(run => run.steps);
  const captures = runs.flatMap(run => run.captures);
  const waits = runs.flatMap(run => run.waits);
  const rows = [
    ['空档ms(步内最大)', summarize(steps.map(step => step.maxGapMs))],
    ['往返ms(模型)', summarize(steps.map(step => step.modelRoundTripMs))],
    ['动作ms(工具)', summarize(steps.map(step => step.toolDurationMs))],
    ['原生ms(execute)', summarize(steps.map(step => step.nativeExecuteMs))],
    ...CAPTURE_KEYS.map(key => [key, summarize(captures.map(capture => capture.segments[key]))]),
    ...CAPTURE_BREAKDOWN_KEYS.map(key => [key + '(拆)', summarize(captures.map(capture => capture.breakdown[key]))]),
    ['未归类ms', summarize(captures.map(capture => capture.unaccountedMs))],
    ['等待ms', summarize(waits.map(wait => wait.durationMs))],
  ];
  return formatTable(['分段', '次数', '最小', '中位', '最大', '平均'],
    rows.map(([label, stats]) => [label, String(stats.count), msCell(stats.min), msCell(stats.median), msCell(stats.max), msCell(stats.mean)]));
}

function cpuDeltaSeconds(previousCpuSeconds, currentCpuSeconds) {
  if (!Number.isFinite(previousCpuSeconds) || !Number.isFinite(currentCpuSeconds)) return null;
  return Math.max(0, currentCpuSeconds - previousCpuSeconds);
}

function cpuPercentOfMachine(previousCpuSeconds, currentCpuSeconds, elapsedMs, cpuCount) {
  const delta = cpuDeltaSeconds(previousCpuSeconds, currentCpuSeconds);
  const cores = Number.isFinite(cpuCount) && cpuCount > 0 ? cpuCount : 1;
  if (delta === null || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  return delta / (elapsedMs / 1000) / cores * 100;
}

function parseSampleLine(line) {
  if (typeof line !== 'string') return null;
  const parts = line.trim().split('|');
  if (parts.length !== 7) return null;
  const [ts, pid, name, cpuSeconds, workingSetMB, handleCount, gdiObjects] = parts;
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) return null;
  return { ts, pid: numericPid, name, cpuSeconds: Number(cpuSeconds), workingSetMB: Number(workingSetMB),
    handleCount: Number(handleCount), gdiObjects: Number(gdiObjects) };
}

function formatLiveRow(sample) {
  const gdi = Number.isFinite(sample.gdiObjects) && sample.gdiObjects >= 0 ? String(sample.gdiObjects) : '';
  return [sample.ts, sample.pid, sample.name, (sample.cpuSeconds || 0).toFixed(3),
    (sample.workingSetMB || 0).toFixed(1), String(sample.handleCount), gdi].join(',');
}

function buildSampleScript(options) {
  const interval = Number.isFinite(options.intervalMs) && options.intervalMs >= MIN_INTERVAL_MS ? Math.floor(options.intervalMs) : DEFAULT_INTERVAL_MS;
  const seconds = Number.isFinite(options.seconds) && options.seconds > 0 ? options.seconds : DEFAULT_SECONDS;
  const pids = Array.isArray(options.pids) ? options.pids.filter(pid => Number.isInteger(pid) && pid > 0) : [];
  const name = String(options.name || DEFAULT_NAME).replace(/[^A-Za-z0-9._-]/g, '');
  return [
    "$ErrorActionPreference = 'Continue'",
    // Progress records would otherwise reach stderr as CLIXML noise.
    "$ProgressPreference = 'SilentlyContinue'",
    "Add-Type -Namespace MeasureRun -Name Gui -MemberDefinition '[System.Runtime.InteropServices.DllImport(\"user32.dll\")] public static extern uint GetGuiResources(System.IntPtr h, uint f);' | Out-Null",
    'function Read-Targets {',
    '  $found = @()',
    '  if ($ids.Count -gt 0) { foreach ($processId in $ids) { $found += @(Get-Process -Id $processId -ErrorAction SilentlyContinue) } }',
    '  else { $found = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like $pattern }) }',
    '  return $found',
    '}',
    'function Emit-Sample {',
    '  $stamp = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ")',
    '  foreach ($p in (Read-Targets)) {',
    '    if ($null -eq $p) { continue }',
    '    $cpu = 0.0',
    '    try { $cpu = [double]$p.CPU } catch { $cpu = 0.0 }',
    '    $gdi = -1',
    '    try { $gdi = [int][MeasureRun.Gui]::GetGuiResources($p.Handle, 0) } catch { $gdi = -1 }',
    '    $ws = [double]$p.WorkingSet64 / 1MB',
    '    $line = $stamp + "|" + $p.Id + "|" + $p.ProcessName + "|" + $cpu.ToString("0.000", [cultureinfo]::InvariantCulture) + "|" + $ws.ToString("0.0", [cultureinfo]::InvariantCulture) + "|" + $p.HandleCount + "|" + $gdi',
    '    [Console]::Out.WriteLine($line)',
    '    [Console]::Out.Flush()',
    '  }',
    '}',
    '$ids = @(' + pids.join(',') + ')',
    "$pattern = '*" + name + "*'",
    '$intervalMs = ' + interval,
    '$deadline = [DateTime]::UtcNow.AddSeconds(' + seconds + ')',
    'try {',
    '  while ([DateTime]::UtcNow -lt $deadline) {',
    '    Emit-Sample',
    '    Start-Sleep -Milliseconds $intervalMs',
    '  }',
    '} catch { [Console]::Error.WriteLine("sampler: " + $_.Exception.Message); exit 1 }',
  ].join('\n');
}

async function runLive(options, io) {
  const script = buildSampleScript(options);
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const executable = process.env.DSH_POWERSHELL || 'powershell.exe';
  const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  io.out(LIVE_HEADER + '\n');
  const first = new Map();
  const last = new Map();
  const counts = new Map();
  let buffer = '';
  let rows = 0;
  const handle = line => {
    const sample = parseSampleLine(line);
    if (!sample) return;
    rows += 1;
    if (!first.has(sample.pid)) first.set(sample.pid, sample);
    counts.set(sample.pid, (counts.get(sample.pid) || 0) + 1);
    last.set(sample.pid, sample);
    io.out(formatLiveRow(sample) + '\n');
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      handle(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => io.err(chunk));
  // Only this sampler is signalled; the sampled processes are never touched.
  const stop = () => { try { child.kill(); } catch { /* already gone */ } };
  process.once('SIGINT', stop);
  const code = await new Promise(resolve => {
    child.on('error', error => { io.err('无法启动 PowerShell 采样: ' + error.message + '\n'); resolve(1); });
    child.on('close', value => resolve(value === null ? 1 : value));
  });
  process.removeListener('SIGINT', stop);
  const cores = os.cpus().length;
  const summary = [...last.values()].map(sample => {
    const start = first.get(sample.pid);
    const elapsedMs = Date.parse(sample.ts) - Date.parse(start.ts);
    const percent = cpuPercentOfMachine(start.cpuSeconds, sample.cpuSeconds, elapsedMs, cores);
    return '# pid=' + sample.pid + ' ' + sample.name + ' 采样 ' + (counts.get(sample.pid) || 0) + ' 次 Δcpu=' +
      (cpuDeltaSeconds(start.cpuSeconds, sample.cpuSeconds) || 0).toFixed(3) + 's 占整机 ' + (percent === null ? '-' : percent.toFixed(1) + '%');
  });
  if (summary.length) io.err('# 汇总（stdout 仍是纯 CSV）\n' + summary.join('\n') + '\n');
  if (!rows) io.err('# 没有匹配到进程；换 --name 或 --pid 再试\n');
  return code;
}

function parseArgs(argv) {
  const options = { log: null, run: null, live: false, list: false, help: false, intervalMs: DEFAULT_INTERVAL_MS,
    seconds: DEFAULT_SECONDS, name: DEFAULT_NAME, pids: [], errors: [] };
  const valueFlags = new Set(['--log', '--run', '--interval', '--seconds', '--name', '--pid']);
  const take = (index, inline, args) => {
    if (inline !== null) return { value: inline, index };
    const next = args[index + 1];
    if (next === undefined || next.startsWith('--')) return { value: null, index };
    return { value: next, index: index + 1 };
  };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = String(argv[index]);
    const equals = raw.indexOf('=');
    const flag = raw.startsWith('--') && equals > 0 ? raw.slice(0, equals) : raw;
    const inline = raw.startsWith('--') && equals > 0 ? raw.slice(equals + 1) : null;
    if (flag === '-h' || flag === '--help') { options.help = true; continue; }
    if (flag === '--live') { options.live = true; continue; }
    if (flag === '--list') { options.list = true; continue; }
    // An unknown flag must not swallow the token after it as if it were a value.
    if (!valueFlags.has(flag)) { options.errors.push('未知参数 ' + raw); continue; }
    const taken = take(index, inline, argv);
    if (taken.value !== null) index = taken.index;
    switch (flag) {
      case '--log':
        if (!taken.value) options.errors.push('--log 缺少路径');
        else options.log = taken.value;
        break;
      case '--run':
        if (!taken.value) options.errors.push('--run 缺少 run id');
        else options.run = taken.value;
        break;
      case '--interval': {
        const value = Number(taken.value);
        if (!Number.isFinite(value) || value < MIN_INTERVAL_MS) options.errors.push('--interval 需要 >= ' + MIN_INTERVAL_MS + ' 的毫秒数');
        else options.intervalMs = Math.floor(value);
        break;
      }
      case '--seconds': {
        const value = Number(taken.value);
        if (!Number.isFinite(value) || value <= 0) options.errors.push('--seconds 需要正数秒');
        else options.seconds = value;
        break;
      }
      case '--name':
        if (!taken.value) options.errors.push('--name 缺少进程名');
        else options.name = taken.value;
        break;
      default: {
        const values = String(taken.value || '').split(',').map(part => Number(part.trim()));
        const valid = values.filter(value => Number.isInteger(value) && value > 0);
        if (!valid.length) options.errors.push('--pid 需要正整数');
        else options.pids.push(...valid);
      }
    }
  }
  return options;
}

function defaultIo() {
  // A closed pipe (| head) emits EPIPE on the stream; swallowing it keeps a
  // truncated report from turning into a crash.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', error => { if (error && error.code === 'EPIPE') return; });
  }
  const write = stream => text => { try { stream.write(text); } catch { /* consumer closed the pipe */ } };
  return { out: write(process.stdout), err: write(process.stderr), readFile: file => fs.readFileSync(file, 'utf8') };
}

async function main(argv, io = defaultIo()) {
  const options = parseArgs(argv);
  if (options.help) { io.out(USAGE + '\n'); return 0; }
  if (options.errors.length) { io.err(options.errors.join('\n') + '\n' + USAGE + '\n'); return 2; }
  if (!options.live && !options.log) { io.out(USAGE + '\n'); return 0; }
  if (options.live && options.log) { io.err('--live 与 --log 只能二选一\n'); return 2; }
  if (options.live) return runLive(options, io);
  let text;
  try {
    text = io.readFile(options.log);
  } catch (error) {
    io.err('无法读取日志 ' + options.log + ': ' + error.message + '\n');
    return 1;
  }
  const parsed = parseLogText(text);
  const runs = [...parsed.runs.values()].sort((left, right) => (left.startTs || 0) - (right.startTs || 0));
  io.out('日志 ' + options.log + '\n');
  io.out('行 ' + parsed.lines + '；可解析 ' + parsed.parsed + '；无法解析 ' + parsed.malformed + '（已跳过）；无 run 归属 ' + parsed.unscoped + '\n');
  if (!runs.length) {
    io.out('未找到可解析的 run：日志里没有 Computer diagnostic / capture timing 行，检查路径或先跑一次电脑协助。\n');
    return 0;
  }
  const withSteps = runs.filter(run => run.steps.length).length;
  io.out('run 共 ' + runs.length + ' 个（有工具步骤 ' + withSteps + ' 个）\n\n');
  if (options.run) {
    const selected = selectRun(parsed.runs, options.run);
    if (!selected) {
      io.err('找不到 run ' + options.run + '（可用前缀，且需唯一）\n');
      return 1;
    }
    io.out(formatRunReport(selected) + '\n\n' + '### 分段汇总（仅 run ' + selected.id + '）\n' + collectStats([selected]) + '\n');
    return 0;
  }
  io.out('### run 索引\n' + formatRunIndex(runs) + '\n\n');
  if (options.list) {
    io.out('### 分段汇总（全部 run）\n' + collectStats(runs) + '\n');
    return 0;
  }
  for (const run of runs) io.out('\n' + formatRunReport(run) + '\n');
  io.out('\n### 分段汇总（全部 run）\n' + collectStats(runs) + '\n');
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; },
    error => { process.stderr.write('measure-computer-run 失败: ' + (error && error.stack ? error.stack : String(error)) + '\n'); process.exitCode = 1; });
}

module.exports = { CAPTURE_KEYS, CAPTURE_BREAKDOWN_KEYS, LIVE_HEADER, USAGE, displayWidth, formatTable, parseTimestamp, splitLine, parseFields,
  msValue, classifyEntry, parseLogText, finalizeRun, mergeWaits, overlapMs, median, summarize, selectRun,
  formatRunReport, formatRunIndex, collectStats, cpuDeltaSeconds, cpuPercentOfMachine, parseSampleLine,
  formatLiveRow, buildSampleScript, parseArgs, main };
