'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isWindowControlPoint, pointerIssuedDiagnostic, observationFailureDiagnostic } = require('./computer-pointer-safety');
const { mapNormalizedPoint } = require('./computer-geometry');

test('caption guard uses physical whole-window geometry across DPI and negative monitors', () => {
  for (const dpi of [96, 120, 144, 192]) for (const x of [-1800, 0, 2400]) {
    const binding = { dpi, windowRect: { x, y: -40, width: 800, height: 600 } };
    for (const tool of ['computer_click', 'computer_double_click', 'computer_drag', 'computer_type_text']) {
      assert.equal(isWindowControlPoint(tool, { screenX: x + 790, screenY: -30 }, binding), true);
      assert.equal(isWindowControlPoint(tool, { screenX: x + 400, screenY: 0 }, binding), false);
      assert.equal(isWindowControlPoint(tool, { screenX: x + 790, screenY: 200 }, binding), false);
      assert.equal(isWindowControlPoint(tool, { screenX: x + 800, screenY: -30 }, binding), false);
    }
    assert.equal(isWindowControlPoint('computer_scroll', { screenX: x + 790, screenY: -30 }, binding), false);
  }
});

test('zoom top-right in body is not a window caption; a zoomed caption remains protected', () => {
  const binding = { dpi: 144, windowRect: { x: -1000, y: 0, width: 900, height: 700 } };
  const client = binding.windowRect;
  for (const [screenRect, expected] of [[{ x: -700, y: 300, width: 300, height: 150 }, false],
    [{ x: -200, y: 5, width: 80, height: 40 }, true]]) {
    const point = mapNormalizedPoint({ kind: 'zoom', imageWidth: 1100, imageHeight: 550, screenRect }, 950, 100, client);
    assert.equal(isWindowControlPoint('computer_click', point, binding), expected);
  }
});

test('caption heuristic is bounded on small windows and rejects invalid data without widening scope', () => {
  const binding = { dpi: 96, windowRect: { x: 0, y: 0, width: 90, height: 60 } };
  assert.equal(isWindowControlPoint('computer_click', { screenX: 85, screenY: 3 }, binding), true);
  assert.equal(isWindowControlPoint('computer_click', { screenX: 45, screenY: 20 }, binding), false);
  for (const dpi of [NaN, Infinity, -1, 1, 900]) assert.equal(isWindowControlPoint('computer_click', { screenX: 85, screenY: 3 }, { ...binding, dpi }), false);
});

test('pointer diagnostic is bounded numeric evidence and never serializes untrusted strings', () => {
  const secret = 'PRIVATE title/chat/task';
  const value = pointerIssuedDiagnostic('computer_drag', { start_x: 12, start_y: 300, end_x: 400, end_y: 600, text: secret },
    { start: { screenX: -100, screenY: 20 }, end: { screenX: 10, screenY: 200 }, label: secret },
    { kind: secret, imageWidth: 1100, imageHeight: Infinity, screenRect: { x: 0, y: 0, width: 500, height: 300 } },
    { title: secret, dpi: 144 });
  assert.match(value, /view=unknown; norm=12,300>400,600; image=1100,\?/);
  assert.match(value, /screen=-100,20>10,200/); assert.doesNotMatch(value, /PRIVATE|Infinity/); assert(value.length < 500);
  assert.equal(pointerIssuedDiagnostic(secret, {}, {}, {}, {}), '');
});

test('post-input failures log only recognized finite reasons', () => {
  assert.equal(observationFailureDiagnostic({ status: 'target_closed' }), 'target_closed');
  assert.equal(observationFailureDiagnostic({ status: 'failed', error: 'timeout' }), 'timeout');
  assert.equal(observationFailureDiagnostic({ error: 'PRIVATE message' }), 'observation_unknown');
});

test('visible control centers map within pixel quantization across image scale, cropped views and negative monitors', () => {
  for (const dpi of [96, 120, 144, 192]) for (const origin of [-1920, 0, 2560]) for (const zoom of [false, true]) {
    const scale = dpi / 96;
    const client = { x: origin, y: -300, width: 800 * scale, height: 600 * scale };
    const view = zoom ? { x: client.x + Math.round(client.width / 4), y: client.y + Math.round(client.height / 3),
      width: Math.round(client.width / 3), height: Math.round(client.height / 3) } : client;
    const mapping = { imageWidth: zoom ? 1100 : 900, imageHeight: zoom ? 825 : 675, screenRect: view };
    for (const [x, y] of [[100, 100], [350, 720], [500, 500], [910, 875]]) {
      const point = mapNormalizedPoint(mapping, x, y, client);
      const expectedX = view.x + x * (view.width - 1) / 1000;
      const expectedY = view.y + y * (view.height - 1) / 1000;
      assert(point);
      assert(Math.abs(point.screenX - expectedX) <= 0.5 + (view.width - 1) / (mapping.imageWidth - 1) / 2);
      assert(Math.abs(point.screenY - expectedY) <= 0.5 + (view.height - 1) / (mapping.imageHeight - 1) / 2);
    }
  }
});
