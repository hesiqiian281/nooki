'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { validRect } = require('./computer-geometry');
const { createResidentProbe } = require('./native-resident-probe');
const handlePattern = /^\d{1,20}$/;
const DEFAULT_SCRIPT_PATH = path.join(__dirname, 'windows-window-lease.ps1');
// The resident helper only changes process lifetime, never the per-request work: every
// request re-reads ownership, geometry and popup labels inside windows-window-lease.ps1.
const RESIDENT_ENABLED = process.env.WHALE_LEASE_WORKER !== '0';
const DEFAULT_TIMEOUT_MS = 8000;
const UNAVAILABLE = Object.freeze({ ok: false, status: 'lease_unavailable' });
const PRESERVED_STATUSES = Object.freeze(['foreign_foreground', 'locked', 'target_closed']);
// Diagnostics ride next to the status, never as the raw native text: a PowerShell exception
// quotes user paths and window titles. Only this shape is allowed out of the module.
const DIAGNOSTIC_TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const STDERR_LIMIT = 4096;
const FATAL_SPAWN_CODES = Object.freeze({ ENOENT: 'powershell_missing', EACCES: 'access_denied',
  EPERM: 'access_denied', ENOTDIR: 'script_missing', EISDIR: 'script_missing' });
// A second identical spawn cannot fix these: the script is absent, unreadable or unparsable.
// Everything else keeps its single fallback, because an ordinary helper crash is transient.
const FATAL_NATIVE_TEXT = Object.freeze([
  [/access (is )?denied|permission denied|unauthorizedaccess|拒绝访问/i, 'access_denied'],
  [/cannot find|could not find|does not exist|找不到|不存在/i, 'script_missing'],
  [/parsererror|unexpected token|missing (expression|terminator)|syntax(tic)? error/i, 'syntax_error'],
  [/execution ?policy|running scripts is disabled/i, 'execution_policy_blocked'],
]);

function normalizeLeaseWindow(row) {
  if (!row || !handlePattern.test(row.handle) || !Number.isInteger(row.processId) || row.processId < 1
      || !Array.isArray(row.runtimeId) || row.runtimeId.length < 1 || row.runtimeId.length > 16 || !row.runtimeId.every(Number.isInteger)
      || !validRect(row.windowRect) || !validRect(row.clientRect) || !Number.isInteger(row.dpi) || row.dpi < 48 || row.dpi > 768
      || typeof row.titleBase64 !== 'string' || row.titleBase64.length > 1280 || typeof row.className !== 'string' || row.className.length > 120
      || ['visible','foreground','enabled'].some(key => typeof row[key] !== 'boolean')) return null;
  const title = Buffer.from(row.titleBase64, 'base64').toString('utf8');
  if (!title.trim() || title.length > 240 || /[\u0000-\u001f\u007f]/.test(title)) return null;
  return Object.freeze({ handle: row.handle, sourceId: `window:${row.handle}:0`, processId: row.processId, title,
    runtimeId: Object.freeze([...row.runtimeId]), className: row.className, windowRect: Object.freeze({ ...row.windowRect }),
    clientRect: Object.freeze({ ...row.clientRect }), dpi: row.dpi, visible: row.visible, foreground: row.foreground, enabled: row.enabled });
}
// The native side answers with the real reason (access_denied, popup_foreign_control, ...) or,
// when it threw, with the exception text. Keep the reason visible without echoing the text.
function diagnosticStatus(raw) {
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  if (!text) return '';
  if (DIAGNOSTIC_TOKEN.test(text)) return text;
  for (const [pattern, reason] of FATAL_NATIVE_TEXT) if (pattern.test(text)) return reason;
  return 'unclassified';
}
function classifyFailure(failure) {
  const code = typeof failure?.code === 'string' ? failure.code : '';
  if (FATAL_SPAWN_CODES[code]) return { retryable: false, reason: FATAL_SPAWN_CODES[code] };
  if (code === 'timeout' || code === 'aborted') return { retryable: false, reason: code };
  if (code === 'invalid_output' || code === 'result_too_large') return { retryable: false, reason: code };
  const text = typeof failure?.text === 'string' ? failure.text : '';
  for (const [pattern, reason] of FATAL_NATIVE_TEXT) if (pattern.test(text)) return { retryable: false, reason };
  return { retryable: true, reason: 'helper_failed' };
}
function normalizeLeaseSnapshot(raw) {
  if (raw?.ok !== true) {
    // 'lease_unavailable' stays the outward classification; nativeStatus carries what the
    // native side actually said so a log can tell access_denied from window_gone.
    const nativeStatus = diagnosticStatus(raw?.status);
    const status = PRESERVED_STATUSES.includes(raw?.status) ? raw.status : UNAVAILABLE.status;
    return nativeStatus ? { ok: false, status, nativeStatus } : { ok: false, status };
  }
  const root = normalizeLeaseWindow(raw.root), target = normalizeLeaseWindow(raw.target);
  if (!root || !target || !Array.isArray(raw.ownerChain) || raw.ownerChain.length > 2 || !raw.ownerChain.every(h => handlePattern.test(h))
      || !Array.isArray(raw.labelsBase64) || raw.labelsBase64.length > 80 || raw.labelsBase64.some(s => typeof s !== 'string' || s.length > 640)
      || typeof raw.password !== 'boolean' || typeof raw.truncated !== 'boolean') return { ok: false, status: 'lease_unavailable' };
  const labels = raw.labelsBase64.map(s => Buffer.from(s, 'base64').toString('utf8'));
  if (labels.some(s => s.length > 180 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s))) return { ok: false, status: 'lease_unavailable' };
  return Object.freeze({ ok: true, root, target, ownerChain: Object.freeze([...raw.ownerChain]), labels: Object.freeze(labels), password: raw.password, truncated: raw.truncated });
}
function readStderr(child) {
  const state = { text: '' };
  try {
    child.stderr?.setEncoding?.('utf8');
    child.stderr?.on?.('data', chunk => { if (state.text.length < STDERR_LIMIT) state.text += chunk; });
  } catch { /* a child without stderr still classifies as unknown */ }
  return state;
}
function spawnErrorCode(error) { return typeof error?.code === 'string' ? error.code : 'spawn_failed'; }

// One-shot spawn: the original path (and the fallback when the resident helper is unusable).
// Resolves { value } for a native answer and { failure } for a transport failure, so the
// caller can tell a reason it may retry from one it must not.
function readLeaseOnce(spawnFn, scriptPath, payload, signal, timeoutMs) {
  return new Promise(resolve => {
    let settled = false, child, timer;
    const finish = outcome => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(outcome); };
    const abort = () => { child?.kill(); finish({ failure: { code: 'aborted' } }); };
    let stderr = { text: '' };
    try {
      child = spawnFn('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',scriptPath], { windowsHide: true, stdio: ['pipe','pipe','pipe'] });
      stderr = readStderr(child);
      let output = ''; timer = setTimeout(() => { child?.kill(); finish({ failure: { code: 'timeout', text: stderr.text } }); }, timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      child.stdin.on('error', () => finish({ failure: { code: 'stdin_closed', text: stderr.text } }));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => { output += chunk; if (Buffer.byteLength(output) > 64000) { child.kill(); finish({ failure: { code: 'result_too_large' } }); } });
      child.on('error', error => finish({ failure: { code: spawnErrorCode(error), text: stderr.text } }));
      child.on('close', code => {
        if (code !== 0) { finish({ failure: { code: `exit_${code}`, text: stderr.text } }); return; }
        try { finish({ value: normalizeLeaseSnapshot(JSON.parse(output.trim())) }); }
        catch { finish({ failure: { code: 'invalid_output', text: stderr.text } }); }
      });
      child.stdin.end(JSON.stringify(payload)); if (signal?.aborted) abort();
    } catch (error) { finish({ failure: { code: spawnErrorCode(error), text: stderr.text } }); }
  });
}

function createWindowLeaseReader({
  spawnFn = spawn,
  scriptPath: defaultScriptPath = DEFAULT_SCRIPT_PATH,
  enabled = RESIDENT_ENABLED,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  idleMs = 30_000,
  maxRequests = 200,
} = {}) {
  let workerFailure = null;
  // Observation only: the probe keeps its own listeners and contract. Watching the helper's
  // spawn lets a "the script never started" failure be told apart from a transient crash.
  function observeWorker(file, args, options) {
    workerFailure = null;
    const child = spawnFn(file, args, { ...options, stdio: ['pipe','pipe','pipe'] });
    if (!child || typeof child !== 'object') return child;
    const stderr = readStderr(child);
    try {
      child.on?.('error', error => { workerFailure = { code: spawnErrorCode(error), text: stderr.text }; });
      child.on?.('close', code => { workerFailure = { code: Number.isInteger(code) ? `exit_${code}` : 'helper_closed', text: stderr.text }; });
    } catch { /* diagnostics are best effort */ }
    return child;
  }
  const probe = createResidentProbe({ spawnFn: observeWorker, enabled, timeoutMs, idleMs, maxRequests, normalize: normalizeLeaseSnapshot });

  function failureReceipt({ attempts, retried, retryReason, retryable }) {
    return { ok: false, status: UNAVAILABLE.status, attempts, retried, retryReason, retryable };
  }
  function scriptPresent(scriptPath) { try { return fs.statSync(scriptPath).isFile(); } catch { return false; } }

  function read(rootHandle, processId, options = {}) {
    const requestScript = typeof options.scriptPath === 'string' && options.scriptPath ? options.scriptPath : defaultScriptPath;
    const targetHandle = typeof options.targetHandle === 'string' ? options.targetHandle : '';
    const signal = options.signal;
    if (!handlePattern.test(String(rootHandle)) || !Number.isInteger(processId) || processId < 1
        || (targetHandle && !handlePattern.test(targetHandle)) || signal?.aborted
        || process.platform !== 'win32') return Promise.resolve(failureReceipt({ attempts: 0, retried: false, retryReason: 'invalid_request', retryable: false }));
    const payload = { rootHandle: String(rootHandle), processId, targetHandle };
    // The fallback spawn is the only retry there is: one per request, never a second.
    const oneShot = attempts => readLeaseOnce(spawnFn, requestScript, payload, signal, timeoutMs).then(outcome => {
      if (outcome.value) return outcome.value;
      const verdict = classifyFailure(outcome.failure);
      return failureReceipt({ attempts, retried: attempts > 1, retryReason: verdict.reason, retryable: verdict.retryable });
    });
    if (!enabled) return oneShot(1);
    return probe.request(requestScript, payload, signal).then(outcome => {
      if (!outcome.failed) {
        if (outcome.value) return outcome.value;
        // A helper that missed its own deadline was already killed: a second process would
        // only repeat the stall, which is the doubling this path used to pay for.
        return failureReceipt({ attempts: 1, retried: false, retryReason: signal?.aborted ? 'aborted' : 'helper_timeout', retryable: false });
      }
      if (signal?.aborted) return failureReceipt({ attempts: 1, retried: false, retryReason: 'aborted', retryable: false });
      const verdict = classifyFailure(workerFailure);
      if (!verdict.retryable) return failureReceipt({ attempts: 1, retried: false, retryReason: verdict.reason, retryable: false });
      // A script that is not on disk cannot answer, so check before paying for the process.
      if (!scriptPresent(requestScript)) return failureReceipt({ attempts: 1, retried: false, retryReason: 'script_missing', retryable: false });
      return oneShot(2);
    });
  }

  return { read, stop: probe.stop, status: probe.status };
}

const defaultReader = createWindowLeaseReader();

function readWindowLease(rootHandle, processId, options = {}) {
  return defaultReader.read(rootHandle, processId, options);
}

module.exports = { normalizeLeaseSnapshot, readWindowLease, createWindowLeaseReader };
