'use strict';

// 双屏/DPI 矩阵要求每一次抓图都留下「哪个缩放、哪个映射基准、窗口落在哪个显示器」的硬证据。
// 只靠拒绝时的 geometry diagnostic 是不够的：顺利跑完的 run 一条都没有，矩阵表里 DPI
// 只能写「未知」。这里钉住新增的五个字段，并钉住日志分析器仍读得懂这条变长的行。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// 抓图那段（含 'Computer capture timing' 日志与 rectSpan）已搬到 desktop/computer-window-capture.js。
const captureSource = fs.readFileSync(path.join(__dirname, 'computer-window-capture.js'), 'utf8');
const { classifyEntry } = require('../scripts/measure-computer-run.cjs');

function captureLogBlock() {
  const at = captureSource.indexOf("log('Computer capture timing'");
  assert.ok(at > 0, '抓图模块里应当仍然发出 Computer capture timing');
  const end = captureSource.indexOf(');', captureSource.indexOf("+ 'ms'", at));
  return captureSource.slice(at, end + 2);
}

test('抓图那行带上缩放、映射基准与两个矩形', () => {
  const block = captureLogBlock();
  const fragments = [
    "'; dpi=' + guardedBinding.dpi",
    "'; view=' + (mapping && mapping.kind",
    "'; scale=' + (mapping ? Math.round(mapping.scaleX * 10000)",
    "'; window=' + rectSpan(guardedBinding.windowRect)",
    "'; client=' + rectSpan(guardedBinding.clientRect)",
  ];
  for (const fragment of fragments) assert.ok(block.includes(fragment), '抓图日志缺少：' + fragment);
});

test('矩形拼法必须是函数内局部的，不许依赖模块级 helper', () => {
  const helperAt = captureSource.indexOf('const rectSpan = (rect) =>');
  assert.ok(helperAt > 0, '矩形拼法要在抓图函数内定义');
  const span = captureSource.slice(helperAt, captureSource.indexOf(');', captureSource.indexOf("+ '; client='", helperAt)) + 2);
  assert.ok(span.includes("log('Computer capture timing'"), '矩形拼法要紧挨着那行日志');
  assert.ok(!span.includes('computerRectText('), '抓图函数自带矩形拼法，别依赖模块级 helper');
});

test('新增字段之后，日志分析器仍然认得出这是抓图那行', () => {
  const line = '2026-10-22T05:03:08.900Z Computer capture timing sources=376ms; inspect=4ms; windowThumb=720ms;'
    + ' fallback=0ms; afterInspect=31ms; image=1578x1009; total=1170ms; dpi=168; view=client;'
    + ' scale=11123/11124; window=3068,357 1783x1136; client=3080,357 1759x1124';
  const entry = classifyEntry(line, 0);
  assert.ok(entry, '这一行不该再被当成不可解析');
  assert.strictEqual(entry.kind, 'capture');
  assert.strictEqual(entry.segments.total, 1170);
  assert.strictEqual(entry.segments.windowThumb, 720);
  assert.deepStrictEqual(entry.image, { width: 1578, height: 1009 });
  assert.strictEqual(entry.missing.length, 0, '六个计时字段一个都不许丢');
  assert.strictEqual(entry.unaccountedMs, 1170 - (376 + 4 + 720 + 0 + 31));
});

test('没有新增字段的旧日志行也照样解析（前向兼容）', () => {
  const legacy = '2026-10-20T09:22:33.694Z Computer capture timing sources=294ms; inspect=2ms; windowThumb=615ms;'
    + ' fallback=0ms; afterInspect=26ms; image=1497x985; total=1006ms';
  const entry = classifyEntry(legacy, 1);
  assert.strictEqual(entry.kind, 'capture');
  assert.strictEqual(entry.segments.total, 1006);
  assert.deepStrictEqual(entry.image, { width: 1497, height: 985 });
});

// 真机 run c5af33d8d81d：windowThumb 936~991ms 是最大头，但这一行分不清是 getSources 往返慢
// 还是缩略图编码慢。拆成 thumbFetch / thumbEncode 两段之后，两种日志都要读得出来。
test('缩略图分段拆开后：新行读出 thumbFetch 与 thumbEncode，旧行两段是 null', () => {
  const line = '2026-10-23T07:11:02.480Z Computer capture timing sources=497ms; inspect=4ms; windowThumb=936ms;'
    + ' thumbFetch=902ms; thumbEncode=34ms; fallback=0ms; afterInspect=50ms; image=1575x1049; total=1529ms;'
    + ' dpi=96; view=client; scale=15625/15633; window=118,92 1600x1000; client=126,123 1584x955';
  const entry = classifyEntry(line, 0);
  assert.ok(entry, '带拆分字段的行仍然是抓图那行');
  assert.strictEqual(entry.kind, 'capture');
  assert.deepStrictEqual(entry.breakdown, { thumbFetch: 902, thumbEncode: 34 });
  assert.deepStrictEqual(entry.missingBreakdown, []);
  // windowThumb 仍是缩略图这一段的总额，等于两段之和；六个既有计时字段一个都不许丢。
  assert.strictEqual(entry.segments.windowThumb, 936);
  assert.strictEqual(entry.breakdown.thumbFetch + entry.breakdown.thumbEncode, entry.segments.windowThumb);
  assert.deepStrictEqual(entry.missing, []);
  assert.strictEqual(entry.unaccountedMs, 1529 - (497 + 4 + 936 + 0 + 50));
  assert.deepStrictEqual(entry.image, { width: 1575, height: 1049 });

  const legacy = '2026-10-20T09:22:33.694Z Computer capture timing sources=294ms; inspect=2ms; windowThumb=615ms;'
    + ' fallback=0ms; afterInspect=26ms; image=1497x985; total=1006ms';
  const old = classifyEntry(legacy, 1);
  assert.deepStrictEqual(old.breakdown, { thumbFetch: null, thumbEncode: null }, '旧日志没有拆分，不许补 0');
  assert.deepStrictEqual(old.missingBreakdown, ['thumbFetch', 'thumbEncode']);
  assert.strictEqual(old.segments.windowThumb, 615);
  assert.deepStrictEqual(old.missing, []);
});

test('拆分只加计时：两段在 windowThumb 之后 fallback 之前，拍照参数一个都不动', () => {
  const block = captureLogBlock();
  const thumbAt = block.indexOf("windowThumb=' + timing.windowThumb");
  const fetchAt = block.indexOf("thumbFetch=' + timing.thumbFetch");
  const encodeAt = block.indexOf("thumbEncode=' + timing.thumbEncode");
  const fallbackAt = block.indexOf("fallback=' + timing.fallback");
  assert.ok(thumbAt > 0 && fetchAt > thumbAt && encodeAt > fetchAt && fallbackAt > encodeAt,
    '字段顺序必须是 windowThumb -> thumbFetch -> thumbEncode -> fallback');
  assert.ok(captureSource.includes('timing.thumbFetch = clock() - thumbStarted;'), 'fetch 段必须只包住 getSources');
  assert.ok(captureSource.includes('timing.thumbEncode = clock() - encodeStarted;'), 'encode 段必须只包住编码/缩放');
  assert.ok(captureSource.includes('timing.windowThumb = timing.thumbFetch + timing.thumbEncode;'),
    'windowThumb 变成两段之和，不再是「只算 getSources」');
  // 这一轮只许「看得见」：缩略图尺寸、skipThumbnail 判定与编码调用点都不许动。
  assert.ok(captureSource.includes('thumbnailSize: skipThumbnail ? { width: 0, height: 0 } : { width: 1600, height: 1200 }'));
  assert.ok(captureSource.includes('const skipThumbnail = probe || knownEmptyThumb;'));
  assert.ok(captureSource.includes('deps.encodeComputerObservation(capturedSource.thumbnail,'));
});
