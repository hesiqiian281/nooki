'use strict';
const claimedSessions = new WeakSet(), claimedPorts = new WeakSet();

// Async, independent candidate assembly; never imported by actual main/Agent.
// The private native owner is retained by the ORIGINAL parent for its whole
// lifetime. A model slot, permit or deadline is never created by this adapter.
async function createLocalAgentNativeAuditedSession(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { session, parents, owner, port, runId } = options;
  const { isOwnedTextSession, ownedTextSessionSignal } = require('./local-agent-runtime/text-session.contract');
  const { isLocalAgentAuditProcessPort } = require('./local-agent-audit-process-port');
  const { createLocalAgentAudit } = require('./local-agent-audit-v2.contract');
  if (!isOwnedTextSession(session, parents, owner) || !isLocalAgentAuditProcessPort(port)
      || claimedSessions.has(session) || claimedPorts.has(port) || port.status().ownerBound
      || typeof runId !== 'string' || !/^[a-f0-9]{48}$/.test(runId)) throw Error('native_audit_session_invalid');
  const initial = session.status();
  if (initial.phase !== 'initial' || initial.models || initial.steps || initial.pending || initial.code !== 'ready') throw Error('native_audit_session_used');
  claimedSessions.add(session); claimedPorts.add(port);
  let phase = 'initial', busy = false, stopped = false, stopReason = '', ticket = null, rawTicket = null;
  const result = (ok, code, extra = {}) => Object.freeze({ ok, code, ...extra });
  const audit = createLocalAgentAudit({ enabled: true, runId, commit: () => true });
  let durableState = audit.status();
  function stopRaw(reason = 'cancelled') {
    stopped = true;
    if (!stopReason) stopReason = reason;
    ticket = rawTicket = null;
    try { session.close(); } catch { /* actual owner remains retained */ }
    port.revoke();
  }
  function live() {
    const authority = parents.authority(owner);
    if (stopped || !authority.ok) { stopRaw(authority.code || 'cancelled'); return false; }
    return true;
  }
  async function append(event, fields) {
    const row = audit.append(event, fields);
    if (await port.commit(row) !== true) throw Error('audit_unavailable');
    durableState = audit.status();
  }
  function fail(code) {
    const authority = parents.authority(owner), reason = authority.ok ? code : authority.code;
    stopRaw(reason); return result(false, reason);
  }
  try {
    const proof = port.bindOwner(owner, ownedTextSessionSignal(session, parents, owner));
    if (!parents.retainAuditOwner(owner, proof).ok) throw Error();
    if (await port.startup !== true || !live()) throw Error();
    await append('accepted'); await append('config_pinned');
    if (!live()) throw Error();
  } catch { stopRaw(); throw Error('native_audit_unavailable'); }

  async function prepare(body) {
    if (!live()) return result(false, stopReason);
    if (busy || ticket || !['initial', 'result'].includes(phase)) return result(false, 'sequence_denied');
    busy = true;
    try {
      const prepared = session.prepare(body);
      if (!prepared?.ok || !prepared.ticket) return fail('session_denied');
      await append('model_prepared');
      if (!live()) return result(false, stopReason);
      rawTicket = prepared.ticket; ticket = Object.freeze(Object.create(null));
      return result(true, 'prepared', { ticket });
    } catch { return fail('audit_unavailable'); }
    finally { busy = false; }
  }
  async function dispatch(candidate) {
    if (!live()) return result(false, stopReason);
    if (busy || !ticket || candidate !== ticket) return result(false, 'ticket_denied');
    busy = true; const actual = rawTicket; ticket = rawTicket = null;
    try {
      await append('dispatch_intent');
      if (!live()) return result(false, stopReason);
      const execution = session.dispatch(actual);
      if (!(execution instanceof Promise)) return fail('session_denied');
      const settled = await execution;
      if (!live()) return result(false, stopReason);
      if (!settled?.ok || settled.code !== 'model_settled') return fail('execution_uncertain');
      await append('model_settled', { outcome: 'valid' });
      if (!live()) return result(false, stopReason);
      if (phase === 'initial') phase = 'read';
      else {
        await append('terminal');
        if (!live()) return result(false, stopReason);
        if (!parents.expectAuditOwnerClose(owner).ok) return fail('cleanup_uncertain');
        if ((await port.close()).ok !== true) return fail('cleanup_uncertain');
        if (!live()) return result(false, stopReason);
        // The host must finish the ORIGINAL parent only after its other owned
        // service/transport cleanup too. Closing this journal cannot finish it.
        phase = 'complete';
      }
      return result(true, 'model_settled');
    } catch { return fail('audit_unavailable'); }
    finally { busy = false; }
  }
  async function read() {
    if (!live()) return result(false, stopReason);
    if (busy || phase !== 'read') return result(false, 'sequence_denied');
    busy = true;
    try {
      const value = session.read();
      if (!value?.ok || value.code !== 'read_verified') return fail('session_denied');
      await append('host_read');
      if (!live()) return result(false, stopReason);
      phase = 'result'; return result(true, 'read_verified', { view: value.view });
    } catch { return fail('audit_unavailable'); }
    finally { busy = false; }
  }
  function stop() { stopRaw(); return result(false, 'cancelled'); }
  return Object.freeze({ enabled: true, prepare, dispatch, read, stop, ownerExit: port.ownerExit,
    status: () => Object.freeze({ phase, busy, stopped, stopReason, ticketPending: Boolean(ticket),
      audit: durableState, io: port.status(), parent: parents.status() }) });
}
module.exports = { createLocalAgentNativeAuditedSession };
