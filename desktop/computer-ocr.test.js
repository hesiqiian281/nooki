'use strict';
const { sliceFromAfter } = require('../scripts/test-slice.cjs');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ocr = require('./computer-ocr');

// Verbatim shape of a real helper run on a WeChat window picture (1790x1189), including the
// PowerShell noise the helper prints before its one JSON line.
const NOISE = [
  '',
  'Handles  NPM(K)    PM(K)      WS(K)     CPU(s)     Id  SI ProcessName',
  '---',
].join('\r\n');
const FOUND = { ok: true, status: 'text_found', rule: 'exact', matches: 1, lines: 37,
  engine: 'zh-Hans-CN', ms: 162, imageWidth: 1790, imageHeight: 1189,
  box: { left: 219, top: 658, width: 122, height: 24, centerX: 280, centerY: 670 } };
const stdoutOf = value => NOISE + '\r\n' + JSON.stringify(value);
const MAPPING = Object.freeze({ kind: 'client', imageWidth: 1790, imageHeight: 1189,
  screenRect: Object.freeze({ x: 3358, y: 512, width: 1790, height: 1189 }) });
const CLIENT = Object.freeze({ x: 3358, y: 512, width: 1790, height: 1189 });
const PICTURE = 'data:image/png;base64,' + Buffer.alloc(96, 65).toString('base64');

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-ocr-test-'));
  test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the OS will get it */ } });
  return dir;
}

test('the helper output is read through PowerShell noise, keeping only the matched box', () => {
  const result = ocr.parseOcrResult(stdoutOf(FOUND));
  assert.equal(result.ok, true);
  assert.equal(result.status, 'text_found');
  assert.equal(result.rule, 'exact');
  assert.deepEqual(result.box, FOUND.box);
  assert.equal(result.imageWidth, 1790);
  assert.equal(result.lines, 37);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.box), true);
});

test('a recognised line is never echoed back as the label that was searched for', () => {
  // The helper only ever reports geometry and counters. A shape that carries the words, or any
  // extra field, is not a helper answer this process is willing to pass on.
  const leaky = ocr.parseOcrResult(stdoutOf({ ...FOUND, text: '文件传输助手', label: '文件传输助手' }));
  assert.equal('text' in leaky, false);
  assert.equal('label' in leaky, false);
  assert.equal(ocr.describeOcrResult(leaky).includes('文件传输助手'), false);
});

test('a box that cannot belong to the picture is refused instead of projected', () => {
  const cases = [
    ['right edge past the image', { ...FOUND, box: { ...FOUND.box, left: 1700, width: 200 } }],
    ['bottom edge past the image', { ...FOUND, box: { ...FOUND.box, top: 1180, height: 40 } }],
    ['fractional centre', { ...FOUND, box: { ...FOUND.box, centerX: 280.5 } }],
    ['empty picture', { ...FOUND, imageWidth: 1 }],
    ['unknown status', { ...FOUND, status: 'text_scanned' }],
    ['ok is not a boolean', { ...FOUND, ok: 'true' }],
    ['no box while claiming a hit', { ...FOUND, box: null }],
  ];
  for (const [label, value] of cases) {
    assert.equal(ocr.parseOcrResult(stdoutOf(value)), null, label);
  }
  assert.equal(ocr.parseOcrResult(''), null);
  assert.equal(ocr.parseOcrResult('not json at all'), null);
  // A miss is a valid answer: it carries no box and must still be readable.
  const miss = ocr.parseOcrResult(stdoutOf({ ...FOUND, ok: false, status: 'text_missing', rule: 'none', matches: 0, box: null }));
  assert.equal(miss.status, 'text_missing');
  assert.equal(miss.box, null);
});

test('the matched box projects onto the screen through the same mapping as a click', () => {
  const result = ocr.parseOcrResult(stdoutOf(FOUND));
  assert.deepEqual(ocr.ocrScreenPoint(result, MAPPING, CLIENT),
    { imageX: 281, imageY: 670, screenX: 3639, screenY: 1182 });
  // One pixel of disagreement in either dimension means a different frame was read.
  assert.equal(ocr.ocrScreenPoint(result, { ...MAPPING, imageWidth: 1578 }, CLIENT), null);
  assert.equal(ocr.ocrScreenPoint(result, { ...MAPPING, imageHeight: 1009 }, CLIENT), null);
  // A point outside the client area is outside what can be clicked.
  assert.equal(ocr.ocrScreenPoint(result, MAPPING, { x: 0, y: 0, width: 100, height: 100 }), null);
  assert.equal(ocr.ocrScreenPoint(null, MAPPING, CLIENT), null);
  assert.equal(ocr.ocrScreenPoint({ ...result, ok: false }, MAPPING, CLIENT), null);
});

test('the diagnostic line carries counters and coordinates, never the words', () => {
  const described = ocr.describeOcrResult(ocr.parseOcrResult(stdoutOf(FOUND)));
  assert.equal(described,
    'status=text_found; rule=exact; matches=1; lines=37; ms=162; engine=zh-Hans-CN; image=1790x1189; box=219,658 122x24');
  assert.equal(/[^\x20-\x7e]/.test(described), false);
  assert.equal(ocr.describeOcrResult(null), 'status=null');
});

test('a found label comes back as a screen point, and the temporary picture is removed', async () => {
  const dir = tempDir();
  let seen = null;
  const reading = await ocr.findTextPoint({ dataUrl: PICTURE, text: '登山小分队', mapping: MAPPING,
    clientRect: CLIENT, tempDir: dir, runScript: ({ imagePath, text }) => {
      seen = { imagePath, text, existed: fs.existsSync(imagePath), bytes: fs.readFileSync(imagePath).length };
      return stdoutOf(FOUND);
    } });
  assert.equal(reading.ok, true);
  assert.equal(reading.status, 'text_found');
  assert.deepEqual(reading.point, { imageX: 281, imageY: 670, screenX: 3639, screenY: 1182 });
  assert.equal(seen.text, '登山小分队');
  assert.equal(seen.existed, true);
  assert.equal(seen.bytes, 96);
  assert.match(path.basename(seen.imagePath), /^whale-ocr-\d+-\d+\.png$/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a miss, a broken helper and a picture the mapping does not describe all end as no point', async () => {
  const dir = tempDir();
  const run = stdout => async options => ocr.findTextPoint({ ...options, tempDir: dir });
  const call = (runScript, extra = {}) => ocr.findTextPoint({ dataUrl: PICTURE, text: '文件传输助手',
    mapping: MAPPING, clientRect: CLIENT, tempDir: dir, runScript, ...extra });

  const missing = await call(() => stdoutOf({ ...FOUND, ok: false, status: 'text_missing', rule: 'none', matches: 0, box: null }));
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'text_missing');
  assert.equal(missing.point, null);

  const broken = await call(() => { throw Error('powershell is not installed'); });
  assert.equal(broken.ok, false);
  assert.equal(broken.status, 'ocr_unavailable');
  assert.match(broken.error, /powershell is not installed/);

  const garbage = await call(() => 'not json');
  assert.equal(garbage.status, 'ocr_unreadable');

  // The helper read another frame: its box describes pixels this mapping knows nothing about.
  const offFrame = await call(() => stdoutOf({ ...FOUND, imageWidth: 1578, imageHeight: 1009,
    box: { ...FOUND.box, left: 100, top: 100, width: 60, height: 20, centerX: 130, centerY: 110 } }),
  { mapping: MAPPING });
  assert.equal(offFrame.status, 'ocr_off_frame');
  assert.equal(offFrame.point, null);

  // Nothing may be read at all when there is no picture to read.
  let ran = 0;
  const nothing = await ocr.findTextPoint({ dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(200),
    text: '文件传输助手', mapping: MAPPING, clientRect: CLIENT, tempDir: dir, runScript: () => { ran++; return stdoutOf(FOUND); } });
  assert.equal(nothing.status, 'no_picture');
  assert.equal(ran, 0);
  assert.equal((await call(() => stdoutOf(FOUND), { text: '   ' })).status, 'no_picture');
  assert.equal((await call(() => stdoutOf(FOUND), { text: 'x'.repeat(81) })).status, 'no_picture');
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('the helper is a one-shot script that prints one JSON line and never echoes the words', () => {
  const script = fs.readFileSync(path.join(__dirname, 'windows-ocr.ps1'), 'utf8');
  assert.equal(script.includes('TryCreateFromLanguage'), true);
  assert.equal(script.includes('zh-Hans-CN'), true);
  // PowerShell 5.1 has no WinRT await; the AsTask bridge is built through reflection.
  assert.equal(script.includes("[char]0x60"), true);
  assert.equal(script.includes('StringComparison]::OrdinalIgnoreCase'), true);
  // The one place that turns a value into stdout, and the only JSON serialisation in the file.
  assert.equal((script.match(/ConvertTo-Json/gu) || []).length, 1);
  assert.equal(script.includes('ConvertTo-Json -Compress'), true);
  assert.equal(/Write-Output[^\n]*\.Text/u.test(script), false);
  assert.equal(/\$\w+\s*=\s*\$\(?\$line\.Text/iu
    .test(script.split('$match = Select-OcrTextMatch')[1] || ''), false);
  // What the file emits is the matched box and counters - the label is only compared, never sent.
  const emitted = sliceFromAfter(script, '$match = Select-OcrTextMatch', 'Write-OcrResult @{');
  assert.equal(/\bkey\s*=/.test(emitted), false);
  assert.equal(/\btext\s*=/i.test(emitted), false);
});
