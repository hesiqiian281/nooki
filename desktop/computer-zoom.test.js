'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { computerZoomCrop, encodeComputerZoom } = require('./computer-zoom');
const { resolveCaptureMapping, mapNormalizedPoint } = require('./computer-geometry');
const { publicReadOnlySnapshot } = require('./tool-dispatcher');
const { encodeComputerObservation } = require('./computer-observation');
function image(width, height) {
  return { getSize: () => ({ width, height }), crop: crop => image(crop.width, crop.height),
    resize: size => image(size.width, size.height), toJPEG: () => {
      const bytes = Buffer.alloc(32); bytes.writeUInt16BE(0xffd8); bytes.writeUInt32BE(width, 2);
      bytes.writeUInt32BE(height, 6); bytes.writeUInt16BE(0xffd9, 30); return bytes;
    } };
}
const decode = b => image(b.readUInt32BE(2), b.readUInt32BE(6));
test('zoom projects physical crop through downsampled bitmap space, including negative monitor coordinates', () => {
  for (const x of [0, -1800]) {
    const client = { x, y: -100, width: 1600, height: 1200 };
    const mapping = resolveCaptureMapping({ imageWidth: 1200, imageHeight: 900, windowRect: client, clientRect: client });
    const plan = computerZoomCrop(mapping, mapping, client, { x: 500, y: 250, w: 250, h: 500 });
    assert.equal(plan.crop.x, 600); assert.equal(plan.crop.y, 225);
    assert.ok(Math.abs(plan.screenRect.x - (x + 800)) <= 1);
    assert.ok(plan.crop.width <= 301 && plan.crop.height <= 451);
  }
});
test('zoom UIA centers roundtrip in current cropped view; off-crop controls have no pixel suggestion', () => {
  const client = { x: 100, y: 100, width: 800, height: 600 };
  const source = resolveCaptureMapping({ imageWidth: 800, imageHeight: 600, windowRect: client, clientRect: client });
  const zoom = encodeComputerZoom({ currentMapping: source, sourceMapping: source, clientRect: client,
    region: { x: 375, y: 333, w: 250, h: 250 }, image: image(800, 600), encode: img => encodeComputerObservation(img, decode) });
  assert.ok(zoom.observation.bytes <= 512 * 1024);
  const result = publicReadOnlySnapshot({ window: { title: 'Synthetic', processId: 1 }, elements: [
    { ref: 1, controlType: 'ControlType.Button', rect: { x: 530, y: 380, width: 40, height: 40 } },
    { ref: 2, controlType: 'ControlType.Button', rect: { x: 120, y: 120, width: 40, height: 40 } },
  ] }, 'Synthetic', client, zoom.mapping.screenRect);
  const row = result.elements[0], mapped = mapNormalizedPoint(zoom.mapping, row.norm_x, row.norm_y, client);
  assert.ok(Math.abs(mapped.screenX - 550) <= 1); assert.ok(Math.abs(mapped.screenY - 400) <= 1);
  assert.equal(result.elements[1].norm_x, undefined);
});
test('nested zoom uses the current view while recapturing the full window; borders and invalid bitmap mappings fail closed', () => {
  const client = { x: 10, y: 30, width: 800, height: 600 };
  const source = resolveCaptureMapping({ imageWidth: 800, imageHeight: 600, windowRect: client, clientRect: client });
  const current = { ...source, screenRect: { x: 210, y: 180, width: 400, height: 300 } };
  const nested = computerZoomCrop(current, source, client, { x: 500, y: 500, w: 500, h: 500 });
  assert.equal(nested.crop.x, 400); assert.equal(nested.crop.y, 300);
  for (const region of [{ x: -1, y: 0, w: 500, h: 500 }, { x: 900, y: 0, w: 200, h: 500 }, { x: 0, y: 0, w: 49, h: 50 }])
    assert.equal(computerZoomCrop(current, source, client, region), null);
  assert.equal(encodeComputerZoom({ currentMapping: current, sourceMapping: source, clientRect: client,
    region: { x: 0, y: 0, w: 500, h: 500 }, image: image(799, 600), encode: () => { throw Error('must not encode'); } }), null);
  const bordered = { ...source, screenRect: { x: 0, y: 0, width: 820, height: 650 } };
  assert.equal(computerZoomCrop(bordered, bordered, client, { x: 0, y: 0, w: 1000, h: 1000 }), null);
});
test('zoom has the same byte ceiling as ordinary screenshots, not unbounded JPEG q90', () => {
  const client = { x: 0, y: 0, width: 800, height: 600 }, mapping = resolveCaptureMapping({ imageWidth: 800, imageHeight: 600, windowRect: client, clientRect: client });
  const args = { currentMapping: mapping, sourceMapping: mapping, clientRect: client, region: { x: 0, y: 0, w: 500, h: 500 }, image: image(800, 600) };
  assert.equal(encodeComputerZoom({ ...args, encode: () => null }), null);
});
