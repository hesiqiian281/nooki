'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  MAX_OBSERVATION_PIXELS,
  encodeComputerObservation,
  normalizeDisplayFingerprint,
  sameDisplayFingerprint,
  validImageSize,
} = require('./computer-observation');

function makeImage(width, height, bytesPerQuality = {}) {
  return {
    getSize: () => ({ width, height }),
    resize: ({ width: resizedWidth, height: resizedHeight }) => makeImage(resizedWidth, resizedHeight, bytesPerQuality),
    toJPEG: (quality) => {
      const bytes = Buffer.alloc(bytesPerQuality[quality] || 32, 1);
      bytes.writeUInt16BE(0xffd8, 0); bytes.writeUInt32BE(width, 2); bytes.writeUInt32BE(height, 6);
      bytes.writeUInt16BE(0xffd9, bytes.length - 2); return bytes;
    },
  };
}

test('observation encoder returns the exact model image dimensions with a strict byte ceiling', () => {
  const decode = (bytes) => makeImage(bytes.readUInt32BE(2), bytes.readUInt32BE(6));
  const result = encodeComputerObservation(makeImage(2560, 1440), decode);
  assert.equal(result.imageWidth, 1600);
  assert.equal(result.imageHeight, 900);
  assert.ok(result.bytes <= 512 * 1024);
  assert.match(result.dataUrl, /^data:image\/jpeg;base64,/);
  result.dataUrl = '';
  assert.equal(result.dataUrl, '', 'private image data must be releasable on expiry/cancellation');
  assert.equal(encodeComputerObservation(makeImage(0, 1440), decode), null);
  assert.equal(encodeComputerObservation(makeImage(1, 1), decode), null);
  assert.equal(encodeComputerObservation(makeImage(200, 100), () => makeImage(1, 1)), null);
  assert.equal(encodeComputerObservation(makeImage(200, 100), () => { throw new Error('bad JPEG'); }), null);
  assert.equal(encodeComputerObservation(makeImage(200, 100)), null);
  assert.equal(encodeComputerObservation({ ...makeImage(200, 100), toJPEG: () => Buffer.from('not-jpeg') }, decode), null);
});

test('the pixel ceiling is the largest source image the edge limit actually admits', () => {
  assert.equal(MAX_OBSERVATION_PIXELS, 67_108_864);
  assert.equal(MAX_OBSERVATION_PIXELS, 8192 * 8192);
  assert.equal(validImageSize({ width: 8192, height: 8192 }), true);
  for (const size of [{ width: 8192, height: 8193 }, { width: 8193, height: 8192 },
    { width: 8193, height: 8193 }, { width: 1, height: 8192 }, { width: 8192, height: 1 },
    { width: 8192, height: 8192.5 }, { width: 0, height: 0 }]) {
    assert.equal(validImageSize(size), false, JSON.stringify(size) + ' must be refused');
  }
  assert.equal(validImageSize({ width: 2, height: 2 }), true);
  const decode = (bytes) => makeImage(bytes.readUInt32BE(2), bytes.readUInt32BE(6));
  // The exact accepted ceiling is downscaled, not rejected: the guard that made 80_000_000
  // unreachable must not turn into a new refusal for a real 8K-ish screen.
  const ceiling = encodeComputerObservation(makeImage(8192, 8192), decode);
  assert.equal(ceiling.imageWidth, 1600); assert.equal(ceiling.imageHeight, 1600);
  assert.equal(encodeComputerObservation(makeImage(8193, 8193), decode), null);
});

test('display identity fingerprint detects monitor geometry, scaling, and topology changes', () => {
  const displays = [
    { id: 'b', bounds: { x: -1600, y: 0, width: 1600, height: 900 }, scaleFactor: 1.5, rotation: 0 },
    { id: 'a', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, rotation: 0 },
  ];
  assert.ok(normalizeDisplayFingerprint(displays));
  assert.equal(sameDisplayFingerprint(displays, [...displays].reverse()), true);
  assert.equal(sameDisplayFingerprint(displays, [{ ...displays[0], scaleFactor: 2 }, displays[1]]), false);
  assert.equal(sameDisplayFingerprint(displays, [displays[0]]), false);
});

test('stored display fingerprints can be normalized again and compared with fresh snapshots', () => {
  const displays = [
    { id: 'b', bounds: { x: -1600, y: 0, width: 1600, height: 900 }, scaleFactor: 1.5, rotation: 0 },
    { id: 'a', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, rotation: 0 },
  ];
  const stored = normalizeDisplayFingerprint(displays);
  assert.deepEqual(normalizeDisplayFingerprint(stored), stored);
  assert.equal(sameDisplayFingerprint(stored, [...displays].reverse()), true);
  assert.equal(sameDisplayFingerprint(displays, stored), true);
  assert.equal(sameDisplayFingerprint(stored, normalizeDisplayFingerprint(displays)), true);
  assert.ok(Object.isFrozen(stored) && stored.every(Object.isFrozen));
});

test('stored fingerprints still reject real topology changes and malformed display data', () => {
  const display = { id: 'a', bounds: { x: -1600, y: 0, width: 1600, height: 900 }, scaleFactor: 1.5, rotation: 0 };
  const stored = normalizeDisplayFingerprint([display]);
  for (const changed of [
    { ...display, id: 'other' },
    { ...display, scaleFactor: 2 },
    { ...display, rotation: 90 },
    ...Object.keys(display.bounds).map((key) => ({
      ...display, bounds: { ...display.bounds, [key]: display.bounds[key] + 1 },
    })),
  ]) assert.equal(sameDisplayFingerprint(stored, [changed]), false);
  assert.equal(sameDisplayFingerprint(stored, [display, { ...display, id: 'b' }]), false);
  assert.equal(sameDisplayFingerprint(stored, []), false);
  for (const malformed of [
    { ...stored[0], width: 0 },
    { ...stored[0], x: 0.5 },
    { ...stored[0], scaleFactor: NaN },
    { ...stored[0], rotation: 45 },
    { ...display, bounds: null },
    { ...display, bounds: {} },
  ]) assert.equal(sameDisplayFingerprint(stored, [malformed]), false);
  assert.equal(normalizeDisplayFingerprint([stored[0], stored[0]]), null);
});

test('display id zero survives normalization; invalid and unified virtual displays fail closed', () => {
  const display = { id: 0, bounds: { x: -1600, y: -900, width: 1600, height: 900 }, scaleFactor: 1.5, rotation: 0 };
  const stored = normalizeDisplayFingerprint([display]);
  assert.equal(stored[0].id, '0'); assert.equal(sameDisplayFingerprint(stored, [display]), true);
  for (const id of [-1, -10, '-1', '-10', undefined, null, {}, true, NaN, 'has space']) {
    assert.equal(normalizeDisplayFingerprint([{ ...display, id }]), null);
  }
});
