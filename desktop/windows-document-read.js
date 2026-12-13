'use strict';
const path = require('node:path'), { spawn } = require('node:child_process');
const { normalizeDocumentEvidence } = require('./computer-document-scope');
function readWindowsDocument({ root, identity, expiresAtMs, signal }, { scriptPath = path.join(__dirname, 'windows-document-read.ps1'),
  spawnImpl = spawn, platform = process.platform, now = Date.now } = {}) {
  if (platform !== 'win32' || signal?.aborted || !/^[1-9]\d{0,19}$/.test(root?.handle || '')
      || !Number.isInteger(identity?.processId) || identity.processId < 1 || identity.processId > 2147483647
      || identity.processId !== root?.processId || !/^\d{10,20}$/.test(identity?.processStarted || '')
      || !Array.isArray(root.runtimeId) || !root.runtimeId.length || root.runtimeId.length > 16
      || !root.runtimeId.every(n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647)
      || typeof root.title !== 'string' || root.title.length > 240 || /[\u0000-\u001f\u007f]/.test(root.title)
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000) return Promise.resolve(null);
  return new Promise(resolve => {
    let child, timer, output = '', settled = false;
    const finish = result => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(result); };
    const abort = () => { try { child?.kill(); } catch { /* only this helper */ } finish(null); };
    try {
      child = spawnImpl('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',scriptPath],
        { windowsHide: true, shell: false, stdio: ['pipe','pipe','ignore'] });
      timer = setTimeout(abort, Math.min(8000, expiresAtMs - now())); signal?.addEventListener('abort', abort, { once: true });
      child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => { if (settled) return;
        output += chunk; if (Buffer.byteLength(output) > 16384) { output = ''; abort(); } });
      child.stdin.on('error', abort); child.on('error', abort);
      child.on('close', code => { try { finish(code === 0 && !signal?.aborted && now() < expiresAtMs
        ? normalizeDocumentEvidence(JSON.parse(output.trim())) : null); } catch { finish(null); } });
      if (signal?.aborted) abort();
      else child.stdin.end(JSON.stringify({ rootHandle: root.handle, processId: identity.processId, processStarted: identity.processStarted,
        rootRuntimeId: root.runtimeId, titleBase64: Buffer.from(root.title).toString('base64'), expiresAtMs }));
    } catch { abort(); }
  });
}
module.exports = { readWindowsDocument };
