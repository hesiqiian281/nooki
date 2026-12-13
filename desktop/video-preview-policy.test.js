'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const {
  MAX_INLINE_VIDEO_BYTES,
  inlineVideoMime,
  readBoundedVideoBody,
} = require('../ui/video-preview-policy');

test('renderer policy does not collide with later classic-script declarations', () => {
  const context = { module: { exports: {} }, window: {} };
  const source = readFileSync(require.resolve('../ui/video-preview-policy'), 'utf8');
  vm.runInNewContext(source, context);
  assert.doesNotThrow(() => vm.runInNewContext(
    'const { inlineVideoMime } = window.whaleVideoPreviewPolicy;', context,
  ));
  assert.equal(typeof context.window.whaleVideoPreviewPolicy.inlineVideoMime, 'function');
});

function makeResponse(chunks, contentLength = '') {
  let index = 0;
  let cancelled = false;
  return {
    get cancelled() { return cancelled; },
    headers: { get: (name) => name.toLowerCase() === 'content-length' ? contentLength : null },
    body: { getReader: () => ({
      read: async () => index < chunks.length ? { done: false, value: chunks[index++] } : { done: true },
      cancel: async () => { cancelled = true; },
    }) },
  };
}

test('inline playback is restricted to video/mp4 and video/webm containers', () => {
  assert.equal(inlineVideoMime({ kind: 'video', name: 'C:\\clip.MP4' }), 'video/mp4');
  assert.equal(inlineVideoMime({ kind: 'video', name: 'clip.m4v' }), 'video/mp4');
  assert.equal(inlineVideoMime({ kind: 'video', name: 'clip.webm' }), 'video/webm');
  assert.equal(inlineVideoMime({ kind: 'video', name: 'clip.avi' }), '');
  assert.equal(inlineVideoMime({ kind: 'document', name: 'clip.mp4' }), '');
});

test('video body reader returns bounded bytes and rejects declared or streamed overflow', async () => {
  const bytes = await readBoundedVideoBody(makeResponse([new Uint8Array([1, 2]), new Uint8Array([3])]), 4);
  assert.deepEqual([...bytes], [1, 2, 3]);
  await assert.rejects(readBoundedVideoBody(makeResponse([], MAX_INLINE_VIDEO_BYTES + 1), MAX_INLINE_VIDEO_BYTES), /预览上限/);
  const response = makeResponse([new Uint8Array(3), new Uint8Array(2)]);
  await assert.rejects(readBoundedVideoBody(response, 4), /预览上限/);
  assert.equal(response.cancelled, true);
});

test('video body reader rejects empty or unreadable responses and unsafe limit overrides', async () => {
  await assert.rejects(readBoundedVideoBody(makeResponse([]), 4), /内容为空/);
  await assert.rejects(readBoundedVideoBody({ headers: { get: () => '' } }, 4), /不可读取/);
  await assert.rejects(readBoundedVideoBody(makeResponse([]), MAX_INLINE_VIDEO_BYTES + 1), /限制无效/);
});
