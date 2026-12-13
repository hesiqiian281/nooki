'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { mapNormalizedPoint, resolveCaptureMapping } = require('./computer-geometry');

// Mathematical mapping only: these do not capture a real monitor or issue Windows input.
test('negative origins, portrait/landscape and downsampled images obey bounded physical-pixel quantization', () => {
  let points = 0;
  for (const [width, height] of [[1920, 1080], [2560, 1440], [1080, 1920], [3840, 2160]]) {
    for (const factor of [0.25, 0.5, 1, 1.5, 2]) {
      const rect = { x: -4096, y: -2160, width, height };
      const imageWidth = Math.round(width * factor), imageHeight = Math.round(height * factor);
      const mapping = resolveCaptureMapping({ imageWidth, imageHeight, windowRect: rect, clientRect: rect });
      assert.ok(mapping);
      const errorX = (width - 1) / (imageWidth - 1) / 2 + 0.500001;
      const errorY = (height - 1) / (imageHeight - 1) / 2 + 0.500001;
      for (let x = 0; x <= 1000; x += 25) for (let y = 0; y <= 1000; y += 25) {
        const projected = mapNormalizedPoint(mapping, x, y, rect); assert.ok(projected);
        assert(Math.abs(projected.screenX - (rect.x + x * (width - 1) / 1000)) <= errorX);
        assert(Math.abs(projected.screenY - (rect.y + y * (height - 1) / 1000)) <= errorY);
        assert(projected.screenX >= rect.x && projected.screenX < rect.x + width);
        assert(projected.screenY >= rect.y && projected.screenY < rect.y + height); points++;
      }
      assert.equal(mapNormalizedPoint(mapping, -1, 500, rect), null);
      assert.equal(mapNormalizedPoint(mapping, 1001, 500, rect), null);
      assert.equal(mapNormalizedPoint(mapping, 500, 1.5, rect), null);
    }
  }
  assert.equal(points, 33620);
});
