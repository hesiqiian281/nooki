'use strict';
const { resolveCaptureMapping, validRect, validateCaptureDimensions } = require('./computer-geometry');
// A popup frame represents ONE HWND, never an enclosing desktop/window-family
// rectangle. Ambiguous window-vs-client aspect ratios do not authorize input.
function resolveOwnedPopupCaptureMapping({ imageWidth, imageHeight, windowRect, clientRect }) {
  if (!validateCaptureDimensions(imageWidth, imageHeight) || !validRect(windowRect) || !validRect(clientRect)
      || clientRect.x < windowRect.x || clientRect.y < windowRect.y
      || clientRect.x + clientRect.width > windowRect.x + windowRect.width
      || clientRect.y + clientRect.height > windowRect.y + windowRect.height) return null;
  const candidates = [{ kind: 'window', rect: windowRect }, { kind: 'client', rect: clientRect }]
    .filter(({ rect }) => { const x = imageWidth / rect.width, y = imageHeight / rect.height; return Math.abs(x-y)/Math.max(x,y) <= 0.015; });
  // Identical physical rectangles are not ambiguity, but differing origins are.
  if (candidates.length === 2 && !['x','y','width','height'].every(k => windowRect[k] === clientRect[k])) return null;
  if (!candidates.length) return null;
  const mapping = resolveCaptureMapping({ imageWidth, imageHeight, windowRect, clientRect });
  return mapping ? Object.freeze({ ...mapping, allowedRegions: Object.freeze([Object.freeze({ ...clientRect })]), backend: 'electron-single-window' }) : null;
}
module.exports = { resolveOwnedPopupCaptureMapping };
