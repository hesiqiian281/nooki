'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { normalizeTextPath } = require('./computer-resource-authorization');
const { normalizeOwnedDraftSnapshot } = require('./computer-owned-draft-authorization');
const HASH = /^[a-f0-9]{64}$/;
const exact = (v, keys) => v && !Array.isArray(v) && typeof v === 'object'
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const ignore = () => {};

// MAIN-private only. NOT exposed through IPC, model tools or A3 check intents.
// authorizeCommit is a trusted, one-shot scope/version/budget recheck callback,
// NOT model approval. The separate publisher must obtain WRITE consent first.
function writeWindowsOwnedText(request, {
  scriptPath = path.join(__dirname, 'windows-owned-text-write.ps1'), spawnImpl = spawn,
  platform = process.platform, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  onStarted = ignore, onSettled = ignore } = {}) {
  const invalid = Object.freeze({ status: 'rejected', saved: false });
  if (!exact(request, ['filePath', 'parentIdentity', 'draft', 'expiresAtMs', 'signal', 'current', 'authorizeCommit'])) return Promise.resolve(invalid);
  const { filePath, parentIdentity, expiresAtMs, signal, current, authorizeCommit } = request;
  const draft = normalizeOwnedDraftSnapshot(request.draft);
  const live = () => { try { return !signal?.aborted && now() < expiresAtMs && current() === true; } catch { return false; } };
  if (platform !== 'win32' || !filePath || normalizeTextPath(filePath) !== filePath || typeof parentIdentity !== 'string' || !HASH.test(parentIdentity)
      || !draft || !signal || typeof signal.addEventListener !== 'function' || typeof current !== 'function' || typeof authorizeCommit !== 'function'
      || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 8000 || !live()) return Promise.resolve(invalid);
  const operationId = crypto.randomBytes(24).toString('hex');
  return new Promise(resolve => {
    let child, timer, buffer = '', bytes = 0, settled = false, ready = false, committed = false, saved = false;
    let lifetimeReleased = false;
    function releaseLifetime() { if (lifetimeReleased) return; lifetimeReleased = true; try { onSettled(); } catch { /* main metadata hook only */ } }
    function finish(status, kill = false) {
      if (settled) return; settled = true; clearTimer(timer); signal.removeEventListener('abort', abort); buffer = '';
      if (child) {
        child.stdout?.removeListener('data', onData); child.stdout?.removeListener('error', abort);
        child.stdin?.removeListener('error', abort); child.removeListener('close', onClose); child.removeListener('error', abort);
        child.on('error', ignore); child.stdout?.on('error', ignore); child.stdin?.on('error', ignore);
        if (kill) { try { child.kill(); } catch { /* only owned child, no tree kill */ } }
        child = null;
      }
      resolve(Object.freeze(status === 'saved' ? { status, saved: true, textSha256: draft.textSha256, utf8Bytes: draft.utf8Bytes }
        : { status, saved: false }));
    }
    function abort() { finish('uncertain', true); }
    function onClose(code) { finish(code === 0 && saved && committed && !buffer.trim() && live() ? 'saved' : 'uncertain'); }
    function onData(chunk) {
      if (settled) return;
      bytes += Buffer.byteLength(chunk); if (bytes > 2048 || !live()) return abort();
      buffer += chunk;
      while (buffer.includes('\n') && !settled) {
        const end = buffer.indexOf('\n'), line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
        let row; try { row = JSON.parse(line); } catch { return abort(); }
        if (exact(row, ['operationId', 'status']) && row.operationId === operationId && row.status === 'ready' && !ready && !saved) {
          ready = true;
          // Promise rejection is always consumed, including a cancelled late reply.
          void Promise.resolve().then(() => { if (settled || !live()) return false; return authorizeCommit(); }).then(ok => {
            if (settled) return;
            if (ok !== true || !live()) return abort();
            committed = true;
            try { child.stdin.end(JSON.stringify({ operationId, commit: true }) + '\n'); } catch { abort(); }
          }, abort);
        } else if (exact(row, ['operationId', 'status', 'textSha256']) && row.operationId === operationId
            && row.status === 'saved' && row.textSha256 === draft.textSha256 && committed && !saved) saved = true;
        else return abort();
      }
    }
    try {
      child = spawnImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
      // Independent close watcher survives cancellation/finish listener cleanup.
      // A resolved uncertain result does NOT mean the native child has settled.
      child.once('close', releaseLifetime); try { onStarted(); } catch { /* no authority */ }
      timer = setTimer(abort, Math.max(1, expiresAtMs - now())); timer?.unref?.();
      signal.addEventListener('abort', abort, { once: true });
      child.stdout.setEncoding('utf8'); child.stdout.on('data', onData); child.stdout.on('error', abort);
      child.stdin.on('error', abort); child.on('error', abort); child.on('close', onClose);
      if (!live()) return abort();
      child.stdin.write(JSON.stringify({ operationId, filePath, parentIdentity, textSha256: draft.textSha256,
        textBase64: Buffer.from(draft.text, 'utf8').toString('base64'), expiresAtMs }) + '\n');
    } catch { if (!child) releaseLifetime(); abort(); }
  });
}
module.exports = { writeWindowsOwnedText };
