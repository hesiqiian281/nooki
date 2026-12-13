'use strict';
const issuedRows = new WeakMap();
const issuedAudits = new WeakSet();

// Main-only metadata ordering contract. The injected synchronous commit port
// must eventually be implemented by a separately reviewed durable sink.
function createLocalAgentAudit(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { runId, commit } = options;
  if (typeof runId !== 'string' || !/^[a-f0-9]{48}$/.test(runId) || typeof commit !== 'function') throw Error('audit_invalid');
  const issuer = Object.freeze(Object.create(null));
  let phase = 'new', seq = 0, model = 0, stopped = false, inflight = false, failed = false, uncertain = false;
  const ids = new Set(['accepted', 'config_pinned', 'model_prepared', 'dispatch_intent', 'model_settled',
    'host_read', 'stop', 'actual_settlement', 'terminal']);
  const reasons = new Set(['cancelled', 'expired', 'configuration_changed', 'owner_gone', 'failed', 'uncertain']);
  const outcomes = new Set(['valid', 'withheld', 'unknown']);
  function append(event, fields = {}) {
    if (failed || phase === 'terminal' || seq >= 12 || !ids.has(event) || !fields || Object.getPrototypeOf(fields) !== Object.prototype) throw Error('audit_unavailable');
    const names = Reflect.ownKeys(fields), descriptors = Object.getOwnPropertyDescriptors(fields);
    const allowed = event === 'stop' ? ['reason'] : event === 'model_settled' || event === 'actual_settlement' ? ['outcome'] : [];
    if (names.length !== allowed.length || !allowed.every(key => Object.hasOwn(descriptors, key)
      && descriptors[key].enumerable && Object.hasOwn(descriptors[key], 'value'))) throw Error('audit_invalid');
    if (event === 'stop' && !reasons.has(fields.reason)) throw Error('audit_invalid');
    if (['model_settled', 'actual_settlement'].includes(event) && !outcomes.has(fields.outcome)) throw Error('audit_invalid');
    let next = phase, nextModel = model, nextInflight = inflight, nextStopped = stopped, nextUncertain = uncertain;
    if (event === 'accepted' && phase === 'new') next = 'accepted';
    else if (event === 'config_pinned' && phase === 'accepted') next = 'ready';
    else if (event === 'model_prepared' && ['ready', 'after_read'].includes(phase) && !stopped) { next = 'prepared'; nextModel++; }
    else if (event === 'dispatch_intent' && phase === 'prepared' && !stopped) { next = 'dispatched'; nextInflight = true; }
    else if (event === 'model_settled' && phase === 'dispatched' && !stopped) {
      // Unknown delivery is not proof that the owned operation settled.
      nextInflight = fields.outcome === 'unknown'; nextUncertain ||= fields.outcome === 'unknown';
      next = fields.outcome === 'valid' ? (model === 1 ? 'after_first' : 'complete') : 'stopped';
      nextStopped = fields.outcome !== 'valid';
    } else if (event === 'host_read' && phase === 'after_first' && !stopped) next = 'after_read';
    else if (event === 'stop' && phase !== 'new' && !stopped) { next = 'stopped'; nextStopped = true; nextUncertain ||= inflight || fields.reason === 'uncertain'; }
    else if (event === 'actual_settlement' && phase === 'stopped' && inflight) { nextInflight = false; nextUncertain ||= fields.outcome === 'unknown'; }
    else if (event === 'terminal' && ['complete', 'stopped'].includes(phase) && !inflight) next = 'terminal';
    else throw Error('audit_order_invalid');
    if (nextModel > 2) throw Error('audit_order_invalid');
    const row = Object.freeze({ version: 'local-agent-audit-v2', runId, seq: seq + 1, event,
      model: nextModel, ...(event === 'stop' ? { reason: fields.reason } : {}),
      ...(['model_settled', 'actual_settlement'].includes(event) ? { outcome: fields.outcome } : {}),
      ...(event === 'terminal' ? { result: nextUncertain ? 'uncertain' : nextStopped ? 'stopped' : 'sequence_settled' } : {}) });
    issuedRows.set(row, issuer);
    try { if (commit(row) !== true) throw Error('commit_failed'); }
    catch { failed = true; throw Error('audit_unavailable'); }
    phase = next; model = nextModel; inflight = nextInflight; stopped = nextStopped; uncertain = nextUncertain; seq++;
    return row;
  }
  const audit = Object.freeze({ enabled: true, append, status: () => Object.freeze({ phase, seq, model, stopped, inflight, failed, uncertain }) });
  issuedAudits.add(audit); return audit;
}
function isLocalAgentAuditRow(row) { return Boolean(row && typeof row === 'object' && issuedRows.has(row)); }
function localAgentAuditRowIssuer(row) { return isLocalAgentAuditRow(row) ? issuedRows.get(row) : null; }
function isLocalAgentAudit(audit) { return Boolean(audit && typeof audit === 'object' && issuedAudits.has(audit)); }
module.exports = { createLocalAgentAudit, isLocalAgentAudit, isLocalAgentAuditRow, localAgentAuditRowIssuer };
