'use strict';
const crypto = require('node:crypto');
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ids = value => Array.isArray(value) && value.length > 0 && value.length <= 64
  && value.every(v => Number.isInteger(v) && v >= -2147483648 && v <= 2147483647);
const ROLES = new Set(['search_query', 'message_draft', 'unknown']);
const NAVIGATION = new Set(['TAB', 'SHIFT+TAB', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'HOME', 'END', 'PAGEUP', 'PAGEDOWN', 'ESC', 'CTRL+A', 'CTRL+Z', 'CTRL+Y', 'CTRL+F', 'ALT+LEFT', 'ALT+RIGHT']);
function businessEvidence(c) {
  if (!['businessVersion', 'businessProfile', 'businessHash'].some(key => Object.hasOwn(c, key))) return undefined;
  return c.businessVersion === 1 && c.businessProfile === 'uia-stable-peers-v1' && /^[a-f0-9]{64}$/.test(c.businessHash || '')
    ? { businessVersion: 1, businessProfile: c.businessProfile, businessHash: c.businessHash } : null;
}
function fieldContextKey(c) {
  return c.businessProfile ? `${c.businessProfile}:${c.businessHash}` : `legacy:${c.contextHash}`;
}
function sameFieldBusinessContext(a, b) {
  return Boolean(a && b && businessEvidence(a) !== null && businessEvidence(b) !== null && fieldContextKey(a) === fieldContextKey(b));
}
function nativeField(hit, processId) {
  const c = hit?.fieldContext;
  if (!Number.isInteger(processId) || processId <= 0 || hit?.available !== true || hit.processId !== processId || hit.isPassword !== false || hit.enabled !== true
      || hit.keyboardFocusable !== true || hit.readOnly !== false || !ids(hit.runtimeId)
      || hit.controlTypeBase64 !== Buffer.from('ControlType.Edit').toString('base64')
      || typeof hit.labelBase64 !== 'string' || hit.labelBase64.length > 512
      || !c || c.version !== 1 || c.source !== 'uia-context-v1' || !ROLES.has(c.role)
      || c.sensitive !== false || typeof c.uniqueEdit !== 'boolean' || (!c.uniqueEdit && c.role !== 'unknown') || !ids(c.parentRuntimeId)
      || !/^[a-f0-9]{64}$/.test(c.contextHash || '') || !/^[a-f0-9]{64}$/.test(c.anchorHash || '') || businessEvidence(c) === null) return null;
  return { proof: { runtimeId: [...hit.runtimeId], processId, controlTypeBase64: hit.controlTypeBase64,
    labelBase64: hit.labelBase64, isPassword: false },
    context: { version: 1, source: 'uia-context-v1', role: c.role, sensitive: false, uniqueEdit: c.uniqueEdit,
      parentRuntimeId: [...c.parentRuntimeId], contextHash: c.contextHash, anchorHash: c.anchorHash, ...businessEvidence(c),
      ...Object.fromEntries(['ancestorsHash', 'peersHash'].filter(key => /^[a-f0-9]{64}$/.test(c[key] || '')).map(key => [key, c[key]])) } };
}
// No renderer/model grant API. Every caller supplies a fresh native hit and the
// current main-owned task/window identity; records live only in this task object.
function createComputerFieldScopes({ expiresAtMs, current, now = Date.now } = {}) {
  const rows = new Map(); let identity = '';
  const counters = { automatic: 0, cacheHits: 0, purposeConfirmed: 0, invalidated: 0 };
  function inspect(binding, hit, generation) {
    // A missing or non-function guard is a refusal, not a crash: this runs inside the
    // native request path, where a TypeError would surface as an unexplained hard stop.
    if (!Number.isFinite(expiresAtMs) || now() >= expiresAtMs || typeof current !== 'function' || current() !== true) { clear(); return null; }
    const next = hash([binding?.sourceId, binding?.handle, binding?.processId, binding?.v2Identity?.processStarted,
      binding?.runtimeId, generation]);
    if (next !== identity) { clear(); identity = next; }
    const field = nativeField(hit, binding?.processId); if (!field) return null;
    const key = field.context.anchorHash + ':' + field.proof.runtimeId.join(',');
    let row = rows.get(key);
    if (row && (row.contextKey !== fieldContextKey(field.context) || row.runtime !== field.proof.runtimeId.join(',')
        || (field.context.role !== 'unknown' && row.role !== field.context.role))) {
      rows.delete(key); row = null; counters.invalidated++;
    }
    if (!row && field.context.role !== 'unknown') {
      if (rows.size >= 16) rows.delete(rows.keys().next().value);
      row = { role: field.context.role, contextKey: fieldContextKey(field.context), runtime: field.proof.runtimeId.join(',') };
      rows.set(key, row); counters.automatic++;
    } else if (row) counters.cacheHits++;
    return { ...field, key, role: row?.role || 'unknown', ordinary: Boolean(row), expiresAtMs };
  }
  function approvePurpose(binding, hit, generation) {
    const field = inspect(binding, hit, generation); if (!field) return false;
    if (rows.size >= 16) rows.delete(rows.keys().next().value);
    rows.set(field.key, { role: field.role === 'unknown' ? 'ordinary_text' : field.role,
      contextKey: fieldContextKey(field.context), runtime: field.proof.runtimeId.join(',') });
    counters.purposeConfirmed++; return true;
  }
  function clear() { counters.invalidated += rows.size; rows.clear(); identity = ''; }
  return { inspect, approvePurpose, clear, diagnostics: () => ({ ...counters, active: rows.size }) };
}
function ordinaryFieldAction(field, tool, combo = '') {
  if (!field) return false;
  // Callers hand over whatever the model typed; 'delete' and 'Delete' are the same key.
  const key = typeof combo === 'string' ? combo.trim().toUpperCase() : '';
  if (tool === 'computer_click') return true; // Focus a writable non-password field; does not write or submit.
  if (tool === 'computer_type_text') return field.ordinary;
  // Delete edits this verified writable field, not an Explorer item/message row.
  // Unknown-purpose fields still need the existing one-time editing consent.
  if (tool === 'computer_hotkey' && key === 'DELETE') return field.ordinary;
  // A sending or dialog Enter still asks once. The search-box Enter no longer reaches that
  // gate: searchFieldEnterRefusal refuses it before any dialog or input, because WeChat's search
  // Enter does not pick a suggestion either - it opens the separate "搜一搜" web-search window and
  // takes the foreground away from the target (2026-10-17 and 2026-10-19 real runs). Clicking the
  // suggestion is the ordinary path.
  if (tool === 'computer_hotkey') return NAVIGATION.has(key);
  return false;
}
// WeChat's search box Enter selects no suggestion: it opens the separate "搜一搜" window and may
// take the foreground away from the target, so the step changes nothing it was meant to change
// (run 5751e1442199 burned 11.5s + 20.2s in dialogs, saw no window rebound, and then wandered).
// Refuse it by name with no dialog and no input; clicking the result row is the supported path.
const SEARCH_ENTER_REFUSAL = 'search_enter_forbidden';
function searchFieldEnterRefusal(field, tool, combo = '') {
  // Callers hand over whatever the model typed: only a plain string names a key at all.
  if (tool !== 'computer_hotkey' || typeof combo !== 'string') return '';
  if (combo.trim().toUpperCase() !== 'ENTER') return '';
  return field?.role === 'search_query' ? SEARCH_ENTER_REFUSAL : '';
}
function nativeFieldScope(field) {
  return { version: 1, role: field.role === 'unknown' ? 'ordinary_text' : field.role, contextHash: field.context.contextHash, anchorHash: field.context.anchorHash,
    expiresAtMs: field.expiresAtMs, ...businessEvidence(field.context),
    ...Object.fromEntries(['ancestorsHash', 'peersHash'].filter(key => /^[a-f0-9]{64}$/.test(field.context[key] || '')).map(key => [key, field.context[key]])) };
}
// The host's own click can change a field's surroundings: WeChat opens a search panel
// with an extra cancel button. A matching runtime id already proves this is the very
// same control, so only that identity path may ignore the neighbour hashes; a rebuilt
// field still has to reproduce the approved context exactly.
function logicalFocusProof(expected, hit) {
  const field = nativeField(hit, expected?.processId), c = expected?.logicalFieldContext;
  if (!field || !c || c.version !== 1 || c.source !== 'uia-context-v1' || c.sensitive !== false || c.uniqueEdit !== true
      || !['search_query', 'message_draft'].includes(c.role) || field.context.role !== c.role
      || expected.controlTypeBase64 !== field.proof.controlTypeBase64 || expected.labelBase64 !== field.proof.labelBase64
      || expected.isPassword !== false) return null;
  // A chat draft's surroundings are its addressee: the same control can be showing
  // another conversation, so only a search field may ignore them once identified.
  const approved = businessEvidence(c), live = businessEvidence(field.context);
  if (c.role === 'search_query' && approved && live && ids(expected.runtimeId)
      && expected.runtimeId.join(',') === field.proof.runtimeId.join(',')
      && approved.businessProfile === live.businessProfile) return field.proof;
  if (!ids(c.parentRuntimeId) || c.parentRuntimeId.join(',') !== field.context.parentRuntimeId.join(',')
      || !sameFieldBusinessContext(c, field.context) || c.anchorHash !== field.context.anchorHash) return null;
  return field.proof;
}
function restoredTextFocusProof(expected, hit) {
  if (expected?.logicalFieldContext) return logicalFocusProof(expected, hit);
  if (!expected || hit?.available !== true || hit.isPassword !== false || hit.enabled !== true || hit.readOnly !== false
      || hit.keyboardFocusable !== true || !ids(hit.runtimeId) || !ids(expected.runtimeId) || hit.processId !== expected.processId
      || hit.runtimeId.join(',') !== expected.runtimeId.join(',') || hit.controlTypeBase64 !== expected.controlTypeBase64
      || hit.controlTypeBase64 !== Buffer.from('ControlType.Edit').toString('base64') || hit.labelBase64 !== expected.labelBase64
      || expected.isPassword !== false) return null;
  return { runtimeId: [...hit.runtimeId], processId: hit.processId, controlTypeBase64: hit.controlTypeBase64,
    labelBase64: hit.labelBase64, isPassword: false };
}
module.exports = { createComputerFieldScopes, nativeField, ordinaryFieldAction, searchFieldEnterRefusal, SEARCH_ENTER_REFUSAL,
  nativeFieldScope, logicalFocusProof, restoredTextFocusProof };
