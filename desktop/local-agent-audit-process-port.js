'use strict';
const issuedPorts = new WeakSet();

// Private owned-child transport. It never spawns, reads a path or creates a
// task permit. The nonce correlates this pipe; it is not application authority.
function createLocalAgentAuditProcessPort(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { ChildProcess } = require('node:child_process');
  const { performance } = require('node:perf_hooks');
  const { localAgentAuditRowIssuer } = require('./local-agent-audit-v2.contract');
  const { issueAuditOwnerProof } = require('./local-agent-runtime/audit-owner.contract');
  const { child, nonce, runId } = options;
  if (!(child instanceof ChildProcess) || !child.stdin || !child.stdout || !child.stderr
      || !Number.isSafeInteger(child.pid) || child.pid <= 0 || child.exitCode !== null || child.signalCode !== null
      || typeof nonce !== 'string' || !/^[a-f0-9]{48}$/.test(nonce)
      || typeof runId !== 'string' || !/^[a-f0-9]{48}$/.test(runId)) throw Error('audit_process_invalid');
  const protocol = 'local-agent-audit-io-v1';
  let ready = false, failed = false, ioFailed = false, stopping = false, ownerClosed = false, exitObserved = false;
  let pending = null, buffered = '', received = 0, stderrBytes = 0, sequence = 0, bytes = 0, issuer = null, closing = null;
  let resolveReady, resolveExit;
  let ownerBound = false;
  let stopStartedAt = null;
  const startup = new Promise(resolve => { resolveReady = resolve; });
  const ownerExit = new Promise(resolve => { resolveExit = resolve; });
  const listeners = [];
  function on(target, name, fn) { target.on(name, fn); listeners.push([target, name, fn]); }
  function endInput() { try { if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end(); } catch { failed = true; } }
  function fail() {
    if (stopStartedAt === null) stopStartedAt = performance.now();
    failed = ioFailed = true; resolveReady(false);
    if (pending) { const row = pending; pending = null; row.resolve(false); }
    endInput();
  }
  function acknowledge(line) {
    if (failed) return;
    let value;
    try {
      value = JSON.parse(line);
      if (JSON.stringify(value) !== line || !value || Array.isArray(value)
          || Object.keys(value).join(',') !== 'protocol,nonce,sequence,ok,code,committedBytes'
          || value.protocol !== protocol || value.nonce !== nonce || typeof value.ok !== 'boolean'
          || !Number.isSafeInteger(value.sequence) || !Number.isSafeInteger(value.committedBytes)
          || value.committedBytes < 0 || value.committedBytes > 8192) throw Error();
      if (!ready) {
        if (value.sequence !== 0 || value.ok !== true || value.code !== 'ready' || value.committedBytes !== 0) throw Error();
        ready = true; resolveReady(true); return;
      }
      if (!pending || value.sequence !== pending.sequence || value.ok !== true
          || value.code !== pending.code || value.committedBytes !== pending.bytes) throw Error();
      const row = pending; pending = null; bytes = row.bytes; row.resolve(true);
    } catch { fail(); }
  }
  function data(chunk) {
    received += Buffer.byteLength(chunk);
    if (received > 8192) { fail(); return; }
    buffered += chunk.toString('utf8');
    if (buffered.length > 1024 && !buffered.includes('\n')) { fail(); return; }
    let index;
    while ((index = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, index); buffered = buffered.slice(index + 1);
      if (Buffer.byteLength(line, 'utf8') > 512) { fail(); return; }
      acknowledge(line);
    }
    if (Buffer.byteLength(buffered, 'utf8') > 512) fail();
  }
  function request(operation, row, expectedBytes) {
    if (failed || ownerClosed || pending || !ready) return Promise.resolve(false);
    const id = ++sequence;
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    pending = { sequence: id, bytes: expectedBytes, code: operation === 'append' ? 'committed' : 'closed', resolve, promise };
    try {
      const frame = JSON.stringify({ protocol, nonce, sequence: id, operation, row }) + '\n';
      if (Buffer.byteLength(frame) > 4096 || id > 13) throw Error();
      child.stdin.write(frame, error => { if (error) fail(); });
    } catch { fail(); }
    return promise;
  }
  on(child.stdout, 'data', data);
  on(child.stdout, 'error', fail);
  // Never return stderr/OS exceptions to callers; consume it so pipes cannot block.
  on(child.stderr, 'data', chunk => { stderrBytes += Buffer.byteLength(chunk); if (stderrBytes > 8192) fail(); });
  on(child.stderr, 'error', fail);
  on(child.stdin, 'error', fail);
  on(child, 'error', fail);
  on(child, 'exit', () => { exitObserved = true; }); // not actual stdio/resource close
  on(child, 'close', (code, signal) => {
    ownerClosed = true;
    if (pending || !ready || code !== 0 || signal || buffered.length) fail();
    for (const [target, event, callback] of listeners.splice(0)) target.removeListener(event, callback);
    resolveReady(false);
    resolveExit(Object.freeze({ code, clean: !ioFailed && code === 0 && !signal }));
  });
  async function commit(row) {
    if (stopping || failed || !ready || pending || sequence >= 12) return false;
    try {
      const nextIssuer = localAgentAuditRowIssuer(row);
      if (!nextIssuer || (issuer && issuer !== nextIssuer) || row.runId !== runId || row.seq !== sequence + 1) throw Error();
      const text = JSON.stringify(row), expected = bytes + Buffer.byteLength(text + '\n', 'utf8');
      if (Buffer.byteLength(text + '\n', 'utf8') > 512 || expected > 8192) throw Error();
      const acknowledged = await request('append', text, expected);
      if (acknowledged && !failed) { issuer = nextIssuer; return true; }
    } catch { fail(); }
    return false;
  }
  function close() {
    if (closing) return closing;
    stopping = true;
    if (stopStartedAt === null) stopStartedAt = performance.now();
    closing = (async () => {
      if (pending) await pending.promise;
      const acknowledged = !failed && ready && !ownerClosed ? await request('close', null, bytes) : false;
      endInput();
      const actual = await ownerExit;
      return Object.freeze({ ok: acknowledged && actual.clean, code: acknowledged && actual.clean ? 'closed' : 'cleanup_uncertain' });
    })();
    return closing;
  }
  function revoke() {
    if (stopStartedAt === null) stopStartedAt = performance.now();
    stopping = failed = true; resolveReady(false);
    if (pending) { const row = pending; pending = null; row.resolve(false); }
    endInput(); return ownerExit;
  }
  function bindOwner(owner, signal) {
    if (ownerBound || ownerClosed || sequence || !owner || typeof owner !== 'object'
        || !(signal instanceof AbortSignal)) throw Error('audit_owner_invalid');
    ownerBound = true;
    const onAbort = () => { if (!stopping) revoke(); };
    signal.addEventListener('abort', onAbort, { once: true });
    ownerExit.then(() => { signal.removeEventListener('abort', onAbort); });
    if (signal.aborted) onAbort();
    return issueAuditOwnerProof(owner, ownerExit);
  }
  const port = Object.freeze({ enabled: true, startup, ownerExit, commit, close, revoke, bindOwner,
    status: () => Object.freeze({ ready, failed, stopping, ownerClosed, exitObserved, pending: Boolean(pending),
      committedBytes: bytes, sequence, listeners: listeners.length, ownerBound, stopStartedAt }) });
  issuedPorts.add(port); return port;
}
function isLocalAgentAuditProcessPort(port) { return Boolean(port && typeof port === 'object' && issuedPorts.has(port)); }
module.exports = { createLocalAgentAuditProcessPort, isLocalAgentAuditProcessPort };
