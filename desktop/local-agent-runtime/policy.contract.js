'use strict';
const INTENT_VERSION = 'local-fixture-intent-v1';
const RUNTIME_VERSION = 'local-agent-candidate-v1';
const LIFETIME_MS = 30000;
function exact(value, keys) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value))
    && Object.keys(value).sort().join(',') === [...keys].sort().join(','));
}
function intent(value) {
  return exact(value, ['intentVersion', 'operation']) && value.intentVersion === INTENT_VERSION
    && value.operation === 'run-fixed-fixture';
}
function context(value) {
  if (!exact(value, ['frame', 'backend', 'recipient', 'policyRevision', 'networkRevision', 'locked', 'visible',
    'backendReady', 'busy', 'quitting', 'migrating'])) throw new Error('context_invalid');
  if (!value.frame || typeof value.frame !== 'object' || !value.backend || typeof value.backend !== 'object') throw new Error('context_invalid');
  if (!['locked', 'visible', 'backendReady', 'busy', 'quitting', 'migrating'].every(k => typeof value[k] === 'boolean')) throw new Error('context_invalid');
  if (value.locked) throw new Error('locked');
  if (!value.visible) throw new Error('hidden');
  if (!value.backendReady) throw new Error('backend_exited');
  if (value.busy) throw new Error('host_busy');
  if (value.quitting) throw new Error('quitting');
  if (value.migrating) throw new Error('migrating');
  const r = value.recipient;
  if (!exact(r, ['kind', 'origin', 'model', 'revision']) || r.kind !== 'text-metadata'
    || typeof r.origin !== 'string' || !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(r.origin)
    || typeof r.model !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(r.model)
    || typeof r.revision !== 'string' || !/^[a-f0-9]{64}$/.test(r.revision)
    || !['policyRevision', 'networkRevision'].every(k => typeof value[k] === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value[k]))) {
    throw new Error('context_invalid');
  }
  return Object.freeze({ frame: value.frame, backend: value.backend, recipient: JSON.stringify([r.kind, r.origin, r.model, r.revision]),
    policyRevision: value.policyRevision, networkRevision: value.networkRevision });
}
function difference(pin, live) {
  if (pin.frame !== live.frame) return 'frame_changed';
  if (pin.backend !== live.backend) return 'backend_changed';
  if (pin.recipient !== live.recipient) return 'recipient_changed';
  if (pin.policyRevision !== live.policyRevision) return 'policy_changed';
  if (pin.networkRevision !== live.networkRevision) return 'network_changed';
  return '';
}
const REASONS = new Set(['context_invalid', 'locked', 'hidden', 'backend_exited', 'host_busy', 'quitting', 'migrating',
  'frame_changed', 'backend_changed', 'recipient_changed', 'policy_changed', 'network_changed']);
function contextReason(error) { return REASONS.has(error?.message) ? error.message : 'context_unavailable'; }
module.exports = { INTENT_VERSION, RUNTIME_VERSION, LIFETIME_MS, exact, intent, context, difference, contextReason };
