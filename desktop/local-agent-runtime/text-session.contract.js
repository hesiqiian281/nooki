'use strict';
const { exact } = require('./policy.contract');
const schema = require('./messages.contract');
const { settlementCode } = require('./budget-executor.contract');
const issuedSessions = new WeakMap();
// Trusted constructor ports only. No provider/config loader, route or Python ledger is installed here.
function createTextSession(parents, resources, owner, ports) {
  if (!exact(ports, ['configuration', 'execute']) || !Object.values(ports).every(p => typeof p === 'function')) throw new Error('text_ports_invalid');
  const start = parents.authority(owner);
  if (!start.ok || start.stepsUsed || start.modelSlotsUsed) throw new Error(start.ok ? 'parent_used' : start.code);
  let configuration, config, recipient;
  try { configuration = schema.canonical(ports.configuration()); config = JSON.parse(configuration); recipient = schema.configuration(config); }
  catch { throw new Error('recipient_unavailable'); }
  if (schema.canonical(start.recipient) !== schema.canonical({ kind: 'text-metadata', ...recipient })
    || config.policyRevision !== start.policyRevision || config.networkRevision !== start.networkRevision) throw new Error('recipient_denied');
  const tickets = new WeakMap();
  let stopped = '', phase = 'initial', current = null, view = null, steps = 0, models = 0, executions = 0, observed = 0, unknown = false, listening = true;
  const result = (ok, code, extra = {}) => Object.freeze({ ok, code, ...extra });
  function detach() { if (listening) { start.signal.removeEventListener('abort', onAbort); listening = false; } }
  function stop(code) {
    if (!stopped) stopped = code;
    detach();
    if (current && !current.started && !current.settled) { current.settled = true; current.resolve(); }
    if (current?.interrupt) current.interrupt();
    if (parents.authority(owner).ok) parents.revoke(owner, stopped);
    return stopped;
  }
  function onAbort() { stop(parents.authority(owner).code); }
  function guard() {
    if (stopped) return stopped;
    const authority = parents.authority(owner);
    if (!authority.ok) return stop(authority.code);
    try {
      if (schema.canonical(ports.configuration()) !== configuration) return stop('configuration_changed');
    } catch { return stop('configuration_unavailable'); }
    if (authority.stepsUsed !== steps || authority.modelSlotsUsed !== models) return stop('parent_counter_changed');
    return '';
  }
  start.signal.addEventListener('abort', onAbort, { once: true });
  if (start.signal.aborted) onAbort();
  function prepare(body) {
    if (guard()) return result(false, stopped);
    if (current || !['initial', 'result'].includes(phase)) return result(false, 'phase_denied');
    let expected;
    try {
      expected = schema.message(recipient, config.maxOutputTokens, phase, view);
      if (schema.canonical(body) !== schema.canonical(expected)) return result(false, 'message_denied');
    } catch { return result(false, 'message_denied'); }
    const consumed = parents.consumeModelSlot(owner);
    if (!consumed.ok) return result(false, stop(consumed.code));
    models++;
    const ticket = Object.freeze(Object.create(null));
    let resolve;
    const actual = new Promise(done => { resolve = done; });
    const row = { body: expected, phase, started: false, settled: false, actual, resolve };
    // Track before execute can start. Reserved/untaken work is settled locally on revocation.
    const retained = parents.retain(owner, 'model', actual);
    if (!retained.ok) return result(false, stop(retained.code));
    tickets.set(ticket, row); current = row;
    return result(true, 'prepared', { ticket });
  }
  async function dispatch(ticket) {
    if (guard()) return result(false, stopped);
    const row = ticket && tickets.get(ticket);
    if (!row || row !== current || row.started || row.settled) return result(false, 'ticket_denied');
    const authority = parents.authority(owner);
    if (!authority.ok) return result(false, stop(authority.code));
    row.started = true; executions++;
    let execution;
    try {
      execution = ports.execute(row.body, Object.freeze({ recipient, messageVersion: schema.MESSAGE,
        remainingMs: authority.remainingMs, expiresAtMs: authority.expiresAtMs, signal: start.signal }));
      if (!(execution instanceof Promise)) throw Error('execution_contract_invalid');
    } catch {
      // No actual settlement handle: never free the parent by fabricating a receipt.
      unknown = true; return result(false, stop('execution_unknown'));
    }
    const interrupted = new Promise(done => { row.interrupt = () => done(result(false, stopped || 'cancelled')); });
    if (start.signal.aborted) row.interrupt();
    const settled = execution.then(receipt => {
      observed++;
      let valid = false;
      try { schema.canonical(receipt); valid = exact(receipt, ['outcome', 'usageState']) && receipt.outcome === 'completed' && receipt.usageState === 'valid'; } catch { /* closed schema */ }
      row.settled = true; row.resolve(); current = null;
      if (guard()) return result(false, stopped);
      if (!valid) return result(false, stop('receipt_denied'));
      phase = row.phase === 'initial' ? 'read' : 'settled';
      if (phase === 'settled') detach();
      return result(true, 'model_settled');
    }, error => {
      observed++; row.settled = true; row.resolve(); current = null;
      return result(false, stop(stopped || settlementCode(error)));
    });
    return Promise.race([settled, interrupted]);
  }
  function read(...args) {
    if (guard()) return result(false, stopped);
    if (args.length || phase !== 'read' || current) return result(false, 'phase_denied');
    const consumed = parents.consumeStep(owner);
    if (!consumed.ok) return result(false, stop(consumed.code));
    steps++;
    let projection;
    try { projection = resources.metadata(resources.resolve()); } catch { return result(false, stop('resources_changed')); }
    if (guard()) return result(false, stopped);
    view = projection; phase = 'result'; return result(true, 'read_verified', { view });
  }
  const session = Object.freeze({ prepare, dispatch, read, close: () => stop('cancelled'),
    status() { guard(); return Object.freeze({ code: stopped || (phase === 'settled' ? 'sequence_settled' : 'ready'), phase,
      models, steps, executions, observedSettlements: observed, pending: Boolean(current && !current.settled),
      deliveryUnknown: unknown, listenerPending: listening }); } });
  issuedSessions.set(session, { parents, owner, signal: start.signal }); return session;
}
function isOwnedTextSession(session, parents, owner) {
  const row = session && issuedSessions.get(session);
  return Boolean(row && row.parents === parents && row.owner === owner);
}
function ownedTextSessionSignal(session, parents, owner) {
  return isOwnedTextSession(session, parents, owner) ? issuedSessions.get(session).signal : null;
}
module.exports = { createTextSession, isOwnedTextSession, ownedTextSessionSignal };
