'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runBudgetProbe } = require('../scripts/probe-local-agent-budget.cjs');
const { inspectLocalAgentAudit } = require('./local-agent-audit-v2-readback');

for (const scenario of ['normal', 'preused', 'ack_loss', 'bad_usage', 'exhausted']) {
  test('owned native audit + original Python ledger + fake sender: ' + scenario, async () => {
    const result = await runBudgetProbe(scenario, { nativeAudit: true });
    assert.equal(result.resources.childExited, true); assert.equal(result.resources.openSockets, 0);
    assert.equal(result.actualExit.code, 0); assert.equal(result.stderrEmpty, true);
    assert.equal(result.summary.providerImported, false); assert.equal(result.summary.lockHeld, false);
    assert.equal(result.summary.openWriters, 0); assert.equal(result.executor.pendingRequests, 0);
    assert.equal(result.nativeAudit.io.ownerClosed, true); assert.equal(result.nativeAudit.io.listeners, 0);
    assert.equal(result.parent.auditOwnerPending, false); assert.equal(result.parent.pendingWork, 0);
    assert.equal(result.summary.summary.budget.modelCallsOutstanding, 0);
    if (['normal', 'preused', 'ack_loss'].includes(scenario)) {
      assert.equal(result.first.code, 'model_settled'); assert.equal(result.second.code, 'model_settled');
      assert.equal(result.summary.summary.calls, 2); assert.equal(result.session.steps, 1);
      assert.equal(result.parent.modelSlotsUsed, 2);
      assert.equal(result.summary.summary.budget.modelRequestsReserved, scenario === 'preused' ? 3 : 2);
      assert.equal(result.summary.summary.budget.usageReceiptsReceived, scenario === 'preused' ? 3 : 2);
      const rows = result.nativeAudit.metadata.trim().split('\n').map(JSON.parse);
      assert.equal(inspectLocalAgentAudit(result.nativeAudit.metadata, rows[0].runId).result, 'sequence_settled');
      assert.equal(rows.filter(row => row.event === 'dispatch_intent').length, 2);
      assert.equal(result.operations.filter(op => op === 'execute').length, 2);
    } else {
      assert.equal(result.summary.summary.calls, 1);
      assert.equal(result.summary.summary.budget.modelRequestsReserved, 1);
      assert(!result.nativeAudit.metadata.includes('"event":"terminal"'));
      assert.equal(result.nativeAudit.session.phase === 'complete', false);
      assert.equal(result.first.ok && result.second?.ok, false);
      assert.equal((scenario === 'bad_usage' ? result.first : result.second).code, 'budget_exhausted');
    }
  });
}
