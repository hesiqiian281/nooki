'use strict';
const { MAX_OBSERVATION_BYTES } = require('./computer-observation');
const PREVIEW_TTL_MS = 15000;
function createComputerTaskPreview({ now = Date.now, publish = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let frame = null, seq = 0, timer = null;
  function clear() {
    clearTimer(timer); timer = null; frame = null;
    const payload = Object.freeze({ seq: ++seq, active: false }); publish(payload); return payload;
  }
  function get() { if (frame && now() >= frame.expiresAtMs) return clear(); return frame ? { ...frame } : { seq, active: false }; }
  function issue(observation, { expiresAtMs, step = 0 } = {}) {
    const dataUrl = observation?.dataUrl;
    if (typeof dataUrl !== 'string' || dataUrl.length > MAX_OBSERVATION_BYTES * 4 / 3 + 64
        || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)
        || !Number.isInteger(observation.imageWidth) || !Number.isInteger(observation.imageHeight)
        || observation.imageWidth < 2 || observation.imageHeight < 2
        || observation.imageWidth > 1600 || observation.imageHeight > 1600
        || !Number.isFinite(expiresAtMs) || expiresAtMs <= now()) return clear();
    const bytes = Buffer.from(dataUrl.slice('data:image/jpeg;base64,'.length), 'base64');
    if (bytes.length < 4 || bytes.length > MAX_OBSERVATION_BYTES || bytes[0] !== 255 || bytes[1] !== 216
        || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return clear();
    clearTimer(timer);
    frame = Object.freeze({ seq: ++seq, active: true, dataUrl, imageWidth: observation.imageWidth,
      imageHeight: observation.imageHeight, capturedAtMs: now(), expiresAtMs: Math.min(expiresAtMs, now() + PREVIEW_TTL_MS),
      step: Number.isInteger(step) && step >= 0 && step <= 40 ? step : 0 });
    const ownSeq = seq;
    timer = setTimer(() => { if (frame?.seq === ownSeq) clear(); }, frame.expiresAtMs - now()); timer?.unref?.();
    publish({ ...frame }); return { ...frame };
  }
  function diagnostics() { return Object.freeze({ frames: frame ? 1 : 0, timers: timer ? 1 : 0,
    retainedDataUrlChars: frame?.dataUrl.length || 0 }); }
  return Object.freeze({ issue, clear, get, diagnostics });
}
module.exports = { createComputerTaskPreview, PREVIEW_TTL_MS };
