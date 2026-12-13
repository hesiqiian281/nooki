'use strict';
// Explicit independent fixture owner only. Not imported by main or source-launch.
const { spawn } = require('node:child_process');
const path = require('node:path');
const { installedProjectPython } = require('./project-read-native-port');
const wire = require('./local-code-channel');
const ROOT = path.resolve(__dirname, '..');
function createHost({ enabled = false, lifetimeMs = 60000, maxActions = 30, readBytes = 524288, copyMode = false,
  selectionRequired = false, selectOwnedFiles } = {}) {
  if (typeof enabled !== 'boolean') throw Error('enablement_invalid');
  if (!enabled) return null;
  if (!Number.isInteger(lifetimeMs) || lifetimeMs < 500 || lifetimeMs > 120000 || !Number.isInteger(maxActions) || maxActions < 1 || maxActions > 30
      || !Number.isInteger(readBytes) || readBytes < 1 || readBytes > 524288) throw Error('configuration_invalid');
  if (selectionRequired && typeof selectOwnedFiles !== 'function' || !selectionRequired && selectOwnedFiles !== undefined) throw Error('configuration_invalid');
  // Admission fixes one deadline. Buttons, native confirmation and retries never renew it.
  const expiresAtMs = Date.now() + lifetimeMs;
  let child = null, pending = null, output = Buffer.alloc(0), stderr = Buffer.alloc(0), started = false;
  let exited = false, exitCode = null, closing = null, receipt = null, failure = null, last = null, timer;
  let resolveExit;
  let picker = null, selectionSeen = false;
  const exit = new Promise(resolve => { resolveExit = resolve; });
  function view() {
    const expired = Date.now() >= expiresAtMs;
    return { phase: failure ? 'failed' : closing ? 'closed' : expired ? 'stopped' : last?.phase || 'idle', reason: failure || (expired ? 'expired' : last?.reason) || 'none',
      expiresAtMs, remainingMs: Math.max(0, expiresAtMs - Date.now()), started, exited, exitCode,
      cleanup: !picker && (!child || exited && receipt?.closed?.cleanup === 'complete') ? 'complete' : 'pending',
      source: copyMode ? 'fixed-owned-cooperative-copy' : 'fixed-owned-native-fixture',
      ...(copyMode ? { contractVersion: 'cooperative-local-copy-v1', confirmation: closing || failure || expired ? null : last?.confirmation || null } : {}),
      ...(selectionRequired ? { fileSelectionRequired: true, fileSelectionPending: Boolean(picker) } : {}),
      io: last?.io || null, actionsUsed: last?.actionsUsed || 0, root: closing || failure || expired ? null : last?.root || null,
      native: last?.native || null, originalBudget: last?.originalBudget || null, productionReady: false, applicationParentLedgerBound: false };
  }
  function alive() { if (closing || failure || Date.now() >= expiresAtMs) throw Error('parent_stopped'); }
  function send(value) {
    if (pending) return Promise.reject(Error('busy'));
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      child.stdin.write(JSON.stringify(value)+'\n', err => { if (err && pending) { pending.reject(Error('owner_stdin_failed')); pending = null; } });
    });
  }
  async function start() {
    alive(); if (started) return;
    started = true;
    child = spawn(installedProjectPython(), ['-I', '-S', '-B', path.join(ROOT, selectionRequired ? 'scripts/fixtures/project-read-copy-select-owner-worker.py' : copyMode ? 'scripts/fixtures/project-read-copy-owner-worker.py' : 'scripts/fixtures/project-read-owner-worker.py'),
      selectionRequired ? '--owned-copy-select-parent-only' : copyMode ? '--owned-copy-parent-only' : '--owned-project-parent-only'],
      { cwd: ROOT, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        env: Object.fromEntries(['SystemRoot', 'TEMP', 'TMP'].filter(k => process.env[k]).map(k => [k, process.env[k]])) });
    child.stdin.on('error', () => { failure ||= 'owner_stdin_failed'; });
    child.on('error', () => { failure ||= 'owner_spawn_failed'; });
    child.on('close', code => {
      exited = true; exitCode = code; clearTimeout(timer);
      try { receipt = JSON.parse(stderr.toString('utf8')); } catch { failure ||= 'owner_close_receipt_missing'; }
      if (code !== 0 || receipt?.closed?.cleanup !== 'complete' || receipt?.closed?.failed || receipt?.closed?.nativeWorkers?.some(w => !w.exited)) failure ||= 'owner_cleanup_failed';
      if (pending) { pending.reject(Error('owner_exit')); pending = null; }
      resolveExit();
    });
    child.stderr.on('data', data => { stderr = Buffer.concat([stderr, data]); if (stderr.length > 32768) { failure = 'owner_stderr_limit'; child.kill(); } });
    child.stdout.on('data', data => {
      output = Buffer.concat([output, data]);
      if (output.length > 65537) { failure = 'owner_reply_limit'; child.kill(); return; }
      const at = output.indexOf(10); if (at < 0) return;
      const line = output.subarray(0, at); output = output.subarray(at+1);
      try {
        const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line));
        if (selectionRequired && value?.selectionRequest) {
          if (!pending || selectionSeen || !wire.exact(value, ['selectionRequest'])
              || !wire.exact(value.selectionRequest, ['selectionRef', 'rootPath', 'relativeFiles', 'expiresAtMs'])) throw Error('selection_invalid');
          selectionSeen = true;
          const request = value.selectionRequest;
          picker = Promise.resolve().then(() => { alive(); return selectOwnedFiles(request); }).then(result => {
            alive();
            if (exited || child.stdin.destroyed || child.stdin.writableEnded) throw Error('parent_stopped');
            child.stdin.write(JSON.stringify({ selectionReply: request.selectionRef, result })+'\n');
          }).catch(e => {
            const code = e.code || e.message;
            if (!closing || !['cancelled','expired','document_changed','task_changed','owner_gone','locked','released','parent_stopped'].includes(code)) {
              failure ||= /^[a-z_]{1,48}$/.test(code) ? code : 'selection_invalid';
            }
            void close();
          }).finally(() => { picker = null; });
          return;
        }
        if (!pending || output.length || !(value.ready === true || value.reply || value.error)) throw Error();
        const p = pending; pending = null; p.resolve(value);
      } catch { failure = 'owner_reply_invalid'; child.kill(); }
    });
    timer = setTimeout(() => { failure ||= 'expired'; void close(); }, Math.max(1, expiresAtMs - Date.now()));
    const boot = await send({ expiresAtMs, maxActions, readBytes, fault: 'none' });
    if (boot.ready !== true || boot.budget?.modelCallsOutstanding !== 0) throw Error('owner_boot_failed');
    alive();
  }
  async function command(kind, data = {}) {
    if (!['select', 'approve', 'list', 'read', 'search', 'clear'].includes(kind) || !wire.exact(data, Object.keys(data))) throw Error('request_invalid');
    alive();
    if (!started) { if (kind !== 'select') throw Error('not_selected'); await start(); }
    const answer = await send({ kind, data });
    alive();
    if (!answer.reply?.ok || answer.error) { failure = 'parent_stopped'; await close(); throw Error('parent_stopped'); }
    const result = answer.reply.result;
    if (['select', 'approve', 'clear'].includes(kind)) last = { ...result, originalBudget: answer.budget };
    if (['list', 'read', 'search'].includes(kind)) {
      const { ownerState, ...value } = result;
      if (!ownerState) { failure = 'owner_reply_invalid'; await close(); throw Error('owner_reply_invalid'); }
      last = { ...ownerState, originalBudget: answer.budget };
      return value;
    }
    return view();
  }
  async function close() {
    if (closing) return closing;
    closing = (async () => {
      clearTimeout(timer);
      if (!child) return view();
      if (!exited && !child.stdin.destroyed) { child.stdin.write(JSON.stringify({ cancel: true })+'\n'); child.stdin.end(); }
      const kill = setTimeout(() => { if (!exited) { failure ||= 'owner_forced_exit'; child.kill(); } }, 6000);
      await exit; clearTimeout(kill); return view();
    })();
    return closing;
  }
  return Object.freeze({ command, state: view, close, inspectForTest: () => ({ receipt, pid: child?.pid || null, stderrBytes: stderr.length,
    diagnostic: receipt ? null : stderr.toString('utf8') }) });
}
function createOwnedProjectReadHostForTest(options = {}) {
  if (['copyMode', 'selectionRequired', 'selectOwnedFiles'].some(k => Object.hasOwn(options, k))) throw Error('configuration_invalid');
  return createHost(options);
}
function createOwnedCopyReadHostForTest(options = {}) {
  if (['copyMode', 'selectionRequired', 'selectOwnedFiles'].some(k => Object.hasOwn(options, k))) throw Error('configuration_invalid');
  return createHost({ ...options, copyMode: true });
}
function createOwnedCopySelectionHostForTest(options = {}) {
  if (['copyMode', 'selectionRequired'].some(k => Object.hasOwn(options, k))) throw Error('configuration_invalid');
  return createHost({ ...options, copyMode: true, selectionRequired: true });
}
module.exports = Object.freeze({ createOwnedProjectReadHostForTest, createOwnedCopyReadHostForTest, createOwnedCopySelectionHostForTest });
