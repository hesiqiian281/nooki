'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const { appRecord } = require('./computer-authorization-policy');
const { launchDescriptor } = require('./computer-app-catalog');
const { normalizeAppIdentity, sameAppIdentity } = require('./windows-app-identity');
const { parseWindowSourceHandle } = require('./windows-uia');
const fail = status => ({ ok: false, status, error: '应用调度无法安全完成；没有自动重试。' });
function nativePayload(mode, value) {
  if (mode === 'list' && value == null) return {};
  if (mode === 'inspectFile') {
    if (typeof value?.imagePath !== 'string' || !appRecord({ imagePath: value.imagePath, imageSha256: '0'.repeat(64) })
        || Object.keys(value).some(key => key !== 'imagePath')) return null;
    return { imagePath: value.imagePath };
  }
  if (mode === 'launch') {
    if (Object.keys(value || {}).some(key => !['kind', 'imagePath', 'imageSha256'].includes(key))
        || value?.kind !== 'win32-exe') return null;
    const descriptor = launchDescriptor(value);
    return descriptor ? { imagePath: descriptor.imagePath, imageSha256: descriptor.imageSha256 } : null;
  }
  if (mode === 'activate') {
    if (!value || Object.keys(value).some(key => !['sourceId', 'identity'].includes(key))) return null;
    const handle = parseWindowSourceHandle(value.sourceId), record = appRecord(value.identity);
    if (!handle || !record || !Number.isInteger(value.identity.processId) || value.identity.processId < 1
        || !/^\d{10,20}$/.test(value.identity.processStarted)) return null;
    return { handle, ...value.identity };
  }
  return null;
}
function normalizeWindows(raw) {
  if (raw?.ok !== true || raw.truncated === true || !Array.isArray(raw.windows) || raw.windows.length > 100) return null;
  const rows = [], seen = new Set();
  for (const row of raw.windows) {
    if (!row || !/^\d{1,20}$/.test(row.handle) || !parseWindowSourceHandle(`window:${row.handle}:0`)
        || !Number.isInteger(row.processId) || row.processId < 1 || typeof row.titleBase64 !== 'string'
        || row.titleBase64.length > 2000 || typeof row.minimized !== 'boolean' || seen.has(row.handle)) return null;
    seen.add(row.handle);
    const name = Buffer.from(row.titleBase64, 'base64').toString('utf8').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 240);
    if (name) rows.push({ id: `window:${row.handle}:0`, name, processId: row.processId, minimized: row.minimized });
  }
  return rows;
}
// Additive diagnostics for the foreground fallback: the helper reports how it obtained the
// foreground (already / setforeground / alt-tap), how many SetForegroundWindow calls it made and
// it tapped ALT. On a refusal the same numbers describe the attempt that was refused instead of
// the one that won. They are surfaced, never trusted - success is still decided by
// normalizeAppIdentity + sameAppIdentity + raw.foreground - and a helper that omits them yields
// exactly the object this function returned before they existed.
function activationDiagnostics(raw) {
  const count = value => (Number.isInteger(value) && value >= 0 && value <= 16 ? value : undefined);
  const diagnostics = {};
  const activatedBy = raw.activatedBy;
  if (activatedBy === 'already' || activatedBy === 'setforeground' || activatedBy === 'alt-tap') {
    diagnostics.activatedBy = activatedBy;
  }
  const setTries = count(raw.setTries), altTap = count(raw.altTap);
  if (setTries !== undefined) diagnostics.setTries = setTries;
  if (altTap !== undefined) diagnostics.altTap = altTap;
  // Which route was live when the attempt ended. A refusal names it too, so a refusal that never
  // reached SetForegroundWindow cannot read like one that spent both attempts and a tap on it.
  const lastAttempt = raw.lastAttempt;
  if (lastAttempt === 'already' || lastAttempt === 'setforeground' || lastAttempt === 'alt-tap') {
    diagnostics.lastAttempt = lastAttempt;
  }
  // The fallback can withhold its tap while the user is already holding a key. That is not a tap:
  // only the literal is accepted, and it is dropped when the same reply claims the tap happened, so
  // a caller can never read a skipped tap as a successful one.
  if (raw.altTapSkipped === 'keys-down' && activatedBy !== 'alt-tap') diagnostics.altTapSkipped = 'keys-down';
  return diagnostics;
}
function runWindowsAppHost(mode, value, { scriptPath = path.join(__dirname, 'windows-app-host.ps1'), signal,
  platform = process.platform, spawnImpl = spawn } = {}) {
  const payload = nativePayload(mode, value);
  if (!payload || signal?.aborted || platform !== 'win32') return Promise.resolve(fail('denied'));
  return new Promise(resolve => {
    let child, settled = false, output = '', timer;
    const finish = result => { if (settled) return; settled = true; clearTimeout(timer);
      signal?.removeEventListener('abort', abort); resolve(result); };
    const abort = () => { child?.kill(); finish(fail(mode === 'launch' ? 'launch_uncertain' : 'cancelled')); };
    try { child = spawnImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath, '-Mode', mode], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch { finish(fail('helper_failed')); return; }
    timer = setTimeout(abort, 8000);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', () => finish(fail('helper_failed')));
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; if (Buffer.byteLength(output) > 65536) abort(); });
    child.on('close', code => {
      if (settled) return;
      try {
        const raw = code === 0 && JSON.parse(output.replace(/^\uFEFF/, '').trim());
        if (raw?.ok !== true) {
          const refused = fail(raw?.status === 'identity_changed' ? 'identity_changed' : 'helper_failed');
          // The helper reports the attempt it refused, not only the one it won; nothing else about
          // a refusal moves, and these activation-only fields never ride a list or launch failure.
          if (mode === 'activate') Object.assign(refused, activationDiagnostics(raw));
          return finish(refused);
        }
        if (mode === 'list') { const windows = normalizeWindows(raw); return finish(windows ? { ok: true, windows } : fail('invalid_windows')); }
        if (mode === 'inspectFile') {
          const identity = normalizeAppIdentity({ ...raw, processId: 1, processStarted: '100000000000000000' });
          return finish(identity && identity.imagePath.toLowerCase() === payload.imagePath.toLowerCase()
            ? { ok: true, identity: { imagePath: identity.imagePath, imageSha256: identity.imageSha256 } } : fail('invalid_image'));
        }
        if (mode === 'activate') {
          const identity = normalizeAppIdentity(raw);
          return finish(identity && sameAppIdentity(identity, value.identity) && raw.foreground === true
            ? { ok: true, identity, foreground: true, ...activationDiagnostics(raw) } : fail('activation_denied'));
        }
        // Launch PID is diagnostic only; it is never accepted as a window authorization.
        finish(raw.launched === true ? { ok: true, launched: true } : fail('launch_uncertain'));
      } catch { finish(fail(mode === 'launch' ? 'launch_uncertain' : 'invalid_result')); }
    });
    if (signal?.aborted) abort();
    else child.stdin.end(JSON.stringify(payload));
  });
}
module.exports = { runWindowsAppHost, nativePayload, normalizeWindows };
