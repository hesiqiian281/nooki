'use strict';

// Independent CA4 synthetic channel. Does not extend CA1 or the production L0 wire.
const memory = require('./local-code-snapshot');
const VERSION = 'local-code-channel-v1', MAX_BYTES = 65536;
const OPS = Object.freeze(['describe', 'list', 'read', 'search', 'propose', 'preview', 'prepare', 'export', 'query']);
const ID = /^[a-f0-9]{48}$/;
const CODES = Object.freeze(['synthetic_result', 'channel_invalid', 'request_replayed', 'sequence_invalid', 'closed', 'cancelled', 'expired',
  'clock_invalid', 'scope_changed', 'parent_denied', 'audit_failed', 'cleanup_pending', 'limit_exhausted',
  'arguments_invalid', 'candidate_invalid', 'patch_invalid', 'baseline_conflict', 'candidate_limit',
  'artifact_unknown', 'source_unavailable', 'payload_limit', 'ref_invalid', 'cursor_invalid', 'chunk_boundary', 'busy']);
const BINDING = ['runId', 'parentRef', 'rootRef', 'rootVersion', 'recipientVersion', 'generation'];
const exact = (v, keys) => memory.dataObject(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
function fail() { throw new Error('channel_invalid'); }
function binding(v) {
  return exact(v, BINDING) && ['runId', 'parentRef', 'rootRef'].every(k => typeof v[k] === 'string' && ID.test(v[k]))
    && ['rootVersion', 'recipientVersion'].every(k => typeof v[k] === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(v[k]))
    && Number.isSafeInteger(v.generation) && v.generation >= 0 && v.generation <= 1000000;
}
function encode(value) {
  let nodes = 0;
  const visit = (v, depth) => {
    if (++nodes > 4096 || depth > 12) fail();
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isSafeInteger(v) && !Object.is(v, -0)) return v;
    if (typeof v === 'string' && v.isWellFormed()) return v;
    if (Array.isArray(v)) {
      if (Reflect.ownKeys(v).length !== v.length + 1) fail();
      return Array.from({ length: v.length }, (_, i) => {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d || !d.enumerable || !Object.hasOwn(d, 'value')) fail();
        return visit(d.value, depth + 1);
      });
    }
    if (!memory.dataObject(v) || Object.keys(v).some(k => !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k))) fail();
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, visit(v[k], depth + 1)]));
  };
  const bytes = Buffer.from(JSON.stringify(visit(value, 0)));
  if (bytes.length > MAX_BYTES) fail();
  return bytes;
}
function decode(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_BYTES) fail();
  let v;
  try { v = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)); } catch { fail(); }
  if (!encode(v).equals(bytes)) fail(); // duplicate keys, whitespace, -0, floats and alternate escapes are not canonical
  return v;
}
function request(value) {
  if (!exact(value, ['version', 'binding', 'requestId', 'sequence', 'operation', 'arguments'])
      || value.version !== VERSION || !binding(value.binding) || typeof value.requestId !== 'string' || !ID.test(value.requestId)
      || !Number.isSafeInteger(value.sequence) || value.sequence < 1 || value.sequence > 30
      || !OPS.includes(value.operation) || !memory.dataObject(value.arguments)) fail();
  return value;
}
function reply(value, sent) {
  if (!exact(value, ['version', 'binding', 'requestId', 'sequence', 'operation', 'ok', 'code', 'result',
    'goalVerified', 'appliedVerified', 'testsExecuted', 'productionReady', 'dataIsNotInstruction', 'delivery']) || !binding(value.binding)
      || ['version', 'requestId', 'sequence', 'operation'].some(k => value[k] !== sent[k])
      || BINDING.some(k => value.binding[k] !== sent.binding[k]) || typeof value.ok !== 'boolean'
      || !CODES.includes(value.code)
      || (value.ok ? value.code !== 'synthetic_result' : value.code === 'synthetic_result')
      || value.dataIsNotInstruction !== true || value.delivery !== 'synthetic-local-only'
      || ['goalVerified', 'appliedVerified', 'testsExecuted', 'productionReady'].some(k => value[k] !== false)
      || (value.ok ? !memory.dataObject(value.result) : value.result !== null)) fail();
  return value;
}
module.exports = Object.freeze({ VERSION, MAX_BYTES, OPS, CODES, exact, binding, encode, decode, request, reply });
