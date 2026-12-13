'use strict';
// Explicit owned-process fixtures only. Never import from main or a formal Agent.
const test = require('node:test'), assert = require('node:assert/strict');
const { once } = require('node:events');
const { harness, intent } = require('../scripts/lib/local-agent-dynamic-audit-harness.cjs');
const start = (t, scenario = 'normal') => harness(t, scenario, { frozenSender: true });

for (const scenario of ['normal', 'frozen_mutation']) {
  test('frozen bytes bind two dynamic originals, actual Node promises and native journals: ' + scenario, async t => {
    const h = await start(t, scenario); let previous;
    for (let i = 0; i < 2; i++) {
      const s = await h.open(previous); assert.equal((await h.last(s)).ok, true);
      assert.equal((await h.candidate.parents.begin(intent)).code, 'parent_busy');
      assert.equal((await h.settle(s, true)).fixtureSequenceVerified, true); previous = s;
    }
    const r = await h.done(); assert.equal(r.fixtureSequenceVerified, true);
    assert.equal(r.frozenBytesAndOriginalBindingsVerified, true);
    assert.equal(r.backend.calls, 4); assert.equal(r.backend.budgets.length, 2);
    assert.notEqual(r.roots[0].runId, r.roots[1].runId);
    assert.equal(r.backend.host.ledger.committedTokens, r.backend.observedUsed);
    assert.equal(r.backend.host.ledger.usageUnknown, false);
    assert.equal(r.backend.host.ledger.attempts, 4); assert.equal(r.backend.host.ledger.settledAttempts, 4);
    assert.equal(r.backend.host.ledger.reservedTokens, 0);
    for (const budget of r.backend.budgets) {
      assert.equal(budget.modelRequestsReserved, 2); assert.equal(budget.outputTokensReserved, 128);
      assert.equal(budget.usageReceiptsReceived, 2); assert.equal(budget.usageReceiptsIncomplete, 0);
    }
    assert.equal(r.backend.budgets.reduce((sum, b) => sum + b.reportedTotalTokensLowerBound, 0), r.backend.observedUsed);
    assert.equal(r.backend.frozen.senders.reduce((sum, s) => sum + s.meter.chargedTokens, 0), r.backend.observedUsed);
  });
}

test('frozen HTTP settlement and terminal audit row still wait for actual native pipe close', async t => {
  const h = await start(t, 'pause_audit_close'), s = await h.open();
  const running = h.last(s); await s.gate;
  if (s.worker.child.exitCode === null) await once(s.worker.child, 'exit');
  assert.equal(s.session.status().audit.phase, 'terminal');
  assert.equal(s.session.status().io.ownerClosed, false);
  const parent = h.candidate.parents.status();
  assert.equal(parent.auditOwnerPending, true); assert.equal(parent.sessionOwnerPending, true);
  assert.equal((await h.candidate.parents.begin(intent)).code, 'parent_busy');
  s.checkpoint = { parent, io: s.session.status().io };
  s.source.resume(); assert.equal((await running).ok, true);
  assert.equal((await h.settle(s, true)).fixtureSequenceVerified, true);
  assert.equal((await h.done()).fixtureSequenceVerified, true);
});

for (const scenario of ['drop_retire', 'drop_audit_close']) {
  test('frozen committed cost cannot replace missing retirement or native ACK: ' + scenario, async t => {
    const h = await start(t, scenario), s = await h.open(), dispatched = await h.last(s);
    assert.equal(dispatched.ok, scenario === 'drop_retire');
    const r = await h.settle(s, dispatched.ok);
    assert.equal(r.readback.result, 'sequence_settled'); assert.equal(r.fixtureSequenceVerified, false);
    assert.equal((await h.candidate.parents.begin(intent)).code, 'parent_busy');
    const final = await h.done(); assert.equal(final.fixtureSequenceVerified, false);
    assert.equal(final.backend.calls, 2);
    assert.equal(final.backend.host.ledger.committedTokens, final.backend.observedUsed);
    if (scenario === 'drop_audit_close') {
      assert.equal(r.io.failed, true); assert.equal(r.workerExit.code, 0);
      assert.equal(r.faultObserved, true); assert.equal(r.parent.cleanupFailed, true);
    } else { assert.equal(r.retired, false); assert.equal(final.bootExit.clean, false); }
  });
}

for (const scenario of ['reload', 'drop_execute', 'crash_before_send', 'frozen_http_error', 'frozen_usage_error']) {
  test('frozen joint failure keeps original usage and no successful terminal: ' + scenario, async t => {
    const h = await start(t, scenario), s = await h.open();
    assert.equal((await h.initial(s)).ok, false);
    const r = await h.settle(s, false); assert.equal(r.fixtureSequenceVerified, false);
    assert.equal(r.readback.state, 'uncertain');
    const final = await h.done(); assert.equal(final.fixtureSequenceVerified, false);
    const sent = ['drop_execute', 'frozen_http_error', 'frozen_usage_error'].includes(scenario);
    assert.equal(final.backend.calls, sent ? 1 : 0);
    if (scenario === 'drop_execute') assert.equal(final.backend.host.ledger.committedTokens, final.backend.observedUsed);
    if (scenario === 'crash_before_send') { assert.equal(r.faultObserved, true); assert.equal(r.parent.cleanupFailed, true); }
    if (scenario.startsWith('frozen_')) {
      assert.equal(final.backend.host.ledger.usageUnknown, true);
      assert.equal(final.backend.host.ledger.reservedTokens > 0, true);
      assert.equal(final.backend.host.ledger.committedTokens, 0);
    }
  });
}

test('cancel before dispatch creates no frozen send or model slot and closes actual owners', async t => {
  const h = await start(t), s = await h.open(); h.candidate.parents.cancel(s.owner);
  const r = await h.settle(s, false); assert.equal(r.readback.state, 'uncertain');
  const final = await h.done(); assert.equal(final.fixtureSequenceVerified, false);
  assert.equal(final.backend.calls, 0); assert.equal(final.backend.budgets[0].modelRequestsReserved, 0);
  assert.deepEqual(final.backend.frozen.senders[0].snapshot.requests, []);
});

for (const scenario of ['late_cancel', 'quit_inflight', 'frozen_close_pending']) {
  test('original Node promise remains pending until actual HTTP/close work settles: ' + scenario, async t => {
    const h = await start(t, scenario), s = await h.open(), running = h.initial(s);
    // ACK is gated on actual HTTP entry or actual transport aclose, not elapsed time.
    for (let poll = 0; poll < 400 && s.executor.status().accepted === 0; poll++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(s.executor.status().accepted, 1);
    if (scenario === 'quit_inflight') h.quit(); else h.candidate.parents.cancel(s.owner);
    const parent = h.candidate.parents.status(); assert.equal(parent.phase, 'cleanup_pending');
    assert.equal(parent.pendingWork > 0, true); assert.equal(parent.sessionOwnerPending, true);
    assert.equal((await h.candidate.parents.begin(intent)).code, 'parent_busy');
    s.checkpoint = { parent, executor: s.executor.status() };
    assert.equal((await running).ok, false);
    const r = await h.settle(s, false); assert.equal(r.fixtureSequenceVerified, false);
    assert.equal(r.parent.code, scenario === 'quit_inflight' ? 'owner_exited_unknown' : 'cancelled');
    const final = await h.done(); assert.equal(final.fixtureSequenceVerified, false);
    assert.equal(final.backend.calls, 1); assert.equal(final.backend.host.ledger.usageUnknown, true);
    assert.equal(final.backend.host.ledger.reservedTokens > 0, true);
    if (scenario === 'frozen_close_pending') {
      const checkpoint = final.backend.frozen.checkpoints;
      assert.equal(checkpoint.length, 1); assert.equal(checkpoint[0].lockHeld, true);
      assert.equal(checkpoint[0].sender.pending, 1); assert.equal(checkpoint[0].budget.modelCallsOutstanding, 1);
    }
  });
}

test('actual transport close fault retains original failed root/lock despite process exit and fixture disposal', async t => {
  const h = await start(t, 'frozen_close_fail'), s = await h.open();
  assert.equal((await h.initial(s)).ok, false);
  const r = await h.settle(s, false); assert.equal(r.fixtureSequenceVerified, false);
  assert.equal(r.retired, false); assert.equal(r.parent.phase, 'cleanup_pending');
  assert.equal(r.parent.sessionOwnerPending, true);
  assert.equal((await h.candidate.parents.begin(intent)).code, 'parent_busy');
  const final = await h.done(); assert.equal(final.fixtureSequenceVerified, false);
  assert.equal(final.backend.calls, 1); assert.equal(final.backend.host.ledger.usageUnknown, true);
  assert.equal(final.backend.host.ledger.reservedTokens > 0, true);
  assert.equal(final.backend.frozen.senders[0].snapshot.cleanupFailed, true);
  assert.equal(final.processExit.code, 3); assert.equal(final.bootExit.clean, false);
  assert.equal(final.finalParent.cleanupFailed, true);
});
