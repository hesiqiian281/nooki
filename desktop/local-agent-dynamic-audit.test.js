'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { once } = require('node:events');
const { harness, intent, schema, fixture } = require('../scripts/lib/local-agent-dynamic-audit-harness.cjs');

test('dynamic roots bind two original native journals and only verify after all owned exits', async t => {
  const h = await harness(t); let previous;
  for (let i = 0; i < 2; i++) {
    const s = await h.open(previous); assert.equal((await h.last(s)).ok, true);
    const p = h.candidate.parents.status();
    assert.equal(p.auditOwnerPending, false); assert.equal(p.sessionOwnerPending, true);
    assert.equal(p.phase, 'active'); assert.equal((await h.candidate.parents.begin(intent)).code, 'parent_busy');
    assert.equal((await h.settle(s, true)).fixtureSequenceVerified, true); previous = s;
  }
  const r = await h.done(); assert.equal(r.fixtureSequenceVerified, true);
  assert.equal(r.backend.calls, 4); assert.equal(r.backend.budgets.length, 2);
  assert.notEqual(r.roots[0].runId, r.roots[1].runId);
  assert.equal(r.backend.host.ledger.committedTokens, r.backend.observedUsed);
});

test('native process exit and terminal row still wait for actual final pipe close', async t => {
  const h = await harness(t, 'pause_audit_close'), s = await h.open();
  const running = h.last(s); await s.gate;
  if (s.worker.child.exitCode === null) await once(s.worker.child, 'exit');
  assert.equal(s.session.status().audit.phase, 'terminal');
  assert.equal(s.session.status().io.ownerClosed, false);
  assert.equal(h.candidate.parents.status().auditOwnerPending, true);
  assert.equal(h.candidate.parents.status().sessionOwnerPending, true);
  assert.equal((await h.candidate.parents.begin(intent)).code, 'parent_busy');
  s.checkpoint = { parent: h.candidate.parents.status(), io: s.session.status().io };
  s.source.resume(); assert.equal((await running).ok, true);
  assert.equal((await h.settle(s, true)).fixtureSequenceVerified, true);
  assert.equal((await h.done()).fixtureSequenceVerified, true);
});

for (const scenario of ['drop_retire', 'drop_audit_close']) {
  test('terminal native journal cannot hide missing original acknowledgement: ' + scenario, async t => {
    const h = await harness(t, scenario), s = await h.open(), dispatched = await h.last(s);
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

for (const scenario of ['reload', 'drop_execute', 'crash_before_send']) {
  test('joint execution failure preserves cost and cannot claim native sequence completion: ' + scenario, async t => {
    const h = await harness(t, scenario), s = await h.open();
    assert.equal((await h.initial(s)).ok, false);
    const r = await h.settle(s, false); assert.equal(r.fixtureSequenceVerified, false);
    assert.equal(r.readback.state, 'uncertain');
    const final = await h.done(); assert.equal(final.fixtureSequenceVerified, false);
    assert.equal(final.backend.calls, scenario === 'drop_execute' ? 1 : 0);
    if (scenario === 'drop_execute') assert.equal(final.backend.host.ledger.committedTokens, final.backend.observedUsed);
    if (scenario === 'crash_before_send') { assert.equal(r.faultObserved, true); assert.equal(r.parent.cleanupFailed, true); }
  });
}

test('cancel before model entry records no terminal, spends no model call and closes actual owners', async t => {
  const h = await harness(t), s = await h.open();
  h.candidate.parents.cancel(s.owner);
  s.checkpoint = { parent: h.candidate.parents.status(), io: s.session.status().io };
  assert.equal((await s.session.prepare(schema.message(schema.configuration(fixture.configuration), 64, 'initial'))).ok, false);
  const r = await h.settle(s, false); assert.equal(r.readback.state, 'uncertain');
  const final = await h.done(); assert.equal(final.fixtureSequenceVerified, false); assert.equal(final.backend.calls, 0);
  assert.equal(final.backend.budgets[0].modelRequestsReserved, 0);
});

for (const scenario of ['late_cancel', 'quit_inflight']) {
test('original lifecycle stop after actual model entry waits for work and retains unknown usage: ' + scenario, async t => {
  const h = await harness(t, scenario), s = await h.open();
  // execute ACK is gated on the fixture's actual model entry, not elapsed time.
  const running = h.initial(s);
  for (let poll = 0; poll < 400 && s.executor.status().accepted === 0; poll++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(s.executor.status().accepted, 1, 'bounded wait for actual model-entry ACK');
  if (scenario === 'quit_inflight') h.quit();
  else h.candidate.parents.cancel(s.owner);
  const p = h.candidate.parents.status(); assert.equal(p.phase, 'cleanup_pending');
  assert.equal(p.pendingWork > 0, true); assert.equal(p.sessionOwnerPending, true);
  assert.equal((await h.candidate.parents.begin(intent)).code, 'parent_busy');
  s.checkpoint = { parent: p, executor: s.executor.status() };
  assert.equal((await running).ok, false);
  const r = await h.settle(s, false);
  assert.equal(r.parent.code, scenario === 'quit_inflight' ? 'owner_exited_unknown' : 'cancelled');
  assert.equal(r.fixtureSequenceVerified, false);
  const final = await h.done(); assert.equal(final.fixtureSequenceVerified, false);
  assert.equal(final.backend.calls, 1); assert.equal(final.backend.host.ledger.usageUnknown, true);
  assert.equal(final.backend.host.ledger.reservedTokens > 0, true);
});
}
