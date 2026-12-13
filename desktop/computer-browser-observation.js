'use strict';
const crypto = require('node:crypto');
const { isComputerBrowserScope } = require('./computer-browser-scope');
const PREVIEWS = new WeakMap();
const MAX_PNG = 4 * 1024 * 1024, MAX_PIXELS = 1600 * 1200, MAX_PREVIEWS = 40;
const SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const metrics = { retainedPreviews: 0, retainedBytes: 0 };
function getComputerBrowserObservationDiagnostics() { return Object.freeze({ ...metrics }); }

// Main-only, LOCAL preview. This is deliberately not a model/screenshot grant.
// The isolated view remains hidden; no user window, script or input is involved.
function createComputerBrowserObservation({ scope, check, readContext, subscribePaint, requestPaint }) {
  if (!isComputerBrowserScope(scope) || [check, readContext, subscribePaint, requestPaint].some(fn => typeof fn !== 'function')) return null;
  let busy = false, captures = 0, retained;
  scope.onInvalidated(() => { retained?.release(); retained = null; });
  return Object.freeze({ async preview() {
    if (busy || !scope.live() || captures >= MAX_PREVIEWS) { scope.invalidate(); return null; }
    busy = true; captures++; retained?.release(); retained = null;
    let off, unsubscribe, timer, png;
    try {
      const operation = async () => {
        if (await check() !== true || !scope.live()) throw Error('identity');
        const context = readContext(); if (!context) throw Error('context');
        const fingerprint = JSON.stringify(context);
        const image = await new Promise((resolve, reject) => {
          let delivered = false;
          off = subscribePaint(value => { if (!delivered) { delivered = true; resolve(value); } });
          if (typeof off !== 'function') { reject(Error('subscription')); return; }
          try { requestPaint(); } catch (error) { reject(error); }
        });
        off?.(); off = null;
        if (!scope.live() || image?.isEmpty() !== false) throw Error('image');
        const { width, height } = image.getSize();
        if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
            || width > 1600 || height > 1200 || width * height > MAX_PIXELS) throw Error('dimensions');
        const encoded = image.toPNG();
        if (!Buffer.isBuffer(encoded)) throw Error('encoding');
        png = encoded; // Owned encoded copy; clear it on every subsequent failure.
        if (png.length < 33 || png.length > MAX_PNG || !png.subarray(0, 8).equals(SIGNATURE)
            || png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR'
            || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) throw Error('png');
        if (await check() !== true || !scope.live() || JSON.stringify(readContext()) !== fingerprint) throw Error('changed');
        const capturedAtMs = Date.now(), expiresAtMs = capturedAtMs + Math.min(30000, scope.remainingMs());
        const digest = crypto.createHash('sha256').update(png).digest('hex');
        const record = { scope, png, context: fingerprint, digest, expiresAtMs, used: false, released: false, timer: null };
        const release = () => {
          if (record.released) return;
          record.released = true; metrics.retainedPreviews--; metrics.retainedBytes -= record.png.length;
          record.png.fill(0); record.png = null; record.context = null; record.scope = null;
          clearTimeout(record.timer); record.timer = null; PREVIEWS.delete(handle);
          if (retained === handle) retained = null;
        };
        const handle = Object.freeze({ kind: 'browser-local-preview', width, height, bytes: png.length, digest,
          capturedAtMs, expiresAtMs, inputAllowed: false, modelAllowed: false, release });
        metrics.retainedPreviews++; metrics.retainedBytes += png.length;
        PREVIEWS.set(handle, record); record.timer = setTimeout(release, Math.max(1, expiresAtMs - Date.now())); record.timer.unref?.();
        retained = handle; png = null; return handle;
      };
      return await Promise.race([
        new Promise((_, reject) => {
          unsubscribe = scope.onInvalidated(() => reject(Error('revoked')));
          timer = setTimeout(() => { scope.invalidate(); reject(Error('paint_timeout')); }, Math.max(1, Math.min(5000, scope.remainingMs())));
        }), operation(),
      ]);
    } catch { scope.invalidate(); return null; }
    finally { off?.(); unsubscribe?.(); clearTimeout(timer); png?.fill(0); busy = false; }
  } });
}

// Never called by renderer/IPC. Main must separately authorize any future
// recipient/upload; this one-use extraction grants neither of those abilities.
function takeComputerBrowserPreview(handle, { scope } = {}) {
  const record = PREVIEWS.get(handle);
  if (!record || record.scope !== scope || !scope.live() || record.used || record.released || Date.now() >= record.expiresAtMs
      || crypto.createHash('sha256').update(record.png).digest('hex') !== record.digest) return null;
  record.used = true;
  const body = Buffer.from(record.png), context = JSON.parse(record.context);
  handle.release();
  return Object.freeze({ body, context, digest: record.digest, width: handle.width, height: handle.height, modelAllowed: false });
}
module.exports = { createComputerBrowserObservation, takeComputerBrowserPreview, getComputerBrowserObservationDiagnostics, MAX_PNG, MAX_PIXELS, MAX_PREVIEWS };
