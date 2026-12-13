'use strict';

const crypto = require('node:crypto');
const { CONTRACT, getAdvertisedCapabilities, normalizeCapabilityDescriptor, validateArguments, isPlainObject } = require('./local-task-tool-registry');
// 非合成 handler 的唯一来源：随包固定的模块，调用方不能传（设计 §1 候选 C / §3）。
const { handlers: FIXED_HANDLERS } = require('./local-task-handlers.contract');

const REQUEST_KEYS = ['contractVersion', 'taskRef', 'scopeRef', 'rootRef', 'rootVersion',
  'recipientVersion', 'requestId', 'capability', 'arguments'];
const TOKEN_RE = /^[a-f0-9]{32}$/;
const VERSION_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function exactKeys(value, expected) {
  return isPlainObject(value) && Object.keys(value).sort().join('\0') === [...expected].sort().join('\0');
}

function freezeCopy(value) {
  const copy = JSON.parse(JSON.stringify(value));
  const freeze = node => { if (node && typeof node === 'object') { for (const child of Object.values(node)) freeze(child); Object.freeze(node); } };
  freeze(copy);
  return copy;
}

// Python's json.dumps(allow_nan=False) refuses NaN/Infinity/-Infinity at any depth while
// JSON.stringify would silently write "null" for them, so the same rejection is replayed here.
const rejectNonFinite = (_key, value) => {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('host_result_non_finite');
  return value;
};

function clockValue(now) {
  try {
    const value = now();
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  } catch { /* A provider exception must not escape as private implementation detail. */ }
  throw new Error('scope_invalid');
}

function assertJSONResult(output) {
  const ancestors = new Set();
  let nodes = 0;
  const visit = value => {
    if (++nodes > CONTRACT.limits.maxPayloadBytes) throw new TypeError('host_result_invalid');
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'string') {
      if (!String.prototype.isWellFormed.call(value)) throw new TypeError('host_result_invalid');
      return;
    }
    if (typeof value === 'number' && Number.isFinite(value)) return;
    if (typeof value !== 'object' || (!Array.isArray(value) && !isPlainObject(value)) || ancestors.has(value)) {
      throw new TypeError('host_result_invalid');
    }
    const array = Array.isArray(value);
    if (array && Object.keys(value).length !== value.length) throw new TypeError('host_result_invalid');
    ancestors.add(value);
    try {
      for (const key of Reflect.ownKeys(value)) {
        if (array && key === 'length') continue;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (typeof key !== 'string' || !String.prototype.isWellFormed.call(key) || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')
            || (array && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length))) throw new TypeError('host_result_invalid');
        visit(descriptor.value);
      }
    } finally { ancestors.delete(value); }
  };
  visit(output);
}

function createLocalTaskScope({ rootVersion, recipientVersion, expiresAtMs, callBudget = 1,
  signal, now = Date.now, tokenFactory = () => crypto.randomBytes(16).toString('hex'),
  capabilities, handlers, syntheticTestOnly = false } = {}) {
  if (typeof now !== 'function' || typeof tokenFactory !== 'function') throw new Error('scope_invalid');
  const createdAt = clockValue(now);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= createdAt || expiresAtMs > createdAt + CONTRACT.limits.maxLifetimeMs
      || !Number.isInteger(callBudget) || callBudget < 1 || callBudget > CONTRACT.limits.maxCalls
      || typeof rootVersion !== 'string' || !VERSION_RE.test(rootVersion)
      || typeof recipientVersion !== 'string' || !VERSION_RE.test(recipientVersion)) throw new Error('scope_invalid');

  // DP-3-C: a synthetic scope must not survive the manifest being switched on.
  if (syntheticTestOnly === true && CONTRACT.enabled === true) throw new Error('scope_invalid');
  // 非合成模式只从固定模块取 handler：调用方还传 handlers / capabilities 是配置错误，早失败。
  if (syntheticTestOnly !== true && (capabilities !== undefined || handlers !== undefined)) throw new Error('scope_invalid');
  const descriptors = syntheticTestOnly === true ? capabilities : getAdvertisedCapabilities();
  const availableHandlers = syntheticTestOnly === true ? handlers : FIXED_HANDLERS;
  if (!Array.isArray(descriptors) || !isPlainObject(availableHandlers)) throw new Error('scope_invalid');
  const byName = new Map();
  for (const item of descriptors) {
    const descriptor = normalizeCapabilityDescriptor(item);
    if (!descriptor || byName.has(descriptor.name)
        || (syntheticTestOnly === true && descriptor.evidence !== 'synthetic-record')) throw new Error('scope_invalid');
    byName.set(descriptor.name, descriptor);
  }
  // 固定模块里有、manifest 没广告的能力在这里即 scope_invalid；反向的缺口留给派发时的 capability_unavailable。
  for (const [name, handler] of Object.entries(availableHandlers)) {
    if (!byName.has(name) || typeof handler !== 'function') throw new Error('scope_invalid');
  }

  const refs = new Set();
  const makeRef = () => {
    const ref = tokenFactory();
    if (typeof ref !== 'string' || !TOKEN_RE.test(ref) || refs.has(ref)) throw new Error('scope_invalid');
    refs.add(ref);
    return ref;
  };
  const taskRef = makeRef(), scopeRef = makeRef(), rootRef = makeRef();
  const seen = new Set();
  const abortController = new AbortController();
  let cancelled = false, closed = false, clockInvalid = false, usedCalls = 0;
  if (signal) {
    if (signal.aborted) cancelled = true;
    else signal.addEventListener('abort', () => { cancelled = true; abortController.abort(); }, { once: true });
  }
  const status = () => {
    if (cancelled || signal?.aborted) return 'scope_cancelled';
    if (closed) return 'scope_closed';
    if (clockInvalid) return 'scope_invalid';
    let current;
    try { current = clockValue(now); }
    catch { clockInvalid = true; abortController.abort(); return 'scope_invalid'; }
    if (current >= expiresAtMs) return 'scope_expired';
    return null;
  };
  const snapshot = () => Object.freeze({ contractVersion: CONTRACT.contractVersion, taskRef, scopeRef, rootRef,
    rootVersion, recipientVersion, expiresAtMs, callBudget, usedCalls, remainingCalls: Math.max(0, callBudget - usedCalls) });

  async function dispatch(request) {
    const unavailable = status();
    if (unavailable) return { ok: false, code: unavailable };
    if (!exactKeys(request, REQUEST_KEYS) || request.contractVersion !== CONTRACT.contractVersion
        || typeof request.taskRef !== 'string' || typeof request.scopeRef !== 'string' || typeof request.rootRef !== 'string'
        || !TOKEN_RE.test(request.taskRef || '') || !TOKEN_RE.test(request.scopeRef || '')
        || !TOKEN_RE.test(request.rootRef || '') || typeof request.requestId !== 'string'
        || !/^[A-Za-z0-9_-]{1,80}$/.test(request.requestId) || typeof request.capability !== 'string') {
      return { ok: false, code: 'request_invalid' };
    }
    if (request.taskRef !== taskRef || request.scopeRef !== scopeRef || request.rootRef !== rootRef
        || request.rootVersion !== rootVersion || request.recipientVersion !== recipientVersion) {
      return { ok: false, code: 'scope_mismatch' };
    }
    if (seen.has(request.requestId)) return { ok: false, code: 'request_replayed' };
    const descriptor = byName.get(request.capability), handler = availableHandlers[request.capability];
    if (!descriptor || typeof handler !== 'function') return { ok: false, code: 'capability_unavailable' };
    if (!validateArguments(descriptor, request.arguments)) return { ok: false, code: 'arguments_invalid' };
    if (usedCalls >= callBudget) return { ok: false, code: 'budget_exhausted' };

    // Consume synchronously before awaiting the host: concurrent and late duplicate calls cannot race.
    seen.add(request.requestId);
    usedCalls++;
    try {
      const output = await handler(freezeCopy(request.arguments), Object.freeze({ signal: abortController.signal }));
      const afterHandler = status();
      if (afterHandler) return { ok: false, code: afterHandler };
      let normalized;
      try {
        assertJSONResult(output);
        const serialized = JSON.stringify(output, rejectNonFinite);
        if (Buffer.byteLength(serialized, 'utf8') > CONTRACT.limits.maxPayloadBytes) return { ok: false, code: 'host_result_invalid' };
        normalized = freezeCopy(JSON.parse(serialized));
      } catch { return { ok: false, code: 'host_result_invalid' }; }
      const afterSerialization = status();
      if (afterSerialization) return { ok: false, code: afterSerialization };
      return { ok: true, code: syntheticTestOnly === true ? 'synthetic_completed' : 'completed', evidence: Object.freeze({ kind: descriptor.evidence, reference: request.requestId }),
        output: normalized, remainingCalls: Math.max(0, callBudget - usedCalls) };
    } catch {
      return { ok: false, code: 'host_failed' };
    }
  }

  return Object.freeze({ snapshot, dispatch,
    cancel() { if (cancelled) return; cancelled = true; abortController.abort(); },
    close() { closed = true; abortController.abort(); },
    advertisedCapabilities() { return syntheticTestOnly === true
      ? Object.freeze(Object.keys(availableHandlers).filter(name => byName.has(name)).sort())
      : getAdvertisedCapabilities().map(item => item.name); } });
}

function createLocalTaskRequest(scope, { requestId, capability, arguments: args } = {}) {
  const state = scope?.snapshot?.();
  if (!state) throw new Error('scope_invalid');
  return Object.freeze({ contractVersion: state.contractVersion, taskRef: state.taskRef, scopeRef: state.scopeRef,
    rootRef: state.rootRef, rootVersion: state.rootVersion, recipientVersion: state.recipientVersion,
    requestId, capability, arguments: args });
}

module.exports = { createLocalTaskScope, createLocalTaskRequest };
