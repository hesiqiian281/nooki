'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const wire = require('../scripts/lib/local-task-agent-wire.contract');
const vectors = require('../scripts/fixtures/local-agent-transport.fixture.json');
const { runOwnedScenario, SCENARIOS } = require('../scripts/probe-local-task-agent.cjs');
const base = () => ({ wireVersion: wire.VERSION, kind: 'state', runId: 'a'.repeat(48), bridgeRef: 'b'.repeat(48),
  requestId: 'c'.repeat(48), sequence: 1, generation: 0 });
for (const [index, row] of vectors.valid.entries()) test('C3 wire shared valid ' + index, () => {
  const f = { ...base(), ...row }; assert.deepEqual(wire.decode(wire.encode(f)), f);
});
for (const [index, row] of vectors.invalid.entries()) test('C3 wire shared invalid ' + index, () => {
  assert.throws(() => wire.encode({ ...base(), ...row }));
});
test('canonical Python and JS encode identical fixed vectors', () => {
  const root = path.resolve(__dirname, '..');
  const script = "import json,sys; from core.local_agent_protocol import encode; print(json.dumps([encode(f).decode() for f in json.load(sys.stdin)],ensure_ascii=False))";
  const frames = vectors.valid.map(row => ({ ...base(), ...row }));
  const child = spawnSync(path.join(root, 'engine/.venv/Scripts/python.exe'), ['-c', script], {
    cwd: path.join(root, 'engine'), windowsHide: true, input: JSON.stringify(frames), encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr); assert.deepEqual(JSON.parse(child.stdout), frames.map(wire.encode));
});
test('wire duplicate keys, noncanonical integers, accessors, and bounds are refused', () => {
  const raw = wire.encode(base());
  for (const changed of [raw + ' ', raw.replace('"sequence":1', '"sequence":1,"sequence":1'),
    raw.replace('"generation":0', '"generation":-0'), raw.replace('"sequence":1', '"sequence":1.0'), 'x'.repeat(16385)]) assert.throws(() => wire.decode(changed));
  for (const v of [NaN, Infinity, 2 ** 53, '\ud800', Object.create(null), new Date()]) assert.throws(() => wire.canonical(v));
  const getter = { ...base() }; Object.defineProperty(getter, 'generation', { enumerable: true, get() { throw new Error('must_not_read'); } });
  assert.throws(() => wire.encode(getter));
});
for (const scenario of SCENARIOS) test('C3 owned loopback/Python child: ' + scenario, { timeout: 20000 }, async () => {
  const r = await runOwnedScenario(scenario);
  assert.equal(r.status.cleanup, 'complete', JSON.stringify(r));
  assert.equal(r.status.modelInFlight, false);
  assert.equal(r.status.readInFlight, false);
  assert.equal(r.status.signalListener, false);
  assert.equal(r.status.auditClosed, true);
  assert.equal(r.inspection.state, 'closed');
  assert.equal(r.inspection.resumable, false);
  assert.deepEqual(r.resources, { childExited: true, serverClosed: true, openSockets: 0, unsettledGrants: 0 });
  assert.equal(r.curve.at(-1).phase, 'transport_closed');
  if (scenario === 'crash') {
    assert.equal(r.first.exitCode, 7); assert.equal(r.reads, 1);
    assert.equal(r.restart.exitCode, 0); assert.equal(r.restart.summary.fakeCalls, 0);
    assert.equal(r.restart.summary.final.code, 'parent_denied');
  } else {
    assert.equal(r.first.exitCode, 0, JSON.stringify(r)); assert.equal(r.first.stderrEmpty, true);
    assert.equal(r.first.summary.providerImported, false);
    const { first, final, fakeCalls } = r.first.summary;
    assert.equal(final.cleanup, scenario === 'drop_settlement' ? 'failed' : 'complete'); assert.equal(final.pendingJobs, 0);
    assert.equal(final.budget.modelCallsOutstanding, 0);
    if (['normal', 'preused'].includes(scenario)) {
      assert.equal(final.code, 'completed'); assert.equal(fakeCalls, 2); assert.equal(r.reads, 1); assert.equal(r.models, 2);
      assert.equal(final.view.byteCount, 439); assert.equal(final.budget.modelRequestsReserved, scenario === 'preused' ? 3 : 2);
    } else if (scenario === 'drop_tool') {
      assert.equal(final.code, 'transport_uncertain'); assert.equal(r.reads, 1); assert.equal(fakeCalls, 1);
      assert.equal(final.hostRead, 'may_have_read');
    } else if (scenario === 'drop_settlement') {
      assert.equal(final.code, 'transport_uncertain'); assert.equal(r.reads, 0); assert.equal(fakeCalls, 1);
      assert.equal(final.budget.modelRequestsReserved, 1);
    } else if (['stale_reply', 'stale_generation'].includes(scenario)) {
      assert.equal(final.code, 'transport_uncertain'); assert.equal(r.reads, 0); assert.equal(fakeCalls, 0);
    } else {
      assert.equal(first.cleanup, 'pending'); assert.equal(final.code, 'cancelled');
      assert.equal(r.reads, 0); assert.equal(fakeCalls, 1); assert.equal(final.budget.usageReceiptsReceived, 1);
    }
  }
});
test('C3-2 remains absent from production assembly and provider paths', () => {
  const fs = require('node:fs');
  const root = path.resolve(__dirname, '..');
  const forbidden = /local_agent_(?:adapter|protocol)|local-task-agent-wire|probe-local-task-agent|local-task-agent-fixture/;
  for (const directory of ['desktop', 'ui']) for (const entry of fs.readdirSync(path.join(root, directory))) {
    if (!entry.endsWith('.js') || entry.endsWith('.test.js')) continue;
    assert.doesNotMatch(fs.readFileSync(path.join(root, directory, entry), 'utf8'), forbidden, entry);
  }
  for (const entry of ['engine/plugins/desktop_app.py', 'engine/core/computer_assist_agent.py',
    'engine/core/desktop_tool_model.py', 'engine/core/llm.py', 'engine/bot.py']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, entry), 'utf8'), forbidden, entry);
  }
});
