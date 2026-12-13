'use strict';
const crypto = require('node:crypto');
const { exact } = require('./policy.contract');
const MESSAGE = 'local-fixed-chat-v1';
const SYSTEM = 'Inspect only the fixed synthetic fixture. Never read user files, execute commands, or invent host evidence. One local_read at most; report metadata only.';
const TASK = 'Inspect the fixed synthetic fixture and report verified byte count and cleanup state.';
const TOOL = { type: 'function', function: { name: 'local_read', description: 'Read the fixed synthetic fixture once; return metadata only, never file text or a user path.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } } };
const integer = (v, max) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const fail = () => { throw new Error('message_invalid'); };
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
freeze(TOOL);
function canonical(value) {
  let nodes = 0;
  function visit(v, depth) {
    if (++nodes > 512 || depth > 12) fail();
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
    if (typeof v === 'string' && v.isWellFormed()) return v;
    if (!v || typeof v !== 'object') fail();
    if (Array.isArray(v)) {
      if (Reflect.ownKeys(v).length !== v.length + 1) fail();
      return Array.from({ length: v.length }, (_, i) => {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d?.enumerable || !Object.hasOwn(d, 'value')) fail();
        return visit(d.value, depth + 1);
      });
    }
    if (!exact(v, Object.keys(v)) || Reflect.ownKeys(v).length !== Object.keys(v).length) fail();
    return Object.fromEntries(Object.keys(v).sort().map(k => {
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (!k.isWellFormed() || !d?.enumerable || !Object.hasOwn(d, 'value')) fail();
      return [k, visit(d.value, depth + 1)];
    }));
  }
  const text = JSON.stringify(visit(value, 0));
  if (Buffer.byteLength(text) > 16384) fail();
  return text;
}
function configuration(raw) {
  canonical(raw);
  if (!exact(raw, ['endpoint', 'model', 'credentialRevision', 'epoch', 'policyRevision', 'networkRevision', 'dailyLimit', 'maxOutputTokens'])
    || typeof raw.endpoint !== 'string' || raw.endpoint.length > 300
    || !/^https:\/\/[a-z](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z](?:[a-z0-9-]*[a-z0-9])?)*(?:\/[a-zA-Z0-9/_-]*)?$/.test(raw.endpoint)
    || typeof raw.model !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(raw.model)
    || typeof raw.credentialRevision !== 'string' || !/^[a-f0-9]{64}$/.test(raw.credentialRevision)
    || !integer(raw.epoch, 1000000) || !['policyRevision', 'networkRevision'].every(k => typeof raw[k] === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(raw[k]))
    || !(raw.dailyLimit === null || integer(raw.dailyLimit, 1000000000)) || !integer(raw.maxOutputTokens, 512) || raw.maxOutputTokens < 1) fail();
  const url = new URL(raw.endpoint);
  if (url.origin + url.pathname !== raw.endpoint && url.origin !== raw.endpoint) fail();
  return freeze({ origin: url.origin, model: raw.model, revision: crypto.createHash('sha256').update(canonical(raw)).digest('hex') });
}
function metadata(value) {
  canonical(value);
  return exact(value, ['status', 'byteCount', 'truncated']) && value.status === 'read_verified'
    && integer(value.byteCount, 8192) && value.truncated === false;
}
function message(recipient, output, phase, view = null) {
  canonical(recipient);
  if (!exact(recipient, ['origin', 'model', 'revision']) || typeof recipient.origin !== 'string'
    || !/^https:\/\/[a-z](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z](?:[a-z0-9-]*[a-z0-9])?)*$/.test(recipient.origin)
    || typeof recipient.model !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(recipient.model)
    || typeof recipient.revision !== 'string' || !/^[a-f0-9]{64}$/.test(recipient.revision)
    || !integer(output, 512) || output < 1 || !['initial', 'result'].includes(phase)
    || (phase === 'initial' ? view !== null : !metadata(view))) fail();
  return freeze({ model: recipient.model,
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: phase === 'initial' ? TASK : canonical(view) }],
    tools: phase === 'initial' ? [JSON.parse(canonical(TOOL))] : [], tool_choice: 'auto', parallel_tool_calls: false, max_tokens: output, stream: false });
}
module.exports = { MESSAGE, configuration, message, canonical, metadata, freeze };
