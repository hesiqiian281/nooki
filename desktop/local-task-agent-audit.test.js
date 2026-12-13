'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createAgentAudit, createAgentAuditForTest, inspectAgentAudit } = require('../scripts/lib/local-task-agent-audit.contract');
const fields = (overrides = {}) => ({ parentId: 'a'.repeat(32), requestId: 'a'.repeat(32), code: 'reserved',
  localSteps: 0, modelReservations: 0, atMs: 1000000, ...overrides });
function own(t, io = {}) {
  const journal = Object.keys(io).length ? createAgentAuditForTest(io) : createAgentAudit();
  t.after(() => {
    try { journal.close(); } finally {
      const dir = journal.location();
      assert.equal(path.dirname(dir), fs.realpathSync(os.tmpdir())); assert.match(path.basename(dir), /^whale-local-agent-audit-/);
      assert.equal(fs.realpathSync(dir), dir); assert.equal(fs.lstatSync(dir).isSymbolicLink(), false);
      fs.rmSync(dir, { recursive: true });
    }
  }); return journal;
}
test('C3-1 new audit writes complete bounded metadata records and closes idempotently', t => {
  const journal = own(t); journal.append('parent_bound', fields());
  journal.append('cleanup_terminal', fields({ code: 'closed' })); journal.close(); journal.close();
  const text = fs.readFileSync(path.join(journal.location(), 'audit.jsonl'), 'utf8');
  assert.equal(inspectAgentAudit(text).state, 'closed'); assert.equal(journal.status().entries, 2);
  assert.equal(inspectAgentAudit(text.slice(0, -1)).state, 'uncertain');
});
test('C3-1 short writes are completed and fsync is required for each record', t => {
  let syncs = 0, writes = 0;
  const journal = own(t, { writeSync(fd, buffer, offset, length, position) { writes++; return fs.writeSync(fd, buffer, offset, Math.min(7, length), position); },
    fsyncSync(fd) { syncs++; fs.fsyncSync(fd); } });
  journal.append('parent_bound', fields()); assert(writes > 1); assert.equal(syncs, 1);
});
for (const io of [{ writeSync: () => 0 }, { fsyncSync: () => { throw new Error('PRIVATE'); } }]) {
  test('C3-1 failed audit IO locks the writer without exposing the IO exception ' + Object.keys(io)[0], t => {
    const journal = own(t, io);
    assert.throws(() => journal.append('parent_bound', fields()), /audit_failed/);
    assert.equal(journal.status().failed, true); assert.throws(() => journal.append('parent_bound', fields()), /audit_failed/);
  });
}
test('C3-1 audit rejects arbitrary fields, orphan host completions and forged closed histories', t => {
  const journal = own(t); assert.throws(() => journal.append('parent_bound', { ...fields(), content: 'PRIVATE' }), /audit_failed/);
  journal.append('parent_bound', fields());
  assert.throws(() => journal.append('host_terminal', fields({ code: 'completed' })), /audit_failed/);
  const fake = [
    { auditVersion: 'local-agent-audit-v1', seq: 1, event: 'parent_bound', ...fields() },
    { auditVersion: 'local-agent-audit-v1', seq: 2, event: 'host_terminal', ...fields({ code: 'completed' }) },
    { auditVersion: 'local-agent-audit-v1', seq: 3, event: 'cleanup_terminal', ...fields({ code: 'closed' }) },
  ].map(row => JSON.stringify(row)).join('\n') + '\n';
  assert.equal(inspectAgentAudit(fake).state, 'uncertain');
});
test('C3-1 audit never restores permission from a complete or truncated record', t => {
  const journal = own(t); journal.append('parent_bound', fields()); journal.append('cleanup_terminal', fields({ code: 'closed' }));
  const text = fs.readFileSync(path.join(journal.location(), 'audit.jsonl'), 'utf8');
  assert.equal(inspectAgentAudit(text).resumable, false); assert.equal(inspectAgentAudit('PRIVATE').resumable, false);
});

test('C3-1 duplicate host/projection events, backwards balances and unresolved model close are rejected', t => {
  const j = own(t); j.append('parent_bound', fields());
  const model = fields({ requestId: 'b'.repeat(32), modelReservations: 1 }); j.append('model_reserved', model);
  assert.throws(() => j.append('cleanup_terminal', fields({ code: 'closed', modelReservations: 1 })), /audit_failed/);
  j.append('transport_settled', { ...model, code: 'completed' });
  assert.throws(() => j.append('transport_settled', { ...model, code: 'completed' }), /audit_failed/);
  const local = fields({ requestId: 'c'.repeat(32), localSteps: 1, modelReservations: 1 }); j.append('tool_reserved', local);
  j.append('host_terminal', { ...local, code: 'completed' });
  assert.throws(() => j.append('host_terminal', { ...local, code: 'completed' }), /audit_failed/);
  j.append('projection_ready', { ...local, code: 'completed' });
  assert.throws(() => j.append('projection_ready', { ...local, code: 'completed' }), /audit_failed/);
  assert.throws(() => j.append('cleanup_terminal', fields({ code: 'closed' })), /audit_failed/);
  j.append('cleanup_terminal', fields({ code: 'closed', localSteps: 1, modelReservations: 1 }));
  const text = fs.readFileSync(path.join(j.location(), 'audit.jsonl'), 'utf8'); assert.equal(inspectAgentAudit(text).state, 'closed');
  assert.equal(inspectAgentAudit(text.replace('"seq":2', '"seq":22')).state, 'uncertain');
});
