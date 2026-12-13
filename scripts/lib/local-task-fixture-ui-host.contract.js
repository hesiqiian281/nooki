'use strict';

// C2-1: no Electron dependency, no production registration. C1 is loaded only after admission.
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { isTrustedWebContentsFrame } = require('../../desktop/ipc-trust');
const SCHEMA = 'local-fixture-view-v1';
const ID = /^[a-f0-9]{32}$/;
const PROCESS_LEDGER = { used: 0, active: null, records: [] };
const PHASES = new Set(['disabled', 'unavailable', 'ready', 'running', 'stopping', 'succeeded', 'failed', 'uncertain', 'stopped', 'cleared']);
const REASONS = new Set(['none', 'disabled', 'source_invalid', 'request_invalid', 'stale_document', 'unavailable',
  'busy', 'document_used', 'process_limit', 'cancelled', 'owner_gone', 'config_changed', 'expired',
  'scope_invalid', 'host_failed', 'result_invalid', 'audit_failed', 'cleanup_failed', 'publish_failed', 'cleared']);
const BUSINESS = new Set(['unknown', 'not_dispatched', 'may_have_read', 'read_verified']);
const AUDIT = new Set(['unknown', 'not_started', 'pending', 'complete', 'failed']);
const CLEANUP = new Set(['unknown', 'pending', 'complete', 'failed']);
const DELIVERY = new Set(['withheld', 'local_ready', 'not_confirmed']);
const own = (value, key) => {
  if (!value || typeof value !== 'object') return undefined;
  const d = Object.getOwnPropertyDescriptor(value, key);
  return d && Object.hasOwn(d, 'value') ? d.value : undefined;
};
const isId = value => typeof value === 'string' && ID.test(value);

function exact(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const ds = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(ds).length === keys.length && keys.every(k => ds[k]?.enumerable && Object.hasOwn(ds[k], 'value'));
}

function baseView(enabled, phase, reason, viewSeq = 0) {
  return { schema: SCHEMA, enabled, documentRef: null, runId: null, viewSeq, phase, reason,
    business: 'unknown', audit: 'unknown', cleanup: 'unknown', delivery: 'withheld' };
}

// Also used by the isolated IPC adapter. Never enumerate a raw host result or invoke getters.
function projectFixtureUiView(raw) {
  try {
    const copy = {};
    for (const key of Object.keys(baseView(false, 'disabled', 'disabled'))) copy[key] = own(raw, key);
    if (copy.schema !== SCHEMA || typeof copy.enabled !== 'boolean'
        || !(copy.documentRef === null || isId(copy.documentRef)) || !(copy.runId === null || isId(copy.runId))
        || !Number.isSafeInteger(copy.viewSeq) || copy.viewSeq < 0 || !PHASES.has(copy.phase) || !REASONS.has(copy.reason)
        || !BUSINESS.has(copy.business) || !AUDIT.has(copy.audit) || !CLEANUP.has(copy.cleanup) || !DELIVERY.has(copy.delivery)
        || (!copy.enabled && (copy.documentRef !== null || copy.runId !== null || copy.phase !== 'disabled'))
        || (copy.runId !== null && copy.documentRef === null)) throw new Error();
    if (copy.phase === 'succeeded') {
      const count = own(raw, 'byteCount'), label = own(raw, 'fixtureLabel');
      if (!copy.enabled || !isId(copy.runId) || copy.business !== 'read_verified' || copy.audit !== 'complete'
          || copy.cleanup !== 'complete' || copy.delivery !== 'local_ready' || copy.reason !== 'none'
          || !Number.isSafeInteger(count) || count < 0 || count > 8192 || label !== 'fixed-synthetic-fixture') throw new Error();
      copy.byteCount = count; copy.fixtureLabel = label;
    } else if (copy.delivery === 'local_ready') throw new Error();
    if (Buffer.byteLength(JSON.stringify(copy), 'utf8') > 2048) throw new Error();
    return Object.freeze(copy);
  } catch { return Object.freeze(baseView(false, 'disabled', 'result_invalid')); }
}

function resultSummary(raw) {
  const invalid = { phase: 'uncertain', reason: 'result_invalid', business: 'unknown', audit: 'unknown', cleanup: 'unknown', delivery: 'withheld' };
  try {
    const exit = own(raw, 'exitCode'), code = own(raw, 'code'), business = own(raw, 'business');
    const audit = own(raw, 'audit'), cleanup = own(raw, 'cleanup'), delivery = own(raw, 'delivery');
    if (!Number.isInteger(exit) || exit < 0 || exit > 5 || typeof code !== 'string' || !BUSINESS.has(business) || business === 'unknown'
        || !['not_started', 'complete', 'failed'].includes(audit) || !['complete', 'failed'].includes(cleanup)
        || !['local_ready', 'withheld'].includes(delivery) || !Number.isInteger(own(raw, 'usedCalls'))
        || ![0, 1].includes(own(raw, 'usedCalls'))) return invalid;
    const summary = { phase: 'failed', reason: 'result_invalid', business, audit, cleanup, delivery: 'withheld' };
    if (exit === 0) {
      const view = own(raw, 'view'), byteCount = own(view, 'byteCount');
      if (code !== 'completed' || own(raw, 'contractCode') !== 'completed' || business !== 'read_verified'
          || audit !== 'complete' || cleanup !== 'complete' || delivery !== 'local_ready' || own(raw, 'usedCalls') !== 1
          || !Number.isSafeInteger(byteCount) || byteCount < 0 || byteCount > 8192
          || own(view, 'label') !== 'fixed-synthetic-fixture' || own(view, 'truncated') !== false) return invalid;
      return { ...summary, phase: 'succeeded', reason: 'none', delivery: 'local_ready', byteCount, fixtureLabel: 'fixed-synthetic-fixture' };
    }
    if (cleanup === 'failed') return { ...summary, phase: 'uncertain', reason: 'cleanup_failed' };
    if (audit === 'failed') return { ...summary, phase: 'uncertain', reason: 'audit_failed' };
    const reasons = { scope_cancelled: 'cancelled', scope_closed: 'owner_gone', scope_expired: 'expired', scope_invalid: 'scope_invalid',
      owner_gone: 'owner_gone', config_changed: 'config_changed', host_failed: 'host_failed', host_result_invalid: 'result_invalid',
      caller_result_invalid: 'result_invalid', budget_exhausted: 'process_limit', scope_mismatch: 'source_invalid',
      request_invalid: 'request_invalid', capability_unavailable: 'host_failed', arguments_invalid: 'request_invalid',
      request_replayed: 'document_used', audit_unavailable: 'audit_failed', caller_cleanup_failed: 'cleanup_failed', publish_failed: 'publish_failed' };
    if (!Object.hasOwn(reasons, code)) return invalid;
    summary.reason = reasons[code];
    summary.phase = exit === 3 ? 'stopped' : exit === 5 ? 'uncertain' : 'failed';
    return summary;
  } catch { return invalid; }
}

function buildHost(options, ports) {
  const allowed = ['enabled', 'ownedProfileReady', 'getWindow', 'expectedDocumentURL', 'available', 'busy', 'getPolicyRevision'];
  if (!options || Object.getPrototypeOf(options) !== Object.prototype
      || Reflect.ownKeys(options).some(k => !allowed.includes(k))
      || Object.values(Object.getOwnPropertyDescriptors(options)).some(d => !Object.hasOwn(d, 'value'))) throw new Error('policy_denied');
  let admitted = options.enabled === true && options.ownedProfileReady === true, disposed = false;
  const getWindow = options.getWindow || (() => null), available = options.available || (() => false);
  const busy = options.busy || (() => true), policy = options.getPolicyRevision || (() => 'fixed-fixture-ui-v1');
  const expectedURL = options.expectedDocumentURL;
  if (![getWindow, available, busy, policy].every(fn => typeof fn === 'function')) throw new Error('policy_denied');
  if (admitted) {
    try {
      const url = new URL(expectedURL);
      if (typeof expectedURL !== 'string' || url.protocol !== 'file:' || url.search || url.hash || url.host) throw new Error();
    } catch { throw new Error('policy_denied'); }
  }
  const ledger = ports.ledger;
  let doc = null, seq = 0, lastNow = -Infinity, clockInvalid = false;
  const owned = new Set();
  const next = () => { if (++seq > Number.MAX_SAFE_INTEGER) throw new Error('policy_denied'); return seq; };
  const makeId = () => {
    const id = ports.tokenFactory();
    if (!isId(id) || id === doc?.ref || ledger.records.some(row => row.id === id || row.documentRef === id)) throw new Error('policy_denied');
    return id;
  };
  const neutral = reason => projectFixtureUiView(baseView(admitted && !disposed, admitted && !disposed ? 'unavailable' : 'disabled', reason));
  function clock() {
    if (clockInvalid) throw new Error('scope_invalid');
    try {
      const value = ports.now();
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value < lastNow) throw new Error();
      lastNow = value; return value;
    } catch { clockInvalid = true; throw new Error('scope_invalid'); }
  }

  function stopRow(row, reason) {
    if (!row || row.done || row.stop) return;
    row.stop = reason;
    row.summary = { ...row.summary, phase: 'stopping', reason, delivery: 'withheld' };
    delete row.summary.byteCount; delete row.summary.fixtureLabel; row.seq = next();
    try {
      const method = reason === 'config_changed' ? 'configChanged' : ['cancelled', 'expired', 'scope_invalid'].includes(reason) ? 'cancel' : 'ownerGone';
      row.caller?.[method]();
    } catch { row.cleanupError = true; }
  }
  function invalidate(reason = 'owner_gone') {
    const reasons = new Set(['document_changed', 'owner_gone', 'hidden', 'locked', 'policy_changed', 'clock_invalid', 'disabled']);
    if (!reasons.has(reason)) throw new Error('policy_denied');
    const mapped = reason === 'clock_invalid' ? 'scope_invalid' : reason === 'policy_changed' ? 'config_changed'
      : reason === 'hidden' || reason === 'locked' ? 'unavailable' : 'owner_gone';
    if (doc) {
      doc.blocked = mapped; doc.seq = next(); stopRow(doc.row, mapped);
      if (['document_changed', 'owner_gone', 'disabled'].includes(reason)) doc = null;
    }
    if (reason === 'disabled') admitted = false;
  }
  function liveOwner() {
    try {
      const window = getWindow(), contents = window?.webContents, frame = contents?.mainFrame;
      if (!window || window.isDestroyed() !== false || !contents || contents.isDestroyed() !== false
          || !frame || frame.detached !== false || frame.parent !== null || contents.isLoadingMainFrame() !== false
          || frame.url !== expectedURL || contents.getURL() !== expectedURL
          || !Number.isSafeInteger(frame.processId) || frame.processId < 0
          || !Number.isSafeInteger(frame.routingId) || frame.routingId < 0) return null;
      return { window, contents, frame, processId: frame.processId, routingId: frame.routingId };
    } catch { return null; }
  }
  const sameOwner = (context, live) => live && context.window === live.window && context.contents === live.contents
    && context.frame === live.frame && context.processId === live.processId && context.routingId === live.routingId;
  function current(context) {
    if (disposed || !admitted || doc !== context || context.blocked) return false;
    try { if (context.row && clock() >= context.row.deadline) { stopRow(context.row, 'expired'); return false; } }
    catch { invalidate('clock_invalid'); return false; }
    if (!sameOwner(context, liveOwner())) { invalidate('owner_gone'); return false; }
    try {
      if (policy() !== context.policyRevision) { invalidate('policy_changed'); return false; }
      if (available() !== true) { invalidate('locked'); return false; }
    } catch { invalidate('policy_changed'); return false; }
    return true;
  }
  function locate(event, create = false) {
    if (!admitted || disposed) return { error: 'disabled' };
    if (clockInvalid) return { error: 'scope_invalid' };
    const live = liveOwner();
    if (!live) { invalidate('owner_gone'); return { error: 'source_invalid' }; }
    try {
      const sender = event?.sender, senderFrame = event?.senderFrame;
      if (sender !== live.contents || senderFrame !== live.frame
          || !isTrustedWebContentsFrame({ sender, senderFrame }, live.window)) return { error: 'source_invalid' };
    } catch { return { error: 'source_invalid' }; }
    if (doc && !sameOwner(doc, live)) invalidate('owner_gone');
    let revision;
    try {
      revision = policy();
      if (typeof revision !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(revision)) throw new Error();
      if (available() !== true) { invalidate('locked'); return { error: 'unavailable' }; }
    } catch { invalidate('policy_changed'); return { error: 'unavailable' }; }
    if (doc && doc.policyRevision !== revision) invalidate('policy_changed');
    if (!doc && create) {
      try { doc = { ...live, ref: makeId(), policyRevision: revision, seq: next(), used: false, blocked: null, row: null }; }
      catch { admitted = false; return { error: 'result_invalid' }; }
    }
    return doc ? { context: doc } : { error: 'stale_document' };
  }
  function snapshot(context, reason) {
    const row = context.row;
    const view = { ...baseView(true, context.blocked ? 'stopped' : 'ready', context.blocked || 'none', context.seq), documentRef: context.ref };
    if (row) Object.assign(view, row.summary, { runId: row.id, viewSeq: row.seq });
    if (context.blocked && (!row || row.done) && !['uncertain', 'cleared'].includes(view.phase)) {
      view.phase = 'stopped'; view.reason = context.blocked; view.delivery = 'withheld';
      view.viewSeq = Math.max(view.viewSeq, context.seq); delete view.byteCount; delete view.fixtureLabel;
    }
    if (reason) view.reason = reason;
    return projectFixtureUiView(view);
  }
  function settle(row, raw, rejected = false) {
    if (row.guardTimer !== null) {
      try { ports.clearTimer(row.guardTimer); row.guardTimer = null; }
      catch { row.cleanupError = true; }
    }
    const context = row.context;
    current(context); // Lifecycle invalidation before making the response projection.
    row.summary = rejected ? { phase: 'uncertain', reason: 'result_invalid', business: row.caller ? 'may_have_read' : 'not_dispatched',
      audit: 'unknown', cleanup: 'unknown', delivery: 'withheld' } : resultSummary(raw);
    if (!row.startedCaller) row.summary = { phase: row.stop ? 'stopped' : 'failed', reason: row.stop || 'host_failed', business: 'not_dispatched',
      audit: 'not_started', cleanup: 'complete', delivery: 'withheld' };
    if (row.stop) {
      if (!['failed', 'unknown'].includes(row.summary.cleanup) && row.summary.audit !== 'failed') {
        row.summary.phase = 'stopped'; row.summary.reason = row.stop;
      } else row.summary.phase = 'uncertain';
      row.summary.delivery = 'withheld';
      delete row.summary.byteCount; delete row.summary.fixtureLabel;
    }
    if (row.cleanupError) { row.summary.phase = 'uncertain'; row.summary.reason = 'cleanup_failed'; row.summary.cleanup = 'failed'; row.summary.delivery = 'withheld';
      delete row.summary.byteCount; delete row.summary.fixtureLabel; }
    row.done = true; row.seq = next();
    row.caller = null; row.context = null;
    if (ledger.active === row) ledger.active = null;
  }
  function state(event) {
    if (arguments.length !== 1) return neutral('request_invalid');
    const found = locate(event, true);
    return found.error ? neutral(found.error) : snapshot(found.context);
  }
  function start(event, raw) {
    const found = locate(event);
    if (found.error) return neutral(found.error);
    const context = found.context;
    try {
      if (arguments.length !== 2 || !exact(raw, ['documentRef', 'intentId']) || !isId(raw.documentRef) || !isId(raw.intentId)) return neutral('request_invalid');
      if (raw.documentRef !== context.ref) return neutral('stale_document');
      if (context.blocked) return snapshot(context);
      if (context.row?.intentId === raw.intentId) return snapshot(context);
      if (context.used) return neutral('document_used');
      if (ledger.active || busy() !== false) return snapshot(context, 'busy');
      if (ledger.used >= 8) return snapshot(context, 'process_limit');
      let deadline;
      try { const acceptedAt = clock(); deadline = acceptedAt + 30000; if (!Number.isFinite(deadline) || deadline <= acceptedAt) throw new Error(); }
      catch { clockInvalid = true; invalidate('clock_invalid'); return neutral('scope_invalid'); }
      const id = makeId();
      const row = { id, documentRef: context.ref, intentId: raw.intentId, context, seq: next(), stop: null, done: false,
        caller: null, completion: null, guardTimer: null, deadline, startedCaller: false, cleanupError: false,
        summary: { phase: 'running', reason: 'none', business: 'not_dispatched', audit: 'pending', cleanup: 'pending', delivery: 'withheld' } };
      context.used = true; context.row = row; ledger.used++; ledger.records.push(row); owned.add(row); ledger.active = row;
      row.completion = Promise.resolve().then(() => {
        if (!current(context) || row.stop) return undefined;
        const remaining = Math.floor(row.deadline - clock());
        if (remaining < 1) { stopRow(row, 'expired'); return undefined; }
        row.caller = ports.createCaller({ lifetimeMs: remaining });
        if (!current(context) || row.stop) return undefined; // Include cold module/factory setup in the same deadline.
        row.startedCaller = true;
        row.summary.business = 'may_have_read';
        return row.caller.run(); // Only a fixed C1 invocation. No request data crosses this boundary.
      }).then(result => settle(row, result), () => settle(row, null, true)).finally(() => { row.completion = null; });
      // Defensive terminal handling if a trusted dependency violates its contract.
      row.completion.catch(() => { row.caller = null; row.context = null; row.done = true;
        row.summary = { phase: 'uncertain', reason: 'cleanup_failed', business: 'unknown', audit: 'unknown', cleanup: 'failed', delivery: 'withheld' };
        if (ledger.active === row) ledger.active = null;
      });
      try {
        row.guardTimer = ports.setTimer(() => { row.guardTimer = null; stopRow(row, 'expired'); }, Math.max(1, Math.floor(deadline - clock())));
        if (row.guardTimer === undefined || row.guardTimer === null) throw new Error();
      } catch { row.cleanupError = true; clockInvalid = true; invalidate('clock_invalid'); }
      return snapshot(context);
    } catch { return neutral('result_invalid'); }
  }
  function target(event, raw, count) {
    const found = locate(event);
    if (found.error) return found;
    try {
      if (count !== 2 || !exact(raw, ['documentRef', 'runId']) || !isId(raw.documentRef) || !isId(raw.runId)) return { error: 'request_invalid' };
      if (raw.documentRef !== found.context.ref || raw.runId !== found.context.row?.id) return { error: 'stale_document' };
    } catch { return { error: 'request_invalid' }; }
    return found;
  }
  function cancel(event, raw) {
    const found = target(event, raw, arguments.length);
    if (found.error) return neutral(found.error);
    stopRow(found.context.row, 'cancelled');
    return snapshot(found.context);
  }
  function clear(event, raw) {
    const found = target(event, raw, arguments.length);
    if (found.error) return neutral(found.error);
    const row = found.context.row;
    if (!row.done) return snapshot(found.context, 'busy');
    if (row.summary.phase !== 'cleared') {
      row.summary = { phase: 'cleared', reason: 'cleared', business: 'unknown', audit: 'unknown', cleanup: 'unknown', delivery: 'withheld' };
      row.seq = next();
    }
    return snapshot(found.context);
  }
  const diagnostics = () => Object.freeze({ acceptedRuns: ledger.used, inFlight: ledger.active ? 1 : 0, retainedRuns: ledger.records.length,
    retainedCallers: [...owned].filter(row => row.caller).length, retainedPromises: [...owned].filter(row => row.completion).length,
    retainedTimers: [...owned].filter(row => row.guardTimer !== null).length, disposed });
  const drain = () => Promise.all([...owned].map(row => row.completion).filter(Boolean)).then(diagnostics);
  function dispose() { invalidate('disabled'); disposed = true; for (const row of owned) stopRow(row, 'owner_gone'); return drain(); }
  return Object.freeze({ state, start, cancel, clear, invalidate, dispose, drain, diagnostics });
}

const lazyCaller = options => require('./local-task-fixture-caller.contract').createFixtureCaller(options);
function createFixtureUiHost(options = {}) {
  if (arguments.length > 1) throw new Error('policy_denied');
  return buildHost(options, { ledger: PROCESS_LEDGER, createCaller: lazyCaller, tokenFactory: () => crypto.randomBytes(16).toString('hex'),
    now: () => performance.now(), setTimer: setTimeout, clearTimer: clearTimeout });
}
// Only trusted offline test assembly can replace ports. Never accept them through IPC/options.
function createFixtureUiHostForTest(options = {}, ports = {}) {
  return buildHost(options, { ledger: { used: 0, active: null, records: [] }, createCaller: lazyCaller,
    tokenFactory: () => crypto.randomBytes(16).toString('hex'), now: () => performance.now(), setTimer: setTimeout, clearTimer: clearTimeout, ...ports });
}
module.exports = { createFixtureUiHost, createFixtureUiHostForTest, projectFixtureUiView };
