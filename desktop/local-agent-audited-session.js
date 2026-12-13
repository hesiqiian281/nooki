'use strict';

// Private candidate adapter only; the caller must supply the actual owned
// session and a trusted audit instance. No UI, sender, path or API is created.
function createLocalAgentAuditedSession(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { session, audit } = options;
  const { isLocalAgentAudit } = require('./local-agent-audit-v2.contract');
  if (!session || !['prepare', 'dispatch', 'read', 'close', 'status'].every(k => typeof session[k] === 'function')
      || !isLocalAgentAudit(audit)) throw Error('audit_session_invalid');
  let phase = 'initial', ticket = null, rawTicket = null, stopped = false, busy = false;
  const result = (ok, code, extra = {}) => Object.freeze({ ok, code, ...extra });
  const safeClose = () => { try { const value = session.close(); return typeof value === 'string' && value.length > 0; } catch { return false; } };
  function fail(code) { stopped = true; safeClose(); return result(false, code); }
  try { audit.append('accepted'); audit.append('config_pinned'); }
  catch { safeClose(); throw Error('audit_unavailable'); }

  function prepare(body) {
    if (stopped || busy || ticket || !['initial', 'result'].includes(phase)) return result(false, 'sequence_denied');
    let prepared;
    try { prepared = session.prepare(body); } catch { return fail('session_failed'); }
    if (!prepared?.ok || !prepared.ticket || typeof prepared.ticket !== 'object') return fail('session_denied');
    try { audit.append('model_prepared'); } catch { return fail('audit_unavailable'); }
    ticket = Object.freeze(Object.create(null)); rawTicket = prepared.ticket;
    return result(true, 'prepared', { ticket });
  }
  async function dispatch(candidate) {
    if (stopped || busy || !ticket || candidate !== ticket) return result(false, 'ticket_denied');
    try { audit.append('dispatch_intent'); } catch { return fail('audit_unavailable'); }
    busy = true; const owned = rawTicket; ticket = null; rawTicket = null;
    let execution;
    try {
      execution = session.dispatch(owned);
      if (!(execution instanceof Promise)) throw Error('session_contract_invalid');
      const settled = await execution;
      if (stopped) return result(false, 'stopped');
      if (!settled?.ok || settled.code !== 'model_settled') {
        stopped = true; safeClose();
        try { audit.append('stop', { reason: 'uncertain' }); } catch { /* audit remains incomplete */ }
        return result(false, 'execution_uncertain');
      }
      try {
        audit.append('model_settled', { outcome: 'valid' });
        if (phase === 'result') { audit.append('terminal'); phase = 'complete'; }
        else phase = 'read';
      } catch { return fail('audit_unavailable'); }
      return result(true, 'model_settled');
    } catch {
      stopped = true; safeClose();
      try { audit.append('stop', { reason: 'uncertain' }); } catch { /* audit remains incomplete */ }
      return result(false, 'execution_uncertain');
    } finally { busy = false; }
  }
  function read() {
    if (stopped || busy || phase !== 'read') return result(false, 'sequence_denied');
    let value;
    try { value = session.read(); } catch { return fail('session_failed'); }
    if (!value?.ok || value.code !== 'read_verified') return fail('session_denied');
    try { audit.append('host_read'); } catch { return fail('audit_unavailable'); }
    phase = 'result'; return result(true, 'read_verified', { view: value.view });
  }
  function stop() {
    if (stopped || phase === 'complete') return result(false, 'sequence_denied');
    stopped = true; const revoked = safeClose();
    try { audit.append('stop', { reason: 'cancelled' }); } catch { return result(false, 'audit_unavailable'); }
    if (!revoked) return result(false, 'cleanup_uncertain');
    // No actual settlement is fabricated here; audit remains incomplete.
    return result(true, 'stopped');
  }
  return Object.freeze({ enabled: true, prepare, dispatch, read, stop,
    status: () => Object.freeze({ phase, stopped, busy, ticketPending: Boolean(ticket), audit: audit.status(), session: session.status() }) });
}
module.exports = { createLocalAgentAuditedSession };
