'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseWindowSourceHandle } = require('./windows-uia');
const { createResidentProbe } = require('./native-resident-probe');
const BLOCKED_IMAGES = /^(?:cmd|powershell|pwsh|wt|windowsterminal|wscript|cscript|mshta|rundll32|regsvr32|explorer|regedit|mmc|control|taskmgr|chrome|msedge|firefox|brave|opera)\.exe$/i;
const DEFAULT_SCRIPT_PATH = path.join(__dirname, 'windows-app-identity.ps1');
// The resident helper only changes process lifetime, never the per-read work: every request
// re-reads handle/pid/image and re-hashes the executable inside windows-app-identity.ps1.
const RESIDENT_ENABLED = process.env.WHALE_IDENTITY_WORKER !== '0';
const DEFAULT_TIMEOUT_MS = 8000;

function normalizeAppIdentity(value) {
  if (value?.ok !== true || !Number.isInteger(value.processId) || value.processId < 1
      || typeof value.processStarted !== 'string' || !/^\d{10,20}$/.test(value.processStarted)
      || typeof value.imagePathBase64 !== 'string' || value.imagePathBase64.length > 6000
      || typeof value.imageSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.imageSha256)) return null;
  const imagePath = Buffer.from(value.imagePathBase64, 'base64').toString('utf8');
  if (!path.win32.isAbsolute(imagePath) || imagePath.startsWith('\\\\') || /[\u0000-\u001f]/.test(imagePath)
      || !/\.exe$/i.test(imagePath) || imagePath.length > 2048) return null;
  return Object.freeze({ processId: value.processId, processStarted: value.processStarted,
    imagePath: path.win32.normalize(imagePath), imageSha256: value.imageSha256 });
}
function sameAppIdentity(a, b, includeProcess = true) {
  return Boolean(a && b && a.imagePath.toLowerCase() === b.imagePath.toLowerCase()
    && a.imageSha256 === b.imageSha256 && (!includeProcess
      || (a.processId === b.processId && a.processStarted === b.processStarted)));
}
function canApproveApplication(identity) {
  // Browser resource boundaries and system/command launchers are not implemented in B1.
  return Boolean(identity && !BLOCKED_IMAGES.test(path.win32.basename(identity.imagePath)));
}

// One-shot spawn: the original path (and the fallback when the resident helper is unusable).
function readIdentityOnce(spawnFn, scriptPath, handle, signal, timeoutMs) {
  return new Promise(resolve => {
    let child;
    try { child = spawnFn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath, '-WindowHandle', handle], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { resolve(null); return; }
    let output = '', settled = false;
    const finish = value => { if (settled) return; settled = true; clearTimeout(timer);
      signal?.removeEventListener('abort', abort); resolve(value); };
    const abort = () => { child.kill(); finish(null); };
    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; if (Buffer.byteLength(output) > 16384) abort(); });
    child.on('error', () => finish(null));
    child.on('close', code => { try { finish(code === 0 ? normalizeAppIdentity(JSON.parse(output.replace(/^\uFEFF/, '').trim())) : null); }
      catch { finish(null); } });
  });
}

function createWindowAppIdentityReader({
  spawnFn = spawn,
  scriptPath: defaultScriptPath = DEFAULT_SCRIPT_PATH,
  enabled = RESIDENT_ENABLED,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  idleMs = 30_000,
  maxRequests = 200,
} = {}) {
  const probe = createResidentProbe({ spawnFn, enabled, timeoutMs, idleMs, maxRequests, normalize: normalizeAppIdentity });

  function read(sourceId, options = {}) {
    const requestScript = typeof options.scriptPath === 'string' && options.scriptPath ? options.scriptPath : defaultScriptPath;
    const signal = options.signal;
    const handle = parseWindowSourceHandle(sourceId);
    if (!handle || signal?.aborted || process.platform !== 'win32') return Promise.resolve(null);
    if (!enabled) return readIdentityOnce(spawnFn, requestScript, handle, signal, timeoutMs);
    return probe.request(requestScript, { windowHandle: handle }, signal).then(outcome => {
      if (!outcome.failed) return outcome.value;
      if (signal?.aborted) return null;
      return readIdentityOnce(spawnFn, requestScript, handle, signal, timeoutMs);
    });
  }

  return { read, stop: probe.stop, status: probe.status };
}

const defaultReader = createWindowAppIdentityReader();

function readWindowAppIdentity(sourceId, { scriptPath = DEFAULT_SCRIPT_PATH, signal } = {}) {
  return defaultReader.read(sourceId, { scriptPath, signal });
}

module.exports = { normalizeAppIdentity, sameAppIdentity, canApproveApplication, readWindowAppIdentity,
  createWindowAppIdentityReader };
