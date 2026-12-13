'use strict';
// Offline synthetic-owner assembly only. No production producer or sender.
const crypto = require('node:crypto');
const parent = require('./local-task-parent-binding.contract');
const { createLocalAgentCall } = require('./local-task-agent-call.contract');
const { exact, fault } = require('./local-task-agent-policy.contract');
const schema = require('./local-agent-session.contract');
function createModelGateForTest(binding, options) {
  if (!exact(options, ['session', 'configuration', 'ownerExit', 'modelBase']) || !schema.binding(options.session)
      || !Number.isInteger(options.modelBase) || options.modelBase < 0 || options.modelBase > 48
      || typeof options.configuration !== 'function' || !(options.ownerExit instanceof Promise)) throw fault('parent_invalid');
  parent.parentStatus(binding);
  const session = { ...options.session }, config = JSON.parse(schema.canonical(options.configuration()));
  const rec = schema.configuration(config), call = createLocalAgentCall(binding), permits = new Map(), used = new Set(), history = [];
  let revoked = false, lastSequence = 0, modelSequence = options.modelBase, projection, view = null, unknown = false;
  function current() {
    let actual;
    try { actual = schema.canonical(options.configuration()); } catch { revoked = true; }
    if (revoked || actual !== schema.canonical(config)) {
      revoked = true; parent.revokeParent(binding, 'config_changed'); throw fault('config_changed');
    }
    parent.parentRemaining(binding);
  }
  const result = (ev, code, payload = {}) => schema.eventReply({ wireVersion: schema.BRIDGE, ...session,
    eventId: ev.eventId, sequence: ev.sequence, code, payload });
  function note(stage, seq) { if (history.length >= 16) throw fault('budget_exhausted'); history.push({ stage, sequence: seq }); }
  async function handle(ev) {
    schema.event(ev);
    if (Object.keys(session).some(k => ev[k] !== session[k]) || used.has(ev.eventId) || ev.sequence <= lastSequence) throw fault('parent_denied');
    used.add(ev.eventId); lastSequence = ev.sequence;
    const p = ev.payload;
    if (ev.event === 'model_settled') {
      const item = permits.get(p.permitRef);
      if (!item || !item.taken || item.settled || item.number !== p.modelSequence) throw fault('recipient_denied');
      item.settled = true;
      if (p.outcome === 'failed' || p.usageState !== 'valid') { item.reject(Error('owned_model_failed')); revoked = true; }
      else item.resolve();
      await item.tracked; note('settled', p.modelSequence); return result(ev, 'settled');
    }
    current();
    if (ev.event === 'prepare') {
      const phase = view === null ? 'initial' : 'result';
      if (p.phase !== phase || p.messageVersion !== schema.MESSAGE || schema.canonical(p.recipient) !== schema.canonical(rec)
          || schema.canonical(p.body) !== schema.canonical(schema.message(rec, config.maxOutputTokens, phase, view))
          || p.modelSequence !== modelSequence + 1) throw fault('recipient_denied');
      const snapshot = parent.makeModelSnapshot(binding, projection), ticket = parent.reserveModelTicket(binding, snapshot);
      const permitRef = crypto.randomBytes(24).toString('hex');
      permits.set(permitRef, { number: p.modelSequence, ticket, snapshot, taken: false, settled: false, tracked: null });
      modelSequence = p.modelSequence; note('prepared', modelSequence);
      return result(ev, 'prepared', { permitRef });
    }
    if (ev.event === 'take') {
      const item = permits.get(p.permitRef);
      if (!item || item.taken || item.settled || item.number !== p.modelSequence) throw fault('recipient_denied');
      parent.takeModelTicket(binding, item.ticket, item.snapshot); item.taken = true;
      const promise = new Promise((resolve, reject) => { item.resolve = resolve; item.reject = reject; });
      item.tracked = parent.trackModelSettlement(binding, item.ticket, promise);
      note('taken', p.modelSequence); return result(ev, 'authorized', { permitRef: p.permitRef });
    }
    const read = await call.run({ capability: p.tool, arguments: p.arguments });
    if (read.code !== 'completed') throw fault('parent_denied');
    projection = read.projection; view = read.view; note('read_verified', ev.sequence);
    return result(ev, 'read_verified', { view });
  }
  const exited = options.ownerExit.then(async () => {
    revoked = true;
    for (const item of permits.values()) if (item.taken && !item.settled) {
      parent.revokeParent(binding, 'cancelled');
      item.settled = true; unknown = true; note('owner_exited_unknown', item.number); item.reject(Error('owned_process_exited'));
    }
    await Promise.all([...permits.values()].filter(p => p.tracked).map(p => p.tracked));
    return parent.closeParent(binding);
  });
  return Object.freeze({ handle, recipient: () => ({ ...rec }),
    revoke() { revoked = true; parent.revokeParent(binding, 'cancelled'); },
    status: () => ({ ...parent.parentStatus(binding), deliveryUnknown: unknown, history: history.map(row => ({ ...row })) }),
    ownedExitSettled: () => exited });
}
module.exports = { createModelGateForTest };
