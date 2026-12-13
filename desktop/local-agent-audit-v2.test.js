'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalAgentAudit: create } = require('./local-agent-audit-v2.contract');
const id = 'a'.repeat(48);
function harness(commit) {
  const rows = [];
  const audit = create({ enabled: true, runId: id, commit: commit || (row => { rows.push(row); return true; }) });
  return { audit, rows };
}
function prepareFirst(audit) { audit.append('accepted'); audit.append('config_pinned'); audit.append('model_prepared'); }
test('default off never reads the commit port', () => {
  assert.deepEqual(create({ get commit() { throw Error('unexpected'); } }), { enabled: false, code: 'disabled' });
});
test('ordered two-model metadata sequence records no contents and requires host read', () => {
  const { audit, rows } = harness(); prepareFirst(audit); audit.append('dispatch_intent');
  audit.append('model_settled', { outcome: 'valid' });
  assert.throws(() => audit.append('model_prepared'), /order_invalid/);
  audit.append('host_read'); audit.append('model_prepared'); audit.append('dispatch_intent');
  audit.append('model_settled', { outcome: 'valid' }); const result = audit.append('terminal');
  assert.equal(result.result, 'sequence_settled'); assert.equal(audit.status().model, 2); assert.equal(rows.length, 10);
  assert(!JSON.stringify(rows).includes('synthetic-credential-sentinel'));
  assert.throws(() => audit.append('terminal'), /unavailable/);
});
test('failed audit commit prevents dispatch and all later writes', () => {
  let writes = 0, dispatched = 0;
  const { audit } = harness(row => { writes++; return row.event !== 'dispatch_intent'; });
  prepareFirst(audit);
  assert.throws(() => { audit.append('dispatch_intent'); dispatched++; }, /audit_unavailable/);
  assert.equal(dispatched, 0); assert.equal(audit.status().failed, true); assert.equal(writes, 4);
  assert.throws(() => audit.append('stop', { reason: 'failed' }), /audit_unavailable/);
});
test('stop with in-flight work cannot terminally settle until actual observation and stays uncertain', () => {
  const { audit } = harness(); prepareFirst(audit); audit.append('dispatch_intent'); audit.append('stop', { reason: 'cancelled' });
  assert.throws(() => audit.append('terminal'), /order_invalid/);
  assert.throws(() => audit.append('model_prepared'), /order_invalid/);
  audit.append('actual_settlement', { outcome: 'valid' });
  assert.equal(audit.append('terminal').result, 'uncertain');
});
test('unknown or malformed values cannot become a clean successful terminal', () => {
  const { audit, rows } = harness(); prepareFirst(audit);
  assert.throws(() => audit.append('dispatch_intent', { body: 'synthetic-credential-sentinel' }), /invalid/);
  audit.append('dispatch_intent'); audit.append('model_settled', { outcome: 'unknown' });
  assert.throws(() => audit.append('terminal'), /order_invalid/);
  audit.append('actual_settlement', { outcome: 'unknown' });
  assert.equal(audit.append('terminal').result, 'uncertain');
  assert(!JSON.stringify(rows).includes('synthetic-credential-sentinel'));
});
