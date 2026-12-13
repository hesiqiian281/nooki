'use strict';

const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { createLocalTaskScope, createLocalTaskRequest } = require('../../desktop/local-task-scope.contract');
const { MAX_BYTES } = require('../../desktop/local-task-host-read.contract');
const { createAuditJournal } = require('./local-task-audit-journal.contract');

const DEFAULTS = Object.freeze({ now: () => performance.now(), wallNow: Date.now,
  createScope: createLocalTaskScope, createJournal: createAuditJournal,
  setTimer: setTimeout, clearTimer: clearTimeout });
const CODE_SET = new Set(['completed', 'scope_cancelled', 'scope_closed', 'scope_expired', 'scope_invalid',
  'request_invalid', 'scope_mismatch', 'request_replayed', 'capability_unavailable', 'arguments_invalid',
  'budget_exhausted', 'host_result_invalid', 'host_failed']);

function dataObject(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length === keys.length && keys.every(key =>
    Object.hasOwn(descriptors, key) && descriptors[key].enumerable && Object.hasOwn(descriptors[key], 'value'));
}

function buildCaller(options, ports) {
  if (!options || Object.getPrototypeOf(options) !== Object.prototype
      || Reflect.ownKeys(options).some(key => !['lifetimeMs', 'signal'].includes(key))
      || Object.values(Object.getOwnPropertyDescriptors(options)).some(d => !Object.hasOwn(d, 'value'))) throw new Error('policy_denied');
  const lifetime = options.lifetimeMs ?? 30000;
  if (!Number.isSafeInteger(lifetime) || lifetime < 1 || lifetime > 30000) throw new Error('policy_denied');
  const signal = options.signal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new Error('policy_denied');
  const requestId = crypto.randomBytes(16).toString('hex');
  let last = -Infinity, invalid = false, stop = null, scope = null, started = false, finished = false;
  let timer = null, journal = null, usedCalls = 0, phase = 'created', final = null;
  let wake;
  const stopped = new Promise(resolve => { wake = resolve; });
  function revoke(code) {
    if (finished || stop) return;
    stop = code;
    try { scope?.cancel(); } catch { /* reported by cleanup if close fails */ }
    wake({ stopped: true });
  }
  function clock() {
    if (invalid) throw new Error('scope_invalid');
    let value;
    try { value = ports.now(); } catch { invalid = true; throw new Error('scope_invalid'); }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < last) {
      invalid = true; throw new Error('scope_invalid');
    }
    last = value;
    return value;
  }
  let deadline;
  try { deadline = clock() + lifetime; } catch { revoke('scope_invalid'); }
  function check() {
    if (stop) return stop;
    try { if (clock() >= deadline) revoke('scope_expired'); }
    catch { revoke('scope_invalid'); }
    return stop;
  }
  const aborted = () => revoke('scope_cancelled');
  // No live listener/timer until run(). A caller that is created but unused owns no OS resource.
  function atMs() {
    const value = ports.wallNow();
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('audit_unavailable');
    return value;
  }
  async function stage(action) {
    if (check()) return { stopped: true };
    const work = Promise.resolve().then(() => {
      if (check()) return { stopped: true };
      return action();
    }).then(value => ({ value }), () => ({ failed: true }));
    return Promise.race([work, stopped]);
  }
  function viewOf(result) {
    if (!dataObject(result, ['ok', 'code', 'evidence', 'output', 'remainingCalls']) || result.ok !== true
        || result.code !== 'completed' || result.remainingCalls !== 0
        || !dataObject(result.evidence, ['kind', 'reference']) || result.evidence.kind !== 'host-observation'
        || result.evidence.reference !== requestId
        || !dataObject(result.output, ['bytes', 'sha256', 'dev', 'ino', 'mtimeMs'])) return null;
    const output = result.output;
    if (typeof output.bytes !== 'string' || !output.bytes.isWellFormed() || Buffer.byteLength(output.bytes, 'utf8') > MAX_BYTES
        || typeof output.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(output.sha256)
        || crypto.createHash('sha256').update(output.bytes, 'utf8').digest('hex') !== output.sha256
        || !['dev', 'ino', 'mtimeMs'].every(key => typeof output[key] === 'number' && Number.isFinite(output[key]))) return null;
    return Object.freeze({ label: 'fixed-synthetic-fixture', byteCount: Buffer.byteLength(output.bytes, 'utf8'),
      truncated: false, content: output.bytes });
  }
  function reason(code) {
    if (code === 'scope_cancelled' || code === 'owner_gone') return 'caller_cancelled';
    if (code === 'scope_expired') return 'caller_expired';
    if (code === 'config_changed') return 'caller_config_changed';
    if (code === 'audit_unavailable') return 'audit_unavailable';
    if (code === 'policy_denied') return code;
    return 'caller_result_invalid';
  }
  async function run(intent = { capability: 'local_read', arguments: {} }) {
    if (started) return Object.freeze({ requestId, exitCode: 2, code: 'caller_already_started' });
    started = true;
    let code = 'policy_denied', contractCode = null, business = 'not_dispatched', audit = 'not_started';
    let cleanup = 'complete', view = null, exitCode = 2, accepted = false, terminal = false;
    try {
      if (signal) {
        signal.addEventListener('abort', aborted, { once: true });
        if (signal.aborted) aborted();
      }
      if (!check()) timer = ports.setTimer(() => revoke('scope_expired'), Math.max(1, Math.ceil(deadline - last)));
      const valid = dataObject(intent, ['capability', 'arguments']) && intent.capability === 'local_read'
        && dataObject(intent.arguments, []);
      try { journal = ports.createJournal(); journal.reserve(); }
      catch { code = 'audit_unavailable'; audit = 'failed'; exitCode = 5; return; }
      if (!valid || check()) {
        code = stop || 'policy_denied';
        journal.append('caller_rejected', { requestId, reason: reason(code), atMs: atMs() });
        audit = 'complete'; exitCode = stop ? 3 : 2; return;
      }
      scope = ports.createScope({ rootVersion: 'fixed-fixture-v1', recipientVersion: 'local-only-v1',
        expiresAtMs: deadline, callBudget: 1, now: clock });
      phase = 'accepting';
      const acceptedResult = await stage(() => journal.append('accepted', { requestId, atMs: atMs() }));
      accepted = journal.status().accepted;
      if (acceptedResult.failed) { code = 'audit_unavailable'; audit = 'failed'; exitCode = 5; return; }
      if (acceptedResult.stopped || check()) { code = stop; exitCode = 3; return; }
      phase = 'dispatching';
      const dispatched = await stage(() => {
        usedCalls++;
        business = 'may_have_read';
        return scope.dispatch(createLocalTaskRequest(scope, { requestId, capability: 'local_read', arguments: {} }));
      });
      if (dispatched.stopped || check()) { code = stop; exitCode = 3; return; }
      const result = dispatched.value;
      const resultCode = result && Object.getOwnPropertyDescriptor(result, 'code');
      if (dispatched.failed || !resultCode || !Object.hasOwn(resultCode, 'value') || !CODE_SET.has(resultCode.value)) {
        code = 'caller_result_invalid'; exitCode = 4;
      } else {
        contractCode = result.code;
        code = contractCode;
        view = viewOf(result);
        if (contractCode === 'completed' && !view) { code = 'caller_result_invalid'; exitCode = 4; }
        else if (view) { business = 'read_verified'; exitCode = 0; }
        else exitCode = ['scope_cancelled', 'scope_closed', 'scope_expired', 'scope_invalid'].includes(code) ? 3 : 4;
      }
      phase = 'auditing';
      const terminalResult = await stage(() => contractCode
        ? journal.append('terminal', { requestId, code: contractCode, delivery: view ? 'local_ready' : 'failed', atMs: atMs() })
        : journal.append('caller_stopped', { requestId, reason: 'caller_result_invalid', atMs: atMs() }));
      terminal = journal.status().terminal;
      if (terminalResult.failed) { code = 'audit_unavailable'; audit = 'failed'; exitCode = 5; view = null; return; }
      if (terminalResult.stopped || check()) { code = stop; exitCode = 3; view = null; return; }
      audit = 'complete';
      // Test assembly may pause here. The CLI has no such port and never takes a publisher from JSON.
      if (ports.beforePublish) {
        phase = 'publishing';
        const ready = await stage(() => ports.beforePublish());
        if (ready.failed) { code = 'publish_failed'; exitCode = 5; view = null; }
        if (ready.stopped || check()) { code = stop; exitCode = 3; view = null; }
      }
    } catch {
      code = check() || 'caller_result_invalid';
      exitCode = stop ? 3 : 4;
      if (journal?.status().failed) { code = 'audit_unavailable'; audit = 'failed'; exitCode = 5; }
      view = null;
    } finally {
      phase = 'closing';
      if (timer !== null) {
        try { ports.clearTimer(timer); } catch { cleanup = 'failed'; code = 'caller_cleanup_failed'; exitCode = 5; view = null; }
        timer = null;
      }
      signal?.removeEventListener('abort', aborted);
      try { scope?.close(); } catch { cleanup = 'failed'; code = 'caller_cleanup_failed'; exitCode = 5; view = null; }
      if (check() && exitCode !== 5) { code = stop; exitCode = 3; view = null; }
      try {
        if (journal && !journal.status().failed) {
          accepted = journal.status().accepted;
          terminal = journal.status().terminal;
          if (accepted && !terminal && !journal.status().withheld) {
            journal.append('caller_stopped', { requestId, reason: reason(code), atMs: atMs() });
          } else if (terminal && (exitCode === 3 || code === 'publish_failed')) {
            const withheldReason = code === 'scope_cancelled' ? 'cancelled' : code === 'scope_expired' ? 'expired'
              : code === 'owner_gone' ? 'owner_gone' : code === 'config_changed' ? 'config_changed' : 'publish_failed';
            journal.append('withheld', { requestId, reason: withheldReason, atMs: atMs() });
          }
          if (cleanup === 'failed') journal.append('caller_rejected', { requestId, reason: 'caller_cleanup_failed', atMs: atMs() });
          if (!accepted && !journal.status().entries) journal.append('caller_rejected', { requestId, reason: reason(code), atMs: atMs() });
          audit = 'complete';
        }
      } catch { audit = 'failed'; code = cleanup === 'failed' ? 'caller_cleanup_failed' : 'audit_unavailable'; exitCode = 5; view = null; }
      try { journal?.close(); } catch { cleanup = 'failed'; audit = 'failed'; code = 'caller_cleanup_failed'; exitCode = 5; view = null; }
      if (check()) {
        if (view) { audit = 'failed'; code = stop; exitCode = 5; } // close crossed the deadline: no way to amend the closed journal.
        else if (exitCode !== 5) { code = stop; exitCode = 3; }
        view = null;
      }
      finished = true;
      phase = 'finished';
      final = Object.freeze({ requestId, code, contractCode, exitCode, business, audit, cleanup,
        delivery: exitCode === 0 && view ? 'local_ready' : 'withheld', usedCalls,
        ...(exitCode === 0 && view ? { view } : {}) });
    }
    return final;
  }
  // finally builds the final projection for early returns as well.
  const start = async (...args) => { await run(...args); return final; };
  return Object.freeze({ run: async (...args) => started ? Object.freeze({ requestId, exitCode: 2, code: 'caller_already_started' }) : start(...args),
    cancel: () => revoke('scope_cancelled'), configChanged: () => revoke('config_changed'), ownerGone: () => revoke('owner_gone'),
    status: () => Object.freeze({ phase, started, finished, usedCalls, stopped: stop }),
    evidenceDirectory: () => journal?.location() || null });
}

function createFixtureCaller(options = {}) {
  if (arguments.length > 1) throw new Error('policy_denied');
  return buildCaller(options, DEFAULTS);
}
// Explicit trusted test assembly, not a production capability registration API.
function createFixtureCallerForTest(options = {}, ports = {}) { return buildCaller(options, { ...DEFAULTS, ...ports }); }
module.exports = { createFixtureCaller, createFixtureCallerForTest };
