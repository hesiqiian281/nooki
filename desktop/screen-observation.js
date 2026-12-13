const MAX_SCREEN_EDGE = 1600;
const MAX_SCREEN_PIXELS = 120_000_000;
const MAX_SCREEN_IMAGE_BYTES = 4 * 1024 * 1024;

function findSelectedScreenSource(sources, displayId, displays) {
  const selectedId = String(displayId || '');
  if (!selectedId || !Array.isArray(displays)
      || !displays.some((display) => String(display.id) === selectedId)) {
    throw new Error('目标显示器已断开，请刷新显示器列表后重试。');
  }
  const source = Array.isArray(sources)
    ? sources.find((item) => String(item.display_id || '') === selectedId)
    : null;
  if (!source) throw new Error('系统没有返回所选显示器的截图；为避免拍错屏幕，本次已取消。');
  const size = source.thumbnail?.getSize?.();
  const width = Number(size?.width);
  const height = Number(size?.height);
  if (!Number.isInteger(width) || !Number.isInteger(height)
      || width < 1 || height < 1 || width > 16384 || height > 16384
      || width * height > MAX_SCREEN_PIXELS) {
    throw new Error('所选显示器没有可用的安全截图。');
  }
  return source;
}

function assertScreenCaptureCurrent(captureEpoch, currentEpoch, locked) {
  if (locked || captureEpoch !== currentEpoch) {
    throw new Error('屏幕状态已变化或系统已锁定，本次截图已取消。');
  }
}

function resizeImage(image, maxEdge) {
  const { width, height } = image.getSize();
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  if (scale >= 1) return image;
  return image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    quality: 'good',
  });
}

function encodeScreenPreview(thumbnail) {
  const initialSize = thumbnail?.getSize?.();
  const width = Number(initialSize?.width);
  const height = Number(initialSize?.height);
  if (!Number.isInteger(width) || !Number.isInteger(height)
      || width < 1 || height < 1 || width > 16384 || height > 16384
      || width * height > MAX_SCREEN_PIXELS) {
    throw new Error('截图为空或尺寸异常。');
  }

  let candidate = resizeImage(thumbnail, MAX_SCREEN_EDGE);
  for (const quality of [82, 72, 62, 52]) {
    const bytes = candidate.toJPEG(quality);
    if (bytes.length <= MAX_SCREEN_IMAGE_BYTES) {
      return `data:image/jpeg;base64,${bytes.toString('base64')}`;
    }
  }
  candidate = resizeImage(thumbnail, 1100);
  const bytes = candidate.toJPEG(58);
  if (!bytes.length || bytes.length > MAX_SCREEN_IMAGE_BYTES) {
    throw new Error('截图压缩后仍超过 4 MB，本次未保留或发送截图。');
  }
  return `data:image/jpeg;base64,${bytes.toString('base64')}`;
}

function formatDisplayLabel(display, index, primaryId) {
  const size = display?.bounds || display?.size || {};
  const width = Math.max(0, Math.trunc(Number(size.width) || 0));
  const height = Math.max(0, Math.trunc(Number(size.height) || 0));
  const role = String(display?.id) === String(primaryId) ? '主屏' : '副屏';
  const dimensions = width && height ? ` · ${width}×${height}` : '';
  return `显示器 ${index + 1}（${role}${dimensions}）`;
}

module.exports = {
  MAX_SCREEN_IMAGE_BYTES,
  assertScreenCaptureCurrent,
  encodeScreenPreview,
  formatDisplayLabel,
  findSelectedScreenSource,
};
