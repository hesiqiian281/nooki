'use strict';
// C3-4A pure offline schemas/recipe. Validation is never application authority.
const crypto = require('node:crypto');
const { canonical, metadata } = require('./local-task-agent-wire.contract');
const { exact, integer, fault } = require('./local-task-agent-policy.contract');
const SESSION = 'local-agent-session-v1', BRIDGE = 'local-agent-bridge-v2', MESSAGE = 'local-fixed-chat-v1';
const ID = /^[a-f0-9]{48}$/, REV = /^[a-f0-9]{64}$/;
const SYSTEM = 'Inspect only the fixed synthetic fixture. Never read user files, execute commands, or invent host evidence. One local_read at most; report metadata only.';
const TASK = 'Inspect the fixed synthetic fixture and report verified byte count and cleanup state.';
const TOOL = { type: 'function', function: { name: 'local_read', description: 'Read the fixed synthetic fixture once; return metadata only, never file text or a user path.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } } };
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
freeze(TOOL);
const CODES = new Set(['started', 'event', 'accepted', 'state', 'cancelled', 'closed', 'pending', 'denied', 'busy',
  'protocol_denied', 'expired', 'config_changed', 'budget_exhausted', 'transport_uncertain', 'completed', 'model_failed',
  'arguments_invalid', 'withheld', 'none', 'prepared', 'authorized', 'settled', 'read_verified']);
const bindingKeys = ['runId', 'bridgeRef', 'bootRef', 'generation'];
function fail() { throw fault('protocol_denied'); }
function binding(raw) { return exact(raw, bindingKeys) && bindingKeys.slice(0, 3).every(k => typeof raw[k] === 'string' && ID.test(raw[k])) && integer(raw.generation, 1000000); }
function recipient(raw) { return exact(raw, ['origin', 'model', 'revision']) && typeof raw.origin === 'string' && raw.origin.length <= 300
  && typeof raw.model === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(raw.model) && typeof raw.revision === 'string' && REV.test(raw.revision); }
function configuration(raw) {
  canonical(raw);
  if (!exact(raw, ['endpoint', 'model', 'credentialRevision', 'epoch', 'policyRevision', 'networkRevision', 'dailyLimit', 'maxOutputTokens'])
      || typeof raw.endpoint !== 'string' || !/^https?:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?(?:\/[a-zA-Z0-9/_-]*)?$/.test(raw.endpoint)
      || raw.endpoint.length > 300 || typeof raw.model !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(raw.model)
      || typeof raw.credentialRevision !== 'string' || !REV.test(raw.credentialRevision)
      || !integer(raw.epoch, 1000000) || !['policyRevision', 'networkRevision'].every(k => typeof raw[k] === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(raw[k]))
      || !(raw.dailyLimit === null || integer(raw.dailyLimit, 1000000000)) || !integer(raw.maxOutputTokens, 512) || raw.maxOutputTokens < 1) fail();
  let url; try { url = new URL(raw.endpoint); } catch { fail(); }
  if (!/^[a-z](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z](?:[a-z0-9-]*[a-z0-9])?)*$/.test(url.hostname)
      || url.port === '0' || url.username || url.password || url.search || url.hash) fail();
  return Object.freeze({ origin: url.origin, model: raw.model, revision: crypto.createHash('sha256').update(canonical(raw)).digest('hex') });
}
function message(rec, maxOutputTokens, phase, view = null) {
  if (!recipient(rec) || !integer(maxOutputTokens, 512) || maxOutputTokens < 1
      || !['initial', 'result'].includes(phase) || (phase === 'initial' ? view !== null : !metadata(view))) fail();
  return { model: rec.model, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: phase === 'initial' ? TASK : canonical(view) }],
    tools: phase === 'initial' ? [JSON.parse(canonical(TOOL))] : [], tool_choice: 'auto', parallel_tool_calls: false,
    max_tokens: maxOutputTokens, stream: false };
}
function validBody(body, rec, phase, expectedOutput = undefined) {
  try {
    if (!body || !Array.isArray(body.messages) || body.messages.length !== 2) return false;
    const view = phase === 'result' ? JSON.parse(body.messages[1].content) : null;
    return canonical(body) === canonical(message(rec, expectedOutput === undefined ? body.max_tokens : expectedOutput, phase, view));
  } catch { return false; }
}
function event(raw) {
  canonical(raw);
  if (!exact(raw, ['wireVersion', ...bindingKeys, 'eventId', 'sequence', 'event', 'payload']) || raw.wireVersion !== BRIDGE
      || !binding(Object.fromEntries(bindingKeys.map(k => [k, raw[k]]))) || typeof raw.eventId !== 'string' || !ID.test(raw.eventId)
      || !integer(raw.sequence, 16) || raw.sequence < 1) fail();
  const p = raw.payload; let ok = false;
  if (raw.event === 'prepare') ok = exact(p, ['modelSequence', 'messageVersion', 'phase', 'recipient', 'body']) && integer(p.modelSequence, 50)
    && p.modelSequence > 0 && p.messageVersion === MESSAGE && recipient(p.recipient) && validBody(p.body, p.recipient, p.phase);
  if (raw.event === 'take') ok = exact(p, ['modelSequence', 'permitRef']) && integer(p.modelSequence, 50) && p.modelSequence > 0 && typeof p.permitRef === 'string' && ID.test(p.permitRef);
  if (raw.event === 'model_settled') ok = exact(p, ['modelSequence', 'permitRef', 'outcome', 'usageState']) && integer(p.modelSequence, 50) && p.modelSequence > 0
    && typeof p.permitRef === 'string' && ID.test(p.permitRef) && ['completed', 'failed', 'withheld'].includes(p.outcome) && ['valid', 'invalid', 'unknown'].includes(p.usageState);
  if (raw.event === 'tool') ok = exact(p, ['tool', 'arguments']) && p.tool === 'local_read' && exact(p.arguments, []);
  if (!ok || Buffer.byteLength(canonical(raw)) > 16384) fail(); return raw;
}
function eventReply(raw) {
  if (!exact(raw, ['wireVersion', ...bindingKeys, 'eventId', 'sequence', 'code', 'payload']) || raw.wireVersion !== BRIDGE
      || !binding(Object.fromEntries(bindingKeys.map(k => [k, raw[k]]))) || typeof raw.eventId !== 'string' || !ID.test(raw.eventId)
      || !integer(raw.sequence, 16) || raw.sequence < 1 || !CODES.has(raw.code)) fail();
  const p = raw.payload;
  if (['prepared', 'authorized'].includes(raw.code)) { if (!exact(p, ['permitRef']) || typeof p.permitRef !== 'string' || !ID.test(p.permitRef)) fail(); }
  else if (raw.code === 'read_verified') { if (!exact(p, ['view']) || !metadata(p.view)) fail(); }
  else if (!exact(p, [])) fail();
  if (Buffer.byteLength(canonical(raw)) > 2048) fail(); return raw;
}
function state(raw) {
  return exact(raw, ['phase', 'code', 'busy', 'pendingEvent', 'accepted', 'calls', 'reads', 'requests', 'receipts', 'outstanding', 'sendStarted', 'usageValid'])
    && ['new', 'running', 'revoked', 'done'].includes(raw.phase) && CODES.has(raw.code) && typeof raw.busy === 'boolean'
    && (raw.pendingEvent === null || typeof raw.pendingEvent === 'string' && ID.test(raw.pendingEvent)) && typeof raw.accepted === 'boolean'
    && ['calls', 'reads', 'requests', 'receipts', 'outstanding'].every(k => integer(raw[k], k === 'reads' ? 1 : 50))
    && typeof raw.sendStarted === 'boolean' && typeof raw.usageValid === 'boolean';
}
function session(raw, isReply = false) {
  canonical(raw);
  if (!exact(raw, ['sessionVersion', ...bindingKeys, 'operation', 'sequence', 'payload', ...(isReply ? ['code'] : [])]) || raw.sessionVersion !== SESSION
      || !binding(Object.fromEntries(bindingKeys.map(k => [k, raw[k]]))) || !integer(raw.sequence, 128) || raw.sequence < 1
      || !['start', 'next', 'respond', 'state', 'cancel', 'close'].includes(raw.operation)) fail();
  const p = raw.payload;
  if (!isReply) {
    if (raw.operation === 'respond') { if (!exact(p, ['reply'])) fail(); eventReply(p.reply); }
    else if (raw.operation === 'state') { if (!exact(p, ['eventId']) || !(p.eventId === null || typeof p.eventId === 'string' && ID.test(p.eventId))) fail(); }
    else if (!exact(p, [])) fail();
  } else {
    if (!CODES.has(raw.code)) fail();
    if (raw.code === 'event') { if (!exact(p, ['event']) || p.event !== null && !event(p.event)) fail(); }
    else if (raw.code === 'state' || ['closed', 'pending'].includes(raw.code)) { if (!state(p)) fail(); }
    else if (!exact(p, [])) fail();
  }
  if (Buffer.byteLength(canonical(raw)) > 16384) fail(); return raw;
}
function decode(raw, isReply = false) {
  try { if (typeof raw !== 'string' || Buffer.byteLength(raw) > 16384) fail(); const value = JSON.parse(raw); if (canonical(value) !== raw) fail(); return session(value, isReply); }
  catch { fail(); }
}
module.exports = { SESSION, BRIDGE, MESSAGE, SYSTEM, TASK, TOOL, ID, CODES, binding, recipient, configuration, message, validBody, event, eventReply, state, session, decode, canonical };
