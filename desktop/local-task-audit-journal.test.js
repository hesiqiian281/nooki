'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAuditJournal, createAuditJournalForTest, inspectAuditText } = require('../scripts/lib/local-task-audit-journal.contract');
const ID = 'a'.repeat(32), OTHER = 'b'.repeat(32);
const fields = () => ({ requestId: ID, atMs: 1000 });

function fixture(t, extra = {}, options) {
  const parent = fs.realpathSync(os.tmpdir());
  const owned = [];
  let opened = 0, closed = 0, syncs = 0;
  const io = {
    mkdtempSync(prefix) { const dir = fs.mkdtempSync(prefix); owned.push(dir); return dir; },
    openSync(...args) { const fd = fs.openSync(...args); opened++; return fd; },
    closeSync(fd) { fs.closeSync(fd); closed++; },
    fsyncSync(fd) { fs.fsyncSync(fd); syncs++; }, ...extra,
  };
  t.after(() => {
    for (const dir of owned) {
      assert.equal(path.dirname(path.resolve(dir)), parent);
      assert.match(path.basename(dir), /^whale-l0-c1-/);
      assert.equal(fs.lstatSync(dir).isSymbolicLink(), false);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  return { open: () => createAuditJournalForTest(io, options), owned,
    counts: () => ({ opened, closed, syncs }), text: journal => fs.readFileSync(path.join(journal.location(), 'audit.jsonl'), 'utf8') };
}
function terminal(journal, extra = {}) { journal.append('terminal', { ...fields(), code: 'completed', delivery: 'local_ready', ...extra }); }

test('C1 journal: actual exclusive temp file, accepted and terminal fsync, readback is not delivery proof', t => {
  const f = fixture(t), j = f.open();
  j.reserve();
  j.append('accepted', fields()); terminal(j); j.close(); j.close();
  const rows = f.text(j).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r => [r.event, r.seq]), [['accepted', 1], ['terminal', 2]]);
  assert.match(rows[1].summary, /code=completed atMs=1000$/);
  assert.deepEqual(f.counts(), { opened: 1, closed: 1, syncs: 2 });
  assert.deepEqual(inspectAuditText(f.text(j)), { state: 'terminal_recorded', resumable: false,
    contractCode: 'completed', localReadyRecorded: true });
  assert.throws(() => j.append('accepted', fields()), /audit_unavailable/);
});

test('C1 journal: partial writes loop until complete; zero-write fails sticky without another write', t => {
  let writes = 0;
  const f = fixture(t, { writeSync(fd, buffer, offset, length, position) {
    writes++; return fs.writeSync(fd, buffer, offset, Math.min(7, length), position);
  } });
  const j = f.open(); j.reserve(); j.append('accepted', fields()); j.close();
  assert.ok(writes > 1); assert.equal(inspectAuditText(f.text(j)).state, 'uncertain');
  let attempts = 0;
  const g = fixture(t, { writeSync() { attempts++; return 0; } });
  const k = g.open(); k.reserve();
  assert.throws(() => k.append('accepted', fields()), /audit_unavailable/);
  assert.throws(() => k.append('accepted', fields()), /audit_unavailable/);
  k.close(); assert.equal(attempts, 1); assert.equal(k.status().failed, true);
});

test('C1 journal: fsync failure is not acknowledged, close still executes', t => {
  const f = fixture(t, { fsyncSync() { throw new Error('PRIVATE-SENTINEL C:\\secret'); } });
  const j = f.open(); j.reserve();
  assert.throws(() => j.append('accepted', fields()), { message: 'audit_unavailable' });
  assert.equal(j.status().accepted, false); assert.equal(j.status().entries, 0);
  j.close(); assert.equal(f.counts().closed, 1);
});

test('C1 journal: reserve is mandatory, cannot be repeated or configured above bounds', t => {
  assert.throws(() => createAuditJournal({ path: 'C:\\private' }), /audit_unavailable/);
  const f = fixture(t), j = f.open();
  assert.throws(() => j.append('accepted', fields()), /audit_unavailable/);
  j.reserve(); assert.throws(() => j.reserve(), /audit_unavailable/); j.close();
  for (const maxBytes of [0, 10239, 1024 * 1024 + 1, Infinity, '10240']) {
    assert.throws(() => fixture(t, {}, { maxBytes }).open(), /audit_unavailable/);
  }
});

test('C1 journal: existing file and a substituted directory are refused without deletion', t => {
  const f = fixture(t, { openSync(file, mode) { fs.writeFileSync(file, 'EXISTING'); return fs.openSync(file, mode); } });
  assert.throws(() => f.open(), /audit_unavailable/);
  assert.equal(fs.readFileSync(path.join(f.owned[0], 'audit.jsonl'), 'utf8'), 'EXISTING');
  const g = fixture(t, { lstatSync() { return { isDirectory: () => true, isSymbolicLink: () => true }; } });
  assert.throws(() => g.open(), /audit_unavailable/);
  assert.equal(g.counts().opened, 0);
});

test('C1 journal: orphan, duplicate, different-request and invalid extra events do not reach disk', t => {
  const f = fixture(t), j = f.open(); j.reserve();
  assert.throws(() => terminal(j), /audit_unavailable/);
  j.append('accepted', fields());
  assert.throws(() => j.append('accepted', fields()), /audit_unavailable/);
  assert.throws(() => terminal(j, { requestId: OTHER }), /audit_unavailable/);
  assert.throws(() => terminal(j, { code: 'synthetic_completed' }), /audit_unavailable/);
  assert.throws(() => terminal(j, { code: 'host_failed' }), /audit_unavailable/);
  terminal(j);
  assert.throws(() => terminal(j), /audit_unavailable/);
  j.append('withheld', { ...fields(), reason: 'expired' });
  assert.throws(() => j.append('withheld', { ...fields(), reason: 'expired' }), /audit_unavailable/);
  j.close(); assert.equal(f.text(j).trim().split('\n').length, 3);
  assert.equal(inspectAuditText(f.text(j)).state, 'withheld');
});

test('C1 journal: caller stopped is not a fabricated contract terminal; cannot resume', t => {
  const f = fixture(t), j = f.open(); j.reserve(); j.append('accepted', fields());
  j.append('caller_stopped', { ...fields(), reason: 'caller_cancelled' });
  assert.throws(() => terminal(j), /audit_unavailable/); j.close();
  assert.equal(inspectAuditText(f.text(j)).state, 'uncertain');
  assert.equal(j.status().terminal, false);
  assert.equal(f.text(j).includes('code='), false);
});

test('C1 journal: secret sentinels, getters, forged summary/code and malformed timestamps are refused', t => {
  const f = fixture(t), j = f.open(); j.reserve();
  const values = [
    { ...fields(), arguments: 'PRIVATE-SENTINEL' },
    { ...fields(), requestId: 'PRIVATE_SENTINEL' },
    { ...fields(), atMs: Infinity }, { ...fields(), atMs: 1.5 },
    { ...fields(), [Symbol('secret')]: 'PRIVATE-SENTINEL' },
  ];
  let invoked = 0;
  values.push(Object.defineProperty({ atMs: 1000 }, 'requestId', { enumerable: true, get() { invoked++; return ID; } }));
  for (const value of values) assert.throws(() => j.append('accepted', value), /audit_unavailable/);
  assert.equal(invoked, 0);
  j.append('accepted', fields());
  assert.throws(() => terminal(j, { summary: 'PRIVATE-SENTINEL' }), /audit_unavailable/);
  assert.throws(() => terminal(j, { code: 'PRIVATE_SENTINEL' }), /audit_unavailable/);
  terminal(j); j.close();
  for (const forbidden of ['PRIVATE', 'arguments', 'sha256', 'dev', 'ino', 'rootRef', 'content']) {
    assert.equal(f.text(j).includes(forbidden), false, forbidden);
  }
});

test('C1 journal: strict readback rejects tail damage, unknown fields, order, version, IDs and sequences', t => {
  const f = fixture(t), j = f.open(); j.reserve(); j.append('accepted', fields()); terminal(j); j.close();
  const text = f.text(j), rows = text.trim().split('\n').map(JSON.parse);
  const cases = ['', text.slice(0, -1), text + '{broken', text.replace('local-task-audit-v1', 'other'),
    JSON.stringify({ ...rows[0], extra: 'SECRET' }) + '\n' + JSON.stringify(rows[1]) + '\n',
    JSON.stringify(rows[1]) + '\n' + JSON.stringify(rows[0]) + '\n',
    text.replace('"seq":2', '"seq":3'), text.replace('requestId=' + ID, 'requestId=' + OTHER),
    text.replace('atMs=1000', 'atMs=Infinity'), 'x'.repeat(4 * 1024 * 1024 + 1)];
  for (const value of cases) assert.deepEqual(inspectAuditText(value), { state: 'uncertain', resumable: false });
});

test('C1 journal: close failure remains a cleanup failure and never triggers a write retry', t => {
  let attempts = 0;
  const f = fixture(t, { closeSync(fd) { fs.closeSync(fd); attempts++; throw new Error('PRIVATE'); } });
  const j = f.open(); j.reserve(); j.append('accepted', fields()); terminal(j);
  assert.throws(() => j.close(), { message: 'audit_unavailable' });
  j.close(); assert.equal(attempts, 1); assert.equal(j.status().failed, true);
});
