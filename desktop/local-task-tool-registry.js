'use strict';

const rawContract = require('../engine/core/local_task_contract.json');

function freezeDeep(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeDeep(child);
  return Object.freeze(value);
}

const CONTRACT = freezeDeep(JSON.parse(JSON.stringify(rawContract)));
const DESCRIPTOR_KEYS = ['name', 'domain', 'effect', 'evidence', 'authorization', 'parameters'];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function hasExactKeys(value, expected) {
  return isPlainObject(value) && Object.keys(value).sort().join('\0') === [...expected].sort().join('\0');
}

function normalizeParameters(raw) {
  if (!hasExactKeys(raw, ['type', 'properties', 'required', 'additionalProperties'])
      || raw.type !== 'object' || raw.additionalProperties !== false || !isPlainObject(raw.properties)
      || !Array.isArray(raw.required) || raw.properties === null
      || Object.keys(raw.properties).length > 32 || raw.required.length > 32) return null;
  const properties = Object.create(null);
  for (const [name, field] of Object.entries(raw.properties)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || !isPlainObject(field)) return null;
    if (field.type === 'string') {
      if (!hasExactKeys(field, ['type', 'minLength', 'maxLength']) || !Number.isInteger(field.minLength)
          || !Number.isInteger(field.maxLength) || field.minLength < 0 || field.maxLength < field.minLength
          || field.maxLength > 4096) return null;
      properties[name] = { type: 'string', minLength: field.minLength, maxLength: field.maxLength };
    } else if (field.type === 'integer') {
      if (!hasExactKeys(field, ['type', 'minimum', 'maximum']) || !Number.isSafeInteger(field.minimum)
          || !Number.isSafeInteger(field.maximum) || field.maximum < field.minimum) return null;
      properties[name] = { type: 'integer', minimum: field.minimum, maximum: field.maximum };
    } else if (field.type === 'boolean') {
      if (!hasExactKeys(field, ['type'])) return null;
      properties[name] = { type: 'boolean' };
    } else return null;
  }
  if (!raw.required.every(name => typeof name === 'string' && Object.hasOwn(properties, name))
      || new Set(raw.required).size !== raw.required.length) return null;
  return freezeDeep({ type: 'object', properties, required: [...raw.required], additionalProperties: false });
}

function normalizeCapabilityDescriptor(raw) {
  if (!hasExactKeys(raw, DESCRIPTOR_KEYS) || typeof raw.name !== 'string'
      || !/^local_[a-z][a-z0-9_]{0,47}$/.test(raw.name)
      || !CONTRACT.metadata.domain.includes(raw.domain) || !CONTRACT.metadata.effect.includes(raw.effect)
      || !CONTRACT.metadata.evidence.includes(raw.evidence)
      || !CONTRACT.metadata.authorization.includes(raw.authorization)) return null;
  const parameters = normalizeParameters(raw.parameters);
  if (!parameters) return null;
  return freezeDeep({ name: raw.name, domain: raw.domain, effect: raw.effect,
    evidence: raw.evidence, authorization: raw.authorization, parameters });
}

function validateArguments(descriptor, args) {
  const capability = normalizeCapabilityDescriptor(descriptor);
  if (!capability || !isPlainObject(args)) return false;
  const schema = capability.parameters;
  const keys = Object.keys(args);
  if (keys.some(key => !Object.hasOwn(schema.properties, key))
      || schema.required.some(key => !Object.hasOwn(args, key))) return false;
  for (const key of keys) {
    const rule = schema.properties[key], value = args[key];
    if (rule.type === 'string' && (typeof value !== 'string' || !String.prototype.isWellFormed.call(value)
        || value.length < rule.minLength || value.length > rule.maxLength)) return false;
    if (rule.type === 'integer' && (!Number.isSafeInteger(value) || value < rule.minimum || value > rule.maximum)) return false;
    if (rule.type === 'boolean' && typeof value !== 'boolean') return false;
  }
  try { return Buffer.byteLength(JSON.stringify(args), 'utf8') <= CONTRACT.limits.maxPayloadBytes; }
  catch { return false; }
}

function getAdvertisedCapabilities() {
  // There are intentionally no production local tools in L0. A future capability must
  // be implemented and reviewed before it can be placed in this disabled manifest.
  if (CONTRACT.enabled !== true || !Array.isArray(CONTRACT.capabilities)) return Object.freeze([]);
  const normalized = CONTRACT.capabilities.map(normalizeCapabilityDescriptor);
  return normalized.every(Boolean) ? Object.freeze(normalized) : Object.freeze([]);
}

module.exports = { CONTRACT, getAdvertisedCapabilities, normalizeCapabilityDescriptor, validateArguments, isPlainObject };
