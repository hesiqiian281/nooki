'use strict';

// 只读离线测量工具的单测：全部用合成日志，不读真实日志、不启动应用/引擎/python。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const measure = require('../scripts/measure-computer-run.cjs');

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'measure-computer-run.cjs');
const ORIGIN = Date.UTC(2026, 9, 20, 13, 31, 40, 0);

function stamp(offsetMs) {
  return new Date(ORIGIN + offsetMs).toISOString();
}

function diag(offsetMs, fields) {
  return stamp(offsetMs) + ' Computer diagnostic ' + JSON.stringify(Object.assign({ v: 1 }, fields));
}

function cap(offsetMs, body) {
  return stamp(offsetMs) + ' Computer capture timing ' + body;
}

const FULL_CAPTURE = 'sources=552ms; inspect=2ms; windowThumb=758ms; fallback=0ms; afterInspect=29ms; image=1578x1041; total=1401ms';

function parse(text) {
  const parsed = measure.parseLogText(text);
  return { parsed, runs: [...parsed.runs.values()] };
}

function ioStub(text) {
  const out = [];
  const err = [];
  return { out, err, io: { out: chunk => out.push(chunk), err: chunk => err.push(chunk), readFile: () => text } };
}

test('时间线分解：模型往返、工具动作、原生动作、抓图分段', () => {
  const text = [
    diag(0, { run: 'run1', event: 'task_start' }),
    diag(2, { run: 'run1', request: 'req1', event: 'tool_start', tool: 'computer_click' }),
    cap(7399, FULL_CAPTURE),
    diag(7402, { run: 'run1', request: 'req1', event: 'native_result', mode: 'execute', durationMs: 157, ok: 1 }),
    diag(10255, { run: 'run1', request: 'req1', event: 'tool_result', status: 'input_sent', durationMs: 2951 }),
    diag(11500, { run: 'run1', event: 'task_result', ok: 1, steps: 3 }),
  ].join('\n');
  const { runs } = parse(text);
  assert.equal(runs.length, 1);
  const run = runs[0];
  assert.equal(run.id, 'run1');
  assert.equal(run.steps.length, 1);
  const step = run.steps[0];
  assert.equal(step.tool, 'computer_click');
  assert.equal(step.request, 'req1');
  assert.equal(step.modelRoundTripMs, 2);
  assert.equal(step.toolDurationMs, 2951);
  assert.equal(step.nativeExecuteMs, 157);
  assert.equal(step.status, 'input_sent');
  assert.equal(step.maxGapMs, 7397);
  assert.equal(step.waitMs, 0);
  assert.equal(run.captures.length, 1);
  assert.deepEqual(step.captures[0].segments,
    { sources: 552, inspect: 2, windowThumb: 758, fallback: 0, afterInspect: 29, total: 1401 });
  assert.equal(step.captures[0].unaccountedMs, 60);
  assert.deepEqual(step.captures[0].image, { width: 1578, height: 1041 });
  assert.equal(run.taskResult.ok, true);
  assert.equal(run.taskResult.steps, 3);
  assert.equal(run.tailMs, 1245);
  const report = measure.formatRunReport(run);
  assert.match(report, /## run run1/);
  assert.match(report, /input_sent/);
  assert.match(report, /空档ms/);
  assert.match(report, /抓图分段/);
  assert.match(report, /1578x1041/);
});

test('抓图分段缺字段：记 null 与 missing，报告里渲染成 ?', () => {
  const entry = measure.classifyEntry(cap(0, 'sources=100ms; total=300ms; image=800x600'), 0);
  assert.equal(entry.kind, 'capture');
  assert.equal(entry.segments.sources, 100);
  assert.equal(entry.segments.total, 300);
  assert.equal(entry.segments.windowThumb, null);
  assert.deepEqual(entry.missing, ['inspect', 'windowThumb', 'fallback', 'afterInspect']);
  assert.equal(entry.unaccountedMs, null);
  assert.deepEqual(entry.image, { width: 800, height: 600 });

  const text = [
    diag(0, { run: 'run2', request: 'req2', event: 'tool_start', tool: 'computer_click' }),
    cap(500, 'sources=100ms; total=300ms; image=800x600'),
    diag(900, { run: 'run2', request: 'req2', event: 'tool_result', status: 'input_sent', durationMs: 400 }),
  ].join('\n');
  const report = measure.formatRunReport(parse(text).runs[0]);
  const row = report.split('\n').find(line => line.startsWith('1.1'));
  assert.ok(row, '抓图分段表里应有 1.1 行: ' + report);
  // 旧行没有拆分两列（fetch/enc），它们是缺字段而不是 0，所以是 ?；六个既有分段仍各占一格。
  assert.match(row, /\s100\s+\?\s+\?\s+\?\s+\?\s+\?\s+\?\s+300\s+-\s+800x600/);
  assert.deepEqual(entry.missingBreakdown, ['thumbFetch', 'thumbEncode']);
  assert.deepEqual(entry.breakdown, { thumbFetch: null, thumbEncode: null });
});

test('binding timing 与 capture timing 字段名重叠但不得混成一类', () => {
  const text = [
    diag(0, { run: 'run3', request: 'req3', event: 'tool_start', tool: 'computer_click' }),
    stamp(500) + ' Computer binding timing identity=15ms; lease=2ms; sources=0ms; reused=1; inspect=2ms; total=26ms',
    diag(900, { run: 'run3', request: 'req3', event: 'tool_result', status: 'input_sent', durationMs: 400 }),
  ].join('\n');
  const { parsed, runs } = parse(text);
  const bindings = parsed.entries.filter(entry => entry.kind === 'binding');
  assert.equal(bindings.length, 1);
  assert.equal(bindings[0].segments.sources, 0);
  assert.equal(bindings[0].segments.identity, 15);
  assert.equal(bindings[0].reused, 1);
  assert.equal(parsed.entries.filter(entry => entry.kind === 'capture').length, 0);
  assert.equal(runs[0].captures.length, 0);
  assert.equal(runs[0].bindings, 1);
  assert.equal(runs[0].steps[0].captures.length, 0);
});

test('解析容错：坏 JSON、截断行、无时间戳、空行、无关行都不抛异常', () => {
  const text = [
    '\uFEFF' + cap(0, FULL_CAPTURE),
    '',
    'not a log line at all',
    '2026-10-20T13:31:40.100Z Computer diagnostic {"v":1,"run":',
    '2026-10-20T13:31:40.200Z Computer diagnostic [1,2]',
    '2026-10-20T13:31:40.300Z Computer diagnostic {"event":123}',
    'Computer capture timing sources=abcms; total=xx',
    diag(400, { run: 'runner1', event: 'task_start' }),
    '2026-10-20T13:31:40.500Z Computer resume requested hasContext=1; alreadyWaiting=0; status=paused',
    '2026-10-20T13:31:40.600Z Computer step audit computer_click',
  ].join('\n');
  const { parsed, runs } = parse(text);
  assert.equal(parsed.malformed, 3);
  assert.equal(runs.length, 1);
  const unstamped = parsed.entries.filter(entry => entry.kind === 'capture' && entry.ts === null);
  assert.equal(unstamped.length, 1);
  assert.equal(unstamped[0].segments.total, null);
  assert.equal(unstamped[0].missing.length, 6);
  assert.equal(parsed.entries.filter(entry => entry.kind === 'resume').length, 1);
  assert.ok(parsed.entries.some(entry => entry.kind === 'other'));
  assert.ok(parsed.unscoped >= 1);
  assert.doesNotThrow(() => measure.parseLogText(null));
  assert.doesNotThrow(() => measure.parseLogText(undefined));
  assert.equal(measure.parseLogText(null).lines, 1);
});

test('run 过滤：唯一前缀命中，歧义或没匹配都返回 null', () => {
  const text = [
    diag(0, { run: 'aaaa11112222', request: 'reqa', event: 'tool_start', tool: 'computer_click' }),
    diag(1, { run: 'aaaa11112222', request: 'reqa', event: 'tool_result', status: 'input_sent', durationMs: 1 }),
    diag(2, { run: 'aaaa33334444', request: 'reqb', event: 'tool_start', tool: 'computer_click' }),
    diag(3, { run: 'aaaa33334444', request: 'reqb', event: 'tool_result', status: 'denied', durationMs: 1 }),
    diag(4, { run: 'bbbb55556666', request: 'reqc', event: 'tool_start', tool: 'computer_click' }),
  ].join('\n');
  const { parsed } = parse(text);
  assert.equal(parsed.runs.size, 3);
  assert.equal(measure.selectRun(parsed.runs, 'bbbb').id, 'bbbb55556666');
  assert.equal(measure.selectRun(parsed.runs, 'bbbb55556666').id, 'bbbb55556666');
  assert.equal(measure.selectRun(parsed.runs, 'aaaa'), null);
  assert.equal(measure.selectRun(parsed.runs, 'zzzz'), null);
  assert.equal(measure.selectRun(parsed.runs, null), null);
});

test('capture 行没有 run/request，按文件顺序继承上一条 diagnostic', () => {
  const text = [
    cap(0, FULL_CAPTURE),
    diag(100, { run: 'rrrr11112222', request: 'reqr', event: 'tool_start', tool: 'computer_click' }),
    cap(200, FULL_CAPTURE),
  ].join('\n');
  const { parsed, runs } = parse(text);
  assert.equal(parsed.unscoped, 1);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].captures.length, 1);
  assert.equal(runs[0].steps[0].captures.length, 1);
  assert.equal(runs[0].steps[0].captures[0].request, 'reqr');
});

test('live CSV 表头固定、行按 7 列输出、坏行丢弃', () => {
  assert.equal(measure.LIVE_HEADER, 'ts,pid,name,cpuSeconds,workingSetMB,handleCount,gdiObjects');
  const sample = measure.parseSampleLine('2026-10-20T13:31:40.498Z|1234|electron.exe|12.5|345.67|789|42');
  assert.deepEqual(sample, { ts: '2026-10-20T13:31:40.498Z', pid: 1234, name: 'electron.exe',
    cpuSeconds: 12.5, workingSetMB: 345.67, handleCount: 789, gdiObjects: 42 });
  const row = measure.formatLiveRow(sample);
  assert.equal(row, '2026-10-20T13:31:40.498Z,1234,electron.exe,12.500,345.7,789,42');
  assert.equal(row.split(',').length, 7);
  assert.equal(measure.formatLiveRow({ ts: 't', pid: 7, name: 'x.exe', cpuSeconds: 0, workingSetMB: 0,
    handleCount: 3, gdiObjects: Number.NaN }).split(',').length, 7);
  assert.equal(measure.parseSampleLine('2026-10-20T13:31:40.498Z|0|x.exe|1|2|3|4'), null);
  assert.equal(measure.parseSampleLine('ts|1234|x.exe|1|2|3'), null);
  assert.equal(measure.parseSampleLine('ts|abc|x.exe|1|2|3|4'), null);
  assert.equal(measure.parseSampleLine(undefined), null);
  const script = measure.buildSampleScript({ intervalMs: 1000, seconds: 2, pids: [7], name: 'electron' });
  assert.match(script, /\$ProgressPreference = 'SilentlyContinue'/);
  assert.match(script, /GetGuiResources/);
  assert.match(script, /\$ids = @\(7\)/);
});

test('CPU 增量换算：Δcpu 不为负，占整机按核数折算', () => {
  assert.equal(measure.cpuDeltaSeconds(10, 12.5), 2.5);
  assert.equal(measure.cpuDeltaSeconds(12.5, 10), 0);
  assert.equal(measure.cpuDeltaSeconds(Number.NaN, 1), null);
  assert.equal(measure.cpuPercentOfMachine(10, 11, 1000, 4), 25);
  assert.equal(measure.cpuPercentOfMachine(1, 3, 2000, 8), 12.5);
  assert.equal(measure.cpuPercentOfMachine(1, 3, 2000, 0), 100);
  assert.equal(measure.cpuPercentOfMachine(1, 3, 0, 4), null);
  assert.equal(measure.cpuPercentOfMachine(1, 2, Number.NaN, 4), null);
});

test('等待解析：paused 到下一次 resume，重叠窗口合并并识别确认类', () => {
  const text = [
    diag(0, { run: 'wwww11112222', event: 'task_start' }),
    diag(500, { run: 'wwww11112222', request: 'reqw', event: 'tool_start', tool: 'computer_click' }),
    diag(1000, { run: 'wwww11112222', event: 'pause_state', status: 'paused', reason: 'overlay_failed' }),
    diag(5000, { run: 'wwww11112222', event: 'pause_state', status: 'paused', reason: 'confirm_action_card' }),
    diag(9000, { run: 'wwww11112222', event: 'resume_check', ok: 1 }),
    diag(10000, { run: 'wwww11112222', request: 'reqw', event: 'tool_result', status: 'input_sent', durationMs: 9500 }),
  ].join('\n');
  const run = parse(text).runs[0];
  assert.equal(run.waits.length, 1);
  assert.equal(run.waits[0].startTs, ORIGIN + 1000);
  assert.equal(run.waits[0].endTs, ORIGIN + 9000);
  assert.equal(run.waits[0].durationMs, 8000);
  assert.equal(run.waits[0].kind, 'confirm');
  assert.deepEqual(run.waits[0].reasons, ['overlay_failed', 'confirm_action_card']);
  assert.equal(run.steps[0].waitMs, 8000);
  assert.equal(run.steps[0].maxGapMs, 4000);
  assert.match(measure.formatRunReport(run), /确认等待 8\.000s \(overlay_failed\+confirm_action_card\)/);

  // 没有 resume 行时，等待算到 run 结尾；纯暂停不记为确认类。
  const timedOut = parse([
    diag(0, { run: 'pppp11112222', event: 'pause_state', status: 'paused', reason: 'window_refresh' }),
    diag(4500, { run: 'pppp11112222', event: 'tool_start', tool: 'computer_click' }),
  ].join('\n')).runs[0];
  assert.equal(timedOut.waits[0].durationMs, 4500);
  assert.equal(timedOut.waits[0].kind, 'pause');
});

test('未完成的步骤：没有 tool_result 时不猜耗时', () => {
  const text = [
    diag(0, { run: 'uuuu11112222', event: 'task_start' }),
    diag(10, { run: 'uuuu11112222', request: 'requ', event: 'tool_start', tool: 'computer_type_text' }),
  ].join('\n');
  const run = parse(text).runs[0];
  assert.equal(run.steps.length, 1);
  assert.equal(run.steps[0].endTs, null);
  assert.equal(run.steps[0].maxGapMs, null);
  assert.equal(run.steps[0].toolDurationMs, null);
  assert.equal(run.tailMs, 0);
  assert.match(measure.formatRunReport(run), /未完成/);
});

test('汇总：中位数与最大值，空输入不出 NaN', () => {
  assert.deepEqual(measure.summarize([4, 1, 3, 2]), { count: 4, min: 1, median: 2.5, max: 4, mean: 2.5 });
  assert.deepEqual(measure.summarize([null, undefined, 'x']), { count: 0, min: null, median: null, max: null, mean: null });
  assert.equal(measure.median([5]), 5);
  assert.equal(measure.median([]), null);
  const text = [
    diag(0, { run: 'run9', request: 'req9', event: 'tool_start', tool: 'computer_click' }),
    cap(100, FULL_CAPTURE),
    cap(200, 'sources=318ms; inspect=2ms; windowThumb=814ms; fallback=0ms; afterInspect=35ms; total=1092ms'),
    diag(300, { run: 'run9', request: 'req9', event: 'tool_result', status: 'input_sent', durationMs: 300 }),
  ].join('\n');
  const table = measure.collectStats(parse(text).runs);
  assert.match(table, /windowThumb\s+2\s+758\s+786\s+814\s+786/);
  assert.match(table, /次数/);
  for (const line of table.split('\n')) assert.doesNotMatch(line, /\s+$/);
});

test('空日志：解析不抛异常，CLI 打印提示并返回 0', async () => {
  const parsed = measure.parseLogText('');
  assert.equal(parsed.entries.length, 0);
  assert.equal(parsed.runs.size, 0);
  assert.equal(parsed.malformed, 0);
  const { out, err, io } = ioStub('');
  assert.equal(await measure.main(['--log', 'empty.log'], io), 0);
  assert.match(out.join(''), /未找到可解析的 run/);
  assert.equal(err.join(''), '');

  const failing = { out: () => {}, err: () => {}, readFile: () => { throw new Error('ENOENT'); } };
  assert.equal(await measure.main(['--log', 'missing.log'], failing), 1);
});

test('CLI 参数：无参数与 --help 退出码 0，未知参数 2，--live 与 --log 互斥', async () => {
  const bare = ioStub('');
  assert.equal(await measure.main([], bare.io), 0);
  assert.match(bare.out.join(''), /用法:/);
  const help = ioStub('');
  assert.equal(await measure.main(['--help'], help.io), 0);
  assert.match(help.out.join(''), /--live/);
  const unknown = ioStub('');
  assert.equal(await measure.main(['--bogus'], unknown.io), 2);
  assert.match(unknown.err.join(''), /未知参数 --bogus/);
  const both = ioStub('');
  assert.equal(await measure.main(['--live', '--log', 'x.log'], both.io), 2);
  assert.match(both.err.join(''), /只能二选一/);

  const parsed = measure.parseArgs(['--live', '--interval', '1000', '--seconds', '5', '--pid', '12,34', '--pid', '56']);
  assert.equal(parsed.live, true);
  assert.equal(parsed.intervalMs, 1000);
  assert.equal(parsed.seconds, 5);
  assert.deepEqual(parsed.pids, [12, 34, 56]);
  assert.equal(parsed.errors.length, 0);
  assert.equal(measure.parseArgs(['--interval', '5']).errors.length, 1);
  assert.equal(measure.parseArgs(['--log']).errors.length, 1);

  const cli = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /用法:/);
  const cliHelp = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(cliHelp.status, 0);
});

test('字段与表格基础：ms 单位容错、CJK 宽度、null 渲染成 -', () => {
  const fields = measure.parseFields('sources=552ms; inspect=2; windowThumb = 758ms ; junk; total=abcms');
  assert.equal(measure.msValue(fields, 'sources'), 552);
  assert.equal(measure.msValue(fields, 'inspect'), 2);
  assert.equal(measure.msValue(fields, 'windowThumb'), 758);
  assert.equal(measure.msValue(fields, 'total'), null);
  assert.equal(measure.msValue(fields, 'missing'), null);
  assert.equal(measure.msValue({ a: '-5ms' }, 'a'), null);
  assert.equal(measure.msValue({ a: '552.5ms' }, 'a'), 552.5);
  assert.equal(measure.displayWidth('abc'), 3);
  assert.equal(measure.displayWidth('中文'), 4);
  const table = measure.formatTable(['名称', 'n'], [['中文', null]]);
  const lines = table.split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^--+  -$/);
  assert.equal(lines[2].split(/\s{2,}/)[1], '-');
  for (const line of lines) assert.doesNotMatch(line, /\s+$/);
  assert.equal(measure.parseTimestamp('2026-10-20T13:33:08.650Z'), Date.UTC(2026, 9, 20, 13, 33, 8, 650));
  assert.equal(measure.parseTimestamp('2026-10-20T13:33:08Z'), Date.UTC(2026, 9, 20, 13, 33, 8, 0));
  assert.equal(measure.parseTimestamp('10-20 21:03:23'), null);
});

test('抓图拆分：thumbFetch/thumbEncode 解析、进表、进汇总，旧行两列是 ? 不是 0', () => {
  const NEW_CAPTURE = 'sources=497ms; inspect=4ms; windowThumb=936ms; thumbFetch=902ms; thumbEncode=34ms;'
    + ' fallback=0ms; afterInspect=50ms; image=1575x1049; total=1529ms';
  const entry = measure.classifyEntry(cap(0, NEW_CAPTURE), 0);
  assert.equal(entry.kind, 'capture');
  assert.deepEqual(entry.breakdown, { thumbFetch: 902, thumbEncode: 34 });
  assert.deepEqual(entry.missingBreakdown, []);
  // 拆分只是 windowThumb 的细分：六个既有分段与「余」的算法一个字都不改。
  assert.equal(entry.segments.windowThumb, 936);
  assert.deepEqual(entry.missing, []);
  assert.equal(entry.unaccountedMs, 1529 - (497 + 4 + 936 + 0 + 50));

  const text = [
    diag(0, { run: 'runT', request: 'reqT', event: 'tool_start', tool: 'computer_click' }),
    cap(100, NEW_CAPTURE),
    cap(200, FULL_CAPTURE),
    diag(300, { run: 'runT', request: 'reqT', event: 'tool_result', status: 'input_sent', durationMs: 300 }),
  ].join('\n');
  const run = parse(text).runs[0];
  const report = measure.formatRunReport(run);
  assert.match(report, /fetch\s+enc/);
  const rows = report.split('\n').filter(line => line.startsWith('1.'));
  const newRow = rows.find(line => line.includes('1575x1049'));
  const legacyRow = rows.find(line => line.includes('1578x1041'));
  assert.match(newRow, /\s936\s+902\s+34\s+0\s+50\s+1529\s+42\s+1575x1049$/);
  assert.match(legacyRow, /\s758\s+\?\s+\?\s+0\s+29\s+1401\s+60\s+1578x1041$/);
  const table = measure.collectStats([run]);
  // 汇总只统计真有名数的行：旧行不参与，也不会把 null 当成 0 拉低最小值。
  assert.match(table, /thumbFetch\(拆\)\s+1\s+902\s+902\s+902\s+902/);
  assert.match(table, /thumbEncode\(拆\)\s+1\s+34\s+34\s+34\s+34/);
});

test('拆分段容错：半拆、坏值、负数一律记 null 并进 missingBreakdown', () => {
  const half = measure.classifyEntry(cap(0, 'sources=497ms; inspect=4ms; windowThumb=936ms; thumbFetch=714ms;'
    + ' fallback=0ms; afterInspect=50ms; total=1529ms'), 0);
  assert.deepEqual(half.breakdown, { thumbFetch: 714, thumbEncode: null });
  assert.deepEqual(half.missingBreakdown, ['thumbEncode']);
  assert.deepEqual(half.missing, [], '六个既有分段全在，不许因为新段缺字段就把旧行判成缺字段');
  assert.equal(half.unaccountedMs, 1529 - (497 + 4 + 936 + 0 + 50));

  const broken = measure.classifyEntry(cap(0, 'sources=497ms; inspect=4ms; windowThumb=936ms; thumbFetch=abcms;'
    + ' thumbEncode=-5ms; fallback=0ms; afterInspect=50ms; total=1529ms'), 1);
  assert.deepEqual(broken.breakdown, { thumbFetch: null, thumbEncode: null });
  assert.deepEqual(broken.missingBreakdown, ['thumbFetch', 'thumbEncode']);

  const summary = measure.collectStats([{ captures: [half, broken], steps: [], waits: [] }]);
  for (const line of summary.split('\n')) assert.doesNotMatch(line, /\s+$/);
  assert.match(summary, /未归类ms\s+2\s+42\s+42\s+42\s+42/);
});
