'use strict';
// Pins the popup-evidence pipeline kept under .runtime-cache/popup-evidence: the two log lines that
// prove the recheck gate live in product code and must not drift, and the probe scenario table has to
// keep the shape the host needs (identical names narrowed by name, the click turn deferred so the
// probe can arm its overlay after the inspection). The runtime half of the table is gitignored, so
// the artefact tests skip instead of failing on a fresh clone.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO_ROOT = path.join(__dirname, '..');
const REQUEST_PATH = path.join(REPO_ROOT, 'desktop', 'computer-tool-request.js');
const WINDOWS_INPUT_PATH = path.join(REPO_ROOT, 'desktop', 'windows-input.ps1');
const STUB_PATH = path.join(__dirname, 'replay-stub-model.cjs');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.runtime-cache', 'popup-evidence');
const SCENARIO_PATH = path.join(EVIDENCE_DIR, 'replay-scenarios.json');
const OWN = 'popup_own_click';
const FOREIGN = 'popup_foreign_refused';
const ROW_NAME = 'REPLAY\u5019\u9009\u7532';

const requestSource = fs.readFileSync(REQUEST_PATH, 'utf8');
const windowsInputSource = fs.readFileSync(WINDOWS_INPUT_PATH, 'utf8');
const table = fs.existsSync(SCENARIO_PATH) ? JSON.parse(fs.readFileSync(SCENARIO_PATH, 'utf8')) : null;
const scenarios = (table && table.scenarios) || {};
const skipRuntime = table ? false : 'probe scenario table is absent: .runtime-cache is not committed';

const FULL_TOOLS = ['computer_update_plan', 'computer_inspect_ui', 'computer_click'];

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}
async function waitHealthy(port, deadlineMs) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/health');
      if (response.ok) return true;
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return null;
}
function body(task, toolResult, offered) {
  const messages = [{ role: 'user', content: [{ type: 'text', text: task }] }];
  if (toolResult) messages.push({ role: 'tool', content: JSON.stringify(toolResult) });
  return {
    model: 'stub',
    messages,
    tools: (offered || FULL_TOOLS).map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } }))
  };
}
async function emitTurn(port, task, toolResult) {
  const response = await fetch('http://127.0.0.1:' + port + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body(task, toolResult))
  });
  const json = await response.json();
  const call = json.choices[0].message.tool_calls && json.choices[0].message.tool_calls[0];
  if (!call) return { name: null, args: null };
  return { name: call.function.name, args: JSON.parse(call.function.arguments) };
}

test('popup evidence: aimed-by-name 行仍带 ownPopup 与 candidates，拒绝行仍带 popupReason', () => {
  assert.ok(requestSource.includes('Computer named click aimed by name'),
    'desktop/computer-tool-request.js lost the aimed-by-name line the ownPopup=1 evidence is read from');
  assert.ok(requestSource.includes("; ownPopup=' + (hit.ownPopupClick === true ? 1 : 0)"),
    'ownPopup must stay on the aimed-by-name line: that 1 is what the acceptance criterion reads');
  assert.ok(requestSource.includes("'; candidates=' + aimCandidates.length"),
    'the candidate count must stay on the aimed-by-name line');
  assert.ok(requestSource.includes('Computer named point refused before input'),
    'the named refusal line is the evidence for popupReason=none');
  assert.ok(requestSource.includes("; popupReason=' + (popupReason || 'none')"),
    'popupReason must keep falling back to none instead of dropping the field or leaving it empty');
  assert.ok(requestSource.includes("covering='") && requestSource.includes("'status=' + aimStatus + '; covering='"),
    'the named refusal line must keep status=<status>; covering=<app>; ownPopup=0; popupReason=<reason>');
});

test('popup evidence: covering=<别的应用> 一定同时带 popupReason，none 只来自没有 obscuredBy 的分支', () => {
  // desktop/windows-input.ps1: only one branch writes obscuredBy, and it writes popupReason inside the
  // same result object; the outer catch that yields popupReason-less refusals carries no obscuredBy at all.
  const writes = windowsInputSource.match(/obscuredBy\s*=/g) || [];
  assert.equal(writes.length, 1,
    'exactly one refusal branch may set obscuredBy, otherwise the covering/popupReason pairing can drift');
  assert.ok(/popupReason\s*=\s*\$popupReason/.test(windowsInputSource),
    'the obscuredBy branch must write popupReason next to it');
  assert.ok(windowsInputSource.includes("return 'foreign_window'"),
    'a covering window from another process resolves to foreign_window in Get-OwnPopupClickReason');
});

test('popup evidence: 场景表仍然够格当证据（名字点、延迟开层、判据）', { skip: skipRuntime }, () => {
  for (const name of [OWN, FOREIGN]) {
    const scenario = scenarios[name];
    assert.ok(scenario, name + ' scenario is missing from the probe table');
    assert.equal(scenario.id, name);
    assert.deepEqual(scenario.app.processNames, ['popup-probe'], 'the probe process name must match the exe');
    assert.equal(scenario.app.windowTitle, 'whale-popup-probe');
    assert.equal(scenario.stub.targetRole, 'any', 'the probe rows are ordinary Text, not a chat composer');
    const kinds = scenario.stub.turns.map(turn => turn.kind);
    assert.deepEqual(kinds, ['plan', 'inspect', 'click_named', 'finish']);
    const click = scenario.stub.turns[kinds.indexOf('click_named')];
    assert.equal(click.target, ROW_NAME, 'the click must be aimed by the exact probe row name');
    assert.ok(click.delayMs >= 3000,
      'the click turn has to be parked: the watcher writes the trigger after the tool_result and the probe needs ~1.5s to arm the overlay');
    assert.deepEqual(scenario.stub.subgoals.map(row => row.tool), ['computer_click']);
    assert.equal(scenario.invariants.forbidSendClass, true);
    assert.equal(scenario.invariants.requireTaskResult, true);
    assert.ok(scenario.invariants.requireToolSequence.includes('computer_inspect_ui'));
    assert.ok(scenario.invariants.requireToolSequence.includes('computer_click'));
  }
  assert.deepEqual(scenarios[OWN].invariants.requireInputSentTools, ['computer_click'],
    'the own-overlay case has to prove a real input_sent receipt');
  assert.deepEqual(scenarios[FOREIGN].invariants.requireInputSentTools, [],
    'the foreign case must stay a refusal: no input may be sent at all');
});

test('popup evidence: 桩把 click_named 变成按名字点的 computer_click', { skip: skipRuntime }, async () => {
  const scenario = scenarios[OWN];
  const task = String(scenario.task.template).replace('{{runId}}', 'test-run');
  const port = await freePort();
  const child = spawn(process.execPath, [STUB_PATH, '--port', String(port), '--scenario', OWN,
    '--scenario-file', SCENARIO_PATH, '--run-id', 'test-run',
    '--task-base64', Buffer.from(task, 'utf8').toString('base64')],
  { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const health = await waitHealthy(port, 10000);
    assert.ok(health, 'stub did not start for ' + OWN);
    const plan = await emitTurn(port, task, null);
    assert.equal(plan.name, 'computer_update_plan', 'the first turn has to plan before touching the probe');
    const first = await emitTurn(port, task, { ok: true, elements: [] });
    assert.equal(first.name, 'computer_inspect_ui', 'plan must be followed by a read, not a click');
    const second = await emitTurn(port, task, { ok: true, elements: [] });
    assert.equal(second.name, 'computer_click');
    assert.equal(second.args.target_text, ROW_NAME,
      'the click has to be aimed by name so the host narrows the two identical rows itself');
  } finally {
    try { child.kill(); } catch { /* already gone */ }
  }
});
