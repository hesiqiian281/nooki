'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runBudgetProbe } = require('../scripts/probe-local-agent-budget.cjs');
const { inspectLocalAgentAudit } = require('./local-agent-audit-v2-readback');

// Genuine JS owner, real child process, original Python ledger/lock; only the
// confirmation, boot channel and provider are synthetic. No production route.
for (const scenario of ['normal', 'preused', 'ack_loss', 'bad_usage', 'exhausted', 'late_cancel', 'epoch_restore']) {
  test('private admission and native audit offline assembly: ' + scenario, async () => {
    const r = await runBudgetProbe(scenario, { privateAdmission: true, nativeAudit: true });
    assert.equal(r.actualExit.code, 0); assert.equal(r.stderrEmpty, true);
    assert.equal(r.resources.childExited, true); assert.equal(r.resources.openSockets, 0);
    assert.equal(r.summary.providerImported, false); assert.equal(r.summary.openWriters, 0);
    assert.equal(r.summary.lockHeld, false);
    assert.equal(r.privateAdmission.issued, 1);
    assert.equal(r.summary.admission.admissionsSeen, 1);
    assert.equal(r.summary.admission.busy, false); assert.equal(r.summary.admission.cleanupFailed, false);
    assert.equal(r.summary.summary.budget.modelCallsOutstanding, 0);
    assert.equal(r.nativeAudit.io.ownerClosed, true); assert.equal(r.nativeAudit.io.listeners, 0);
    assert.equal(r.parent.pendingWork, 0); assert.equal(r.parent.auditOwnerPending, false);
    if (['normal', 'preused', 'ack_loss'].includes(scenario)) {
      assert.equal(r.first.code, 'model_settled'); assert.equal(r.second.code, 'model_settled');
      assert.equal(r.summary.summary.budget.modelRequestsReserved, scenario === 'preused' ? 3 : 2);
      assert.equal(r.summary.summary.budget.usageReceiptsReceived, scenario === 'preused' ? 3 : 2);
      assert.equal(r.summary.summary.calls, 2); assert.equal(r.parent.modelSlotsUsed, 2);
      const rows = r.nativeAudit.metadata.trim().split('\n').map(JSON.parse);
      assert.equal(inspectLocalAgentAudit(r.nativeAudit.metadata, rows[0].runId).result, 'sequence_settled');
      assert.equal(r.operations.filter(op => op === 'execute').length, 2);
    } else {
      assert.equal(r.summary.summary.calls, 1);
      assert.equal(r.nativeAudit.session.phase === 'complete', false);
      assert.equal(Boolean(r.first.ok && r.second?.ok), false);
      if (scenario === 'late_cancel') assert(r.beforeStop.pendingWork > 0);
    }
    assert.equal(JSON.stringify(r).includes('"key":'), false);
  });
}
