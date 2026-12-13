'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { mapNormalizedPoint, resolveCaptureMapping, resolveClientCropRect } = require('./computer-geometry');

test('maps screenshot corners and center to a negative-origin physical window rectangle', () => {
  const windowRect = { x: -1920, y: 0, width: 1920, height: 1080 };
  const clientRect = { x: -1900, y: 30, width: 1880, height: 1020 };
  const mapping = resolveCaptureMapping({
    imageWidth: 1920, imageHeight: 1080, windowRect, clientRect,
  });
  assert.equal(mapping.kind, 'window');
  assert.deepEqual(mapNormalizedPoint(mapping, 0, 0, clientRect), null);
  assert.deepEqual(mapNormalizedPoint(mapping, 500, 500, clientRect), {
    imageX: 960, imageY: 540, screenX: -960, screenY: 540,
  });
  assert.equal(mapNormalizedPoint(mapping, 1000, 1000, clientRect), null,
    'window-frame coordinates must not be mapped into non-client space');
  assert.deepEqual(mapNormalizedPoint(mapping, 989, 950, clientRect), {
    imageX: 1898, imageY: 1025, screenX: -22, screenY: 1025,
  });
});

test('chooses client mapping when capture pixels match the client area', () => {
  const mapping = resolveCaptureMapping({
    imageWidth: 1600, imageHeight: 900,
    windowRect: { x: 100, y: 100, width: 1600, height: 960 },
    clientRect: { x: 100, y: 130, width: 1600, height: 900 },
  });
  assert.equal(mapping.kind, 'client');
  assert.deepEqual(mapNormalizedPoint(mapping, 0, 0, {
    x: 100, y: 130, width: 1600, height: 900,
  }), { imageX: 0, imageY: 0, screenX: 100, screenY: 130 });
});

test('rejects mismatched aspect ratio, invalid sizes, and coordinates outside the client', () => {
  assert.equal(resolveCaptureMapping({
    imageWidth: 1600, imageHeight: 900,
    windowRect: { x: 0, y: 0, width: 1600, height: 1000 },
    clientRect: { x: 0, y: 30, width: 1600, height: 920 },
  }), null);
  const mapping = resolveCaptureMapping({
    imageWidth: 1600, imageHeight: 900,
    windowRect: { x: 0, y: 0, width: 1600, height: 900 },
    clientRect: { x: 10, y: 10, width: 1580, height: 880 },
  });
  assert.equal(mapNormalizedPoint(mapping, -1, 20, mapping.screenRect), null);
  assert.equal(mapNormalizedPoint(mapping, 1001, 20, mapping.screenRect), null);
  assert.equal(mapNormalizedPoint(mapping, 0, 0, {
    x: 50, y: 50, width: 10, height: 10,
  }), null);
});

// Measured on this machine: a 560x320 window at 144 DPI has a 544x281 client area, so
// the title bar and borders occupy 16 px horizontally and 39 px vertically.
const FIXTURE_WINDOW = { x: 573, y: 349, width: 560, height: 320 };
const FIXTURE_CLIENT = { x: 581, y: 380, width: 544, height: 281 };

test('a whole-window capture is cropped to the client area so image space equals clickable space', () => {
  // Capture is the whole window at 1:1.
  assert.deepEqual(resolveClientCropRect({ windowRect: FIXTURE_WINDOW, clientRect: FIXTURE_CLIENT,
    imageWidth: 560, imageHeight: 320 }), { x: 8, y: 31, width: 544, height: 281 });
  // Capture is the whole window scaled down; the frame shrinks with it.
  const half = resolveClientCropRect({ windowRect: FIXTURE_WINDOW, clientRect: FIXTURE_CLIENT,
    imageWidth: 280, imageHeight: 160 });
  assert.deepEqual(half, { x: 4, y: 16, width: 272, height: 141 });
  // The cropped frame and the client rect must agree on their ratio.
  const cropped = resolveClientCropRect({ windowRect: FIXTURE_WINDOW, clientRect: FIXTURE_CLIENT,
    imageWidth: 560, imageHeight: 320 });
  assert.ok(Math.abs(cropped.width / cropped.height - FIXTURE_CLIENT.width / FIXTURE_CLIENT.height) < 0.02);
});

test('a capture that is already the client area, or a frame without borders, is left alone', () => {
  // Already client-sized: the ratio test against the window frame fails.
  assert.equal(resolveClientCropRect({ windowRect: FIXTURE_WINDOW, clientRect: FIXTURE_CLIENT,
    imageWidth: 544, imageHeight: 281 }), null);
  // Window and client frames identical: there is nothing to crop.
  assert.equal(resolveClientCropRect({ windowRect: FIXTURE_WINDOW, clientRect: { ...FIXTURE_WINDOW },
    imageWidth: 560, imageHeight: 320 }), null);
  // A crop that would keep the whole image is not a crop.
  assert.equal(resolveClientCropRect({ windowRect: { x: 0, y: 0, width: 100, height: 50 },
    clientRect: { x: 0, y: 0, width: 100, height: 50 }, imageWidth: 100, imageHeight: 50 }), null);
});

test('an implausible or unsafe crop is refused rather than guessed at', () => {
  const bad = [
    { windowRect: null }, { clientRect: null },
    { windowRect: { x: 0, y: 0, width: 0, height: 10 } },
    { clientRect: { x: 0, y: 0, width: 10, height: 0 } },
    { imageWidth: 0 }, { imageHeight: 1 }, { imageWidth: 9000 },
    // Client area reported larger than the window frame.
    { clientRect: { x: 0, y: 0, width: 900, height: 500 } },
    // Client origin above/left of the frame.
    { clientRect: { x: -50, y: 0, width: 500, height: 250 } },
    // Capture ratio does not match the window frame at all.
    { imageWidth: 900, imageHeight: 200 },
  ];
  for (const over of bad) {
    assert.equal(resolveClientCropRect({ windowRect: FIXTURE_WINDOW, clientRect: FIXTURE_CLIENT,
      imageWidth: 560, imageHeight: 320, ...over }), null, JSON.stringify(over));
  }
});

test('cropping is what makes the client mapping unambiguous for a framed window', () => {
  // Before: a whole-window capture matches the window frame, so the model reads window
  // coordinates and any point on the title bar is then refused by the client check.
  const framed = resolveCaptureMapping({ ...FIXTURE_WINDOW, clientRect: FIXTURE_CLIENT,
    windowRect: FIXTURE_WINDOW, imageWidth: 560, imageHeight: 320 });
  assert.equal(framed.kind, 'window');
  // Normalized y=50 lands on pixel row 16 of the frame, i.e. y=365 on screen, which is
  // inside the 349..379 title bar and therefore outside the 380.. client area.
  assert.equal(mapNormalizedPoint(framed, 500, 50, FIXTURE_CLIENT), null);
  assert.equal(mapNormalizedPoint(framed, 500, 0, FIXTURE_CLIENT), null);
  // After: the cropped capture matches the client area, every point maps inside it.
  const crop = resolveClientCropRect({ windowRect: FIXTURE_WINDOW, clientRect: FIXTURE_CLIENT,
    imageWidth: 560, imageHeight: 320 });
  const cropped = resolveCaptureMapping({ windowRect: FIXTURE_WINDOW, clientRect: FIXTURE_CLIENT,
    imageWidth: crop.width, imageHeight: crop.height });
  assert.equal(cropped.kind, 'client');
  for (const [x, y] of [[0, 0], [500, 500], [1000, 1000], [0, 1000], [1000, 0], [250, 750]]) {
    const point = mapNormalizedPoint(cropped, x, y, FIXTURE_CLIENT);
    assert.ok(point, `${x},${y} must map inside the client area after cropping`);
    assert.ok(point.screenX >= FIXTURE_CLIENT.x && point.screenX < FIXTURE_CLIENT.x + FIXTURE_CLIENT.width);
    assert.ok(point.screenY >= FIXTURE_CLIENT.y && point.screenY < FIXTURE_CLIENT.y + FIXTURE_CLIENT.height);
  }
});
