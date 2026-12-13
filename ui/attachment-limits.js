'use strict';

(function exposeAttachmentPolicy(root) {
  const MB = 1024 * 1024;
  const ATTACHMENT_LIMITS = Object.freeze({
    maxAttachments: 4,
    maxImageBytes: 20 * MB,
    maxImageTotalBytes: 40 * MB,
    maxVideoCount: 1,
    maxVideoBytes: 1024 * MB,
    maxFileBytes: 20 * MB,
    maxMessageBytes: 1024 * MB + 40 * MB,
  });

  const VIDEO_NAME = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;

  function isVideoAttachment(item) {
    return item?.kind === 'video' || VIDEO_NAME.test(String(item?.name || ''));
  }

  function validateAttachmentCandidate(existing, candidate) {
    const current = Array.isArray(existing) ? existing : [];
    const size = Number(candidate?.size);
    if (!Number.isSafeInteger(size) || size <= 0) return '附件不能为空。';

    const all = [...current, { ...candidate, size }];
    const limits = ATTACHMENT_LIMITS;
    const mb = (bytes) => bytes / MB;
    if (all.length > limits.maxAttachments) return `每条消息最多发送 ${limits.maxAttachments} 个附件。`;

    const images = all.filter((item) => item?.kind === 'image');
    if (images.some((item) => Number(item.size) > limits.maxImageBytes)) {
      return `单张图片不能超过 ${mb(limits.maxImageBytes)} MB。`;
    }
    if (images.reduce((sum, item) => sum + Number(item.size || 0), 0) > limits.maxImageTotalBytes) {
      return `一条消息中的图片总大小不能超过 ${mb(limits.maxImageTotalBytes)} MB。`;
    }

    const videos = all.filter(isVideoAttachment);
    if (videos.length > limits.maxVideoCount) return '每条消息最多添加 1 个视频。';
    if (videos.some((item) => Number(item.size) > limits.maxVideoBytes)) return '单个视频不能超过 1 GB。';

    const nonImages = all.filter((item) => item?.kind !== 'image');
    if (nonImages.some((item) => !isVideoAttachment(item) && Number(item.size) > limits.maxFileBytes)) return '单个文件不能超过 20 MB。';
    if (all.filter((item) => !isVideoAttachment(item)).reduce((sum, item) => sum + Number(item.size || 0), 0) > 40 * MB) {
      return '视频之外的其他附件合计最多 40 MB。';
    }
    if (all.reduce((sum, item) => sum + Number(item?.size || 0), 0) > limits.maxMessageBytes) {
      return '一条消息中视频最多 1 GB，其他附件合计最多 40 MB。';
    }
    return '';
  }

  const api = Object.freeze({ ATTACHMENT_LIMITS, isVideoAttachment, validateAttachmentCandidate });
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.whaleAttachmentPolicy = api;
})(typeof window === 'undefined' ? null : window);
