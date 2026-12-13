'use strict';

// MR8 fixed OWN fixture process only. Not a renderer API or production issuer.
const { spawn } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const ROOT = path.resolve(__dirname, '..'), PROTOCOL = 'mr8-own-budget-pipe-v1', MAX_FRAME = 32768;
const CASES = ['normal', 'hold', 'unknown', 'drop-dispatch-reply', 'close-ack-missing', 'exit-after-close-ack', 'exit-during-held'];
const token = () => randomBytes(24).toString('hex');
function exact(v, keys) {
  if (!v || typeof v !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(v))) return false;
  const d = Object.getOwnPropertyDescriptors(v), own = Reflect.ownKeys(d);
  return own.length === keys.length && own.every(k => typeof k === 'string' && keys.includes(k) && Object.hasOwn(d[k], 'value'));
}
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
function validatePrivateReplyForTest(raw, binding, pid, sequence) {
  if (!Buffer.isBuffer(raw) || raw.length > MAX_FRAME || !raw.length || raw.at(-1) !== 10) throw Error('reply_invalid');
  if (!Buffer.from(raw.toString('utf8'), 'utf8').equals(raw)) throw Error('reply_invalid');
  let r; try { r = JSON.parse(raw.toString('utf8')); } catch { throw Error('reply_invalid'); }
  if (canonical(r) + '\n' !== raw.toString('utf8')
      || !exact(r, ['protocol', 'ownerRef', 'runId', 'nonce', 'generation', 'sequence', 'pid', 'ok', 'code', 'payload'])
      || r.protocol !== PROTOCOL || !Number.isSafeInteger(r.pid) || r.pid !== pid
      || !Number.isSafeInteger(r.sequence) || r.sequence !== sequence || r.generation !== 1
      || ['ownerRef', 'runId', 'nonce'].some(k => r[k] !== binding[k])
      || typeof r.ok !== 'boolean' || typeof r.code !== 'string' || !/^[a-z_]{1,64}$/.test(r.code)
      || !r.payload || typeof r.payload !== 'object' || Array.isArray(r.payload)) throw Error('reply_invalid');
  return r;
}
function createPrivateReadTransportForTest(options = {}) {
  if (options.enabled !== undefined && typeof options.enabled !== 'boolean') throw Error('enablement_invalid');
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  if (!exact(options, ['enabled', 'host', 'fixtureCase', 'lifetimeMs']) || !CASES.includes(options.fixtureCase)
      || !Number.isSafeInteger(options.lifetimeMs) || options.lifetimeMs < 200 || options.lifetimeMs > 60000
      || !exact(options.host, ['context', 'confirm', 'subscribeSafety'])
      || !Object.values(options.host).every(f => typeof f === 'function')) throw Error('transport_ports_invalid');
  const host = Object.freeze({ ...options.host }), fixtureCase = options.fixtureCase, lifetimeMs = options.lifetimeMs;
  const binding = Object.freeze({ ownerRef: token(), runId: token(), nonce: token(), generation: 1 });
  let child = null, used = false, pin = null, deadline = 0, expires = 0, lastMono = 0, lastWall = 0;
  let reason = '', failed = false, sequence = -1, pending = null, lastState = null, frozen = null;
  let buffer = Buffer.alloc(0), stdoutEnded = false, stderrEnded = false, stderrBytes = 0;
  let childClosed = false, childExitCode = null, closeAck = false, forced = false, closing = null;
  let confirmPending = 0, unsubscribe = null, timer = null, removeFailed = false, semanticBusy = false;
  let work = null, workObserved = false, workObservationFailed = false;
  let resolveClose, interrupt;
  const processClose = new Promise(resolve => { resolveClose = resolve; });
  const interrupted = new Promise(resolve => { interrupt = resolve; });
  const abort = new AbortController();
  function stop(code, failure = false) {
    if (!reason) { reason = code; abort.abort(); interrupt(); }
    failed ||= failure;
    if (frozen) { frozen.raw.fill(0); frozen = null; }
  }
  function context() {
    const c = host.context();
    if (!exact(c, ['frame', 'backend', 'revision', 'enabled', 'visible', 'locked'])
        || !c.frame || typeof c.frame !== 'object' || !c.backend || typeof c.backend !== 'object'
        || typeof c.revision !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(c.revision)
        || !['enabled', 'visible', 'locked'].every(k => typeof c[k] === 'boolean')) throw Error('context_invalid');
    return { ...c };
  }
  function check() {
    if (reason) return reason;
    try {
      const mono = performance.now(), wall = Date.now(), c = context();
      if (mono < lastMono || wall < lastWall) throw Error('clock_invalid');
      lastMono = mono; lastWall = wall;
      if (mono >= deadline || wall >= expires) throw Error('expired');
      if (!c.enabled || !c.visible || c.locked) throw Error('host_unavailable');
      if (c.frame !== pin.frame || c.backend !== pin.backend || c.revision !== pin.revision) throw Error('binding_changed');
    } catch (e) { stop(['clock_invalid', 'expired', 'context_invalid', 'host_unavailable', 'binding_changed'].includes(e?.message) ? e.message : 'context_unavailable'); }
    return reason;
  }
  function status() {
    if (used) check();
    const physical = Boolean(childClosed && stdoutEnded && stderrEnded), waiting = Boolean(pending || confirmPending || work && !workObserved && !workObservationFailed);
    const complete = !child ? !waiting && !removeFailed : physical && childExitCode === 0 && closeAck && lastState?.closed === true
      && lastState?.inputReaderJoined === true && lastState?.cleanup === 'complete' && !waiting && !forced && !removeFailed && !workObservationFailed && stderrBytes === 0;
    const failureCode = !childClosed ? failed ? reason : 'none' : !closeAck ? 'close_ack_missing' : childExitCode !== 0 ? 'worker_exit_nonzero'
      : workObservationFailed ? 'work_settlement_unknown' : removeFailed ? 'lifecycle_cleanup_failed' : failed ? reason : 'none';
    return Object.freeze({ code: reason || (lastState?.stage ?? 'not_started'), failureCode, failed, used, pid: child?.pid ?? null,
      childClosed, childExitCode, stdoutEnded, stderrEnded, stderrBytes, closeAcknowledged: closeAck, forced,
      originalPromisePending: Boolean(pending), confirmationsPending: confirmPending, physicalCleanupComplete: physical,
      originalWorkPromisePending: Boolean(work && !workObserved && !workObservationFailed), workSettlementObserved: workObserved, workObservationFailed,
      cleanup: complete ? 'complete' : childClosed && (!closeAck || childExitCode !== 0 || lastState?.inputReaderJoined !== true || forced || removeFailed || workObservationFailed || stderrBytes > 0) ? 'failed' : 'pending',
      requestAvailable: frozen !== null, remote: lastState ? structuredClone(lastState) : null,
      productionReady: false, modelForwardingAllowed: false, auditBound: false, resumable: false });
  }
  function rejectPending(code) {
    if (!pending) return;
    const p = pending; pending = null; clearTimeout(p.timer); p.reject(Error(code));
  }
  function acceptLine(line) {
    try {
      // Completion is observed only on the ORIGINAL private dispatch sequence,
      // never synthesized from a polled status object or a new Promise.resolve.
      const candidate = JSON.parse(line.toString('utf8'));
      if (candidate.code === 'work_settled') {
        if (!work || workObserved || workObservationFailed) throw Error('reply_invalid');
        const r = validatePrivateReplyForTest(line, binding, child.pid, work.sequence);
        if (!r.ok || r.payload.taskPending !== false || r.payload.budget?.modelCallsOutstanding !== 0
            || r.payload.originalBudgetIdentityVerified !== true) throw Error('reply_invalid');
        lastState = r.payload; workObserved = true; work.resolve(structuredClone(r.payload)); return;
      }
      if (!pending) throw Error('reply_invalid');
      const r = validatePrivateReplyForTest(line, binding, child.pid, pending.sequence);
      const p = pending;
      const { frozen: packet, ...state } = r.payload;
      lastState = state;
      if (packet) {
        if (reason || p.operation !== 'consent' || state.stage !== 'forward' || !exact(packet, ['requestHash', 'inputDigest', 'rawBase64', 'selectedFiles'])
            || typeof packet.rawBase64 !== 'string' || packet.rawBase64.length > 21848) {
          // A revoked body reply cannot reintroduce source bytes into the host.
          if (!reason) throw Error('reply_invalid');
        } else {
          const raw = Buffer.from(packet.rawBase64, 'base64');
          if (raw.toString('base64') !== packet.rawBase64 || raw.length > 16384
              || createHash('sha256').update(raw).digest('hex') !== packet.requestHash) throw Error('reply_invalid');
          const body = JSON.parse(raw.toString('utf8'));
          if (body.model !== 'deepseek-flash' || body.stream !== false || body.thinking?.type !== 'disabled' || body.max_tokens !== 128) throw Error('reply_invalid');
          frozen = { raw, requestHash: packet.requestHash, inputDigest: packet.inputDigest, files: packet.selectedFiles };
        }
      }
      if (p.operation === 'close') closeAck = r.ok && r.code === 'closed' && state.closed === true;
      pending = null; clearTimeout(p.timer);
      p.resolve(r);
    } catch { stop('reply_invalid', true); rejectPending('reply_invalid'); }
  }
  function rpc(operation, payload = {}) {
    if (!child || childClosed || pending || child.stdin.destroyed || sequence >= (operation === 'close' ? 64 : 60)) return Promise.reject(Error('transport_unavailable'));
    const n = ++sequence;
    const frame = { protocol: PROTOCOL, ...binding, sequence: n, operation, payload };
    const line = canonical(frame) + '\n';
    if (Buffer.byteLength(line) > MAX_FRAME) return Promise.reject(Error('frame_limit'));
    let promise;
    promise = new Promise((resolve, reject) => {
      const ms = operation === 'dispatch' && fixtureCase === 'drop-dispatch-reply' ? 250 : operation === 'close' ? 4000 : 3000;
      pending = { resolve, reject, sequence: n, operation, promise: null, timer: setTimeout(() => {
        stop('rpc_timeout', true); rejectPending('rpc_timeout');
      }, ms) };
      try { child.stdin.write(line, error => { if (error) { stop('transport_failed', true); rejectPending('transport_failed'); } }); }
      catch { stop('transport_failed', true); rejectPending('transport_failed'); }
    });
    if (pending) pending.promise = promise;
    return promise;
  }
  async function begin() {
    if (used) return { ok: false, code: 'parent_reused' };
    used = true; deadline = performance.now() + lifetimeMs; expires = Date.now() + lifetimeMs;
    lastMono = performance.now(); lastWall = Date.now();
    try {
      pin = context(); if (check()) return { ok: false, code: reason };
      unsubscribe = host.subscribeSafety(code => {
        stop(['locked', 'hidden', 'frame_changed', 'backend_changed', 'backend_exited', 'quitting', 'migrating'].includes(code) ? code : 'lifecycle_invalid');
        queueMicrotask(() => { close().catch(() => { failed = true; }); });
      });
      if (typeof unsubscribe !== 'function') { removeFailed = true; throw Error('lifecycle_invalid'); }
      if (check()) { await close(); return { ok: false, code: reason }; }
      timer = setTimeout(() => { stop('expired'); close().catch(() => { failed = true; }); }, Math.max(0, Math.min(deadline-performance.now(), expires-Date.now())));
      // Exact installed base; never the Windows venv redirector or a caller executable.
      const python = require('./project-read-native-port').installedProjectPython();
      child = spawn(python, ['-I', '-S', '-B', path.join(ROOT, 'scripts/fixtures/model-read-private-worker.py'), '--mr8-private-fixture'],
        { cwd: ROOT, windowsHide: true, env: { SystemRoot: process.env.SystemRoot }, stdio: ['pipe', 'pipe', 'pipe'] });
      child.on('error', () => { stop('process_failed', true); rejectPending('process_failed'); });
      child.stdin.on('error', () => { stop('transport_failed', true); rejectPending('transport_failed'); });
      child.stdout.on('data', chunk => {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > MAX_FRAME * 2) { stop('reply_limit', true); rejectPending('reply_limit'); return; }
        let at; while ((at = buffer.indexOf(10)) >= 0) { const line = buffer.subarray(0, at + 1); buffer = buffer.subarray(at + 1); acceptLine(line); }
        if (buffer.length > MAX_FRAME) { stop('reply_limit', true); rejectPending('reply_limit'); }
      });
      child.stdout.on('end', () => { stdoutEnded = true; if (buffer.length) stop('reply_incomplete', true); });
      child.stderr.on('data', chunk => { stderrBytes += chunk.length; stop('worker_stderr', true); if (stderrBytes > 4096) child.kill(); });
      child.stderr.on('end', () => { stderrEnded = true; });
      child.on('close', code => {
        childClosed = true; childExitCode = code;
        if (code !== 0) failed = true;
        if (!closing) stop('worker_exit_unknown', true);
        rejectPending('process_closed');
        if (work && !workObserved) { workObservationFailed = true; failed = true; work.reject(Error('work_settlement_unknown')); }
        resolveClose();
      });
      const r = await rpc('init', { parentPid: process.pid, revision: pin.revision, remainingMs: Math.max(1, Math.floor(deadline-performance.now())), expiresAtMs: expires, case: fixtureCase });
      if (check()) return { ok: false, code: reason };
      return { ok: r.ok, code: r.code };
    } catch { stop('start_failed', true); await close(); return { ok: false, code: reason }; }
  }
  async function confirm(stage) {
    if (!used || !lastState || childClosed || check()) return { ok: false, code: reason || 'not_started' };
    if (semanticBusy || pending || confirmPending) return { ok: false, code: 'work_pending' };
    if (!['source', 'metadata', 'body', 'forward'].includes(stage) || stage !== lastState.stage || stage === 'forward' && !frozen) {
      stop('order_invalid'); return { ok: false, code: reason };
    }
    semanticBusy = true; confirmPending++;
    try {
      const projection = Object.freeze({ version: 'mr8-own-confirmation-v1', stage, syntheticOnly: true, actualExternalSendAvailable: false,
        files: Object.freeze(['README.md', 'src/a.js']), expiresAtMs: expires,
        requestHash: stage === 'forward' ? frozen.requestHash : null,
        requestPreview: stage === 'forward' ? frozen.raw.toString('utf8') : null });
      let original;
      try { original = host.confirm(projection, Object.freeze({ signal: abort.signal })); if (!(original instanceof Promise)) throw Error(); }
      catch { confirmPending--; stop('confirmation_failed'); return { ok: false, code: reason }; }
      const settled = original.then(value => { confirmPending--; return { value }; }, () => { confirmPending--; return { failed: true }; });
      const receipt = await Promise.race([settled, interrupted]);
      if (check()) return { ok: false, code: reason };
      if (receipt?.failed || !exact(receipt?.value, ['approved']) || typeof receipt.value.approved !== 'boolean') { stop('confirmation_failed'); return { ok: false, code: reason }; }
      const r = await rpc('consent', { stage, approved: receipt.value.approved, requestHash: stage === 'forward' ? frozen.requestHash : null });
      if (!r.ok) stop(r.code);
      check(); return { ok: r.ok && !reason, code: reason || r.code };
    } catch { stop('transport_failed', true); return { ok: false, code: reason }; }
    finally { semanticBusy = false; }
  }
  async function dispatch() {
    if (semanticBusy || pending || confirmPending) return { ok: false, code: 'work_pending' };
    if (!used || check() || lastState?.stage !== 'ready' || !frozen) return { ok: false, code: reason || 'dispatch_denied' };
    semanticBusy = true;
    try {
      const original = new Promise((resolve, reject) => { work = { resolve, reject, sequence: sequence + 1, promise: null }; });
      work.promise = original;
      original.catch(() => { /* Owner retains the rejected observation even with no external waiter. */ });
      const r = await rpc('dispatch', { requestHash: frozen.requestHash }); check(); return { ok: r.ok && !reason, code: reason || r.code };
    }
    catch { stop('transport_failed', true); return { ok: false, code: reason }; }
    finally { semanticBusy = false; }
  }
  async function observe(operation) {
    if (!child || childClosed || pending) return status();
    try { await rpc(operation); } catch { stop('transport_failed', true); }
    return status();
  }
  async function cancel() {
    stop('cancelled');
    if (pending) { try { await pending.promise; } catch { /* Keep the original receipt outcome. */ } }
    return observe('cancel');
  }
  function close() {
    if (closing) return closing.then(() => status());
    stop('closed');
    closing = (async () => {
      clearTimeout(timer); timer = null;
      if (unsubscribe) { const remove = unsubscribe; unsubscribe = null; try { remove(); } catch { removeFailed = true; } }
      if (pending) { try { await pending.promise; } catch { /* No replay of an uncertain operation. */ } }
      if (child && !childClosed) {
        try {
          const closeReply = rpc('close');
          if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
          await closeReply;
        } catch { failed = true; }
        const killTimer = setTimeout(() => { if (!childClosed) { forced = true; failed = true; child.kill(); } }, 4000);
        try { await processClose; } finally { clearTimeout(killTimer); }
      }
      buffer = Buffer.alloc(0); return status();
    })();
    return closing;
  }
  return Object.freeze({ enabled: true, begin, confirm, dispatch, cancel, close, status,
    whenWorkSettled() { if (!work) throw Error('work_not_started'); return work.promise; },
    refresh: () => observe('state'), releaseForTest: () => observe('release') });
}
module.exports = Object.freeze({ createPrivateReadTransportForTest, validatePrivateReplyForTest, PROTOCOL });
