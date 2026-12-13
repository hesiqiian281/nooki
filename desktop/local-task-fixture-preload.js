'use strict';

// Source-only diagnostic sandbox preload; ordinary whaleApp preload remains separate.
const { contextBridge, ipcRenderer } = require('electron');
const id = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const fallback = () => Object.freeze({ schema: 'local-fixture-view-v1', enabled: false, documentRef: null, runId: null,
  viewSeq: 0, phase: 'disabled', reason: 'result_invalid', business: 'unknown', audit: 'unknown', cleanup: 'unknown', delivery: 'withheld' });
function project(raw) {
  try {
    const value = {};
    for (const key of Object.keys(fallback())) {
      const d = Object.getOwnPropertyDescriptor(raw, key);
      if (!d || !Object.hasOwn(d, 'value')) throw new Error();
      value[key] = d.value;
    }
    if (value.schema !== 'local-fixture-view-v1' || typeof value.enabled !== 'boolean'
        || !(value.documentRef === null || id(value.documentRef)) || !(value.runId === null || id(value.runId))
        || !Number.isSafeInteger(value.viewSeq) || value.viewSeq < 0
        || !['disabled', 'unavailable', 'ready', 'running', 'stopping', 'succeeded', 'failed', 'uncertain', 'stopped', 'cleared'].includes(value.phase)
        || !['none', 'disabled', 'source_invalid', 'request_invalid', 'stale_document', 'unavailable', 'busy', 'document_used', 'process_limit', 'cancelled',
          'owner_gone', 'config_changed', 'expired', 'scope_invalid', 'host_failed', 'result_invalid', 'audit_failed', 'cleanup_failed', 'publish_failed', 'cleared'].includes(value.reason)
        || !['unknown', 'not_dispatched', 'may_have_read', 'read_verified'].includes(value.business)
        || !['unknown', 'not_started', 'pending', 'complete', 'failed'].includes(value.audit)
        || !['unknown', 'pending', 'complete', 'failed'].includes(value.cleanup)
        || !['withheld', 'local_ready', 'not_confirmed'].includes(value.delivery)
        || (!value.enabled && (value.documentRef !== null || value.runId !== null || value.phase !== 'disabled'))
        || (value.runId !== null && value.documentRef === null)) throw new Error();
    if (value.phase === 'succeeded') {
      const count = Object.getOwnPropertyDescriptor(raw, 'byteCount')?.value;
      const label = Object.getOwnPropertyDescriptor(raw, 'fixtureLabel')?.value;
      if (!value.enabled || !id(value.runId) || value.business !== 'read_verified' || value.audit !== 'complete'
          || value.cleanup !== 'complete' || value.delivery !== 'local_ready' || value.reason !== 'none'
          || !Number.isSafeInteger(count) || count < 0 || count > 8192 || label !== 'fixed-synthetic-fixture') throw new Error();
      value.byteCount = count; value.fixtureLabel = label;
    } else if (value.delivery === 'local_ready') throw new Error();
    return Object.freeze(value); // Fixed keys and bounded values; never raw errors/paths/content.
  } catch { return fallback(); }
}
function fields(raw, keys) {
  if (!raw || typeof raw !== 'object' || Reflect.ownKeys(raw).length !== keys.length) return null;
  const value = {};
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(raw, key);
    if (!d?.enumerable || !Object.hasOwn(d, 'value') || !id(d.value)) return null;
    value[key] = d.value;
  }
  return value;
}
function method(channel, keys) {
  return async (...args) => {
    try {
      if (args.length !== (keys.length ? 1 : 0)) return fallback();
      const payload = keys.length ? fields(args[0], keys) : null;
      if (keys.length && !payload) return fallback();
      return project(await ipcRenderer.invoke(channel, ...(keys.length ? [payload] : [])));
    } catch { throw new Error('fixture_response_unavailable'); }
  };
}
contextBridge.exposeInMainWorld('localFixture', Object.freeze({
  state: method('local-task:fixture-state', []),
  start: method('local-task:fixture-start', ['documentRef', 'intentId']),
  cancel: method('local-task:fixture-cancel', ['documentRef', 'runId']),
  clear: method('local-task:fixture-clear', ['documentRef', 'runId']),
}));
