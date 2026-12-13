'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const { validRect } = require('./computer-geometry');
const { parseWindowSourceHandle } = require('./windows-uia');
const WATCH_BUFFER_BYTES = 16384, WATCH_CHUNK_BYTES = 65536, WATCH_RATE_BYTES = 1024 * 1024, WATCH_RATE_MS = 2500;
const metrics = { activeWatchers: 0, pendingChildren: 0, bufferedBytes: 0, peakBufferedBytes: 0, packets: 0, failures: 0 };
function getOverlayWatchDiagnostics() { return Object.freeze({ ...metrics }); }
function normalizeOverlayState(raw) {
  if (raw?.ok !== true || ['alive', 'visible', 'foreground', 'locked'].some(key => typeof raw[key] !== 'boolean')) return null;
  if (raw.alive && raw.visible && (!validRect(raw.windowRect) || !validRect(raw.clientRect)
      || !Number.isInteger(raw.dpi) || raw.dpi < 48 || raw.dpi > 768)) return null;
  if (raw.titleBase64 !== undefined && (typeof raw.titleBase64 !== 'string' || raw.titleBase64.length > 1280)) return null;
  if (raw.events !== undefined && (!Array.isArray(raw.events) || raw.events.length > 64 || raw.eventOverflow !== false
      || raw.events.some(e => !e || !/^\d{1,20}$/.test(e.handle) || !['create','destroy'].includes(e.kind)
        || !Number.isSafeInteger(e.sequence) || e.sequence < 1 || !Number.isSafeInteger(e.atMs)))) return null;
  return { alive: raw.alive, visible: raw.visible, foreground: raw.foreground, locked: raw.locked,
    ...(raw.events === undefined ? {} : { events: raw.events.map(e => ({ handle: e.handle, kind: e.kind, sequence: e.sequence, atMs: e.atMs })) }),
    ...(raw.titleBase64 === undefined ? {} : { title: Buffer.from(raw.titleBase64, 'base64').toString('utf8') }),
    windowRect: raw.alive && validRect(raw.windowRect) ? { ...raw.windowRect } : null,
    clientRect: raw.alive && validRect(raw.clientRect) ? { ...raw.clientRect } : null, dpi: raw.alive ? raw.dpi : 0 };
}
// Read-only watcher. Its geometry is decoration evidence, NEVER input authorization.
function watchOverlayTarget(binding, expiresAtMs, { onState, onFailure = () => {}, now = Date.now,
  scriptPath = path.join(__dirname, 'windows-overlay-watch.ps1'), spawnImpl = spawn,
  trackLifetime = false, processStarted = '', setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let child, stopped = false, seen = false, buffer = '', bytes = 0, rateStartedAt = now(), bufferedBytes = 0;
  let readyTimer, healthTimer, deadlineTimer, registered = false;
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  function setBuffer(value) { buffer = value; const size = Buffer.byteLength(value);
    metrics.bufferedBytes += size - bufferedBytes; bufferedBytes = size;
    metrics.peakBufferedBytes = Math.max(metrics.peakBufferedBytes, metrics.bufferedBytes); }
  const ignoreError = () => {};
  function stop() {
    if (stopped) return;
    stopped = true; clearTimer(readyTimer); clearTimer(healthTimer); clearTimer(deadlineTimer);
    readyTimer = healthTimer = deadlineTimer = null; setBuffer(''); bytes = 0;
    if (registered) { registered = false; metrics.activeWatchers--; }
    if (child) {
      child.stdout.removeListener('data', onData);
      child.removeListener('error', fail); child.stdin.removeListener('error', fail); child.stdout.removeListener('error', fail);
      // Streams may emit an asynchronous error after kill. Retain only inert
      // error sinks until close, not callbacks retaining task or packet data.
      child.on('error', ignoreError); child.stdin.on('error', ignoreError); child.stdout.on('error', ignoreError);
      try { child.kill(); } catch { /* pendingChildren remains until actual close */ }
    }
    onState = null; onFailure = ignoreError; binding = null;
    resolveReady(false);
  }
  function fail() { if (stopped) return; const notify = onFailure;
    metrics.failures = Math.min(Number.MAX_SAFE_INTEGER, metrics.failures + 1); stop(); notify(); }
  function onData(chunk) {
    if (stopped) return;
    const size = Buffer.byteLength(chunk);
    if (now() - rateStartedAt >= WATCH_RATE_MS) { bytes = 0; rateStartedAt = now(); }
    bytes += size;
    if (size > WATCH_CHUNK_BYTES || bytes > WATCH_RATE_BYTES) return fail();
    setBuffer(buffer + chunk);
    while (buffer.includes('\n')) {
      const newline = buffer.indexOf('\n');
      if (Buffer.byteLength(buffer.slice(0, newline)) > WATCH_BUFFER_BYTES) return fail();
      const line = buffer.slice(0, newline).replace(/^\uFEFF/, '').trim(); setBuffer(buffer.slice(newline + 1));
      let state; try { state = normalizeOverlayState(JSON.parse(line)); } catch { return fail(); }
      if (!state || (trackLifetime && !state.events) || now() >= expiresAtMs) return fail();
      metrics.packets = Math.min(Number.MAX_SAFE_INTEGER, metrics.packets + 1);
      clearTimer(healthTimer); healthTimer = setTimer(fail, 2500); healthTimer.unref?.();
      if (!seen) { seen = true; clearTimer(readyTimer); readyTimer = null; resolveReady(true); }
      try { onState(state); } catch { return fail(); }
      if (stopped) return;
    }
    if (bufferedBytes > WATCH_BUFFER_BYTES) fail();
  }
  const handle = parseWindowSourceHandle(binding?.sourceId), duration = Math.floor(expiresAtMs - now());
  if (!handle || !Number.isInteger(binding?.processId) || binding.processId < 1 || typeof binding.title !== 'string'
      || !binding.title.trim() || binding.title.length > 240 || duration < 1 || duration > 600000
      || (trackLifetime && !/^\d{10,20}$/.test(processStarted))) {
    stop(); return { ready, stop };
  }
  try {
    child = spawnImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    registered = true; metrics.activeWatchers++; metrics.pendingChildren++;
    child.once('close', () => {
      metrics.pendingChildren--; fail();
      child.removeListener('error', ignoreError); child.stdin.removeListener('error', ignoreError); child.stdout.removeListener('error', ignoreError);
      child = null;
    });
    child.stdin.on('error', fail); child.stdout.on('error', fail); child.stdout.setEncoding('utf8');
    readyTimer = setTimer(fail, 8000); readyTimer.unref?.();
    deadlineTimer = setTimer(fail, duration); deadlineTimer.unref?.();
    child.on('error', fail); child.stdout.on('data', onData);
    child.stdin.end(JSON.stringify({ handle, processId: binding.processId,
      titleBase64: Buffer.from(binding.title, 'utf8').toString('base64'), maxDurationMs: duration,
      ...(trackLifetime ? { trackLifetime: true, processStarted } : {}) }));
  } catch { fail(); }
  return Object.freeze({ ready, stop });
}
module.exports = { watchOverlayTarget, normalizeOverlayState, getOverlayWatchDiagnostics,
  WATCH_BUFFER_BYTES, WATCH_CHUNK_BYTES, WATCH_RATE_BYTES, WATCH_RATE_MS };
