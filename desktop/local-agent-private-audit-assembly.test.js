'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { runPrivateAuditProbe, SCENARIOS } = require('../scripts/probe-local-agent-private-audit.cjs');
const { inspectLocalAgentAudit } = require('./local-agent-audit-v2-readback');
for (const scenario of SCENARIOS) test('private boot + original parent + actual native audit: ' + scenario, async t => {
  const r = await runPrivateAuditProbe(scenario); t.diagnostic(r.directory);
  assert.equal(r.resources.forced, false); assert.equal(r.resources.stderrEmpty, true);
  assert.equal(r.resources.listeners, 0); assert.equal(r.resources.children.length, 2);
  assert(r.resources.children.every(child => child.closed));
  assert.equal(r.resources.children.find(child => child.kind === 'backend').code, 0);
  assert.equal(r.summary.providerImported, false); assert.equal(r.summary.lockHeld, false);
  assert.equal(r.summary.registry.receiver.busy, false); assert.equal(r.summary.budget.modelCallsOutstanding, 0);
  assert.equal(r.channel.openSockets, 0); assert.equal(r.channel.listening, false); assert.equal(r.channel.pending, false);
  assert.equal(r.parent.backendOwnerPending, false); assert.equal(r.parent.auditOwnerPending, false); assert.equal(r.parent.pendingWork, 0);
  assert.equal(r.auditHost.ownedChildren, 0); assert.equal(r.auditHost.listenerPending, false);
  assert.equal(r.executor.pendingRequests, 0); assert.equal(r.executor.active, false);
  const diskRows = r.metadata ? r.metadata.trim().split('\n') : [];
  for (const dispatch of r.dispatchAudits) {
    assert.equal(JSON.parse(diskRows[dispatch.seq - 1]).event, 'dispatch_intent');
    assert.equal(Buffer.byteLength(diskRows.slice(0, dispatch.seq).join('\n') + '\n'), dispatch.bytes);
  }
  assert.equal(/"(?:key|mac|parentProof|nonce|cap)":/.test(JSON.stringify(r)), false);
  if (scenario.startsWith('daily_')) {
    assert.equal(r.summary.daily.enabled, true);
    assert.equal(r.summary.daily.parentAdmissionRemaining, 90);
    assert.equal(r.summary.daily.globalReservationGuaranteed, false);
    assert.equal(r.summary.budget.reportedTotalTokenLimit, 90);
  }
  if (['normal', 'preused', 'close_lag', 'daily_normal'].includes(scenario)) {
    assert.equal(r.first.ok, true); assert.equal(r.second.ok, true); assert.equal(r.reason, 'sequence_settled');
    assert.equal(r.summary.calls, 2); assert.equal(r.parent.stepsUsed, 1); assert.equal(r.parent.modelSlotsUsed, 2);
    assert.equal(r.summary.budget.modelRequestsReserved, scenario === 'preused' ? 3 : 2);
    assert.equal(r.summary.budget.usageReceiptsReceived, scenario === 'preused' ? 3 : 2);
    assert.equal(r.beforeBackendClose.backendOwnerPending, true); assert.equal(r.beforeBackendClose.auditOwnerPending, false);
    assert.equal(r.parent.phase, 'closed'); assert.equal(r.parent.code, 'closed'); assert.equal(r.cleanup.ok, true);
    assert.equal(inspectLocalAgentAudit(r.metadata, r.runId).result, 'sequence_settled');
    assert.equal(r.dispatchAudits.length, 2);
    assert.equal(r.operations.filter(op => op === 'execute').length, 2);
  } else {
    assert.notEqual(r.reason, 'sequence_settled'); assert.notEqual(r.audit?.phase, 'complete');
    assert.equal(r.metadata.includes('"event":"terminal"'), false);
    const calls = ['drop_execute', 'bad_usage', 'cancel_inflight', 'daily_cancel_inflight', 'daily_result_exhausted'].includes(scenario) ? 1 : 0;
    assert.equal(r.summary.calls, calls);
    assert.equal(r.operations.filter(op => op === 'execute').length, calls + Number(scenario === 'daily_result_exhausted'));
    assert.equal(r.summary.budget.modelRequestsReserved, calls);
    if (['cancel_inflight', 'daily_cancel_inflight'].includes(scenario)) {
      assert.equal(r.beforeStop.phase, 'cleanup_pending'); assert.equal(r.beforeStop.backendOwnerPending, true);
      assert.equal(r.beforeStop.auditOwnerPending, true); assert.equal(r.beforeStop.pendingWork, 1);
      assert.deepEqual(r.summary.beforeCleanup, { lockHeld: true, outstanding: 1 });
    }
    if (scenario === 'drop_admit') assert.equal(r.channel.sent, 1);
    if (scenario === 'bad_usage') assert.equal(r.first.code, 'budget_exhausted');
    if (scenario === 'daily_result_exhausted') assert.equal(r.second.code, 'budget_exhausted');
    if (['daily_admit_exhausted', 'daily_day_changed'].includes(scenario)) assert.equal(r.reason, 'admission_denied');
  }
});
