'use strict';
const { validRect, validateCaptureDimensions } = require('./computer-geometry');
const inside = (a, b) => a.x >= b.x && a.y >= b.y
  && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
// Physical rectangles and bitmap pixels are different spaces (DPI/downsampling).
// Project through pixel endpoints just like mapNormalizedPoint; never assume 1:1.
function computerZoomCrop(currentMapping, sourceMapping, clientRect, region) {
  const { x, y, w, h } = region || {};
  if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w < 50 || h < 50
      || x + w > 1000 || y + h > 1000 || !validRect(clientRect)
      || !validRect(currentMapping?.screenRect) || !validRect(sourceMapping?.screenRect)
      || !validateCaptureDimensions(sourceMapping.imageWidth, sourceMapping.imageHeight)
      || sourceMapping.imageWidth < 2 || sourceMapping.imageHeight < 2) return null;
  const view = currentMapping.screenRect, source = sourceMapping.screenRect;
  const requested = { x: view.x + Math.round(x * view.width / 1000), y: view.y + Math.round(y * view.height / 1000),
    width: Math.round(w * view.width / 1000), height: Math.round(h * view.height / 1000) };
  if (!validRect(requested) || !inside(requested, clientRect) || !inside(requested, source)) return null;
  const px = (value, origin, span, pixels) => Math.round((value - origin) * (pixels - 1) / Math.max(1, span - 1));
  const left = px(requested.x, source.x, source.width, sourceMapping.imageWidth);
  const top = px(requested.y, source.y, source.height, sourceMapping.imageHeight);
  const right = px(requested.x + requested.width - 1, source.x, source.width, sourceMapping.imageWidth);
  const bottom = px(requested.y + requested.height - 1, source.y, source.height, sourceMapping.imageHeight);
  const crop = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
  if (crop.width < 2 || crop.height < 2 || !inside(crop, { x: 0, y: 0, width: sourceMapping.imageWidth, height: sourceMapping.imageHeight })) return null;
  const screen = (pixel, origin, span, pixels) => Math.round(origin + pixel * (span - 1) / (pixels - 1));
  const sx = screen(left, source.x, source.width, sourceMapping.imageWidth);
  const sy = screen(top, source.y, source.height, sourceMapping.imageHeight);
  const screenRect = { x: sx, y: sy,
    width: screen(right, source.x, source.width, sourceMapping.imageWidth) - sx + 1,
    height: screen(bottom, source.y, source.height, sourceMapping.imageHeight) - sy + 1 };
  return validRect(screenRect) && inside(screenRect, clientRect) ? { crop, screenRect } : null;
}
function encodeComputerZoom({ currentMapping, sourceMapping, clientRect, region, image, encode }) {
  const plan = computerZoomCrop(currentMapping, sourceMapping, clientRect, region);
  const size = image?.getSize?.();
  if (!plan || size?.width !== sourceMapping.imageWidth || size?.height !== sourceMapping.imageHeight) return null;
  let cropped = image.crop(plan.crop);
  const edge = Math.max(plan.crop.width, plan.crop.height);
  if (edge < 1100) cropped = cropped.resize({ width: Math.round(plan.crop.width * 1100 / edge),
    height: Math.round(plan.crop.height * 1100 / edge), quality: 'good' });
  const observation = encode(cropped);
  if (!observation) return null; // Same image-size/512 KiB ceiling as ordinary observations.
  return { observation, mapping: Object.freeze({ kind: 'zoom', imageWidth: observation.imageWidth,
    imageHeight: observation.imageHeight, screenRect: Object.freeze(plan.screenRect),
    scaleX: observation.imageWidth / plan.screenRect.width, scaleY: observation.imageHeight / plan.screenRect.height }) };
}
module.exports = { computerZoomCrop, encodeComputerZoom };
