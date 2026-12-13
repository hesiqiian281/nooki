'use strict';

// Keep proposals ephemeral. Present the full admitted JSON value without
// clipping arguments that could change what the user is consenting to.
const unsupportedText = /[\p{Cc}\p{Cf}\u2028\u2029\uD800-\uDFFF]/u;
const protectedKey = /^(?:authorization|cookie|credentials?|password|passphrase|api[-_]?key|(?:access|refresh|bearer)[-_]?token|secret|private[-_]?key|__proto__|constructor|prototype)$/i;
const secretShape = /(?:\bBearer\s+[a-z0-9._~+/=-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[a-z0-9_-]{12,})/i;

function safeText(value, max) {
  return value.length <= max && !unsupportedText.test(value) && !secretShape.test(value);
}

function plainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

function formatToolConsent(rawInput) {
  if (!plainRecord(rawInput)) return null;
  let remaining = 64;
  function valid(value, depth) {
    if (--remaining < 0 || depth > 6) return false;
    if (value === null || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value));
    if (typeof value === 'string') return safeText(value, 120);
    if (Array.isArray(value)) return value.length <= 32 && value.every(item => valid(item, depth + 1));
    return plainRecord(value) && Object.entries(value).every(([key, item]) =>
      safeText(key, 64) && !protectedKey.test(key) && valid(item, depth + 1));
  }
  if (!valid(rawInput, 0)) return null;
  const formatted = JSON.stringify(rawInput, null, 2);
  return formatted.length <= 1400 ? formatted : null;
}

module.exports = { formatToolConsent };
