'use strict';
const REF = /^[a-f0-9]{48}$/, HASH = /^[a-f0-9]{64}$/;
const MAX_MODEL_TEXT_UNITS = 280, MAX_MODEL_RESPONSE_BYTES = 4096;
const MAX_MODEL_REQUEST_BYTES = 73728, MAX_MODEL_OUTPUT_TOKENS = 512;
const exact = (v, keys) => Boolean(v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k)));
function validText(v, limit, nonempty = false) {
  if (typeof v !== 'string' || v.length > limit || (nonempty && !v.trim())
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(v)) return false;
  for (let i = 0; i < v.length; i++) {
    const code = v.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = v.charCodeAt(++i); if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}
function normalizeOwnedDraftRecipient(v) {
  if (!exact(v, ['configured', 'recipient', 'model', 'revision']) || v.configured !== true
      || !validText(v.recipient, 300, true) || !validText(v.model, 160, true)
      || typeof v.revision !== 'string' || !HASH.test(v.revision)) return null;
  try {
    const url = new URL(v.recipient);
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password
        || url.search || url.hash || url.pathname !== '/') return null;
    return Object.freeze({ recipient: url.origin, model: v.model, revision: v.revision });
  } catch { return null; }
}
function normalizeOwnedDraftModelAction(v) {
  try {
    if (!exact(v, ['tool', 'arguments']) || typeof v.tool !== 'string'
        || Buffer.byteLength(JSON.stringify(v), 'utf8') > MAX_MODEL_RESPONSE_BYTES) return null;
    const args = v.arguments;
    if (v.tool === 'owned_draft_append') {
      if (!exact(args, ['expectedVersion', 'text']) || !validText(args.text, MAX_MODEL_TEXT_UNITS, true)) return null;
    } else if (v.tool === 'owned_draft_finish') {
      if (!exact(args, ['expectedVersion'])) return null;
    } else return null;
    if (!Number.isSafeInteger(args.expectedVersion) || args.expectedVersion < 0) return null;
    return Object.freeze({ tool: v.tool, arguments: Object.freeze({ ...args }) });
  } catch { return null; }
}
function freezeTree(v) { if (v && typeof v === 'object') { Object.values(v).forEach(freezeTree); Object.freeze(v); } return v; }
const OWNED_DRAFT_MODEL_TOOLS = freezeTree([
  { type: 'function', function: { name: 'owned_draft_append', description: 'Append one plain-text fragment to this in-memory draft only; never saves a file.',
    parameters: { type: 'object', additionalProperties: false, required: ['expectedVersion', 'text'], properties: {
      expectedVersion: { type: 'integer', minimum: 0 }, text: { type: 'string', minLength: 1, maxLength: MAX_MODEL_TEXT_UNITS } } } } },
  { type: 'function', function: { name: 'owned_draft_finish', description: 'Finish generation; user separately reviews and saves. No filesystem action.',
    parameters: { type: 'object', additionalProperties: false, required: ['expectedVersion'], properties: {
      expectedVersion: { type: 'integer', minimum: 0 } } } } },
]);
module.exports = { exact, validText, REF, normalizeOwnedDraftRecipient, normalizeOwnedDraftModelAction,
  OWNED_DRAFT_MODEL_TOOLS, MAX_MODEL_REQUEST_BYTES, MAX_MODEL_OUTPUT_TOKENS };
