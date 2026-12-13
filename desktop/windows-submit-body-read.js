'use strict';
const path = require('node:path'), { spawn } = require('node:child_process');
const HANDLE = /^[1-9]\d{0,19}$/, HASH = /^[a-f0-9]{64}$/;
const MAX_TEXT_BYTES = 1024 * 1024;
// The packed helper only ever reports a class from its own plain-text allowlist:
// Win32 `Edit`, the `RichEdit*` family, or a framework-generated `*.EDIT.*` host
// (WinForms reports `WindowsForms10.EDIT.app.0.xxxx`). Anything else is refused here
// as well, so a substituted helper cannot widen what this layer accepts.
const PLAIN_TEXT_CLASS = /^(?:Edit|RichEdit\d+W?|[A-Za-z0-9._]+\.EDIT\.[A-Za-z0-9._]+)$/;

// Returns only the digest and two lengths. The field's text never crosses this
// boundary, and the exact-key gate means no extra field can ride along either: a
// helper that grew a `text` member would be refused rather than quietly forwarded.
const EVIDENCE_KEYS = ['ok', 'controlHandle', 'controlClass', 'textSha256', 'utf8Bytes', 'utf16Length',
  'modified', 'readOnly', 'codePage'];
function normalizeSubmitBodyEvidence(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== EVIDENCE_KEYS.length
      || !EVIDENCE_KEYS.every(key => Object.hasOwn(value, key))
      || value.ok !== true || !HANDLE.test(String(value.controlHandle || ''))
      || typeof value.controlClass !== 'string' || value.controlClass.length > 64 || !PLAIN_TEXT_CLASS.test(value.controlClass)
      || typeof value.textSha256 !== 'string' || !HASH.test(value.textSha256)
      || !Number.isSafeInteger(value.utf8Bytes) || value.utf8Bytes < 0 || value.utf8Bytes > MAX_TEXT_BYTES
      || !Number.isSafeInteger(value.utf16Length) || value.utf16Length < 0
      || value.utf16Length > value.utf8Bytes || value.utf8Bytes > value.utf16Length * 3
      || typeof value.modified !== 'boolean' || value.readOnly !== false || value.codePage !== 65001) return null;
  return Object.freeze({ textSha256: value.textSha256, utf8Bytes: value.utf8Bytes,
    utf16Length: value.utf16Length, modified: value.modified });
}

// Read-only, hash-only body evidence for one bound window. The caller supplies the
// already-verified binding and an absolute deadline; this helper never extends it.
function readWindowsSubmitBody({ root, identity, expiresAtMs, signal } = {},
  { scriptPath = path.join(__dirname, 'windows-submit-body-read.ps1'), spawnImpl = spawn,
    platform = process.platform, now = Date.now } = {}) {
  if (platform !== 'win32' || signal?.aborted || !HANDLE.test(root?.handle || '')
      || !Number.isInteger(identity?.processId) || identity.processId < 1 || identity.processId > 2147483647
      || identity.processId !== root?.processId || !/^\d{10,20}$/.test(String(identity?.processStarted || ''))
      || !Array.isArray(root.runtimeId) || !root.runtimeId.length || root.runtimeId.length > 16
      || !root.runtimeId.every(n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647)
      || typeof root.title !== 'string' || root.title.length > 240 || /[\u0000-\u001f\u007f]/.test(root.title)
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000) return Promise.resolve(null);
  // Match the native helper's per-read deadline, not the longer task grant.
  // Process startup consumes this same budget; a late answer cannot revive it.
  const readExpiresAtMs = Math.min(expiresAtMs, now() + 8000);
  return new Promise(resolve => {
    let child, timer, output = '', settled = false;
    const finish = result => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(result); };
    const abort = () => { try { child?.kill(); } catch { /* only this helper */ } finish(null); };
    try {
      child = spawnImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
      timer = setTimeout(abort, Math.max(1, readExpiresAtMs - now())); signal?.addEventListener('abort', abort, { once: true });
      child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => { if (settled) return;
        output += chunk; if (Buffer.byteLength(output) > 16384) { output = ''; abort(); } });
      child.stdin.on('error', abort); child.on('error', abort);
      child.on('close', code => { try { finish(code === 0 && !signal?.aborted && now() < readExpiresAtMs
        ? normalizeSubmitBodyEvidence(JSON.parse(output.trim())) : null); } catch { finish(null); } });
      if (signal?.aborted) abort();
      else child.stdin.end(JSON.stringify({ rootHandle: root.handle, processId: identity.processId,
        processStarted: identity.processStarted, rootRuntimeId: root.runtimeId,
        titleBase64: Buffer.from(root.title).toString('base64'), expiresAtMs: readExpiresAtMs }));
    } catch { abort(); }
  });
}
module.exports = { readWindowsSubmitBody, normalizeSubmitBodyEvidence, PLAIN_TEXT_CLASS };
