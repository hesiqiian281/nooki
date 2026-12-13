'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const wire = require('../scripts/lib/local-agent-session.contract');
const { createModelGateForTest } = require('../scripts/lib/local-agent-model-gate.contract');
const { createParentHarness, deferred } = require('../scripts/fixtures/local-task-parent-test-ports.cjs');
const { createOwnedLayoutForTest } = require('../scripts/fixtures/local-agent-owned-layout.cjs');
const { runOwnedSession, SCENARIOS } = require('../scripts/probe-local-agent-session.cjs');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..');
const rec = wire.configuration(fixture.configuration);
function event(kind, payload, sequence = 1) { return { wireVersion: wire.BRIDGE, ...fixture.binding, eventId: sequence.toString(16).padStart(48, '0'), sequence, event: kind, payload }; }
const prepare = () => event('prepare', { modelSequence: 1, messageVersion: wire.MESSAGE, phase: 'initial', recipient: rec,
  body: wire.message(rec, 64, 'initial') });
function gateHarness(t) {
  const p = createParentHarness(t, { state: { runId: fixture.binding.runId } });
  const exit = deferred(), config = structuredClone(fixture.configuration);
  const port = { fail: false };
  const gate = createModelGateForTest(p.binding, { session: fixture.binding, configuration: () => { if (port.fail) throw Error('owned_configuration_read_failed'); return config; }, ownerExit: exit.promise, modelBase: 0 });
  t.after(async () => { exit.resolve(); await gate.ownedExitSettled(); });
  return { ...p, gate, config, exit, port };
}
test('C3-4A complete message and recipient pin agree byte-for-byte with Python', () => {
  const script = 'import json,sys; from core.local_agent_offline_contract import configuration,message,canonical; f=json.load(sys.stdin); r=configuration(f["configuration"]); print(canonical({"recipient":r,"initial":message(r,64,"initial"),"result":message(r,64,"result",f["view"])}))';
  const child = spawnSync(path.join(root, 'engine/.venv/Scripts/python.exe'), ['-c', script], { cwd: path.join(root, 'engine'),
    windowsHide: true, input: JSON.stringify(fixture), encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), wire.canonical({ recipient: rec, initial: wire.message(rec, 64, 'initial'), result: wire.message(rec, 64, 'result', fixture.view) }));
});
test('C3-4A shared malformed configuration and session frames agree with Python', () => {
  const configs = [fixture.configuration, ...[{ model: 123 }, { model: true }, { epoch: false }, { endpoint: 'http://127.1' },
    { endpoint: 'http://0x7f000001' }, { endpoint: 'https://synthetic.invalid:0' }, { endpoint: 'https://user:secret@synthetic.invalid' },
    { endpoint: 'https://synthetic.invalid/v1?secret=1' }].map(change => ({ ...fixture.configuration, ...change }))];
  const packet = { sessionVersion: wire.SESSION, ...fixture.binding, operation: 'start', sequence: 1, payload: {} };
  const frames = [packet, { ...packet, payload: { approved: true } }, { ...packet, generation: true },
    { ...packet, sessionVersion: 'local-agent-bridge-v1' }, { ...packet, operation: 'execute' }, { ...packet, sequence: 0 }];
  const valid = (fn, value) => { try { fn(value); return true; } catch { return false; } };
  const expected = { configs: configs.map(c => valid(wire.configuration, c)), frames: frames.map(c => valid(wire.session, c)) };
  const script = 'import json,sys; from core.local_agent_offline_contract import configuration,session; v=json.load(sys.stdin)\ndef ok(fn,x):\n try: fn(x); return True\n except (ValueError,TypeError): return False\nprint(json.dumps({"configs":[ok(configuration,x) for x in v["configs"]],"frames":[ok(session,x) for x in v["frames"]]}))';
  const child = spawnSync(path.join(root, 'engine/.venv/Scripts/python.exe'), ['-c', script], { cwd: path.join(root, 'engine'),
    windowsHide: true, input: JSON.stringify({ configs, frames }), encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr); assert.deepEqual(JSON.parse(child.stdout), expected);
  assert.deepEqual(expected.configs, [true, false, false, false, false, false, false, false, false]);
  assert.deepEqual(expected.frames, [true, false, false, false, false, false]);
});
for (const key of ['model', 'messages', 'tools', 'max_tokens', 'stream', 'parallel_tool_calls', 'tool_choice']) test('C3-4A rejects complete payload mutation: ' + key, async t => {
  const h = gateHarness(t), ev = prepare();
  const values = { model: 'other', messages: [{ role: 'user', content: 'SENTINEL' }], tools: [], max_tokens: 65, stream: true, parallel_tool_calls: true, tool_choice: 'required' };
  ev.payload.body[key] = values[key];
  await assert.rejects(h.gate.handle(ev)); assert.equal(h.gate.status().modelReservations, 0); assert.equal(h.gate.status().localSteps, 0);
});
test('C3-4A prepared ticket is untaken, take once, and cancellation is not settlement', async t => {
  const h = gateHarness(t), offered = await h.gate.handle(prepare());
  assert.equal(offered.code, 'prepared'); assert.equal(h.gate.status().modelInFlight, true);
  const taken = await h.gate.handle(event('take', { modelSequence: 1, permitRef: offered.payload.permitRef }, 2));
  assert.equal(taken.code, 'authorized'); h.gate.revoke(); assert.equal(h.gate.status().modelInFlight, true);
  const settled = await h.gate.handle(event('model_settled', { modelSequence: 1, permitRef: offered.payload.permitRef, outcome: 'withheld', usageState: 'valid' }, 3));
  assert.equal(settled.code, 'settled'); assert.equal(h.gate.status().modelInFlight, false);
  await assert.rejects(h.gate.handle(event('take', { modelSequence: 1, permitRef: offered.payload.permitRef }, 4)));
});
test('C3-4A epoch change and restore cannot reuse a prepared ticket', async t => {
  const h = gateHarness(t), offered = await h.gate.handle(prepare());
  h.config.epoch++;
  await assert.rejects(h.gate.handle(event('take', { modelSequence: 1, permitRef: offered.payload.permitRef }, 2)));
  h.config.epoch--;
  await assert.rejects(h.gate.handle(event('take', { modelSequence: 1, permitRef: offered.payload.permitRef }, 3)));
  assert.equal(h.gate.status().modelReservations, 1);
});
test('C3-4A failed configuration read is sticky and cannot revive after recovery', async t => {
  const h = gateHarness(t), offered = await h.gate.handle(prepare());
  h.port.fail = true;
  await assert.rejects(h.gate.handle(event('take', { modelSequence: 1, permitRef: offered.payload.permitRef }, 2)));
  h.port.fail = false;
  await assert.rejects(h.gate.handle(event('take', { modelSequence: 1, permitRef: offered.payload.permitRef }, 3)));
  assert.equal(h.gate.status().modelReservations, 1);
});
test('C3-4A published tool recipe cannot be mutated into an implemented capability', () => {
  assert.throws(() => { wire.TOOL.function.name = 'shell'; });
  assert.throws(() => { wire.TOOL.function.parameters.properties.path = {}; });
  assert.equal(wire.message(rec, 64, 'initial').tools[0].function.name, 'local_read');
});
test('C3-4A cross owner, duplicate event, stale boot and model sequence do not mint permissions', async t => {
  const h = gateHarness(t);
  for (const [field, value] of [['bootRef', 'e'.repeat(48)], ['generation', 9], ['runId', 'e'.repeat(48)]]) {
    await assert.rejects(h.gate.handle({ ...prepare(), [field]: value }));
  }
  const wrong = prepare(); wrong.payload.modelSequence = 20;
  await assert.rejects(h.gate.handle(wrong)); assert.equal(h.gate.status().modelReservations, 0);
});
test('C3-4A old versions, duplicate keys and authorization fields remain invalid', () => {
  const packet = { sessionVersion: wire.SESSION, ...fixture.binding, operation: 'start', sequence: 1, payload: {} };
  const raw = wire.canonical(packet); assert.deepEqual(wire.decode(raw), packet);
  for (const changed of [raw + ' ', raw.replace('"sequence":1', '"sequence":1,"sequence":1'), raw.replace(wire.SESSION, 'local-agent-bridge-v1')]) assert.throws(() => wire.decode(changed));
  assert.throws(() => wire.session({ ...packet, approved: true }));
  assert.throws(() => wire.session({ ...packet, payload: { budget: 99 } }));
});
for (const fault of ['missing', 'oversize', 'changed', 'contract', 'symlink', 'asar']) test('C3-4A owned resource candidate refuses ' + fault, t => {
  const layout = createOwnedLayoutForTest(); t.after(() => layout.close());
  assert.deepEqual(layout.resolve(), { available: true, reason: 'owned_fixed_layout', byteCount: 439 });
  layout.alterForTest(fault); assert.equal(layout.resolve().available, false);
});
test('C3-4A resource rehearsal has no caller-selected root or installed-package fallback', () => {
  assert.throws(() => createOwnedLayoutForTest({ root: 'SENTINEL' }));
  const layout = createOwnedLayoutForTest(); assert.equal(layout.resolve({ path: 'SENTINEL' }).available, false);
  layout.close(); assert.equal(layout.resolve().available, false);
});
test('C3-4A remains absent from formal Agent, app routes and UI imports', () => {
  const markers = /local_agent_offline_|local-agent-session\.contract|local-agent-model-gate\.contract|probe-local-agent-session/;
  for (const file of ['desktop/main.js', 'desktop/preload.js', 'desktop/ipc-computer.js', 'desktop/source-launch.js',
    'engine/plugins/desktop_app.py', 'engine/core/computer_assist_agent.py', 'engine/core/desktop_tool_broker.py', 'engine/bot.py']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), markers, file);
  }
  const imports = ['engine/core/local_agent_offline_contract.py', 'engine/core/local_agent_offline_service.py'].map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
  assert.doesNotMatch(imports, /(?:from|import)\s+(?:config|llm|httpx)|from\s+\.\s+import\s+(?:config|llm)/);
});
for (const scenario of SCENARIOS) test('C3-4A owned main-client -> Python single-slot: ' + scenario, { timeout: 18000 }, async () => {
  const r = await runOwnedSession(scenario);
  assert.equal(r.exit.code, 0, JSON.stringify(r)); assert.equal(r.stderrEmpty, true);
  assert.deepEqual(r.resources, { childExited: true, openSockets: 0, serverClosed: true, openWriters: 0 });
  assert.equal(r.gate.cleanup, 'complete'); assert.equal(r.gate.modelInFlight, false); assert.equal(r.gate.signalListener, false);
  assert.equal(r.summary.providerImported, false); assert.equal(r.summary.state.outstanding, 0); assert.equal(r.summary.state.busy, false);
  assert.equal(r.audit.state, 'closed'); assert.equal(r.audit.resumable, false);
  const s = r.summary.state;
  if (['normal', 'preused', 'ack_loss'].includes(scenario)) {
    assert.equal(s.code, 'completed'); assert.equal(s.calls, 2); assert.equal(r.gate.localSteps, 1);
    assert.equal(s.requests, scenario === 'preused' ? 3 : 2); assert.equal(r.summary.blockedOtherCallers, 2);
  } else if (['drop_prepare', 'drop_take', 'main_config_changed'].includes(scenario)) {
    assert.equal(s.calls, 0); assert.equal(s.requests, 1); assert.equal(r.gate.localSteps, 0);
    if (scenario === 'drop_take') assert.equal(r.gate.deliveryUnknown, true);
  } else if (scenario === 'drop_tool') {
    assert.equal(s.calls, 1); assert.equal(r.gate.localSteps, 1); assert.equal(s.reads, 0);
  } else {
    assert.equal(s.calls, 1); assert.equal(r.gate.localSteps, 0);
    if (scenario === 'late_cancel') {
      assert(r.states.some(s => s.busy && s.outstanding === 1)); assert.equal(s.receipts, 1);
    }
    if (scenario === 'bad_usage') assert.equal(s.code, 'budget_exhausted');
    if (scenario === 'epoch_restore') assert.equal(s.code, 'config_changed');
  }
  if (scenario.startsWith('drop_') || scenario === 'ack_loss') assert.equal(r.queries, 1);
});
