'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const schema = require('./local-agent-runtime/messages.contract');
const { createLocalAgentAudit } = require('./local-agent-audit-v2.contract');
const { createLocalAgentAuditedSession: create } = require('./local-agent-audited-session');
const { createLocalAgentAuditSink } = require('./local-agent-audit-v2-sink');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..'), id = 'a'.repeat(48);
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
async function harness(t, { commit, execute } = {}) {
  const configuration = structuredClone(fixture.configuration), recipient = schema.configuration(configuration);
  let calls = 0;
  const state = { frame: {}, backend: {}, recipient: { kind: 'text-metadata', ...recipient },
    policyRevision: configuration.policyRevision, networkRevision: configuration.networkRevision,
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const host = { getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }),
    getContext: () => state, confirm: async () => ({ response: 0 }), subscribeSafety: () => () => {} };
  const candidate = createLocalAgentCandidate({ enabled: true, host });
  const started = await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' });
  assert.equal(started.code, 'authorized');
  const session = candidate.createTextSession(started.owner, { configuration: () => configuration,
    execute: () => { calls++; return execute ? execute() : Promise.resolve({ outcome: 'completed', usageState: 'valid' }); } });
  const rows = [];
  const audit = createLocalAgentAudit({ enabled: true, runId: id, commit: commit || (row => { rows.push(row); return true; }) });
  const guarded = create({ enabled: true, session, audit });
  t.after(() => candidate.parents.close());
  return { guarded, audit, candidate, recipient, rows, calls: () => calls };
}
test('default off reads neither session nor audit', () => {
  assert.deepEqual(create({ get session() { throw Error('unexpected'); } }), { enabled: false, code: 'disabled' });
});
test('a copied or fabricated audit object cannot be used by the session adapter', () => {
  const audit = createLocalAgentAudit({ enabled: true, runId: id, commit: () => true });
  const session = { prepare() {}, dispatch() {}, read() {}, close() {}, status() {} };
  assert.throws(() => create({ enabled: true, session, audit: { ...audit } }), /audit_session_invalid/);
  assert.throws(() => create({ enabled: true, session, audit: { append() {}, status() {} } }), /audit_session_invalid/);
});
test('real candidate fixed sequence records audit before fake sender dispatch', async t => {
  const h = await harness(t);
  let first = h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  assert(first.ok); assert.equal((await h.guarded.dispatch(first.ticket)).code, 'model_settled');
  const read = h.guarded.read(); assert.equal(read.code, 'read_verified');
  const second = h.guarded.prepare(schema.message(h.recipient, 64, 'result', read.view));
  assert(second.ok); assert.equal((await h.guarded.dispatch(second.ticket)).code, 'model_settled');
  assert.equal(h.calls(), 2); assert.deepEqual(h.rows.map(row => row.event), ['accepted', 'config_pinned', 'model_prepared',
    'dispatch_intent', 'model_settled', 'host_read', 'model_prepared', 'dispatch_intent', 'model_settled', 'terminal']);
  assert.equal(h.rows.at(-1).result, 'sequence_settled');
});
test('owned file is synced before the actual candidate invokes fake sender', async t => {
  const parent = fs.realpathSync(os.tmpdir()), dir = fs.mkdtempSync(path.join(parent, 'whale-audited-session-'));
  const fd = fs.openSync(path.join(dir, 'audit.jsonl'), 'wx', 0o600); let syncs = 0;
  const handle = { write: (b, o, n) => fs.writeSync(fd, b, o, n, null),
    sync: () => { fs.fsyncSync(fd); syncs++; }, close: () => fs.closeSync(fd) };
  const sink = createLocalAgentAuditSink({ enabled: true, runId: id, handle });
  t.after(() => {
    if (!sink.status().closed) sink.close();
    assert.equal(path.dirname(path.resolve(dir)), parent); assert.match(path.basename(dir), /^whale-audited-session-/);
    assert.equal(fs.lstatSync(dir).isSymbolicLink(), false); fs.rmSync(dir, { recursive: true, force: true });
  });
  const h = await harness(t, { commit: sink.commit, execute: () => {
    assert.equal(syncs, 4); return Promise.resolve({ outcome: 'completed', usageState: 'valid' });
  } });
  const first = h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  assert.equal((await h.guarded.dispatch(first.ticket)).code, 'model_settled');
  assert.equal(h.guarded.stop().code, 'stopped'); assert.equal(sink.close(), true);
  const text = fs.readFileSync(path.join(dir, 'audit.jsonl'), 'utf8');
  assert(text.includes('"event":"dispatch_intent"')); assert(!text.includes('owned-text-model'));
});
test('audit failure before dispatch prevents sender and does not refund the parent slot', async t => {
  const h = await harness(t, { commit: row => row.event !== 'dispatch_intent' });
  const first = h.guarded.prepare(schema.message(h.recipient, 64, 'initial')); assert(first.ok);
  assert.equal((await h.guarded.dispatch(first.ticket)).code, 'audit_unavailable');
  assert.equal(h.calls(), 0); assert.equal(h.candidate.parents.status().modelSlotsUsed, 1);
  assert.equal(h.guarded.status().stopped, true);
});
test('audit failure after read withholds view and prevents second sender', async t => {
  const h = await harness(t, { commit: row => row.event !== 'host_read' });
  const first = h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  assert.equal((await h.guarded.dispatch(first.ticket)).code, 'model_settled');
  const read = h.guarded.read(); assert.equal(read.code, 'audit_unavailable'); assert.equal(read.view, undefined);
  assert.equal(h.calls(), 1); assert.equal(h.guarded.status().stopped, true);
});
test('stop while sender remains pending never fabricates audit settlement or repeats dispatch', async t => {
  const pending = deferred(), h = await harness(t, { execute: () => pending.promise });
  const first = h.guarded.prepare(schema.message(h.recipient, 64, 'initial'));
  const execution = h.guarded.dispatch(first.ticket); assert.equal(h.calls(), 1);
  assert.equal(h.guarded.stop().code, 'stopped'); assert.equal((await execution).code, 'stopped');
  assert.equal(h.audit.status().inflight, true); assert.equal(h.audit.status().phase, 'stopped');
  assert.equal(h.guarded.prepare(schema.message(h.recipient, 64, 'initial')).code, 'sequence_denied');
  pending.resolve({ outcome: 'completed', usageState: 'valid' }); await Promise.resolve(); await Promise.resolve();
  assert.equal(h.calls(), 1); assert.equal(h.audit.status().inflight, true); // no trusted actual-settlement bridge yet
});
test('stop does not report a clean result when the session revoke throws', () => {
  const rows = [], audit = createLocalAgentAudit({ enabled: true, runId: id, commit: row => { rows.push(row); return true; } });
  const session = { prepare() {}, dispatch() {}, read() {}, close() { throw Error('private detail'); }, status: () => ({}) };
  const guarded = create({ enabled: true, session, audit });
  assert.equal(guarded.stop().code, 'cleanup_uncertain');
  assert.equal(audit.status().phase, 'stopped'); assert.equal(rows.at(-1).event, 'stop');
});
