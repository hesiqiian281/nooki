'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { mapComputerInputAction } = require('./computer-action');
const { normalizeNativeGeometry } = require('./computer-geometry-diagnostics');

const mapping = {
  kind: 'client', imageWidth: 1000, imageHeight: 500,
  screenRect: { x: -1500, y: 100, width: 1000, height: 500 },
};
const clientRect = { x: -1500, y: 100, width: 1000, height: 500 };
const geometry = {
  windowRect: { x: -1510, y: 70, width: 1020, height: 550 },
  clientRect, dpi: 144,
};

test('model fields cannot inject host-only blank-field permission or native identity into mapped text actions', () => {
  const action = mapComputerInputAction('computer_type_text', { x: 500, y: 500, text: 'ordinary draft',
    allowUnlabelledText: true, expectedTargets: [{ runtimeId: [42, 7] }], inputMarker: 123,
    useConfirmedFocus: true, confirmedFocusExpiresAtMs: Date.now() + 10000 }, mapping, clientRect, geometry);
  assert.equal(action.text, 'ordinary draft');
  for (const key of ['allowUnlabelledText', 'expectedTargets', 'inputMarker', 'useConfirmedFocus', 'confirmedFocusExpiresAtMs']) assert.equal(Object.hasOwn(action, key), false);
});

test('maps a normalized point against the frozen image and carries host geometry into the action', () => {
  const action = mapComputerInputAction('computer_click', { x: 500, y: 500 }, mapping, clientRect, geometry);
  assert.deepEqual(action.point, { imageX: 500, imageY: 250, screenX: -1000, screenY: 350 });
  assert.equal(action.expectedDpi, 144);
  assert.deepEqual(action.expectedWindowRect, geometry.windowRect);
});

test('maps all drag points inside the same client and rejects frame, out-of-range, and malformed actions', () => {
  assert.equal(mapComputerInputAction('computer_click', { x: 1001, y: 200 }, mapping, clientRect, geometry), null);
  assert.ok(mapComputerInputAction('computer_click', { x: 0, y: 0 }, mapping, clientRect, geometry));
  const insetClient = { x: -1490, y: 120, width: 980, height: 460 };
  const windowMapping = { ...mapping, screenRect: { x: -1500, y: 100, width: 1000, height: 500 } };
  assert.equal(mapComputerInputAction('computer_click', { x: 0, y: 0 }, windowMapping, insetClient, geometry), null);
  assert.equal(mapComputerInputAction('computer_drag', {
    start_x: 10, start_y: 10, end_x: 990, end_y: 990, duration_ms: 400,
  }, windowMapping, insetClient, geometry), null);
  const drag = mapComputerInputAction('computer_drag', {
    start_x: 100, start_y: 100, end_x: 900, end_y: 900, duration_ms: 400,
  }, mapping, clientRect, geometry);
  assert.deepEqual(drag.start, { imageX: 100, imageY: 50, screenX: -1400, screenY: 150 });
  assert.deepEqual(drag.end, { imageX: 899, imageY: 449, screenX: -601, screenY: 549 });
});

test('a DPI outside the host range is refused instead of carried into the action', () => {
  const click = (dpi) => mapComputerInputAction('computer_click', { x: 500, y: 500 }, mapping, clientRect,
    { ...geometry, dpi });
  for (const dpi of [0, -96, 47, 769, 1, 96.5, NaN, Infinity, -Infinity, '96', null, undefined]) {
    assert.equal(click(dpi), null, 'dpi ' + String(dpi) + ' must not produce an action');
  }
  for (const dpi of [48, 72, 96, 144, 192, 288, 768]) assert.equal(click(dpi).expectedDpi, dpi);
  // The 48/768 bounds are not new policy: they are the ones the geometry diagnostics reader
  // already applies to a reported or expected DPI. That module keeps them private, so the two
  // copies are pinned against each other here rather than left to drift.
  assert.equal(normalizeNativeGeometry({ dpi: 48 }).dpi, 48);
  assert.equal(normalizeNativeGeometry({ dpi: 768 }).dpi, 768);
  for (const dpi of [0, -96, 47, 769]) assert.equal(normalizeNativeGeometry({ dpi }), null);
});

test('expected window and client rects must be four integers with positive extents and sane bounds', () => {
  const click = (overrides) => mapComputerInputAction('computer_click', { x: 500, y: 500 }, mapping, clientRect,
    { ...geometry, ...overrides });
  const malformed = [null, undefined, {}, { x: 0, y: 0, width: 100 }, [0, 0, 100, 100], '0,0,100,100',
    { x: 0.5, y: 0, width: 100, height: 100 }, { x: 0, y: NaN, width: 100, height: 100 },
    { x: 0, y: 0, width: 0, height: 100 }, { x: 0, y: 0, width: 100, height: 0 },
    { x: 0, y: 0, width: -100, height: 100 }, { x: 0, y: 0, width: 100.5, height: 100 },
    { x: 0, y: 0, width: Infinity, height: 100 }, { x: 0, y: 0, width: '100', height: 100 },
    { x: 0, y: 0, width: 40000, height: 100 }, { x: -32769, y: 0, width: 100, height: 100 },
    { x: 32700, y: 0, width: 100, height: 100 }, { x: 0, y: 0, width: 32769, height: 100 }];
  for (const rect of malformed) {
    assert.equal(click({ windowRect: rect }), null, 'windowRect ' + JSON.stringify(rect) + ' must be refused');
    assert.equal(click({ clientRect: rect }), null, 'clientRect ' + JSON.stringify(rect) + ' must be refused');
  }
  assert.equal(click({ windowRect: { x: 0, y: 0, width: 100, height: 100 }, clientRect: undefined }), null);
  // The accepted rectangle space still maps normally, including both boundary values.
  assert.equal(click({ windowRect: { x: -32768, y: 0, width: 1020, height: 550 } }).expectedWindowRect.x, -32768);
  const largest = { x: 0, y: 0, width: 32768, height: 32768 };
  assert.deepEqual(click({ windowRect: largest }).expectedWindowRect, largest);
  assert.deepEqual(click({ clientRect: largest }).expectedClientRect, largest);
});
