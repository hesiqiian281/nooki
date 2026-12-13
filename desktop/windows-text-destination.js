'use strict';
const path = require('node:path'), crypto = require('node:crypto'), { spawn } = require('node:child_process');
const { normalizeTextPath } = require('./computer-resource-authorization');
const { normalizeNewTextDestination } = require('./computer-draft-authorization');
const ignoreHelperError = () => {};

// A3b main-only read-only adapter. It proves a momentary
// preflight, not writable permission, persistent pins or atomic no-overwrite.
function inspectWindowsTextDestination({ filePath, expiresAtMs, signal, current } = {}, {
  scriptPath = path.join(__dirname, 'windows-text-destination.ps1'), spawnImpl = spawn,
  platform = process.platform, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const live = () => { try { return !signal?.aborted && now() < expiresAtMs && current() === true; } catch { return false; } };
  if (platform !== 'win32' || normalizeTextPath(filePath) !== filePath || !filePath
      || !signal || typeof signal.addEventListener !== 'function' || typeof current !== 'function'
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000 || !live()) return Promise.resolve(null);
  const operationId = crypto.randomBytes(24).toString('hex'), deadline = Math.min(expiresAtMs, now() + 8000);
  return new Promise(resolve => {
    let child, timer, output = '', totalBytes = 0, settled = false;
    function finish(result, kill = false) {
      if (settled) return;
      settled = true; clearTimer(timer); signal.removeEventListener('abort', abort); output = ''; totalBytes = 0;
      if (child) {
        child.stdout?.removeListener('data', onData); child.stdout?.removeListener('error', abort);
        child.stdin?.removeListener('error', abort); child.removeListener('error', abort); child.removeListener('close', onClose);
        // Streams may emit a late error after kill/close; swallow only this child's errors.
        child.on('error', ignoreHelperError); child.stdout?.on('error', ignoreHelperError); child.stdin?.on('error', ignoreHelperError);
        if (kill) { try { child.kill(); } catch { /* no process tree/global kill */ } }
        child = null;
      }
      resolve(result);
    }
    function abort() { finish(null, true); }
    function onData(chunk) {
      if (settled) return;
      totalBytes += Buffer.byteLength(chunk);
      if (totalBytes > 16384 || !live() || now() >= deadline) { abort(); return; }
      output += chunk;
    }
    function onClose(code) {
      if (settled) return;
      let evidence = null;
      try {
        if (code === 0 && live() && now() < deadline) {
          const row = JSON.parse(output.trim());
          const keys = ['ok', 'operationId', 'kind', 'path', 'parentIdentity', 'exists', 'reparse'];
          if (row && !Array.isArray(row) && Object.keys(row).length === keys.length
              && Object.keys(row).every(key => keys.includes(key)) && row.ok === true && row.operationId === operationId) {
            const { ok, operationId: ignored, ...value } = row;
            evidence = normalizeNewTextDestination(value, filePath);
          }
        }
      } catch { /* bounded invalid/error output never becomes evidence */ }
      finish(evidence);
    }
    try {
      child = spawnImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
      timer = setTimer(abort, Math.max(1, deadline - now())); timer?.unref?.();
      signal.addEventListener('abort', abort, { once: true });
      child.stdout.setEncoding('utf8'); child.stdout.on('data', onData); child.stdout.on('error', abort);
      child.stdin.on('error', abort); child.on('error', abort); child.on('close', onClose);
      if (!live() || now() >= deadline) abort();
      else child.stdin.end(JSON.stringify({ filePath, operationId, expiresAtMs: deadline }) + '\n');
    } catch { abort(); }
  });
}
module.exports = { inspectWindowsTextDestination };
