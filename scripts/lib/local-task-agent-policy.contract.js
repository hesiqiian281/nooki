'use strict';
// Pure shared vocabulary, not a tool registry or an authorization producer.
function exact(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length === keys.length && keys.every(key => Object.hasOwn(descriptors, key)
    && descriptors[key].enumerable && Object.hasOwn(descriptors[key], 'value'));
}
const integer = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;
function portOptions(value, allowed) {
  return value && Object.getPrototypeOf(value) === Object.prototype && exact(value, Object.keys(value))
    && Object.keys(value).every(k => allowed.includes(k)) && Object.values(value).every(v => typeof v === 'function');
}
const ID = /^[a-f0-9]{32}$/;
function fault(code) { const error = new Error('local_agent_' + code); error.code = code; return error; }
const CONTRACT_CODES = Object.freeze(['completed', 'scope_cancelled', 'scope_closed', 'scope_expired', 'scope_invalid',
  'request_invalid', 'scope_mismatch', 'request_replayed', 'capability_unavailable', 'arguments_invalid',
  'budget_exhausted', 'host_result_invalid', 'host_failed']);
const CODES = Object.freeze([...CONTRACT_CODES, 'none', 'reserved', 'closed', 'cancelled', 'expired', 'config_changed',
  'parent_invalid', 'parent_denied', 'recipient_denied', 'budget_exhausted', 'clock_invalid', 'busy', 'already_used',
  'arguments_invalid', 'audit_failed', 'cleanup_failed', 'result_invalid', 'host_failed', 'withheld', 'model_failed']);
function errorCode(error, fallback = 'result_invalid') {
  const descriptor = error && Object.getOwnPropertyDescriptor(error, 'code');
  return descriptor && Object.hasOwn(descriptor, 'value') && CODES.includes(descriptor.value) ? descriptor.value : fallback;
}
module.exports = { exact, integer, portOptions, ID, CODES, CONTRACT_CODES, fault, errorCode };
