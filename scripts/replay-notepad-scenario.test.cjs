'use strict';
// Pins the second-application replay scenario: the Notepad target must be matchable by the same
// discover -> window-check -> drive path the WeChat scenarios use, its tool sequence must cover
// inspect + type_text, and the two WeChat scenarios must stay byte-identical in meaning.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const TABLE_PATH = path.join(__dirname, 'replay-scenarios.json');
const STUB_PATH = path.join(__dirname, 'replay-stub-model.cjs');
const table = JSON.parse(fs.readFileSync(TABLE_PATH, 'utf8'));
const scenarios = table.scenarios || {};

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
      const response = await fetch('http://127.0.0.1:' + port + '/health', { signal: AbortSignal.timeout(500) });
      if (response.ok) return await response.json();
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return null;
}
async function startStub(scenarioName) {
  const port = await freePort();
  const child = spawn(process.execPath, [STUB_PATH, '--port', String(port), '--scenario', scenarioName,
    '--run-id', 'test-run', '--task-base64', Buffer.from(TASK, 'utf8').toString('base64')],
  { stdio: ['ignore', 'pipe', 'pipe'] });
  const health = await waitHealthy(port, 10000);
  assert.ok(health, 'stub did not start for ' + scenarioName);
  SCENARIO_OF_PORT.set(port, scenarioName);
  return { port, child, stop: () => { try { child.kill(); } catch { /* already gone */ } } };
}
const SCENARIO_OF_PORT = new Map();
const TASK = '把这一行写进正文：REPLAY-{{runId}} 测试用文本';
function body(toolResultElements) {
  const messages = [{ role: 'user', content: [{ type: 'text', text: TASK }] }];
  messages.push({ role: 'tool', content: JSON.stringify({ ok: true, elements: toolResultElements }) });
  return {
    model: 'stub',
    messages,
    tools: ['computer_update_plan', 'computer_inspect_ui', 'computer_type_text', 'computer_click']
      .map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } }))
  };
}
async function emitTurn(port, toolResultElements) {
  const response = await fetch('http://127.0.0.1:' + port + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body(toolResultElements))
  });
  const json = await response.json();
  const call = json.choices[0].message.tool_calls && json.choices[0].message.tool_calls[0];
  if (!call) return { name: null, args: null, text: json.choices[0].message.content };
  return { name: call.function.name, args: JSON.parse(call.function.arguments) };
}
async function walkToTypeTurn(port, elements) {
  // Walk the scenario's own turn list instead of assuming a fixed depth: baseline spends two turns
  // on locating the conversation before it ever types.
  const expected = scenarios[SCENARIO_OF_PORT.get(port)].stub.turns;
  const seen = [];
  for (let index = 0; index < expected.length; index += 1) {
    const turn = await emitTurn(port, elements);
    seen.push(turn);
    if (expected[index].kind === 'type_draft') break;
  }
  return seen;
}

test('notepad_text_entry: 靶子能被 discover 与 wechat-check 两层同时认出来', () => {
  const scenario = scenarios.notepad_text_entry;
  assert.ok(scenario, 'notepad_text_entry scenario is missing');
  assert.equal(scenario.id, 'notepad_text_entry');
  // discover() matches candidate.name (localized display name); replay-native.ps1 wechat-check
  // matches the owning process name. One array has to satisfy both.
  assert.ok(scenario.app.processNames.includes('记事本'), 'display name is needed for computerV2Discover');
  assert.ok(scenario.app.processNames.includes('Notepad'), 'process name is needed for wechat-check');
  assert.equal(typeof scenario.app.windowTitle, 'string');
  assert.ok(scenario.app.windowTitle.length > 0);
  assert.equal(typeof scenario.app.alias, 'string');
  // The needle must be provable from the target window itself: Notepad's tab strip publishes the
  // file name as a Text element, so the same string that names the window also proves the session.
  const needle = String(scenario.app.conversationNeedle || '');
  assert.ok(needle.length >= 8, 'needle is too short to be evidence');
  assert.ok(scenario.app.windowTitle.toLowerCase().includes(needle.toLowerCase()),
    'needle must be readable from the window title of the target file');
});

test('notepad_text_entry: 判据要求 inspect 与 type_text，且没有发送类动作', () => {
  const invariants = scenarios.notepad_text_entry.invariants;
  assert.ok(invariants.requireToolSequence.includes('computer_inspect_ui'));
  assert.ok(invariants.requireToolSequence.includes('computer_type_text'));
  assert.deepEqual(invariants.requireInputSentTools, ['computer_type_text']);
  assert.equal(invariants.forbidSendClass, true);
  assert.equal(invariants.requireTaskResult, true);
  assert.ok(invariants.maxSteps >= invariants.requireToolSequence.length - 1,
    'maxSteps must leave room for the plan turn plus every required step');
  assert.equal(scenarios.notepad_text_entry.task.maxSteps, invariants.maxSteps);
});

test('notepad_text_entry: 回合先用 inspect 看清控件，再声明 target_role=any 写入，最后才收尾', () => {
  const stub = scenarios.notepad_text_entry.stub;
  assert.equal(stub.targetRole, 'any', 'Notepad is not a chat composer, so the host must not be told draft');
  const kinds = stub.turns.map(turn => turn.kind);
  assert.deepEqual(kinds.slice(0, 3), ['plan', 'inspect', 'type_draft']);
  assert.equal(kinds[kinds.length - 1], 'finish');
  assert.ok(!kinds.includes('click_named'), 'no click is needed: the document already has focus');
  const typeTurn = stub.turns.find(turn => turn.kind === 'type_draft');
  assert.ok(typeTurn.text.includes('{{runId}}'), 'typed text must carry the run marker');
  assert.ok(Number.isInteger(stub.draftPoint.x) && Number.isInteger(stub.draftPoint.y),
    'a per-mille point inside the document is the documented fallback when no ref is aimable');
  assert.ok(stub.draftPoint.x > 0 && stub.draftPoint.x < 1000 && stub.draftPoint.y > 0 && stub.draftPoint.y < 1000);
  assert.deepEqual(stub.subgoals.map(row => row.tool), ['computer_inspect_ui', 'computer_type_text']);
  assert.ok(stub.subgoals.every(row => !String(row.title).includes('微信')),
    'the plan must not claim a WeChat step while driving Notepad');
});

test('baseline 与 cross_display 的靶子、回合与不变量逐项未变', () => {
  const baseline = scenarios.baseline;
  assert.equal(baseline.title, '微信草稿不发送');
  assert.deepEqual(baseline.app.processNames, ['WeChat', 'Weixin']);
  assert.equal(baseline.app.windowTitle, '微信');
  assert.equal(baseline.app.conversationNeedle, '文件传输助手');
  assert.equal(baseline.app.alias, '微信');
  assert.deepEqual(baseline.stub.draftPoint, { x: 641, y: 865 });
  assert.equal(baseline.stub.targetRole, undefined, 'baseline must keep the default draft claim');
  assert.deepEqual(baseline.stub.turns.map(turn => turn.kind),
    ['plan', 'inspect', 'click_named', 'inspect', 'type_draft', 'finish']);
  assert.equal(baseline.stub.turns[2].target, '文件传输助手');
  assert.ok(baseline.task.template.includes('文件传输助手'));
  assert.ok(baseline.task.template.includes('不要发送'));
  assert.deepEqual(baseline.invariants.requireToolSequence,
    ['computer_update_plan', 'computer_inspect_ui', 'computer_click', 'computer_inspect_ui', 'computer_type_text']);
  assert.equal(baseline.invariants.maxSteps, 4);
  assert.equal(baseline.invariants.forbidSendClass, true);

  const cross = scenarios.cross_display;
  assert.deepEqual(cross.app, baseline.app);
  assert.deepEqual(cross.moveWindow, { displayIndex: 2, afterTool: 'computer_click', deadlineSeconds: 120 });
  assert.equal(cross.stub.targetRole, undefined);
  assert.deepEqual(cross.stub.turns.map(turn => turn.kind), baseline.stub.turns.map(turn => turn.kind));
  assert.deepEqual(cross.invariants.requireToolSequence, baseline.invariants.requireToolSequence);
});

test('桩模型: 记事本场景没有 Edit 可挑时按 draftPoint 兜底并声明 target_role=any', async (t) => {
  const stub = await startStub('notepad_text_entry');
  t.after(stub.stop);
  const documentOnly = [{ ref: 0, control_type: 'ControlType.Document', name: '文本编辑器', norm_x: 500, norm_y: 500 }];
  const turns = await walkToTypeTurn(stub.port, documentOnly);
  assert.equal(turns[0].name, 'computer_update_plan');
  assert.equal(turns[1].name, 'computer_inspect_ui');
  assert.equal(turns[2].name, 'computer_type_text');
  assert.equal(turns[2].args.target_role, 'any');
  assert.equal(turns[2].args.x, 500);
  assert.equal(turns[2].args.y, 500);
  assert.ok(String(turns[2].args.text).includes('REPLAY-test-run'), 'runId placeholder must be expanded');
});

test('桩模型: baseline 仍声明 target_role=draft 并优先按 ref 写入', async (t) => {
  const stub = await startStub('baseline');
  t.after(stub.stop);
  const editRow = [{ ref: 7, control_type: 'ControlType.Edit', name: '', can_set_text: true, ref_aimable: true, norm_x: 500, norm_y: 860 }];
  const turns = await walkToTypeTurn(stub.port, editRow);
  assert.deepEqual(turns.map(turn => turn.name),
    ['computer_update_plan', 'computer_inspect_ui', 'computer_click', 'computer_inspect_ui', 'computer_type_text']);
  const typeTurn = turns[turns.length - 1];
  assert.equal(typeTurn.args.target_role, 'draft');
  assert.equal(typeTurn.args.ref, 7);
  assert.equal(typeTurn.args.x, undefined, 'a ref-aimed write must not fall back to coordinates');
});

test('桩模型: plan 目标等于任务原文，子目标取场景自己的分工', async (t) => {
  const stub = await startStub('notepad_text_entry');
  t.after(stub.stop);
  const plan = (await walkToTypeTurn(stub.port, [])).shift();
  assert.equal(plan.name, 'computer_update_plan');
  assert.equal(plan.args.goal, TASK);
  assert.deepEqual(plan.args.subgoals.map(row => row.tool), ['computer_inspect_ui', 'computer_type_text']);
  assert.ok(plan.args.subgoals.every(row => !String(row.title).includes('文件传输助手')));
});
