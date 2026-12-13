'use strict';
// Pins the lease-rebuild replay scenario: the probe target has to be reachable through the same
// discover -> window-check -> drive path, and the turn list has to leave a window wide enough for the
// host to pause on window_refresh, adopt the rebuilt HWND and still reach a real input.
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
const NAME = 'lease_window_rebuild';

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
const TASK = '把这一行写进探针草稿框：REPLAY-{{runId}} 测试用文本';
async function startStub() {
  const port = await freePort();
  const child = spawn(process.execPath, [STUB_PATH, '--port', String(port), '--scenario', NAME,
    '--run-id', 'test-run', '--task-base64', Buffer.from(TASK, 'utf8').toString('base64')],
  { stdio: ['ignore', 'pipe', 'pipe'] });
  const health = await waitHealthy(port, 10000);
  assert.ok(health, 'stub did not start for ' + NAME);
  return { port, stop: () => { try { child.kill(); } catch { /* already gone */ } } };
}
const FULL_TOOLS = ['computer_update_plan', 'computer_inspect_ui', 'computer_type_text', 'computer_click'];
// engine/core/computer_assist_agent.py:331 RESUME_GATE_TOOLS：暂停恢复后的第一轮只开这两个。
const GATE_TOOLS = ['computer_inspect_ui', 'computer_update_plan'];
function body(toolResult, offered, rawContent) {
  const messages = [{ role: 'user', content: [{ type: 'text', text: TASK }] }];
  const parsed = Array.isArray(toolResult) ? { ok: true, elements: toolResult } : toolResult;
  messages.push({ role: 'tool', content: typeof rawContent === 'string' ? rawContent : JSON.stringify(parsed) });
  return {
    model: 'stub',
    messages,
    tools: (offered || FULL_TOOLS)
      .map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } }))
  };
}
async function emitTurn(port, toolResultElements, offered, rawContent) {
  const response = await fetch('http://127.0.0.1:' + port + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body(toolResultElements, offered, rawContent))
  });
  const json = await response.json();
  const call = json.choices[0].message.tool_calls && json.choices[0].message.tool_calls[0];
  if (!call) return { name: null, args: null, text: json.choices[0].message.content };
  return { name: call.function.name, args: JSON.parse(call.function.arguments) };
}
async function walkToTypeTurn(port, elements) {
  const expected = scenarios[NAME].stub.turns;
  const seen = [];
  for (let index = 0; index < expected.length; index += 1) {
    const turn = await emitTurn(port, elements);
    seen.push(turn);
    if (expected[index].kind === 'type_draft') break;
  }
  return seen;
}

test('lease_window_rebuild: 靶子能被 discover 与 wechat-check 两层同时认出来', () => {
  const scenario = scenarios[NAME];
  assert.ok(scenario, NAME + ' scenario is missing');
  assert.equal(scenario.id, NAME);
  // 探针进程名必须同时满足 Get-Process -Name（wechat-check 侧）与 computerV2Discover 的 name 过滤。
  assert.deepEqual(scenario.app.processNames, ['lease-probe']);
  assert.equal(scenario.app.windowTitle, 'whale-lease-probe',
    'the probe names both its windows identically, so sameWindowTitle keeps matching after the rebuild');
  assert.equal(typeof scenario.app.alias, 'string');
  const needle = String(scenario.app.conversationNeedle || '');
  assert.ok(needle.length >= 8, 'needle is too short to be evidence');
  assert.ok(scenario.app.windowTitle.toLowerCase().includes(needle.toLowerCase()),
    'needle must be readable from the target window title');
});

test('lease_window_rebuild: 判据要求 inspect 与 type_text，且没有发送类动作', () => {
  const scenario = scenarios[NAME];
  const invariants = scenario.invariants;
  assert.ok(invariants.requireToolSequence.includes('computer_inspect_ui'));
  assert.ok(invariants.requireToolSequence.includes('computer_type_text'));
  assert.deepEqual(invariants.requireInputSentTools, ['computer_type_text']);
  assert.equal(invariants.forbidSendClass, true);
  assert.equal(invariants.requireTaskResult, true);
  assert.equal(scenario.task.maxSteps, invariants.maxSteps);
  assert.equal(invariants.maxSteps, 8);
  assert.equal(scenario.task.maxDurationSeconds, 150,
    'the pause + adopt + fresh inspection needs more wall clock than the notepad scenario');
  assert.ok(String(scenario.task.template).includes('{{runId}}'));
});

test('lease_window_rebuild: 停顿落在首条 tool_result 之后，且不撞引擎的三连读闸门', () => {
  const stub = scenarios[NAME].stub;
  assert.equal(stub.targetRole, 'any', 'the probe draft box is an ordinary Edit, not a chat composer');
  const kinds = stub.turns.map(turn => turn.kind);
  assert.deepEqual(kinds, ['plan', 'inspect', 'type_draft', 'finish']);
  assert.ok(!kinds.includes('click_named'), 'no click is needed: the probe draft box already has focus');
  // engine/test_computer_task_state.py:121（三次同样的读就 no_progress，换 generation 才清零）决定了上限：
  // 重建发生在第一条 tool_result 之后（第一次读已经发生），重建后只允许再一次读就得走到写入。
  assert.equal(kinds.filter(kind => kind === 'inspect').length, 1,
    'only the pre-rebuild read is scripted: the post-adopt re-read is one the host demands, answered inside the write turn');
  const typeIndex = kinds.indexOf('type_draft');
  assert.equal(stub.turns[typeIndex].delayMs, 3000,
    'the parked turn must sit right after the first tool_result so the host adopts the new HWND with no tool in flight');
  assert.equal(stub.turns[typeIndex].reinspectOnRefund, true,
    'computer-lease-rebuild.js:251 sets requiresFreshInputInspection, so the first write can only come back as fresh_inspection_required: stepConsumed stays false');
  assert.ok(stub.turns.filter(turn => turn.delayMs).length === 1,
    'exactly one parked turn keeps the rest of the script timing-identical to the notepad scenario');
  const stepTurns = kinds.filter(kind => kind !== 'finish').length;
  assert.ok(scenarios[NAME].invariants.maxSteps >= stepTurns,
    'maxSteps must cover every counted step so the rebuild pause cannot exhaust the budget');
  const typeTurn = stub.turns.find(turn => turn.kind === 'type_draft');
  assert.ok(typeTurn.text.includes('{{runId}}'), 'typed text must carry the run marker');
  assert.ok(Number.isInteger(stub.draftPoint.x) && Number.isInteger(stub.draftPoint.y));
  assert.ok(stub.draftPoint.x > 0 && stub.draftPoint.x < 1000 && stub.draftPoint.y > 0 && stub.draftPoint.y < 1000);
  assert.deepEqual(stub.subgoals.map(row => row.tool), ['computer_inspect_ui', 'computer_type_text']);
  assert.ok(stub.subgoals.every(row => !String(row.title).includes('微信')));
});

test('lease_window_rebuild: 桩模型按 Edit + target_role=any 写入，runId 占位已展开', async (t) => {
  const stub = await startStub();
  t.after(stub.stop);
  const editRow = [{ ref: 11, control_type: 'ControlType.Edit', name: '草稿', can_set_text: true, ref_aimable: true, norm_x: 400, norm_y: 400 }];
  const turns = await walkToTypeTurn(stub.port, editRow);
  assert.equal(turns[0].name, 'computer_update_plan');
  assert.ok(turns.slice(1, -1).every(turn => turn.name === 'computer_inspect_ui'));
  const typeTurn = turns[turns.length - 1];
  assert.equal(typeTurn.name, 'computer_type_text');
  assert.equal(typeTurn.args.target_role, 'any');
  assert.equal(typeTurn.args.ref, 11);
  assert.ok(String(typeTurn.args.text).includes('REPLAY-test-run'), 'runId placeholder must be expanded');
});

test('lease_window_rebuild: 重建后的 fresh_inspection_required 只退回一步，桩补一条只读观察再打字', async (t) => {
  const stub = await startStub();
  t.after(stub.stop);
  const editRow = [{ ref: 12, control_type: 'ControlType.Edit', name: '草稿', can_set_text: true, ref_aimable: true, norm_x: 400, norm_y: 400 }];
  assert.equal((await emitTurn(stub.port, editRow)).name, 'computer_update_plan');
  assert.equal((await emitTurn(stub.port, { ok: true, stepConsumed: true })).name, 'computer_inspect_ui');
  const firstWrite = await emitTurn(stub.port, { ok: true, stepConsumed: true, elements: editRow });
  assert.equal(firstWrite.name, 'computer_type_text');
  const refused = await emitTurn(stub.port, { ok: false, status: 'fresh_inspection_required', stepConsumed: false });
  assert.equal(refused.name, 'computer_inspect_ui',
    'the refunded write must not be re-sent blind: the host asked for a fresh look at the rebuilt window first');
  const secondWrite = await emitTurn(stub.port, { ok: true, stepConsumed: true, elements: editRow });
  assert.equal(secondWrite.name, 'computer_type_text', 'the same scripted turn writes again once the inspection cleared the flag');
  assert.equal(secondWrite.args.target_role, 'any');
  assert.ok(String(secondWrite.args.text).includes('REPLAY-test-run'));
});

test('lease_window_rebuild: 恢复闸门窄清单下桩补一次只读观察，不把旧回执当写入成功', async (t) => {
  const stub = await startStub();
  t.after(stub.stop);
  const editRow = [{ ref: 13, control_type: 'ControlType.Edit', name: '草稿', can_set_text: true, ref_aimable: true, norm_x: 400, norm_y: 400 }];
  assert.equal((await emitTurn(stub.port, editRow)).name, 'computer_update_plan');
  assert.equal((await emitTurn(stub.port, { ok: true, stepConsumed: true })).name, 'computer_inspect_ui');
  assert.equal((await emitTurn(stub.port, { ok: true, stepConsumed: true, elements: editRow })).name, 'computer_type_text');
  // 3 秒停顿里主机 pause → adopt：写入被引擎整个丢掉，重问时只提供 inspect_ui + 计划工具，
  // 而 transcript 里最后一条 tool 回执仍然是写入之前那次 inspect（ok:true）。
  const gated = await emitTurn(stub.port, { ok: true, stepConsumed: true, elements: editRow }, GATE_TOOLS);
  assert.equal(gated.name, 'computer_inspect_ui',
    'a request that does not offer computer_type_text cannot be an ack for the write; observe again');
  const writeAgain = await emitTurn(stub.port, { ok: true, stepConsumed: true, elements: editRow });
  assert.equal(writeAgain.name, 'computer_type_text', 'the action turn comes back once the host re-opens the tools');
  assert.ok(String(writeAgain.args.text).includes('REPLAY-test-run'));
});

test('lease_window_rebuild: 回执 JSON 被引擎追了一行提示也照样认成退回', async (t) => {
  const stub = await startStub();
  t.after(stub.stop);
  const editRow = [{ ref: 14, control_type: 'ControlType.Edit', name: '草稿', can_set_text: true, ref_aimable: true, norm_x: 400, norm_y: 400 }];
  assert.equal((await emitTurn(stub.port, editRow)).name, 'computer_update_plan');
  assert.equal((await emitTurn(stub.port, { ok: true, stepConsumed: true })).name, 'computer_inspect_ui');
  assert.equal((await emitTurn(stub.port, { ok: true, stepConsumed: true, elements: editRow })).name, 'computer_type_text');
  // engine/core/computer_assist_agent.py:428-430 会把提示行追在回执 JSON 后面；整条 JSON.parse 会失败。
  const noted = await emitTurn(stub.port, null, null,
    '{"ok":false,"status":"fresh_inspection_required","stepConsumed":false}\n这一步没有执行，也没有消耗步骤。');
  assert.equal(noted.name, 'computer_inspect_ui',
    'a receipt followed by an engine note is still a refund, not an unknown failure that ends the run');
});

test('三个既有场景的靶子与回合逐项未变', () => {
  assert.equal(table.version, 1);
  for (const known of ['baseline', 'cross_display', 'notepad_text_entry', NAME]) {
    assert.ok(scenarios[known], '场景表里少了 ' + known + ' 这一条');
  }
  assert.deepEqual(scenarios.baseline.app.processNames, ['WeChat', 'Weixin']);
  assert.deepEqual(scenarios.cross_display.stub.turns.map(turn => turn.kind),
    ['plan', 'inspect', 'click_named', 'inspect', 'type_draft', 'finish']);
  assert.deepEqual(scenarios.notepad_text_entry.stub.turns.map(turn => turn.kind),
    ['plan', 'inspect', 'type_draft', 'finish']);
  assert.equal(scenarios.notepad_text_entry.task.maxSteps, 4);
  assert.equal(scenarios.notepad_text_entry.stub.targetRole, 'any');
});
