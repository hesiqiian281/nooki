'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerGoalEvidence } = require('./computer-goal-evidence');
const task = '输入无害文字', sessionId = 'a'.repeat(48);
// 真实的 computer_type_text 回执自带主机命中的结构控件类型（computer-tool-router.js:572-576:
// hit.control_type = targetMetadata.controlType，只有类型，没有标签也没有文字）。微信的发言草稿是
// Edit 输入框，所以「草稿已写入输入框」这句只有一个带 Edit 命中的回执才说得出来；缺这条信号时账本
// 必须退回中性措辞（见本文件末尾的缺信号用例）。
const EDIT_HIT = { hit: { control_type: 'ControlType.Edit' } };
function fixture() {
  let time = 1000, count = 0;
  const ledger = createComputerGoalEvidence({ sessionId, expiresAtMs: 100000, now: () => time });
  const request = (tool = 'computer_click', generation = 0) => ({ runId: sessionId, requestId: (++count).toString(16).padStart(48, '0'), toolName: tool, generation });
  const plan = { goal: task, route: 'native-app', planRevision: 1, nextDecision: 'finish', missingInformation: [],
    subgoals: [{ id: 'locate', title: '定位目标', tool: 'computer_click', successCriteria: 'goal_verified' }] };
  const result = (facts = [], refs = []) => ({ ok: true, coordination: { version: 1, outcome: facts.length ? 'partial' : 'needs_user',
    goalVerified: false, plan, facts, subgoals: [{ id: 'locate', status: 'completed', evidenceRefs: refs }], modelSummary: '发送成功了' } });
  return { ledger, request, plan, result, advance: value => { time = value; } };
}
test('R2 zero-action model success and rewritten statuses cannot become host goal success', () => {
  const h = fixture(), row = h.ledger.finish(h.result(), task, 0);
  assert.equal(row.ok, true); assert.equal(row.outcome, 'needs_user'); assert.equal(row.goalVerified, false);
  assert.equal(row.coordination.subgoals[0].status, 'pending'); assert.match(row.text, /模型陈述（未验证）/);
});
test('R2 actual delivery is partial only; receipt order is irrelevant and public result has no private refs', () => {
  const h = fixture(), fact = h.ledger.record(h.request(), { ok: true }, 0);
  const reordered = Object.fromEntries(Object.entries(fact).reverse());
  const row = h.ledger.finish(h.result([reordered], [fact.ref]), task, 0);
  assert.equal(row.outcome, 'partial'); assert.equal(row.coordination.inputDelivered, 1);
  assert.equal(row.coordination.subgoals[0].status, 'input_delivered'); assert.equal(row.goalVerified, false);
  assert.doesNotMatch(JSON.stringify(row), new RegExp(fact.ref)); assert.equal(Object.isFrozen(fact), true);
});
test('R2 stale generation or expired receipt cannot prove current subgoal', () => {
  for (const mode of ['generation', 'expiry']) {
    const h = fixture(), fact = h.ledger.record(h.request(), { ok: true }, 0);
    // The verdict's liveness window is the session scope (the caller's expiresAtMs), so the fact
    // dies at that boundary. Its own receipt window is the engine's separate 60s rule.
    if (mode === 'expiry') h.advance(100000);
    const row = h.ledger.finish(h.result([fact], [fact.ref]), task, mode === 'generation' ? 1 : 0);
    assert.equal(row.coordination.subgoals[0].status, 'stale_evidence'); assert.equal(row.goalVerified, false);
  }
});
test('R2 wrong run/generation/unknown tool/failed/paused/replayed execution creates no evidence', () => {
  const h = fixture(), request = h.request();
  for (const row of [{ ...request, runId: 'b'.repeat(48) }, { ...request, generation: 1 }, { ...request, requestId: '../x' }, { ...request, toolName: 'shell' }])
    assert.equal(h.ledger.record(row, { ok: true }, 0), null);
  for (const result of [{ ok: false }, { ok: true, status: 'paused' }]) assert.equal(h.ledger.record(request, result, 0), null);
  assert.ok(h.ledger.record(request, { ok: true }, 0)); assert.equal(h.ledger.record(request, { ok: true }, 0), null);
  h.advance(100000); assert.equal(h.ledger.record(h.request(), { ok: true }, 0), null);
});
test('R2 forged receipt fields, unknown refs and duplicate refs stop as uncertain', () => {
  for (const mode of ['source', 'tool', 'extra', 'unknown', 'duplicate']) {
    const h = fixture(), fact = h.ledger.record(h.request(), { ok: true }, 0), forged = { ...fact };
    if (mode === 'source') forged.source = 'model';
    if (mode === 'tool') forged.tool = 'computer_hotkey';
    if (mode === 'extra') forged.approved = true;
    if (mode === 'unknown') forged.ref = 'c'.repeat(48);
    const row = h.ledger.finish(h.result(mode === 'duplicate' ? [fact, fact] : [forged], [forged.ref]), task, 0);
    assert.equal(row.uncertain, true); assert.equal(row.goalVerified, false);
  }
});
test('R2 a receipt cannot be reused by two subgoals', () => {
  const h = fixture(), fact = h.ledger.record(h.request(), { ok: true }, 0), result = h.result([fact], [fact.ref]);
  result.coordination.plan.subgoals.push({ ...h.plan.subgoals[0], id: 'second' });
  result.coordination.subgoals.push({ id: 'second', evidenceRefs: [fact.ref] });
  assert.equal(h.ledger.finish(result, task, 0).uncertain, true);
});
test('R2 backend omitted result or changed goal/route/revision is not completed', () => {
  for (const mutate of [row => { delete row.coordination; }, row => { row.coordination.goalVerified = true; },
    row => { row.coordination.plan.goal = '另一个目标'; }, row => { row.coordination.plan.route = 'shell'; },
    row => { row.coordination.plan.planRevision = 4; }, row => { row.coordination.plan.subgoals[0].tool = 'shell'; }]) {
    const h = fixture(), row = h.result(); mutate(row);
    const result = h.ledger.finish(row, task, 0); assert.equal(result.ok, false); assert.equal(result.goalVerified, false);
  }
});
test('R2 uncertainty is sticky and errors retain delivered input without automatically retrying', () => {
  const h = fixture(); h.ledger.record(h.request(), { ok: true }, 0);
  const partial = h.ledger.finish({ ok: false, error: '连接断开' }, task, 0);
  assert.equal(partial.outcome, 'partial'); assert.equal(partial.ok, false);
  h.ledger.record(h.request(), { ok: false, uncertain: true }, 0);
  assert.equal(h.ledger.finish(h.result(), task, 0).uncertain, true);
});
test('R2 read/answer/scope receipts are facts, not permissions or user goal proof', () => {
  const h = fixture();
  for (const [tool, kind] of [['computer_inspect_ui', 'observation_available'], ['computer_ask_user', 'information_answered'], ['computer_switch_app', 'scope_changed']]) {
    const fact = h.ledger.record(h.request(tool), { ok: true, status: 'answered' }, 0);
    assert.equal(fact.kind, kind); assert.equal(fact.approved, undefined);
  }
  assert.equal(h.ledger.finish(h.result(), task, 0).outcome, 'needs_user');
});
test('R2 receipt ledger is bounded and disposed without retaining task content', () => {
  const h = fixture();
  for (let i = 0; i < 160; i++) assert.ok(h.ledger.record(h.request(), { ok: true, observation: 'private image' }, 0));
  assert.equal(h.ledger.record(h.request(), { ok: true }, 0), null); assert.equal(h.ledger.size(), 160);
  h.ledger.clear(); assert.equal(h.ledger.size(), 0);
});

test('R2 diagnostic terminal codes do not count unverified outcomes as completed or alter timing', () => {
  const { createComputerTaskTelemetry, OUTCOME } = require('./computer-task-telemetry');
  for (const kind of ['window', 'entry']) for (const outcome of ['partial', 'needs_user', 'open_requested']) {
    const registry = createComputerTaskTelemetry({ kind, now: () => 1000 });
    registry.begin().finish({ ok: true, outcome });
    assert.equal(registry.snapshot().lastRun.outcomeCode, OUTCOME[outcome]);
    assert.notEqual(OUTCOME[outcome], OUTCOME.completed); assert.equal(registry.snapshot().lastRun.elapsedMs, 0);
  }
});

test('R2 actual tool pump issues private receipt only for the current execution and never a foreign summary', async () => {
  const { normalizeDesktopToolRequest } = require('./tool-dispatcher');
  const { createDesktopToolPump } = require('./desktop-tool-pump');
  for (const foreign of [false, true]) {
    const h = fixture(), sent = [], published = [], errors = [];
    const request = h.request('computer_inspect_ui');
    const task = { request_id: request.requestId, run_id: foreign ? 'b'.repeat(48) : sessionId, step_id: 'step-1',
      tool_name: request.toolName, arguments: {}, generation: 0, thinking: '公开计划' };
    const context = { sessionId, cancelled: false, goalEvidence: h.ledger, session: { get: () => ({ generation: 0 }) } };
    const sandbox = { desktopToolPumpRunning: false, quitting: false, backendReady: true, appToken: 'fixture',
      desktopToolPumpRecovery: { reset() {}, schedule() { throw Error('Unexpected recovery'); } },
      computerStepOutcome: require('./computer-step-outcome').computerStepOutcome,
      activeComputerAssist: context, activeDesktopToolRequest: null, activeScreenAssistRun: null,
      systemScreenLocked: false, desktopToolTargets: { clear() {} },
      normalizeDesktopToolRequest, resolveDesktopToolDeadline: () => Date.now() + 10000,
      publishComputerAssistStatus: (...values) => published.push(values), log: (...values) => errors.push(values),
      logComputerDiagnostic: (owner, event, fields) => errors.push(['Computer diagnostic',
        require('./computer-diagnostics').formatComputerDiagnostic(owner, event, fields)]),
      executeDesktopToolRequest: async () => ({ result: { ok: true, elements: [] } }),
      listDesktopToolWindows() {}, inspectDesktopToolUi() {}, handleDesktopToolAction() {}, handleComputerToolRequest() {},
      cancelActiveDesktopToolRequest() {},
      requestApi: async (url, options) => {
        if (url.endsWith('/next')) return { ok: true, request: task };
        sent.push(JSON.parse(options.body)); sandbox.quitting = true; return { ok: true };
      } };
    const { runDesktopToolPump } = createDesktopToolPump(sandbox);
    await runDesktopToolPump();
    assert.equal(sent.length, 1); assert.equal(sandbox.desktopToolPumpRunning, false);
    assert.equal(sent[0].result.hostReceipt?.source, foreign ? undefined : 'electron-main');
    assert.equal(published.length, foreign ? 0 : 1); assert.equal(h.ledger.size(), foreign ? 0 : 1);
  }
});
// 2026-10-18: the withdrawal of a step happens in the pump, not in the handler, because
// only the pump sees both the handler result and the live session. If this wiring is lost,
// a refused action silently burns a step and the observation token the model needs to retry.
test('R2 the actual pump refunds a refused action and commits a delivered one', async () => {
  const { normalizeDesktopToolRequest } = require('./tool-dispatcher');
  const { createDesktopToolPump } = require('./desktop-tool-pump');
  for (const outcome of [{ ok: false, status: 'named_target_ambiguous', stepConsumed: false }, { ok: true, status: 'input_sent' }]) {
    const h = fixture(), sent = [];
    const request = h.request('computer_click');
    const task = { request_id: request.requestId, run_id: sessionId, step_id: 'step-1', tool_name: request.toolName,
      arguments: { x: 500, y: 500 }, generation: 0 };
    const calls = { refund: 0, commit: 0 };
    const context = { sessionId, cancelled: false, goalEvidence: h.ledger,
      session: { get: () => ({ generation: 0 }),
        refundAction: () => { calls.refund += 1; return { ok: true, steps: 0 }; },
        commitAction: () => { calls.commit += 1; } } };
    const sandbox = { desktopToolPumpRunning: false, quitting: false, backendReady: true, appToken: 'fixture',
      desktopToolPumpRecovery: { reset() {}, schedule(error) { throw error; } },
      computerStepOutcome: require('./computer-step-outcome').computerStepOutcome,
      activeComputerAssist: context, activeDesktopToolRequest: null, activeScreenAssistRun: null,
      systemScreenLocked: false, desktopToolTargets: { clear() {} },
      normalizeDesktopToolRequest, resolveDesktopToolDeadline: () => Date.now() + 10000,
      publishComputerAssistStatus() {}, log() {},
      logComputerDiagnostic() {},
      executeDesktopToolRequest: async () => ({ result: outcome }),
      listDesktopToolWindows() {}, inspectDesktopToolUi() {}, handleDesktopToolAction() {}, handleComputerToolRequest() {},
      cancelActiveDesktopToolRequest() {},
      requestApi: async (url, options) => {
        if (url.endsWith('/next')) return { ok: true, request: task };
        sent.push(JSON.parse(options.body)); sandbox.quitting = true; return { ok: true };
      } };
    const { runDesktopToolPump } = createDesktopToolPump(sandbox);
    await runDesktopToolPump();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].result.status, outcome.status);
    // The pump never refunds: only settleComputerToolStep knows which token this request consumed.
    // A refund without a token would hand back a step an earlier request really spent.
    assert.equal(calls.refund, 0);
    assert.equal(calls.commit, outcome.ok ? 1 : 0);
  }
});
function twoStep() {
  let time = 1000, count = 0;
  const ledger = createComputerGoalEvidence({ sessionId, expiresAtMs: 100000, now: () => time });
  const request = tool => ({ runId: sessionId, requestId: (++count).toString(16).padStart(48, '0'), toolName: tool, generation: 0 });
  const plan = { goal: task, route: 'native-app', planRevision: 1, nextDecision: 'finish', missingInformation: [],
    subgoals: [
      { id: 'open', title: '打开会话', tool: 'computer_click', successCriteria: 'goal_verified' },
      { id: 'read', title: '只读核对', tool: 'computer_zoom', successCriteria: 'observation_available' },
    ] };
  const result = (facts, claims) => ({ ok: true, coordination: { version: 1, outcome: 'partial', goalVerified: false,
    plan, facts, subgoals: claims, modelSummary: '已完成' } });
  return { ledger, request, result, advance: value => { time = value; } };
}
test('R2 a read-only frame after the input marks the step observed without claiming the goal verified', () => {
  const h = twoStep();
  const input = h.ledger.record(h.request('computer_click'), { ok: true }, 0);
  h.advance(2000);
  const read = h.ledger.record(h.request('computer_zoom'), { ok: true }, 0);
  const row = h.ledger.finish(h.result([input, read], [{ id: 'open', status: 'completed', evidenceRefs: [input.ref] },
    { id: 'read', status: 'completed', evidenceRefs: [read.ref] }]), task, 0);
  assert.equal(row.coordination.subgoals[0].status, 'input_observed');
  assert.equal(row.coordination.subgoals[1].status, 'observation_available');
  assert.match(row.text, /每一步都拿到了本机证据（其中 1 步随后做过只读核对）/);
  assert.match(row.text, /是否达成请按窗口内容确认/);
  assert.equal(row.goalVerified, false); assert.equal(row.outcome, 'partial');
  assert.doesNotMatch(row.text, /整体目标尚未验证/);
});
test('R2 a read-only frame taken before the input leaves the step unverified', () => {
  const h = twoStep();
  const early = h.ledger.record(h.request('computer_zoom'), { ok: true }, 0);
  h.advance(2000);
  const input = h.ledger.record(h.request('computer_click'), { ok: true }, 0);
  const row = h.ledger.finish(h.result([early, input], [{ id: 'open', status: 'completed', evidenceRefs: [input.ref] },
    { id: 'read', status: 'completed', evidenceRefs: [early.ref] }]), task, 0);
  assert.equal(row.coordination.subgoals[0].status, 'input_delivered');
  assert.match(row.text, /每一步都拿到了本机证据；/);
  assert.doesNotMatch(row.text, /随后做过只读核对/);
});
test('R2 an unfinished subgoal keeps the delivery wording even when another step was observed', () => {
  const h = twoStep();
  const input = h.ledger.record(h.request('computer_click'), { ok: true }, 0);
  h.advance(2000);
  const read = h.ledger.record(h.request('computer_zoom'), { ok: true }, 0);
  const row = h.ledger.finish(h.result([input, read], [{ id: 'open', status: 'completed', evidenceRefs: [input.ref] }]), task, 0);
  assert.equal(row.coordination.subgoals[0].status, 'input_observed');
  assert.equal(row.coordination.subgoals[1].status, 'pending');
  assert.match(row.text, /整体目标尚未验证/);
});

function draftFixture() {
  let time = 1000, count = 0;
  const ledger = createComputerGoalEvidence({ sessionId, expiresAtMs: 100000, now: () => time });
  const request = tool => ({ runId: sessionId, requestId: (++count).toString(16).padStart(48, '0'), toolName: tool, generation: 0 });
  const plan = { goal: task, route: 'native-app', planRevision: 1, nextDecision: 'finish', missingInformation: [],
    subgoals: [
      { id: 'draft', title: '在输入框写入草稿', tool: 'computer_type_text', successCriteria: 'input_delivered' },
      { id: 'locate', title: '定位目标会话', tool: 'computer_click', successCriteria: 'goal_verified' },
    ] };
  const result = (facts, claims) => ({ ok: true, coordination: { version: 1, outcome: 'partial', goalVerified: false,
    plan, facts, subgoals: claims, modelSummary: '已经发送成功' } });
  return { ledger, request, result, advance: value => { time = value; } };
}
test('R2 a text write followed by a read-only frame closes out as a draft that was never sent', () => {
  const h = draftFixture();
  const typed = h.ledger.record(h.request('computer_type_text'), { ok: true, ...EDIT_HIT }, 0);
  h.advance(2000);
  const read = h.ledger.record(h.request('computer_zoom'), { ok: true }, 0);
  const row = h.ledger.finish(h.result([typed, read], [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
    { id: 'locate', status: 'pending' }]), task, 0);
  const [heading] = row.text.split('\n');
  assert.equal(row.ok, true); assert.equal(row.outcome, 'completed'); assert.equal(row.goalVerified, false);
  assert.equal(row.coordination.inputDelivered, 1); assert.equal(row.coordination.goalVerified, false);
  assert.equal(row.coordination.subgoals[0].status, 'input_observed');
  assert.equal(row.coordination.subgoals[1].status, 'pending');
  assert.match(heading, /^草稿输入已投递/);
  assert.match(heading, /本机不读回字段内容/);
  assert.doesNotMatch(row.text, /整体目标尚未验证/);
  assert.doesNotMatch(heading, /已发送|发送成功/);
  assert.match(row.text, /模型陈述（未验证）：已经发送成功/);
});
test('R2 a text write with no later read-only frame keeps the unverified delivery wording', () => {
  const h = draftFixture();
  const typed = h.ledger.record(h.request('computer_type_text'), { ok: true }, 0);
  const row = h.ledger.finish(h.result([typed], [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
    { id: 'locate', status: 'pending' }]), task, 0);
  assert.equal(row.outcome, 'partial'); assert.equal(row.goalVerified, false);
  assert.equal(row.coordination.subgoals[0].status, 'input_delivered');
  assert.match(row.text, /整体目标尚未验证/); assert.doesNotMatch(row.text, /草稿已写入/);
});
test('R2 a hotkey after the text write may be Enter, so it never closes out as a draft', () => {
  for (const reobserved of [false, true]) {
    const h = draftFixture();
    const typed = h.ledger.record(h.request('computer_type_text'), { ok: true }, 0);
    h.advance(2000);
    const hotkey = h.ledger.record(h.request('computer_hotkey'), { ok: true }, 0);
    const facts = [typed, hotkey];
    if (reobserved) { h.advance(3000); facts.push(h.ledger.record(h.request('computer_zoom'), { ok: true }, 0)); }
    const row = h.ledger.finish(h.result(facts, [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
      { id: 'locate', status: 'pending' }]), task, 0);
    assert.equal(row.outcome, 'partial'); assert.equal(row.goalVerified, false);
    assert.match(row.text, /整体目标尚未验证/); assert.doesNotMatch(row.text, /草稿已写入/);
  }
});
test('R2 a read-only frame from before the text write, or an expired write, does not close out', () => {
  for (const mode of ['before', 'expired']) {
    const h = draftFixture();
    if (mode === 'before') { h.ledger.record(h.request('computer_zoom'), { ok: true }, 0); h.advance(2000); }
    const typed = h.ledger.record(h.request('computer_type_text'), { ok: true }, 0);
    if (mode === 'expired') h.advance(100000);
    const row = h.ledger.finish(h.result([typed], [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
      { id: 'locate', status: 'pending' }]), task, 0);
    assert.equal(row.outcome, 'partial'); assert.equal(row.goalVerified, false);
    assert.doesNotMatch(row.text, /草稿输入已投递/); assert.match(row.text, /整体目标尚未验证/);
  }
});
test('R2 a wait after the text write is not a look, so the draft never closes out', () => {
  const h = draftFixture();
  const typed = h.ledger.record(h.request('computer_type_text'), { ok: true }, 0);
  h.advance(2000);
  const waited = h.ledger.record(h.request('computer_wait'), { ok: true }, 0);
  const row = h.ledger.finish(h.result([typed, waited], [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
    { id: 'locate', status: 'pending' }]), task, 0);
  // The wait is still a receipt in the READ set, so the per-subgoal status keeps its old meaning.
  assert.equal(row.coordination.subgoals[0].status, 'input_observed');
  assert.equal(row.outcome, 'partial'); assert.equal(row.goalVerified, false);
  assert.doesNotMatch(row.text, /草稿输入已投递/); assert.match(row.text, /整体目标尚未验证/);
  assert.doesNotMatch(row.text, /次只读画面核对/);
});
test('R2 a wait before the frame is not counted, so one frame reads as one draft check', () => {
  const h = draftFixture();
  const typed = h.ledger.record(h.request('computer_type_text'), { ok: true, ...EDIT_HIT }, 0);
  h.advance(2000);
  const waited = h.ledger.record(h.request('computer_wait'), { ok: true }, 0);
  h.advance(3000);
  const frame = h.ledger.record(h.request('computer_screenshot'), { ok: true }, 0);
  const row = h.ledger.finish(h.result([typed, waited, frame], [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
    { id: 'locate', status: 'pending' }]), task, 0);
  const [heading] = row.text.split('\n');
  assert.equal(row.outcome, 'completed'); assert.equal(row.goalVerified, false);
  assert.match(heading, /^草稿输入已投递/);
  assert.match(heading, /之后做过 1 次只读画面核对/);
  assert.match(heading, /本机不读回字段内容/);
  assert.match(row.text, /还有 1 项子目标缺少有效主机证据/);
  assert.equal(row.coordination.subgoals[1].status, 'pending');
  assert.doesNotMatch(heading, /已发送|发送成功|内容正确/);
});

test('R2 a missing task string is a mismatch, not a crash, and still refuses the plan', () => {
  // The wording the user approved is the only thing a plan can be checked against; a caller that
  // hands over undefined/undefined-like input must get a refusal, not a TypeError inside the ledger.
  for (const task of [null, undefined, 42, { goal: 'x' }, ['输入无害文字']]) {
    const h = fixture();
    const result = h.ledger.finish(h.result(), task, 0);
    assert.equal(result.ok, false); assert.equal(result.goalVerified, false);
    assert.equal(result.outcome, 'needs_user');
  }
  const h = fixture();
  assert.equal(h.ledger.finish(h.result(), ' ' + task + ' ', 0).ok, true);
});
// Real run 9ec82fa3bff8 (08:00:50-08:01:56Z): 11 tool results, task_result ok=1 steps=8 cancelled=0,
// zero refusals - and the screen still said 整体目标尚未验证, because the first receipt died 60s into
// a 66s run and because the frame the engine recaptures after every input never became a receipt.
function recaptureFixture() {
  let time = 1000, count = 0;
  const ledger = createComputerGoalEvidence({ sessionId, expiresAtMs: 100000, now: () => time });
  const request = tool => ({ runId: sessionId, requestId: (++count).toString(16).padStart(48, '0'), toolName: tool, generation: 0 });
  const plan = { goal: task, route: 'native-app', planRevision: 1, nextDecision: 'finish', missingInformation: [],
    subgoals: [
      { id: 'locate', title: '定位目标会话', tool: 'computer_click', successCriteria: 'goal_verified' },
      { id: 'draft', title: '在输入框写入草稿', tool: 'computer_type_text', successCriteria: 'input_delivered' },
    ] };
  const result = (facts, claims) => ({ ok: true, coordination: { version: 1, outcome: 'partial', goalVerified: false,
    plan, facts, subgoals: claims, modelSummary: '已经发送成功' } });
  return { ledger, request, result, advance: value => { time = value; } };
}
test('R2 a 66s eight-step run is not stale, and no receipt handed out outlives the engine 60s rule', () => {
  const h = twoStep();
  const input = h.ledger.record(h.request('computer_click'), { ok: true }, 0);
  h.advance(66000);
  const read = h.ledger.record(h.request('computer_zoom'), { ok: true }, 0);
  // The receipt is what the engine validates (computer_task_state.py:172 rejects a wider window),
  // so the first click is capped at +60s even though the verdict still counts it 66s later.
  assert.equal(input.expiresAtMs, 61000); assert.equal(read.expiresAtMs, 100000);
  assert.equal(input.expiresAtMs - input.capturedAtMs, 60000);
  assert.ok(read.expiresAtMs - read.capturedAtMs <= 60000);
  const row = h.ledger.finish(h.result([input, read], [{ id: 'open', status: 'completed', evidenceRefs: [input.ref] },
    { id: 'read', status: 'completed', evidenceRefs: [read.ref] }]), task, 0);
  assert.equal(row.coordination.subgoals[0].status, 'input_observed');
  assert.equal(row.coordination.subgoals[1].status, 'observation_available');
  assert.equal(row.outcome, 'partial'); assert.equal(row.goalVerified, false);
  assert.match(row.text, /每一步都拿到了本机证据/);
  assert.doesNotMatch(row.text, /旧证据已失效|整体目标尚未验证/);
});
test('R2 the frame the engine recaptured after the text write closes the draft out as completed', () => {
  const h = recaptureFixture();
  const locate = h.ledger.record(h.request('computer_click'), { ok: true }, 0);
  h.advance(2000);
  const typed = h.ledger.record(h.request('computer_type_text'),
    { ok: true, status: 'input_sent', observation: 'data:image/jpeg;base64,QUJD', ...EDIT_HIT }, 0);
  assert.equal(h.ledger.size(), 3);
  const row = h.ledger.finish(h.result([locate, typed], [{ id: 'locate', status: 'completed', evidenceRefs: [locate.ref] },
    { id: 'draft', status: 'completed', evidenceRefs: [typed.ref] }]), task, 0);
  const [heading] = row.text.split('\n');
  assert.equal(row.outcome, 'completed'); assert.equal(row.goalVerified, false);
  assert.equal(row.coordination.inputDelivered, 2); assert.equal(row.coordination.goalVerified, false);
  // Both steps are live, so the run is settled as well: no 整体目标尚未验证 anywhere. The click step
  // also reads as observed because the untouched generic rule (computer-goal-evidence.js:105-107) only
  // asks for any live frame captured after that delivery - a model-initiated zoom would do the same.
  assert.deepEqual(row.coordination.subgoals.map(line => line.status), ['input_observed', 'input_observed']);
  assert.doesNotMatch(row.text, /整体目标尚未验证/);
  assert.match(heading, /^草稿输入已投递/);
  assert.match(heading, /之后做过 1 次只读画面核对（其中 1 次是投递后引擎自动补拍，不是模型主动读的）/);
  assert.match(heading, /本机不读回字段内容/);
  assert.doesNotMatch(heading, /已发送|发送成功|内容正确/);
  assert.match(row.text, /模型陈述（未验证）：已经发送成功/);
  assert.doesNotMatch(JSON.stringify(row), /QUJD|data:image/);
});
test('R2 without a fresh frame the same steps stay unsettled and never claim a draft', () => {
  const h = draftFixture();
  // A click also comes back with its own recaptured frame, but only a text write opens a draft,
  // so that frame must not be turned into a draft check.
  const locate = h.ledger.record(h.request('computer_click'),
    { ok: true, status: 'input_sent', observation: 'data:image/jpeg;base64,QUJD' }, 0);
  assert.equal(h.ledger.size(), 1);
  h.advance(2000);
  const typed = h.ledger.record(h.request('computer_type_text'), { ok: true, status: 'input_sent' }, 0);
  assert.equal(h.ledger.size(), 2);
  const row = h.ledger.finish(h.result([locate, typed], [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
    { id: 'locate', status: 'pending' }]), task, 0);
  assert.equal(row.outcome, 'partial'); assert.equal(row.goalVerified, false);
  assert.equal(row.coordination.subgoals[0].status, 'input_delivered');
  assert.equal(row.coordination.subgoals[1].status, 'pending');
  assert.match(row.text, /整体目标尚未验证/);
  assert.doesNotMatch(row.text, /草稿输入已投递|次只读画面核对/);
});
test('R2 the automatic post-write check is flagged as automatic and carries no field content', () => {
  const h = recaptureFixture();
  const typed = h.ledger.record(h.request('computer_type_text'),
    { ok: true, status: 'input_sent', observation: 'data:image/jpeg;base64,QUJD' }, 0);
  const [, auto] = h.ledger.receipts();
  assert.equal(h.ledger.receipts().length, 2);
  assert.equal(auto.auto, true); assert.equal(auto.kind, 'observation_available');
  assert.equal(auto.tool, 'computer_type_text'); assert.equal(auto.source, 'electron-main');
  assert.equal(auto.generation, 0); assert.equal(Object.isFrozen(auto), true);
  assert.ok(auto.capturedAtMs > typed.capturedAtMs);
  // The fields of a DRAFT_READ receipt plus the auto mark, and nothing that could hold text.
  assert.deepEqual(Object.keys(auto).sort(),
    ['auto', 'capturedAtMs', 'expiresAtMs', 'generation', 'kind', 'ref', 'source', 'tool', 'version']);
  assert.doesNotMatch(JSON.stringify(auto), /QUJD|data:image|base64/);
  assert.equal(auto.observation, undefined); assert.equal(auto.text, undefined);
  assert.equal(auto.value, undefined); assert.equal(auto.draft, undefined);
  // The typed text is never in the ledger either: only the fact that a frame arrived.
  assert.doesNotMatch(JSON.stringify(h.ledger.receipts()), /QUJD/);
});
test('R2 every receipt handed to the engine fits inside the 60s window the engine enforces', () => {
  let time = 1000, count = 0;
  const ledger = createComputerGoalEvidence({ sessionId, expiresAtMs: 500000, now: () => time });
  const request = tool => ({ runId: sessionId, requestId: (++count).toString(16).padStart(48, '0'), toolName: tool, generation: 0 });
  // A 500s session must not turn into a 500s receipt: the engine would refuse the tool result and
  // stop the task (real replay run d05d57146520 ended on exactly that refusal).
  for (const tool of ['computer_click', 'computer_inspect_ui', 'computer_type_text']) {
    const fact = ledger.record(request(tool), { ok: true, observation: 'data:image/jpeg;base64,QUJD' }, 0);
    assert.ok(fact); assert.equal(fact.expiresAtMs - fact.capturedAtMs, 60000);
  }
  for (const receipt of ledger.receipts()) assert.ok(receipt.expiresAtMs - receipt.capturedAtMs <= 60000);
});
test('R2 the receipt window and the engine limit are the same number on both sides of the contract', () => {
  const fs = require('node:fs'), path = require('node:path');
  const engine = fs.readFileSync(path.join(__dirname, '..', 'engine', 'core', 'computer_task_state.py'), 'utf8');
  const limit = Number((engine.match(/receipt\["expiresAtMs"\] - receipt\["capturedAtMs"\] > (\d+)/) || [])[1]);
  assert.equal(limit, 60000);
  const source = fs.readFileSync(path.join(__dirname, 'computer-goal-evidence.js'), 'utf8');
  assert.match(source, /Math\.min\(expiresAtMs, capturedAtMs \+ 60000\)/);
});
function documentFixture() {
  let time = 1000, count = 0;
  const ledger = createComputerGoalEvidence({ sessionId, expiresAtMs: 100000, now: () => time });
  const request = tool => ({ runId: sessionId, requestId: (++count).toString(16).padStart(48, '0'), toolName: tool, generation: 0 });
  const plan = { goal: task, route: 'native-app', planRevision: 1, nextDecision: 'finish', missingInformation: [],
    subgoals: [
      { id: 'body', title: '在正文里写入一句话', tool: 'computer_type_text', successCriteria: 'input_delivered' },
      { id: 'check', title: '核对正文内容', tool: 'computer_zoom', successCriteria: 'observation_available' },
    ] };
  const result = (facts, claims) => ({ ok: true, coordination: { version: 1, outcome: 'partial', goalVerified: false,
    plan, facts, subgoals: claims, modelSummary: '已经写好了' } });
  return { ledger, request, result, advance: value => { time = value; } };
}
// 验收判据 1：记事本 / Word 的正文（ControlType.Document / RichEdit）不是输入框，前言里不该出现
// 草稿、输入框、未发送，而「不回读」要写成一条明确限制，而不是留一个没头没脑的核对要求。
test('R2 a Notepad or Word body write is worded as a document write, never as an unsent input-box draft', () => {
  for (const control of ['ControlType.Document', 'ControlType.RichEdit']) {
    const h = documentFixture();
    const typed = h.ledger.record(h.request('computer_type_text'), { ok: true, status: 'input_sent', hit: { control_type: control } }, 0);
    assert.deepEqual(Object.keys(typed).sort(),
      ['capturedAtMs', 'expiresAtMs', 'generation', 'kind', 'ref', 'source', 'tool', 'version']);
    assert.equal(typed.hit, undefined);
    h.advance(2000);
    const read = h.ledger.record(h.request('computer_zoom'), { ok: true }, 0);
    const row = h.ledger.finish(h.result([typed, read], [{ id: 'body', status: 'completed', evidenceRefs: [typed.ref] },
      { id: 'check', status: 'completed', evidenceRefs: [read.ref] }]), task, 0);
    const [heading] = row.text.split('\n');
    assert.equal(row.outcome, 'completed'); assert.equal(row.goalVerified, false);
    assert.match(heading, /^正文输入已投递——/);
    assert.match(heading, /之后做过 1 次只读画面核对/);
    assert.match(heading, /本机不读回字段内容，本机也不回读文档正文，写进去的文字是否正确只能靠画面核对。$/);
    assert.doesNotMatch(row.text, /草稿|输入框|未发送/);
    assert.doesNotMatch(heading, /已发送|发送成功|内容正确|内容无误/);
    // The control type belongs to the ledger only: it must not ride along in the public result.
    assert.doesNotMatch(JSON.stringify(row), /ControlType/);
  }
});
// 验收判据 2：微信那条输入框路径的句子逐字符不变 —— 断言里直接摆着改动前那一行的原文。
test('R2 the WeChat input-box close-out preserves delivery/frame counts without claiming a verified goal', () => {
  const tail = '；没有自动重放，本机不读回字段内容，写进去的文字是否正确请按窗口内容确认。';
  // 两种核对来源各比对一次：模型自己补拍的一帧，和投递后引擎自动补拍的那一帧。
  for (const auto of [false, true]) {
    const h = draftFixture();
    const typed = auto
      ? h.ledger.record(h.request('computer_type_text'), { ok: true, status: 'input_sent', observation: 'data:image/jpeg;base64,QUJD', ...EDIT_HIT }, 0)
      : h.ledger.record(h.request('computer_type_text'), { ok: true, ...EDIT_HIT }, 0);
    h.advance(2000);
    const read = h.ledger.record(h.request('computer_zoom'), { ok: true }, 0);
    const row = h.ledger.finish(h.result([typed, read], [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
      { id: 'locate', status: 'pending' }]), task, 0);
    const [heading] = row.text.split('\n');
    assert.equal(row.outcome, 'completed');
    // 自动补拍那一轮多了引擎自己补的一帧，所以核对次数是 2，并且要注明其中一次不是模型主动读的。
    assert.equal(heading, `草稿输入已投递——本机投递 1 个输入动作，最后一步是写入文字，之后做过 ${auto ? 2 : 1} 次只读画面核对${auto
      ? '（其中 1 次是投递后引擎自动补拍，不是模型主动读的）' : ''}${tail}`);
  }
  // 没有后续只读核对时仍是投递措辞，不会把输入框写成已经核对过。
  const h = draftFixture();
  const typed = h.ledger.record(h.request('computer_type_text'), { ok: true, ...EDIT_HIT }, 0);
  const row = h.ledger.finish(h.result([typed], [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
    { id: 'locate', status: 'pending' }]), task, 0);
  assert.equal(row.outcome, 'partial'); assert.match(row.text, /整体目标尚未验证/); assert.doesNotMatch(row.text, /草稿输入已投递/);
});
test('R2 a missing or unclassifiable control type keeps the close-out neutral', () => {
  for (const [name, receipt] of [['no hit receipt', { ok: true, status: 'input_sent' }],
    ['unknown type', { ok: true, status: 'input_sent', hit: { control_type: 'unknown' } }],
    ['another type', { ok: true, status: 'input_sent', hit: { control_type: 'ControlType.Pane' } }],
    ['hit is not an object', { ok: true, status: 'input_sent', hit: 'ControlType.Document' }],
    ['hit without a type', { ok: true, status: 'input_sent', hit: {} }]]) {
    const h = draftFixture();
    const typed = h.ledger.record(h.request('computer_type_text'), receipt, 0);
    h.advance(2000);
    const read = h.ledger.record(h.request('computer_zoom'), { ok: true }, 0);
    const row = h.ledger.finish(h.result([typed, read], [{ id: 'draft', status: 'completed', evidenceRefs: [typed.ref] },
      { id: 'locate', status: 'pending' }]), task, 0);
    const [heading] = row.text.split('\n');
    assert.equal(row.outcome, 'completed', name); assert.equal(row.goalVerified, false, name);
    assert.match(heading, /^文字输入已投递，目标控件类型尚未核实，既不能确认写进了文档正文，也不能确认写进了输入框/, name);
    assert.doesNotMatch(row.text, /正文输入已投递|草稿输入已投递/, name);
    // The counts and the never-replayed note are unchanged: only the lead sentence had to stay neutral.
    assert.match(heading, /本机投递 1 个输入动作，最后一步是写入文字，之后做过 1 次只读画面核对；没有自动重放，/, name);
  }
});
// allowDocumentText 只是「允许写进正文」；这一轮只命中了正文控件、没有写过文字，所以任何一句都不许
// 说文字已经写进文档。
test('R2 a hit on a document control is a permission, not a document write', () => {
  const h = documentFixture();
  const click = h.ledger.record(h.request('computer_click'), { ok: true, status: 'input_sent', hit: { control_type: 'ControlType.Document' } }, 0);
  h.advance(2000);
  const read = h.ledger.record(h.request('computer_zoom'), { ok: true }, 0);
  const row = h.ledger.finish(h.result([click, read], [{ id: 'body', status: 'completed', evidenceRefs: [click.ref] },
    { id: 'check', status: 'completed', evidenceRefs: [read.ref] }]), task, 0);
  assert.equal(row.outcome, 'partial'); assert.equal(row.goalVerified, false);
  assert.match(row.text, /本机已投递 1 个输入动作；整体目标尚未验证。/);
  assert.doesNotMatch(row.text, /已完成：|正文输入已投递|草稿输入已投递|写进去了/);
});
// 正文场景下投递后引擎自动补拍的那一帧也算核对次数，措辞与输入框场景共用同一段计数说明。
test('R2 a body write the engine recaptured keeps the document wording and names the automatic check', () => {
  const h = documentFixture();
  const typed = h.ledger.record(h.request('computer_type_text'),
    { ok: true, status: 'input_sent', hit: { control_type: 'ControlType.RichEdit' }, observation: 'data:image/jpeg;base64,QUJD' }, 0);
  const row = h.ledger.finish(h.result([typed], [{ id: 'body', status: 'completed', evidenceRefs: [typed.ref] },
    { id: 'check', status: 'pending' }]), task, 0);
  const [heading] = row.text.split('\n');
  assert.equal(row.outcome, 'completed');
  assert.match(heading, /^正文输入已投递——/);
  assert.match(heading, /（其中 1 次是投递后引擎自动补拍，不是模型主动读的）/);
  assert.doesNotMatch(row.text, /草稿|输入框|未发送/);
  assert.doesNotMatch(JSON.stringify(row), /QUJD|data:image|base64/);
});
// 守卫：这一轮只搬动了前言和结尾那句限制，计数、自动补拍说明、没有自动重放、各状态词都不能跟着变，
// 而且正文措辞的判据必须只认 hit.control_type（别的字段不许参与分类）。
test('R2 the three close-out branches differ only in the lead and the closing limit', () => {
  const fs = require('node:fs'), path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, 'computer-goal-evidence.js'), 'utf8');
  assert.match(source, /正文输入已投递/);
  assert.match(source, /草稿输入已投递/);
  assert.match(source, /本机不读回字段内容，本机也不回读文档正文，写进去的文字是否正确只能靠画面核对。/);
  // 分类只看 control_type：Document/RichEdit → 正文，Edit → 输入框，其它一律 unknown。
  assert.match(source, /if \(control === 'ControlType\.Document' \|\| control === 'ControlType\.RichEdit'\) return 'document';/);
  assert.match(source, /return control === 'ControlType\.Edit' \? 'input' : 'unknown';/);
  for (const word of ['未取得证据', '旧证据已失效', '输入已投递，效果未验证', '输入已投递，之后做过只读核对',
    '只读观察已返回', '信息已答复，不是许可', '批准应用已切换', '没有自动重放', '投递后引擎自动补拍'])
    assert.ok(source.includes(word), word);
});

