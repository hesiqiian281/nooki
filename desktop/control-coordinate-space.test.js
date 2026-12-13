'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { publicReadOnlySnapshot } = require('./tool-dispatcher');
const { resolveCaptureMapping, mapNormalizedPoint } = require('./computer-geometry');
const windowRect = { x: -900, y: 100, width: 800, height: 600 };
const clientRect = { x: -892, y: 132, width: 784, height: 560 };
test('UIA centres round-trip in cropped and uncropped observation space, including negative screen coordinates', () => {
  for (const image of [windowRect, clientRect]) {
    const mapping = resolveCaptureMapping({ imageWidth: image.width, imageHeight: image.height, windowRect, clientRect });
    const summary = publicReadOnlySnapshot({ window: {}, elements: [{ ref: 1,
      controlType: 'ControlType.Button', rect: { x: -520, y: 380, width: 40, height: 40 } }] }, '', clientRect, mapping.screenRect);
    const element = summary.elements[0], point = mapNormalizedPoint(mapping, element.norm_x, element.norm_y, clientRect);
    assert.ok(Math.abs(point.screenX - (-500)) <= 1);
    assert.ok(Math.abs(point.screenY - 400) <= 1);
  }
});
test('unknown image mapping, outside centres and invalid rectangles have no coordinate suggestion', () => {
  const snapshot = { window: {}, elements: [
    { rect: { x: -1000, y: 0, width: 20, height: 20 } },
    { rect: { x: -520, y: 380, width: -40, height: 40 } },
    { rect: { x: -520, y: 380, width: 40, height: 40 } },
  ] };
  const summary = publicReadOnlySnapshot(snapshot, '', clientRect, clientRect);
  assert.equal('norm_x' in summary.elements[0], false);
  assert.equal('norm_x' in summary.elements[1], false);
  assert.equal('norm_x' in summary.elements[2], true);
  assert.ok(publicReadOnlySnapshot(snapshot, '', clientRect, null).elements.every(row => !('norm_x' in row)));
});
