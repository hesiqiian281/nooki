'use strict';

const MAX_OBSERVATION_EDGE = 1600;
// MAX_OBSERVATION_EDGE above is the *output* edge an observation is downscaled to; this is the
// largest *source* edge accepted. The pixel ceiling used to read 80_000_000, which no accepted
// size could reach (8192 squared = 67_108_864), so it guarded nothing. It is now exactly the
// ceiling the edge limit already implies: same accept/reject outcome, but the guard is
// reachable and the magic 8192 appears once.
const MAX_OBSERVATION_INPUT_EDGE = 8192;
const MAX_OBSERVATION_PIXELS = MAX_OBSERVATION_INPUT_EDGE * MAX_OBSERVATION_INPUT_EDGE;
const MAX_OBSERVATION_BYTES = 512 * 1024;

function validImageSize(size) {
  return Number.isInteger(size?.width) && Number.isInteger(size?.height)
    && size.width >= 2 && size.height >= 2
    && size.width <= MAX_OBSERVATION_INPUT_EDGE && size.height <= MAX_OBSERVATION_INPUT_EDGE
    && size.width * size.height <= MAX_OBSERVATION_PIXELS;
}

function resizeImage(image, maxEdge) {
  const size = image.getSize();
  const scale = Math.min(1, maxEdge / Math.max(size.width, size.height));
  if (scale >= 1) return image;
  return image.resize({
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
    quality: 'good',
  });
}

function encodeComputerObservation(thumbnail, decodeImage) {
  const initialSize = thumbnail?.getSize?.();
  if (!validImageSize(initialSize) || typeof thumbnail?.toJPEG !== 'function'
      || typeof decodeImage !== 'function' || thumbnail.isEmpty?.()) return null;
  for (const maxEdge of [MAX_OBSERVATION_EDGE, 1200, 900]) {
    const candidate = resizeImage(thumbnail, maxEdge);
    const size = candidate.getSize();
    if (!validImageSize(size)) return null;
    for (const quality of [72, 62, 52, 42]) {
      const bytes = candidate.toJPEG(quality);
      if (Buffer.isBuffer(bytes) && bytes.length >= 4 && bytes.length <= MAX_OBSERVATION_BYTES) {
        if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
        let decoded;
        try { decoded = decodeImage(bytes); } catch { return null; }
        const decodedSize = decoded?.getSize?.();
        if (decoded?.isEmpty?.() || !validImageSize(decodedSize)
            || decodedSize.width !== size.width || decodedSize.height !== size.height) return null;
        // Kept private by the main process and deliberately mutable so pause,
        // cancellation and expiry can release the image string immediately.
        // Coordinate authorization uses a separate immutable target binding.
        return {
          dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}`,
          imageWidth: size.width,
          imageHeight: size.height,
          bytes: bytes.length,
        };
      }
    }
  }
  return null;
}

function normalizeDisplayFingerprint(displays) {
  if (!Array.isArray(displays) || displays.length < 1 || displays.length > 16) return null;
  const normalized = [];
  for (const display of displays) {
    // Electron snapshots nest geometry in bounds; stored target fingerprints
    // flatten it. Normalize both forms so revalidation is idempotent. An
    // explicitly malformed bounds field must not fall back to flat geometry.
    const bounds = Object.prototype.hasOwnProperty.call(display || {}, 'bounds')
      ? display.bounds : display;
    const rawId = display?.id;
    if (!(typeof rawId === 'string' || Number.isSafeInteger(rawId))) return null;
    const id = String(rawId ?? '');
    if (!id || id.length > 80 || ['-1', '-10'].includes(id) || /[\x00-\x20\x7f]/.test(id)) return null;
    const scaleFactor = Number(display?.scaleFactor);
    const rotation = Number(display?.rotation || 0);
    if (!id || id.length > 80 || !Number.isFinite(scaleFactor) || scaleFactor < 0.5 || scaleFactor > 8
        || ![0, 90, 180, 270].includes(rotation)
        || !Number.isInteger(bounds?.x) || !Number.isInteger(bounds?.y)
        || !Number.isInteger(bounds?.width) || !Number.isInteger(bounds?.height)
        || bounds.width < 1 || bounds.height < 1) return null;
    normalized.push({
      id,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      scaleFactor,
      rotation,
    });
  }
  normalized.sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(normalized.map((item) => item.id)).size !== normalized.length) return null;
  return Object.freeze(normalized.map((item) => Object.freeze(item)));
}

function sameDisplayFingerprint(expected, current) {
  const left = normalizeDisplayFingerprint(expected);
  const right = normalizeDisplayFingerprint(current);
  return Boolean(left && right && JSON.stringify(left) === JSON.stringify(right));
}

module.exports = {
  MAX_OBSERVATION_BYTES,
  MAX_OBSERVATION_EDGE,
  MAX_OBSERVATION_PIXELS,
  encodeComputerObservation,
  normalizeDisplayFingerprint,
  sameDisplayFingerprint,
  validImageSize,
};
