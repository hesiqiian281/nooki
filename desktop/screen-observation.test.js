const test = require('node:test');
const assert = require('node:assert/strict');
const {
  assertScreenCaptureCurrent,
  encodeScreenPreview,
  findSelectedScreenSource,
  formatDisplayLabel,
} = require('./screen-observation');

function fakeImage(width, height, byteLength = 100) {
  return {
    getSize: () => ({ width, height }),
    resize: ({ width: nextWidth, height: nextHeight }) => fakeImage(nextWidth, nextHeight, byteLength),
    toJPEG: () => Buffer.alloc(byteLength),
  };
}

test('capture transaction aborts when the system locks or display epoch changes', () => {
  assert.equal(assertScreenCaptureCurrent(4, 4, false), undefined);
  assert.throws(() => assertScreenCaptureCurrent(4, 5, false), /屏幕状态已变化或系统已锁定/);
  assert.throws(() => assertScreenCaptureCurrent(4, 4, true), /屏幕状态已变化或系统已锁定/);
});

test('selected display source is matched exactly and rejects disconnected displays', () => {
  const thumbnail = fakeImage(1920, 1080);
  const sources = [
    { display_id: 'primary', thumbnail: fakeImage(1920, 1080) },
    { display_id: 'secondary', thumbnail },
  ];
  const displays = [{ id: 'primary' }, { id: 'secondary' }];
  assert.equal(findSelectedScreenSource(sources, 'secondary', displays).thumbnail, thumbnail);
  assert.throws(() => findSelectedScreenSource(sources, 'removed', displays), /已断开/);
  assert.throws(() => findSelectedScreenSource(sources.slice(0, 1), 'secondary', displays), /拍错屏幕/);
});

test('display labels identify primary and secondary screens with their resolution', () => {
  assert.equal(formatDisplayLabel({ id: 'main', bounds: { width: 2560, height: 1440 } }, 0, 'main'),
    '显示器 1（主屏 · 2560×1440）');
  assert.equal(formatDisplayLabel({ id: 'side', bounds: { width: 1920, height: 1080 } }, 1, 'main'),
    '显示器 2（副屏 · 1920×1080）');
});

test('screen preview is bounded, resized and encoded as JPEG data URL', () => {
  let resized;
  const image = {
    getSize: () => ({ width: 3840, height: 2160 }),
    resize: ({ width, height }) => {
      resized = { width, height };
      return fakeImage(width, height, 1024);
    },
    toJPEG: () => Buffer.alloc(1024),
  };
  const dataUrl = encodeScreenPreview(image);
  assert.deepEqual(resized, { width: 1600, height: 900 });
  assert.match(dataUrl, /^data:image\/jpeg;base64,/);
});

test('invalid or oversized native image dimensions are rejected', () => {
  assert.throws(() => encodeScreenPreview(fakeImage(0, 10)), /尺寸异常/);
  assert.throws(() => encodeScreenPreview(fakeImage(20000, 10)), /尺寸异常/);
});

test('screen preview compression never returns more than four megabytes', () => {
  const image = {
    getSize: () => ({ width: 3840, height: 2160 }),
    resize: ({ width, height }) => ({
      getSize: () => ({ width, height }),
      resize: () => fakeImage(width, height, 5 * 1024 * 1024),
      toJPEG: () => Buffer.alloc(5 * 1024 * 1024),
    }),
    toJPEG: () => Buffer.alloc(5 * 1024 * 1024),
  };
  assert.throws(() => encodeScreenPreview(image), /超过 4 MB/);
});
