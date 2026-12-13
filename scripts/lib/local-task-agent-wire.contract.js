'use strict';
// A canonical, metadata-only transport shape checker, never an authority issuer.
const { exact, integer, CODES, fault } = require('./local-task-agent-policy.contract');
const VERSION = 'local-agent-bridge-v1';
const FIXED_TASK = '检查固定合成夹具，只返回读取字节数、核验及清理状态。';
const ID = /^[a-f0-9]{48}$/;
const HEADER = ['wireVersion', 'kind', 'runId', 'bridgeRef', 'requestId', 'sequence', 'generation'];
const EXTRA = { model_permit: ['modelSequence', 'snapshotVersion'], model_settled: ['modelSequence', 'permitRef', 'outcome'],
  tool_proposal: ['tool', 'arguments'], cancel: ['reason'], state: [], reply: ['operation', 'code', 'payload'] };
const allowedCodes = new Set([...CODES, 'wire_invalid', 'transport_uncertain']);
function canonical(value) {
  let nodes = 0;
  function visit(v, depth = 0) {
    if (++nodes > 512 || depth > 12) throw fault('wire_invalid');
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
    if (typeof v === 'string' && v.isWellFormed()) return v;
    if (Array.isArray(v)) {
      if (Reflect.ownKeys(v).length !== v.length + 1 || !Array.from({ length: v.length }, (_, i) => Object.getOwnPropertyDescriptor(v, String(i)))
        .every(d => d?.enumerable && Object.hasOwn(d, 'value'))) throw fault('wire_invalid');
      return v.map(x => visit(x, depth + 1));
    }
    if (!v || !exact(v, Object.keys(v))) throw fault('wire_invalid');
    return Object.fromEntries(Object.keys(v).sort().map(k => {
      if (!k.isWellFormed()) throw fault('wire_invalid'); return [k, visit(v[k], depth + 1)];
    }));
  }
  return JSON.stringify(visit(value));
}
function metadata(v) { return exact(v, ['status', 'byteCount', 'truncated']) && v.status === 'read_verified' && integer(v.byteCount, 8192) && v.truncated === false; }
function content(v) {
  if (v === FIXED_TASK) return true;
  if (typeof v !== 'string') return false;
  try { const view = JSON.parse(v); return metadata(view) && canonical(view) === v; } catch { return false; }
}
function validate(frame) {
  canonical(frame);
  if (!frame || typeof frame.kind !== 'string' || !Object.hasOwn(EXTRA, frame.kind)
      || !exact(frame, [...HEADER, ...EXTRA[frame.kind]]) || frame.wireVersion !== VERSION
      || !['runId', 'bridgeRef', 'requestId'].every(k => typeof frame[k] === 'string' && ID.test(frame[k]))
      || !integer(frame.sequence, 1000000) || frame.sequence < 1 || !integer(frame.generation, 1000000)) throw fault('wire_invalid');
  let good;
  if (frame.kind === 'model_permit') good = integer(frame.modelSequence, 50) && frame.modelSequence > 0 && ['fixed-task-v1', 'read-metadata-v1'].includes(frame.snapshotVersion);
  else if (frame.kind === 'model_settled') good = integer(frame.modelSequence, 50) && frame.modelSequence > 0 && typeof frame.permitRef === 'string'
    && ID.test(frame.permitRef) && ['completed', 'model_failed', 'withheld'].includes(frame.outcome);
  else if (frame.kind === 'tool_proposal') good = frame.tool === 'local_read' && exact(frame.arguments, []);
  else if (frame.kind === 'cancel') good = ['cancelled', 'expired', 'config_changed'].includes(frame.reason);
  else if (frame.kind === 'state') good = true;
  else {
    const { operation: op, code, payload } = frame;
    good = ['model_permit', 'model_settled', 'tool_proposal', 'cancel', 'state'].includes(op) && allowedCodes.has(code);
    if (good && op === 'model_permit' && code === 'reserved') good = exact(payload, ['permitRef', 'content', 'remainingMs', 'expiresAtMs'])
      && typeof payload.permitRef === 'string' && ID.test(payload.permitRef) && content(payload.content)
      && integer(payload.remainingMs, 600000) && payload.remainingMs > 0 && integer(payload.expiresAtMs, Number.MAX_SAFE_INTEGER) && payload.expiresAtMs > 0;
    else if (good && op === 'tool_proposal' && code === 'completed') good = exact(payload, ['view', 'stepConsumed']) && metadata(payload.view) && payload.stepConsumed === true;
    else if (good && ['state', 'cancel'].includes(op) && code === 'none') good = exact(payload, ['phase', 'reads', 'models', 'cleanup'])
      && ['ready', 'stopped', 'cleanup_pending', 'closed'].includes(payload.phase) && integer(payload.reads, 1) && integer(payload.models, 2)
      && ['complete', 'pending', 'failed'].includes(payload.cleanup);
    else good = good && exact(payload, []) && !['none', 'reserved'].includes(code);
  }
  if (!good || Buffer.byteLength(canonical(frame)) > (frame.kind === 'reply' ? 2048 : 16384)) throw fault('wire_invalid');
  return frame;
}
const encode = frame => canonical(validate(frame));
function decode(raw) {
  try {
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 16384) throw fault('wire_invalid');
    const frame = JSON.parse(raw); if (canonical(frame) !== raw) throw fault('wire_invalid'); return validate(frame);
  } catch { throw fault('wire_invalid'); }
}
module.exports = { VERSION, FIXED_TASK, canonical, metadata, validate, encode, decode };
