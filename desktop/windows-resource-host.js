'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizeTextPath, MAX_TEXT_BYTES } = require('./computer-resource-authorization');
const SHA = /^[a-f0-9]{64}$/;
const metrics = { activeHosts: 0, pendingChildren: 0, bufferedBytes: 0 };
function getWindowsResourceHostDiagnostics() { return Object.freeze({ ...metrics }); }
const fail = (status, issued = false) => Object.freeze({ ok: false, status,
  uncertain: issued, error: '受限文本打开无法核实；没有自动重试。' });

function resourceHostPayload(raw, now = Date.now()) {
  if (!raw || Array.isArray(raw) || Object.keys(raw).length !== 7
      || Object.keys(raw).some(key => !['imagePath', 'imageSha256', 'filePath', 'fileSha256', 'bytes', 'authorizeUntilMs', 'holdUntilMs'].includes(key))
      || typeof raw.imagePath !== 'string' || path.win32.basename(raw.imagePath).toLowerCase() !== 'notepad++.exe'
      || !normalizeTextPath(raw.imagePath.replace(/\.exe$/i, '.txt'))
      || !normalizeTextPath(raw.filePath) || typeof raw.imageSha256 !== 'string' || !SHA.test(raw.imageSha256)
      || typeof raw.fileSha256 !== 'string' || !SHA.test(raw.fileSha256)
      || !Number.isInteger(raw.bytes) || raw.bytes < 0 || raw.bytes > MAX_TEXT_BYTES
      || !Number.isSafeInteger(raw.authorizeUntilMs) || raw.authorizeUntilMs <= now || raw.authorizeUntilMs > now + 60000
      || !Number.isSafeInteger(raw.holdUntilMs) || raw.holdUntilMs < raw.authorizeUntilMs || raw.holdUntilMs > now + 600000) return null;
  return Object.freeze({ ...raw, operationId: crypto.randomBytes(24).toString('hex') });
}

// Private main-process helper. Launch success is NOT a window/screenshot/input grant.
// Locks remain held until release/cancel/deadline; no ShellExecute/file association/argv injection.
function runWindowsResourceHost(mode, raw, { scriptPath = path.join(__dirname, 'windows-resource-host.ps1'),
  signal, platform = process.platform, spawnImpl = spawn, current = () => false,
  beforeIssue = async () => false, now = Date.now, timeoutMs = 8000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let payload = resourceHostPayload(raw, now());
  if (!['inspect', 'open'].includes(mode) || !payload || signal?.aborted || platform !== 'win32') return Promise.resolve(fail('denied'));
  if (mode === 'open') {
    try { if (current() !== true) return Promise.resolve(fail('denied')); }
    catch { return Promise.resolve(fail('denied')); }
  }
  return new Promise(resolve => {
    let child, settled = false, issued = false, ready = false, released = false, lineBuffer = '', totalBytes = 0, bufferedBytes = 0, registered = false, childClosed = false;
    let timer, holdTimer;
    const ignoreError = () => {};
    const setBuffer = value => { lineBuffer = value; const size = Buffer.byteLength(value);
      metrics.bufferedBytes += size - bufferedBytes; bufferedBytes = size; };
    const release = () => {
      if (released) return;
      released = true; clearTimer(timer); clearTimer(holdTimer); timer = holdTimer = null;
      setBuffer(''); totalBytes = 0; if (registered) { registered = false; metrics.activeHosts--; }
      signal?.removeEventListener('abort', abort);
      if (child) {
        child.stdout.removeListener('data', onData); child.removeListener('error', abort);
        child.stdin.removeListener('error', abort); child.stdout.removeListener('error', abort);
        if (!childClosed) {
          child.on('error', ignoreError); child.stdin.on('error', ignoreError); child.stdout.on('error', ignoreError);
          try { child.stdin.end(); } catch { /* helper owns closing the pins */ }
          try { child.kill(); } catch { /* pendingChildren stays until actual close */ }
        }
      }
      current = () => false; beforeIssue = async () => false; payload = null;
    };
    const finish = result => {
      if (settled) return;
      settled = true; clearTimer(timer); timer = null;
      if (!result.ok || mode === 'inspect') release();
      else { child.stdout.removeListener('data', onData); setBuffer(''); totalBytes = 0; }
      resolve(result);
    };
    const abort = () => { if (settled) release(); else finish(fail(issued ? 'uncertain' : 'cancelled', issued)); };
    const safe = () => {
      try { return !released && !signal?.aborted && now() < payload.authorizeUntilMs && current() === true; }
      catch { return false; }
    };
    try {
      child = spawnImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath, '-Mode', mode], { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch { finish(fail('helper_failed')); return; }
    registered = true; metrics.activeHosts++; metrics.pendingChildren++;
    timer = setTimer(abort, Math.min(timeoutMs, payload.authorizeUntilMs - now()));
    holdTimer = setTimer(abort, Math.max(1, payload.holdUntilMs - now()));
    timer.unref?.(); holdTimer.unref?.();
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', abort); child.stdin.on('error', abort); child.stdout.on('error', abort);
    child.stdout.setEncoding('utf8');
    async function receive(line) {
      if (settled || released) return;
      let message;
      try { message = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { abort(); return; }
      if (message.operationId !== payload.operationId) { abort(); return; }
      if (message.ok !== true) {
        const reasons = { pin_failed: 'pins_unavailable', reparse_or_type: 'path_blocked', path_changed: 'path_blocked',
          fingerprint_changed: 'resource_changed', file_size_changed: 'resource_changed', elevated_host: 'adapter_unavailable' };
        const reason = typeof message.reasonCode === 'string' && Object.hasOwn(reasons, message.reasonCode)
          ? reasons[message.reasonCode] : 'helper_failed';
        finish(fail(issued ? 'uncertain' : reason, issued)); return;
      }
      if (message.event === 'inspected' && mode === 'inspect' && !ready) {
        if (message.imageSha256 !== payload.imageSha256 || message.fileSha256 !== payload.fileSha256
            || message.bytes !== payload.bytes || message.pinned !== true || now() >= payload.authorizeUntilMs) { abort(); return; }
        finish(Object.freeze({ ok: true, inspected: true, pinnedDuringInspection: true })); return;
      }
      if (message.event === 'ready' && mode === 'open' && !ready) {
        ready = true;
        if (message.imageSha256 !== payload.imageSha256 || message.fileSha256 !== payload.fileSha256
            || message.bytes !== payload.bytes || message.pinned !== true || !safe()) { abort(); return; }
        let approved = false;
        try { approved = await beforeIssue(); } catch { /* denied */ }
        if (approved !== true || !safe() || settled) { abort(); return; }
        // Anything after sending GO may have launched even if helper output is lost.
        issued = true;
        try { child.stdin.write(JSON.stringify({ operationId: payload.operationId, operation: 'go' }) + '\n'); }
        catch { abort(); }
        return;
      }
      if (message.event === 'launched' && mode === 'open' && ready && issued
          && Number.isInteger(message.processId) && message.processId > 0
          && typeof message.processStarted === 'string' && /^\d{10,20}$/.test(message.processStarted)
          && message.readOnlyRequested === true && message.pinned === true && safe()) {
        finish(Object.freeze({ ok: true, launched: true, processId: message.processId,
          processStarted: message.processStarted, readOnlyRequested: true,
          titleMarker: 'WhaleResource-' + payload.operationId,
          // Not serializable permission; live pins must survive until new window/file verification.
          live: () => !released && !signal?.aborted && now() < payload.holdUntilMs,
          release })); return;
      }
      abort();
    }
    function onData(chunk) {
      if (released) return;
      totalBytes += Buffer.byteLength(chunk);
      if (totalBytes > 16384) { abort(); return; }
      setBuffer(lineBuffer + chunk);
      let index;
      while ((index = lineBuffer.indexOf('\n')) !== -1) {
        const line = lineBuffer.slice(0, index).trim(); setBuffer(lineBuffer.slice(index + 1));
        if (line) void receive(line);
        if (released) break;
      }
    }
    child.stdout.on('data', onData);
    child.once('close', () => {
      childClosed = true; metrics.pendingChildren--; release(); finish(fail(issued ? 'uncertain' : 'helper_failed', issued));
      for (const emitter of [child, child.stdin, child.stdout]) emitter.removeListener('error', ignoreError);
      child = null;
    });
    if (signal?.aborted || (mode === 'open' && !safe())) abort();
    else try { child.stdin.write(JSON.stringify(payload) + '\n'); } catch { abort(); }
  });
}

// Called only after trusted native selection/confirmation. No renderer-supplied paths or executable.
async function openAuthorizedTextResource({ authorizer, grant, fields, application, expiresAtMs, signal,
  current, verifyTask, authorizeStep }, { runHost = runWindowsResourceHost, ...hostOptions } = {}) {
  let payload, target;
  try {
    if (typeof current !== 'function' || typeof verifyTask !== 'function' || typeof authorizeStep !== 'function' || !authorizer?.take
        || signal?.aborted || current() !== true) return fail('denied');
    const resource = await authorizer.take(grant, fields);
    if (!resource || resource.kind !== 'file' || signal?.aborted || current() !== true) return fail('denied');
    target = Object.freeze({ imagePath: application?.imagePath, imageSha256: application?.imageSha256, appRef: fields.appRef });
    payload = { imagePath: target.imagePath, imageSha256: target.imageSha256,
      filePath: resource.path, fileSha256: resource.sha256, bytes: resource.bytes,
      authorizeUntilMs: Math.min(grant?.row?.expiresAtMs ?? 0, expiresAtMs), holdUntilMs: expiresAtMs };
    if (!resourceHostPayload(payload)) return fail('denied');
  } catch { return fail('denied'); }
  let stepChecked = false;
  try {
    return await runHost('open', payload, { ...hostOptions, signal, current,
      beforeIssue: async () => {
        if (stepChecked || current() !== true || await verifyTask(target) !== true || current() !== true) return false;
        stepChecked = true;
        // Caller must bind this reservation to the original task/request budget, not a new counter.
        return authorizeStep() === true && current() === true;
      } });
  } catch { return fail('uncertain', true); }
}
module.exports = { resourceHostPayload, runWindowsResourceHost, openAuthorizedTextResource, getWindowsResourceHostDiagnostics };
