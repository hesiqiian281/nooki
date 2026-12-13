'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalAgentAudit } = require('./local-agent-audit-v2.contract');
const { inspectLocalAgentAudit: inspect } = require('./local-agent-audit-v2-readback');
const id = 'a'.repeat(48);
function fixture() {
  const rows = [];
  const audit = createLocalAgentAudit({ enabled: true, runId: id, commit: row => { rows.push(JSON.stringify(row)); return true; } });
  return { audit, rows, text: () => rows.join('\n') + '\n' };
}
function complete(f) {
  for (const event of ['accepted', 'config_pinned', 'model_prepared', 'dispatch_intent']) f.audit.append(event);
  f.audit.append('model_settled', { outcome: 'valid' }); f.audit.append('host_read');
  f.audit.append('model_prepared'); f.audit.append('dispatch_intent'); f.audit.append('model_settled', { outcome: 'valid' });
  f.audit.append('terminal');
}
test('complete sequence is only a recorded local sequence and never resumable', () => {
  const f = fixture(); complete(f);
  assert.deepEqual(inspect(f.text(), id), { state: 'terminal_recorded', result: 'sequence_settled', resumable: false });
});
test('in-flight, truncated, malformed, duplicate and reordered records are uncertain', () => {
  const f = fixture(); complete(f); const full = f.text();
  for (const bad of [f.rows.slice(0, 4).join('\n') + '\n', full.slice(0, -1),
    full.replace('"event":"accepted"', '"event":"accepted","event":"accepted"'),
    full.replace('"result":"sequence_settled"', '"result":"completed"'),
    [f.rows[1], f.rows[0], ...f.rows.slice(2)].join('\n') + '\n',
    full.replace('"seq":1', '"seq":2'), full.replace(id, 'b'.repeat(48)),
    full.replace('"event":"accepted"', '"event":"accepted","credential":"secret"')]) {
    assert.deepEqual(inspect(bad, id), { state: 'uncertain', resumable: false });
  }
});
test('stop during in-flight work requires real settlement and remains uncertain in readback', () => {
  const f = fixture(); for (const event of ['accepted', 'config_pinned', 'model_prepared', 'dispatch_intent']) f.audit.append(event);
  f.audit.append('stop', { reason: 'cancelled' });
  assert.deepEqual(inspect(f.text(), id), { state: 'uncertain', resumable: false });
  f.audit.append('actual_settlement', { outcome: 'valid' }); f.audit.append('terminal');
  assert.deepEqual(inspect(f.text(), id), { state: 'terminal_recorded', result: 'uncertain', resumable: false });
});
