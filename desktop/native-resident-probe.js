'use strict';
const { spawn } = require('node:child_process');

// One long-lived powershell.exe per probe script, speaking line-JSON over stdio.
// Only the process lifetime changes: every request still re-reads the window, re-checks
// ownership and re-hashes whatever the script hashes. A probe never issues input.
function createResidentProbe({
  spawnFn = spawn,
  enabled = true,
  timeoutMs = 8000,
  idleMs = 30_000,
  maxRequests = 200,
  normalize = value => value,
} = {}) {
  let worker = null;
  let seq = 0;

  function destroyWorker(reason, owned = worker) {
    if (!owned || worker !== owned) return;
    worker = null;
    clearTimeout(owned.idleTimer);
    const pending = [...owned.pending.values()];
    owned.pending.clear();
    try { owned.child.stdin.end(); } catch { /* already gone */ }
    try { owned.child.kill(); } catch { /* already gone */ }
    // A request that never got an answer is a read-only probe, so the caller may re-run it
    // once through a fresh process. Nothing was written or clicked.
    for (const entry of pending) { clearTimeout(entry.timer); entry.settle({ failed: true }); }
  }

  function ensureWorker(scriptPath) {
    if (worker && worker.scriptPath !== scriptPath) destroyWorker('script_changed', worker);
    if (worker) return worker;
    let child;
    try {
      child = spawnFn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath, '-Server'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch { return null; }
    const owned = { child, scriptPath, pending: new Map(), buffer: '', idleTimer: null, served: 0 };
    worker = owned;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (worker !== owned) return;
      owned.buffer += chunk;
      if (owned.buffer.length > 32768) { destroyWorker('result_too_large', owned); return; }
      let index;
      while ((index = owned.buffer.indexOf('\n')) >= 0) {
        const line = owned.buffer.slice(0, index).trim();
        owned.buffer = owned.buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try { message = JSON.parse(line); } catch { destroyWorker('invalid_protocol', owned); return; }
        if (!message || typeof message !== 'object' || !Number.isSafeInteger(message.id)) {
          destroyWorker('invalid_protocol', owned); return;
        }
        const entry = owned.pending.get(Number(message.id));
        if (!entry) continue;
        owned.pending.delete(Number(message.id));
        clearTimeout(entry.timer);
        owned.served += 1;
        entry.settle({ value: normalize(message.result) });
        if (!owned.pending.size) {
          if (owned.served >= maxRequests) { destroyWorker('retired', owned); return; }
          owned.idleTimer = setTimeout(() => {
            if (!owned.pending.size) destroyWorker('idle', owned);
          }, idleMs);
          owned.idleTimer.unref?.();
        }
      }
    });
    child.on('error', () => destroyWorker('spawn_failed', owned));
    child.on('close', () => destroyWorker('closed', owned));
    child.stdin.on('error', () => destroyWorker('stdin_closed', owned));
    child.stdout.on('error', () => destroyWorker('stdout_closed', owned));
    return owned;
  }

  function request(scriptPath, payload, signal) {
    if (!enabled) return Promise.resolve({ failed: true });
    return new Promise(resolve => {
      const owned = ensureWorker(scriptPath);
      if (!owned) { resolve({ failed: true }); return; }
      clearTimeout(owned.idleTimer);
      const id = ++seq;
      let settled = false;
      const entry = { timer: null };
      const finish = outcome => {
        if (settled) return;
        settled = true;
        clearTimeout(entry.timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(outcome);
      };
      entry.settle = finish;
      const onAbort = () => {
        if (!owned.pending.delete(id)) return;
        if (!owned.pending.size) destroyWorker('aborted', owned);
        finish({ value: null });
      };
      owned.pending.set(id, entry);
      entry.timer = setTimeout(() => {
        if (!owned.pending.delete(id)) return;
        // A helper that misses its own deadline is never trusted again; the caller gets a
        // null value instead of a second spawn, so a stuck helper cannot double every probe.
        destroyWorker('timeout', owned);
        finish({ value: null });
      }, Math.max(1000, timeoutMs));
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) { onAbort(); return; }
      try { owned.child.stdin.write(JSON.stringify({ id, ...payload }) + '\n'); }
      catch { owned.pending.delete(id); destroyWorker('write_failed', owned); finish({ failed: true }); }
    });
  }

  return {
    request,
    stop: () => destroyWorker('stop'),
    status: () => (worker ? { pending: worker.pending.size, served: worker.served, script: worker.scriptPath } : null),
  };
}

module.exports = { createResidentProbe };
