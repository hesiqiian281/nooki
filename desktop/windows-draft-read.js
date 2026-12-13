'use strict';
const path = require('node:path'), crypto = require('node:crypto'), { spawn } = require('node:child_process');
const { normalizeDraftEvidence } = require('./computer-draft-authorization');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const HANDLE = /^[1-9]\d{0,19}$/, REF = /^[a-f0-9]{48}$/;
const CREATION = ['taskRef', 'appRef', 'creationRef', 'rootHandle', 'processId', 'editorHandle', 'documentId', 'previousDocumentId'];
const NATIVE = ['rootHandle', 'processId', 'editorHandle', 'documentId', 'readOnly', 'codePage', 'modified', 'textSha256', 'utf8Bytes', 'utf16Length'];
const runtime = v => Array.isArray(v) && v.length > 0 && v.length <= 16
  && v.every(n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647);
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === keys.length && Object.keys(v).every(k => keys.includes(k));
const ignoreLateError = () => {};

// Main-only, no production caller. verifyCreation is REQUIRED: native getters
// cannot prove anonymity/ownership. It must verify the main-owned creation
// transaction, anonymous buffer, application identity/lease/focus/risk BEFORE
// and AFTER reading. A title, empty buffer or changed pointer is not that proof.
async function readWindowsDraft({ creation, root, identity, editorRuntimeId, expiresAtMs, signal, current, verifyCreation } = {}, {
  scriptPath = path.join(__dirname, 'windows-draft-read.ps1'), spawnImpl = spawn,
  platform = process.platform, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const live = () => { try { return !signal?.aborted && now() < expiresAtMs && current() === true; } catch { return false; } };
  if (platform !== 'win32' || !exact(creation, CREATION)
      || !['taskRef', 'appRef', 'creationRef'].every(k => typeof creation[k] === 'string' && REF.test(creation[k]))
      || !['rootHandle', 'editorHandle', 'documentId', 'previousDocumentId'].every(k => typeof creation[k] === 'string' && HANDLE.test(creation[k]))
      || creation.documentId === creation.previousDocumentId || creation.editorHandle === creation.rootHandle
      || !Number.isInteger(creation.processId) || creation.processId < 1 || creation.processId > 2147483647
      || identity?.processId !== creation.processId || root?.processId !== creation.processId || root?.handle !== creation.rootHandle
      || typeof identity?.processStarted !== 'string' || !/^\d{10,20}$/.test(identity.processStarted)
      || !runtime(root?.runtimeId) || !runtime(editorRuntimeId)
      || typeof root?.title !== 'string' || root.title.length > 240 || /[\u0000-\u001f\u007f]/.test(root.title)
      || !signal || typeof signal.addEventListener !== 'function' || typeof current !== 'function' || typeof verifyCreation !== 'function'
      || ![now, setTimer, clearTimer, spawnImpl].every(fn => typeof fn === 'function')
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000 || !live()) return null;
  const pinned = Object.freeze({ ...creation });
  const deadline = Math.min(expiresAtMs, now() + 8000);
  // Snapshot all caller-owned arrays/strings BEFORE the first await.
  const operationId = crypto.randomBytes(24).toString('hex');
  const payload = { rootHandle: pinned.rootHandle, processId: pinned.processId, processStarted: identity.processStarted,
    rootRuntimeId: [...root.runtimeId], titleBase64: Buffer.from(root.title).toString('base64'),
    editorHandle: pinned.editorHandle, editorRuntimeId: [...editorRuntimeId], documentId: pinned.documentId,
    operationId, expiresAtMs: deadline };
  let fence;
  try {
    fence = createComputerResourceLifecycle({ signal, expiresAtMs: deadline, current: live, now, setTimer, clearTimer });
    if (await fence.wait(child => verifyCreation(pinned, { signal: child })) !== true) return null;
    const value = await fence.wait(childSignal => new Promise(resolve => {
      let child, output = '', bytes = 0, settled = false;
      function finish(result, kill = false) {
        if (settled) return;
        settled = true; childSignal.removeEventListener('abort', abort); output = ''; bytes = 0;
        if (child) {
          child.stdout?.removeListener('data', onData); child.stdout?.removeListener('error', abort);
          child.stdin?.removeListener('error', abort); child.removeListener('error', abort); child.removeListener('close', onClose);
          child.on('error', ignoreLateError); child.stdout?.on('error', ignoreLateError); child.stdin?.on('error', ignoreLateError);
          if (kill) { try { child.kill(); } catch { /* only this helper */ } } child = null;
        }
        resolve(result);
      }
      function abort() { finish(null, true); }
      function onData(chunk) {
        if (settled) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > 16384 || !fence.live()) { abort(); return; } output += chunk;
      }
      function onClose(code) {
        let result = null;
        try {
          if (code === 0 && fence.live()) {
            const row = JSON.parse(output.trim());
            if (exact(row, ['ok', 'operationId', ...NATIVE]) && row.ok === true && row.operationId === operationId
                && ['rootHandle', 'processId', 'editorHandle', 'documentId'].every(k => row[k] === pinned[k])) {
              // Native does NOT claim path:null. Trusted verification below is
              // what makes this anonymous-draft contract valid, not a getter.
              result = normalizeDraftEvidence({ ...Object.fromEntries(NATIVE.map(k => [k, row[k]])), path: null });
            }
          }
        } catch { /* no raw output is returned */ } finish(result);
      }
      try {
        child = spawnImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
          { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
        childSignal.addEventListener('abort', abort, { once: true });
        child.stdout.setEncoding('utf8'); child.stdout.on('data', onData); child.stdout.on('error', abort);
        child.stdin.on('error', abort); child.on('error', abort); child.on('close', onClose);
        if (!fence.live()) abort(); else child.stdin.end(JSON.stringify(payload) + '\n');
      } catch { abort(); }
    }));
    if (!value || await fence.wait(child => verifyCreation(pinned, { signal: child })) !== true) return null;
    return fence.live() ? value : null;
  } catch { return null; }
  finally { fence?.dispose(); }
}
module.exports = { readWindowsDraft };
