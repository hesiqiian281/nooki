'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  ATTACHMENT_LIMITS,
  isVideoAttachment,
  validateAttachmentCandidate,
} = require('../ui/attachment-limits');

test('attachment policy distinguishes video extensions and caps video count', () => {
  assert.equal(isVideoAttachment({ name: 'clip.MP4' }), true);
  assert.equal(isVideoAttachment({ kind: 'video', name: 'clip.bin' }), true);
  assert.equal(isVideoAttachment({ name: 'notes.pdf' }), false);

  const first = { kind: 'video', name: 'one.mp4', size: 12 * 1024 * 1024 };
  assert.match(validateAttachmentCandidate([first], {
    kind: 'video', name: 'two.mp4', size: 1,
  }), /最多添加 1 个视频/);
  assert.match(validateAttachmentCandidate([], {
    kind: 'video', name: 'large.mp4', size: ATTACHMENT_LIMITS.maxVideoBytes + 1,
  }), /视频不能超过 1 GB/);
});

test('attachment policy keeps image and whole-message limits consistent across types', () => {
  const image = { kind: 'image', name: 'shot.png', size: 3 * 1024 * 1024 };
  const video = { kind: 'video', name: 'clip.mp4', size: 500 * 1024 * 1024 };
  const document = { kind: 'document', name: 'notes.pdf', size: 18 * 1024 * 1024 };
  assert.equal(validateAttachmentCandidate([image, video], document), '');
  assert.match(validateAttachmentCandidate([image, video, document], {
    kind: 'document', name: 'more.pdf', size: 20 * 1024 * 1024,
  }), /其他附件合计最多 40 MB/);
  assert.match(validateAttachmentCandidate([], {
    kind: 'image', name: 'large.png', size: ATTACHMENT_LIMITS.maxImageBytes + 1,
  }), /图片不能超过 20 MB/);
  const largeImage = { kind: 'image', name: 'large.png', size: 15 * 1024 * 1024 };
  assert.match(validateAttachmentCandidate([largeImage, largeImage], {
    kind: 'image', name: 'third.png', size: 15 * 1024 * 1024,
  }), /图片总大小不能超过 40 MB/);
  assert.equal(validateAttachmentCandidate([], {
    kind: 'image', name: 'large-ok.png', size: ATTACHMENT_LIMITS.maxImageBytes,
  }), '');
  assert.equal(validateAttachmentCandidate([image], {
    kind: 'video', name: 'clip.mp4', size: 20 * 1024 * 1024,
  }), '');
});
