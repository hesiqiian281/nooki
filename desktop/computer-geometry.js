'use strict';

const MAX_IMAGE_EDGE = 8192;
const RECT_LIMIT = 32768;
const NORMALIZED_COORDINATE_MAX = 1000;

function validRect(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Number.isInteger(value.x) && Number.isInteger(value.y)
    && Number.isInteger(value.width) && Number.isInteger(value.height)
    && value.width > 0 && value.height > 0
    && Math.abs(value.x) <= RECT_LIMIT && Math.abs(value.y) <= RECT_LIMIT
    && value.width <= RECT_LIMIT && value.height <= RECT_LIMIT
    && Math.abs(value.x + value.width) <= RECT_LIMIT
    && Math.abs(value.y + value.height) <= RECT_LIMIT);
}

function validateCaptureDimensions(width, height) {
  return Number.isInteger(width) && Number.isInteger(height)
    && width > 0 && height > 0
    && width <= MAX_IMAGE_EDGE && height <= MAX_IMAGE_EDGE;
}

function resolveCaptureMapping({ imageWidth, imageHeight, windowRect, clientRect }) {
  if (!validateCaptureDimensions(imageWidth, imageHeight)
      || !validRect(windowRect) || !validRect(clientRect)) return null;
  const candidates = [
    { kind: 'window', rect: windowRect },
    { kind: 'client', rect: clientRect },
  ].map((candidate) => {
    const scaleX = imageWidth / candidate.rect.width;
    const scaleY = imageHeight / candidate.rect.height;
    const error = Math.abs(scaleX - scaleY) / Math.max(scaleX, scaleY);
    return { ...candidate, scaleX, scaleY, error };
  }).filter((candidate) => candidate.error <= 0.015);
  candidates.sort((a, b) => a.error - b.error || (a.kind === 'client' ? -1 : 1));
  const selected = candidates[0];
  if (!selected) return null;
  return Object.freeze({
    kind: selected.kind,
    imageWidth,
    imageHeight,
    screenRect: Object.freeze({ ...selected.rect }),
    scaleX: selected.scaleX,
    scaleY: selected.scaleY,
  });
}

function mapNormalizedPoint(mapping, x, y, clientRect) {
  if (!mapping || !validateCaptureDimensions(mapping.imageWidth, mapping.imageHeight)
      || !validRect(mapping.screenRect) || !validRect(clientRect)
      || !Number.isInteger(x) || !Number.isInteger(y)
      || x < 0 || x > NORMALIZED_COORDINATE_MAX
      || y < 0 || y > NORMALIZED_COORDINATE_MAX) return null;
  const imageX = Math.round(x * (mapping.imageWidth - 1) / NORMALIZED_COORDINATE_MAX);
  const imageY = Math.round(y * (mapping.imageHeight - 1) / NORMALIZED_COORDINATE_MAX);
  const screenX = Math.round(mapping.screenRect.x
    + imageX * (mapping.screenRect.width - 1) / Math.max(1, mapping.imageWidth - 1));
  const screenY = Math.round(mapping.screenRect.y
    + imageY * (mapping.screenRect.height - 1) / Math.max(1, mapping.imageHeight - 1));
  const inClient = screenX >= clientRect.x && screenY >= clientRect.y
    && screenX < clientRect.x + clientRect.width
    && screenY < clientRect.y + clientRect.height;
  return inClient ? { imageX, imageY, screenX, screenY } : null;
}

// The window capture includes the title bar and borders, but only the client area can
// receive input. Projecting a window-space point and then rejecting whatever lands on
// the frame means a model reading coordinates off the whole-window image is refused for
// a large share of its own picture - which is felt as "the coordinates are always off".
// Cropping the capture to the client area makes the image the model reads and the region
// that can actually be clicked the same space.
//
// Returns null when no crop is warranted or safe, and the caller then keeps the capture
// exactly as it was. This never widens what may be clicked: the client-area check still
// runs afterwards, unchanged.
function resolveClientCropRect({ windowRect, clientRect, imageWidth, imageHeight }) {
  if (!validRect(windowRect) || !validRect(clientRect)
      || !validateCaptureDimensions(imageWidth, imageHeight)) return null;
  // Identical frames are not a crop.
  if (['x', 'y', 'width', 'height'].every(key => windowRect[key] === clientRect[key])) return null;
  // The capture must actually be the whole window. A capture that already matches the
  // client area fails this ratio test and is therefore left untouched.
  const scaleX = imageWidth / windowRect.width, scaleY = imageHeight / windowRect.height;
  if (Math.abs(scaleX - scaleY) / Math.max(scaleX, scaleY) > 0.015) return null;
  const x = Math.round((clientRect.x - windowRect.x) * scaleX);
  const y = Math.round((clientRect.y - windowRect.y) * scaleY);
  const width = Math.round(clientRect.width * scaleX), height = Math.round(clientRect.height * scaleY);
  if (x < 0 || y < 0 || width < 2 || height < 2
      || x + width > imageWidth || y + height > imageHeight) return null;
  // A crop that keeps the whole frame is not a crop.
  if (x === 0 && y === 0 && width === imageWidth && height === imageHeight) return null;
  return Object.freeze({ x, y, width, height });
}

module.exports = {
  MAX_IMAGE_EDGE,
  NORMALIZED_COORDINATE_MAX,
  mapNormalizedPoint,
  resolveCaptureMapping,
  resolveClientCropRect,
  validRect,
  validateCaptureDimensions,
};
