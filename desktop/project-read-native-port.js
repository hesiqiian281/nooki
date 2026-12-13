'use strict';
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/fixtures/project-read-native-worker.py');
const OWNED = new WeakSet();
function fail() { const e = new Error('native_transport_failed'); e.code = 'source_unavailable'; throw e; }
function installedProjectPython() {
  const file = path.join(ROOT, 'engine/.venv/pyvenv.cfg');
  const bytes = fs.readFileSync(file); if (bytes.length > 4096) fail();
  const homes = [...bytes.toString('utf8').matchAll(/^home = (.+)\r?$/gm)];
  if (homes.length !== 1) fail();
  const python = path.win32.join(homes[0][1].trim(), 'python.exe');
  return fs.realpathSync(python);
}
function createPort({ enabled = false, python, expiresAtMs, readBytes = 524288, fault = 'none', signal, onSpawn = () => {}, copyMode = false, variant = 'normal', selectionRequired = false } = {}) {
  if (typeof enabled !== 'boolean') fail();
  if (!enabled) return null;
  // The runtime is the exact installed base interpreter attested by the outer
  // Python owner. No renderer/model pathname, executable, arguments or env.
  if (typeof python !== 'string' || !path.win32.isAbsolute(python) || python.toLowerCase() !== installedProjectPython().toLowerCase()
      || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= Date.now() || !Number.isInteger(readBytes) || readBytes < 1 || readBytes > 524288
      || !['none', 'read_ack_lost', 'close_ack_lost', 'hold_read_ack', ...(copyMode ? ['capture_reply_lost'] : [])].includes(fault) || !(signal instanceof AbortSignal) || typeof onSpawn !== 'function') fail();
  if (copyMode && !['normal', 'file-max', 'total-max', 'files-max', 'bad-utf8', 'nul'].includes(variant)) fail();
  const version = selectionRequired ? 'project-read-copy-select-native-v1' : copyMode ? 'project-read-copy-native-v1' : 'project-read-native-v1';
  const maxReply = copyMode ? 400000 : 65536; // base64 of <=256KiB; old bound unchanged
  let approvalRef = null;
  const nonce = crypto.randomBytes(24).toString('hex');
  let child = null, pending = null, buffer = Buffer.alloc(0), closing = null, exited = false, exitCode = null, error = null;
  let last = null, spawnedPid = null, stderrBytes = 0, timer = null, used = false, forcedExit = false, exitSignal = null;
  let exitResolve;
  const exit = new Promise(resolve => { exitResolve = resolve; });
  const token = () => crypto.randomBytes(24).toString('hex');
  function cancel() {
    // close already sent cancellation and owns the terminal RPC/EOF. A second
    // authority/session cancel must not destroy that pending close ACK by
    // writing to an ended stream.
    if (!closing && child && !exited && !child.stdin.destroyed && !child.stdin.writableEnded)
      child.stdin.write(JSON.stringify({ version, nonce, cancel: true }) + '\n');
  }
  function state() { return { started: Boolean(child), pid: spawnedPid, exited, exitCode, error, lastState: last?.state || null,
    cleanup: !child || exited ? 'complete' : 'pending', stderrBytes, pending: Boolean(pending), forcedExit, exitSignal, productionReady: false }; }
  async function rpc(op, extra = {}) {
    if (!child || exited || pending || (closing && op !== 'close')) fail();
    if (op !== 'close' && (signal.aborted || Date.now() >= expiresAtMs)) fail();
    const requestId = token();
    const frame = { version, nonce, requestId, op, ...extra };
    if (op === 'seed') Object.assign(frame, { expiresAtMs, readBytes, fault, ownerPid: process.pid });
    if (op === 'seed' && copyMode) frame.variant = variant;
    return new Promise((resolve, reject) => {
      pending = { requestId, resolve, reject };
      child.stdin.write(JSON.stringify(frame) + '\n', err => { if (err && pending?.requestId === requestId) { pending = null; reject(err); } });
    });
  }
  async function seed() {
    if (used || signal.aborted || Date.now() >= expiresAtMs) fail();
    used = true;
    child = spawn(python, ['-I', '-S', '-B', copyMode ? path.join(ROOT, 'scripts/fixtures/project-read-copy-native-worker.py') : SCRIPT,
      selectionRequired ? '--owned-copy-select-native-only' : copyMode ? '--owned-copy-native-only' : '--owned-native-only'], { cwd: ROOT, windowsHide: true,
      env: Object.fromEntries(['SystemRoot', 'TEMP', 'TMP'].filter(k => process.env[k]).map(k => [k, process.env[k]])), stdio: ['pipe', 'pipe', 'pipe'] });
    spawnedPid = child.pid;
    child.stdin.on('error', () => { error ||= 'stdin_failed'; });
    child.on('error', () => { error = 'spawn_failed'; });
    child.on('close', (code, osSignal) => {
      exited = true; exitCode = code; exitSignal = osSignal; clearTimeout(timer); signal.removeEventListener('abort', cancel);
      if (pending) { pending.reject(new Error('native_exit')); pending = null; }
      exitResolve();
    });
    child.stderr.on('data', data => { stderrBytes += data.length; if (stderrBytes > 16384) child.kill(); });
    child.stdout.on('data', data => {
      buffer = Buffer.concat([buffer, data]);
      if (buffer.length > maxReply+1) { error = 'reply_limit'; child.kill(); return; }
      const at = buffer.indexOf(10); if (at < 0) return;
      const line = buffer.subarray(0, at); buffer = buffer.subarray(at + 1);
      try {
        const v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line));
        if (!pending || buffer.length || Object.keys(v).sort().join() !== ['version', 'nonce', 'requestId', 'pid', 'ok', 'code', 'result', 'state'].sort().join()
            || v.version !== version || v.nonce !== nonce || v.requestId !== pending.requestId || v.pid !== spawnedPid
            || typeof v.ok !== 'boolean' || typeof v.code !== 'string' || v.state?.productionReady !== false) fail();
        last = v; const row = pending; pending = null; row.resolve(v);
      } catch { error = 'reply_invalid'; child.kill(); }
    });
    signal.addEventListener('abort', cancel, { once: true });
    // Actual original absolute deadline, not a renewed helper lifetime.
    timer = setTimeout(() => { cancel(); child.kill(); }, Math.max(1, expiresAtMs - Date.now()));
    onSpawn(spawnedPid);
    return rpc('seed');
  }
  async function close() {
    if (closing) return closing;
    closing = (async () => {
      if (!child) return state();
      const killTimer = setTimeout(() => { if (!exited) { forcedExit = true; child.kill(); } }, 1000);
      cancel();
      if (pending) { await new Promise(resolve => { const t = setTimeout(resolve, 200); exit.then(() => { clearTimeout(t); resolve(); }); }); }
      if (!exited && !pending) {
        try { const receipt = rpc('close'); child.stdin.end(); await receipt; } catch { /* exact exit remains required */ }
      }
      if (!exited) { child.stdin.end(); await exit; }
      await exit; clearTimeout(killTimer); return state();
    })();
    return closing;
  }
  const port = Object.freeze({ seed, prepare: () => rpc('prepare'), verify: () => rpc('verify'),
    ...(selectionRequired ? { selectFiles: relativeFiles => rpc('select_files', { relativeFiles }) } : {}),
    ...(copyMode ? { authorize: async metadataDigest => {
      if (approvalRef || typeof metadataDigest !== 'string' || !/^[a-f0-9]{64}$/.test(metadataDigest)) fail();
      const result = await rpc('authorize', { metadataDigest });
      if (result.ok) {
        if (typeof result.result?.approvalRef !== 'string' || !/^[a-f0-9]{48}$/.test(result.result.approvalRef)) fail();
        approvalRef = result.result.approvalRef;
      }
      return result;
    } } : {}),
    capture: () => { const ref = approvalRef; approvalRef = null;
      return copyMode ? rpc('capture', { approvalRef: ref }) : rpc('capture'); }, cancel, close, state });
  OWNED.add(port); return port;
}
function createOwnedProjectNativePortForTest(options = {}) {
  if (['copyMode', 'variant', 'selectionRequired'].some(k => Object.hasOwn(options, k))) fail();
  return createPort(options);
}
function createOwnedCopyNativePortForTest(options = {}) {
  if (['copyMode', 'selectionRequired'].some(k => Object.hasOwn(options, k))) fail();
  return createPort({ ...options, copyMode: true });
}
function createOwnedCopySelectionPortForTest(options = {}) {
  if (['copyMode', 'selectionRequired'].some(k => Object.hasOwn(options, k))) fail();
  return createPort({ ...options, copyMode: true, selectionRequired: true });
}
module.exports = Object.freeze({ createOwnedProjectNativePortForTest, createOwnedCopyNativePortForTest, createOwnedCopySelectionPortForTest,
  isOwnedProjectNativePort: port => OWNED.has(port), installedProjectPython });
