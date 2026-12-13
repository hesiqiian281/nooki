(function exposeVideoPreviewPolicy(root) {
'use strict';

const MAX_INLINE_VIDEO_BYTES = 20 * 1024 * 1024;
const INLINE_VIDEO_TYPES = Object.freeze({
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
});

function inlineVideoMime(attachment) {
  if (!attachment || attachment.kind !== 'video') return '';
  const name = String(attachment.name || '').replace(/\\/g, '/').split('/').pop() || '';
  const match = /\.[a-z0-9]+$/i.exec(name);
  return match ? INLINE_VIDEO_TYPES[match[0].toLowerCase()] || '' : '';
}

async function readBoundedVideoBody(response, limit = MAX_INLINE_VIDEO_BYTES) {
  const maximum = Number(limit);
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > MAX_INLINE_VIDEO_BYTES) {
    throw new TypeError('视频预览大小限制无效');
  }
  const declared = Number(response?.headers?.get?.('content-length') || 0);
  if (Number.isFinite(declared) && declared > maximum) {
    throw new RangeError('视频超过本机预览上限');
  }
  const reader = response?.body?.getReader?.();
  if (!reader) throw new TypeError('视频内容不可读取');
  const chunks = [];
  let received = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      const chunk = part.value instanceof Uint8Array ? part.value : new Uint8Array(part.value || []);
      received += chunk.byteLength;
      if (received > maximum) {
        await reader.cancel();
        throw new RangeError('视频超过本机预览上限');
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof RangeError) throw error;
    throw new Error('视频内容读取失败');
  }
  if (!received) throw new Error('视频内容为空');
  const result = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

const api = Object.freeze({ INLINE_VIDEO_TYPES, MAX_INLINE_VIDEO_BYTES, inlineVideoMime, readBoundedVideoBody });
if (typeof module === 'object' && module.exports) module.exports = api;
if (root) root.whaleVideoPreviewPolicy = Object.freeze({ inlineVideoMime });
})(typeof window === 'undefined' ? null : window);
