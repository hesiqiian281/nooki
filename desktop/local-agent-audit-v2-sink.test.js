'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocalAgentAudit } = require('./local-agent-audit-v2.contract');
const { createLocalAgentAuditSink: create } = require('./local-agent-audit-v2-sink');
const { inspectLocalAgentAudit } = require('./local-agent-audit-v2-readback');
const id = 'a'.repeat(48);
function fixture(t, overrides = {}) {
  const parent = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'whale-audit-v2-'));
  const file = path.join(directory, 'audit.jsonl'), fd = fs.openSync(file, 'wx', 0o600);
  let syncs = 0, closes = 0;
  const handle = { write: (b, o, n) => fs.writeSync(fd, b, o, n, null), sync: () => { syncs++; fs.fsyncSync(fd); },
    close: () => { closes++; fs.closeSync(fd); }, ...overrides };
  const sink = create({ enabled: true, runId: id, handle });
  t.after(() => {
    if (!sink.status().closed) sink.close();
    assert.equal(path.dirname(path.resolve(directory)), parent);
    assert.match(path.basename(directory), /^whale-audit-v2-/);
    assert.equal(fs.lstatSync(directory).isSymbolicLink(), false);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { sink, handle, file, fd, counts: () => ({ syncs, closes }) };
}
test('default off reads no handle or path', () => {
  assert.deepEqual(create({ get handle() { throw Error('unexpected'); } }), { enabled: false, code: 'disabled' });
});
test('exclusive owned file writes and fsyncs each branded record before acknowledging', t => {
  const f = fixture(t); const audit = createLocalAgentAudit({ enabled: true, runId: id, commit: f.sink.commit });
  audit.append('accepted'); audit.append('config_pinned'); audit.append('model_prepared'); audit.append('dispatch_intent');
  assert.equal(f.counts().syncs, 4); assert.equal(f.sink.close(), true); assert.equal(f.counts().closes, 1);
  const rows = fs.readFileSync(f.file, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row.event), ['accepted', 'config_pinned', 'model_prepared', 'dispatch_intent']);
  assert.equal(f.sink.status().seq, 4);
});
test('short writes are completed; zero write or sync failure poisons the sink', t => {
  const f = fixture(t); let writes = 0;
  const original = f.handle.write;
  f.handle.write = (b, o, n) => { writes++; return original(b, o, Math.min(7, n)); };
  const audit = createLocalAgentAudit({ enabled: true, runId: id, commit: f.sink.commit });
  audit.append('accepted'); assert(writes > 1); assert.equal(f.sink.close(), true);
  for (const failure of ['write', 'sync']) {
    const g = fixture(t); let attempted = 0;
    g.handle[failure] = () => { attempted++; if (failure === 'sync') throw Error('PRIVATE-SENTINEL'); return 0; };
    const second = createLocalAgentAudit({ enabled: true, runId: id, commit: g.sink.commit });
    assert.throws(() => second.append('accepted'), /^Error: audit_unavailable$/);
    assert.equal(g.sink.status().failed, true); assert.throws(() => second.append('accepted'), /audit_unavailable/);
    assert.equal(attempted, 1); assert.equal(g.sink.close(), false);
  }
});
test('forged row and cross-auditor sequence replay fail closed', t => {
  const f = fixture(t);
  assert.throws(() => f.sink.commit({ version: 'local-agent-audit-v2', runId: id, seq: 1, event: 'accepted', model: 0 }), /audit_unavailable/);
  assert.equal(f.sink.status().failed, true); f.sink.close();
  const g = fixture(t);
  const one = createLocalAgentAudit({ enabled: true, runId: id, commit: g.sink.commit });
  const two = createLocalAgentAudit({ enabled: true, runId: id, commit: g.sink.commit });
  one.append('accepted'); assert.throws(() => two.append('accepted'), /audit_unavailable/);
  assert.equal(g.sink.status().failed, true); g.sink.close();
});
test('another branded producer cannot append even with matching run and next sequence', t => {
  const f = fixture(t), captured = [];
  const first = createLocalAgentAudit({ enabled: true, runId: id, commit: f.sink.commit });
  const other = createLocalAgentAudit({ enabled: true, runId: id, commit: row => { captured.push(row); return true; } });
  first.append('accepted'); other.append('accepted'); other.append('config_pinned');
  assert.throws(() => f.sink.commit(captured[1]), /audit_unavailable/);
  assert.equal(f.sink.status().failed, true); f.sink.close();
});
test('promise-returning sync keeps actual work pending and is not durable confirmation', async t => {
  const f = fixture(t); f.handle.sync = () => Promise.resolve();
  const audit = createLocalAgentAudit({ enabled: true, runId: id, commit: f.sink.commit });
  assert.throws(() => audit.append('accepted'), /audit_unavailable/);
  assert.equal(f.sink.status().failed, true); assert.equal(f.sink.status().pending, 1);
  assert.equal(f.sink.close(), false); assert.equal(f.counts().closes, 0);
  await Promise.resolve(); assert.equal(f.sink.status().pending, 0);
  assert.equal(f.sink.close(), false); assert.equal(f.counts().closes, 1);
});
test('async close is observed and never reported as successful synchronous cleanup', async t => {
  const f = fixture(t); const actualClose = f.handle.close; let finish;
  f.handle.close = () => new Promise(resolve => { finish = () => { actualClose(); resolve(); }; });
  assert.equal(f.sink.close(), false); assert.equal(f.sink.status().closed, false);
  assert.equal(f.sink.status().pending, 1); assert.equal(f.sink.close(), false);
  finish(); await Promise.resolve(); assert.equal(f.sink.status().closed, true);
  assert.equal(f.sink.close(), false); assert.equal(f.counts().closes, 1);
});
test('unexpected delayed write keeps the file owned until actual completion', async t => {
  const f = fixture(t); let finish;
  f.handle.write = () => new Promise(resolve => { finish = () => resolve(1); });
  const audit = createLocalAgentAudit({ enabled: true, runId: id, commit: f.sink.commit });
  assert.throws(() => audit.append('accepted'), /audit_unavailable/);
  assert.equal(f.sink.status().pending, 1); assert.equal(f.sink.close(), false); assert.equal(f.counts().closes, 0);
  finish(); await Promise.resolve(); assert.equal(f.sink.status().pending, 0);
  assert.equal(f.sink.close(), false); assert.equal(f.counts().closes, 1);
});
test('own durable file readback recognizes terminal record but never restores permission', t => {
  const f = fixture(t); const audit = createLocalAgentAudit({ enabled: true, runId: id, commit: f.sink.commit });
  for (const event of ['accepted', 'config_pinned', 'model_prepared', 'dispatch_intent']) audit.append(event);
  audit.append('model_settled', { outcome: 'valid' }); audit.append('host_read');
  audit.append('model_prepared'); audit.append('dispatch_intent'); audit.append('model_settled', { outcome: 'valid' });
  audit.append('terminal'); assert.equal(f.sink.close(), true);
  const contents = fs.readFileSync(f.file, 'utf8');
  assert.deepEqual(inspectLocalAgentAudit(contents, id), { state: 'terminal_recorded', result: 'sequence_settled', resumable: false });
  assert.deepEqual(inspectLocalAgentAudit(contents.slice(0, -1), id), { state: 'uncertain', resumable: false });
});
