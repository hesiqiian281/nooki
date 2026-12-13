'use strict';

// The worker-result normalizer is the only gate between the helper's JSON and everything the caller
// may act on. For refusals it used to whitelist ok/status/uncertain/error, which silently dropped the
// measurements a refusal carried: named candidates, how the scan went, the name of the control that
// covered a point. A refusal the model cannot act on is a dead end (2026-10-22 run ba4f985d4b2a:
// "several controls have this name" arrived with zero coordinates, so the model had nothing to click),
// so these tests pin the pass-through itself rather than one caller of it.

const test = require('node:test');
const assert = require('node:assert');

const diagnostics = require('./computer-diagnostics');
const { createComputerInputSupport } = require('./computer-input-support');

// 助手结果归一化已搬进 desktop/computer-input-support.js（批次 4 第二十三刀）。
// 不再切 main.js 源码：main.js 里那段声明和它的切片锚点都已在搬家时删掉，
// 现在用模块实现的同一个函数来钉这些行为。
const normalize = createComputerInputSupport({
  normalizeNativeTextDiagnostic: diagnostics.normalizeNativeTextDiagnostic,
  normalizeNativeTargetDiagnostic: diagnostics.normalizeNativeTargetDiagnostic,
}).normalizeComputerInputWorkerResult;
const plain = value => JSON.parse(JSON.stringify(value));

test('a refusal keeps every measurement the helper sent with it', () => {
  const measured = {
    ok: false,
    status: 'rejected',
    uncertain: false,
    error: 'named_target_ambiguous',
    namedScan: 'complete',
    namedScanErrors: 0,
    namedCandidates: [{ label: '文件传输助手', controlType: 'ControlType.ListItem', x: 640, y: 480 }],
    refScan: 'runtime_unmatched',
    foundControlType: 'ControlType.Edit',
    obscuredBy: 'Pane',
    geometry: { requestedX: 10, requestedY: 20 },
  };
  const result = plain(normalize(measured, false));
  assert.equal(result.ok, false);
  assert.equal(result.error, 'named_target_ambiguous');
  assert.equal(result.uncertain, false);
  assert.equal(JSON.stringify(result.namedCandidates), JSON.stringify(measured.namedCandidates));
  assert.equal(result.namedScan, 'complete');
  assert.equal(result.namedScanErrors, 0);
  assert.equal(result.refScan, 'runtime_unmatched');
  assert.equal(result.foundControlType, 'ControlType.Edit');
  assert.equal(result.obscuredBy, 'Pane');
  assert.equal(result.geometry.requestedX, 10);
});

test('a refusal without measurements invents none of them', () => {
  const result = normalize({ ok: false, status: 'rejected', error: 'target_not_foreground' }, false);
  assert.equal(JSON.stringify(Object.keys(result).sort()),
    JSON.stringify(['error', 'ok', 'status', 'uncertain']));
  assert.equal(result.uncertain, false);
});

test('evidence of the wrong shape is dropped instead of forwarded', () => {
  const result = normalize({
    ok: false,
    status: 'rejected',
    error: 'named_target_ambiguous',
    namedCandidates: 'nope',
    namedScan: 7,
    namedScanErrors: 1.5,
    namedScanTruncated: 'yes',
    refScan: {},
    obscuredBy: 5,
    foundControlType: ['ControlType.Edit'],
    evil: 'x',
  }, false);
  const keys = Object.keys(result);
  for (const key of ['namedCandidates', 'namedScan', 'namedScanErrors', 'namedScanTruncated',
    'refScan', 'obscuredBy', 'foundControlType', 'evil']) {
    assert.equal(keys.includes(key), false, key + ' must not be forwarded');
  }
});

test('a truncated scan is still reported as truncated', () => {
  const result = normalize({ ok: false, status: 'rejected', error: 'named_target_missing',
    namedScanTruncated: true, namedScan: 'incomplete' }, false);
  assert.equal(result.namedScanTruncated, true);
  assert.equal(result.namedScan, 'incomplete');
});

test('a response that is not a receipt is turned into one, never trusted', () => {
  const notAnObject = normalize(null, true);
  assert.equal(notAnObject.ok, false);
  assert.equal(notAnObject.status, 'uncertain');
  assert.equal(notAnObject.uncertain, true);
  const wrongShape = normalize({ ok: 'yes' }, false);
  assert.equal(wrongShape.status, 'invalid_result');
  assert.equal(wrongShape.uncertain, false);
});

test('a successful receipt keeps its own fields untouched', () => {
  const result = normalize({ ok: true, status: 'input_sent', pointerIssued: false, outcome: 'not_issued' }, true);
  assert.equal(result.ok, true);
  assert.equal(result.pointerIssued, false);
  assert.equal(result.outcome, 'not_issued');
  assert.equal(Object.keys(result).includes('textDiagnostic'), false);
});
