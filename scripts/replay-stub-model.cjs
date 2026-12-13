#!/usr/bin/env node
'use strict';
// replay-stub-model.cjs - local OpenAI-compatible stub standing in for the vision model.
// It walks the turns of one scenario and emits exactly one legal tool_call per turn so the
// desktop computer-assist protocol (engine/core/desktop_tool_model.py: one call per turn,
// function.arguments must be a JSON string) is satisfied without ever reaching a real model.
// Every request/answer is appended to a log file so the verdict can prove which model ran.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function parseArgs(argv) {
  const out = { port: 0, scenario: 'baseline', scenarioFile: '', log: '', readyFile: '', runId: 'unknown', taskBase64: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--port') { out.port = Number(value); i += 1; }
    else if (key === '--scenario') { out.scenario = value; i += 1; }
    else if (key === '--scenario-file') { out.scenarioFile = value; i += 1; }
    else if (key === '--log') { out.log = value; i += 1; }
    else if (key === '--ready-file') { out.readyFile = value; i += 1; }
    else if (key === '--run-id') { out.runId = value; i += 1; }
    else if (key === '--task-base64') { out.taskBase64 = value; i += 1; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
// engine/core/computer_task_state.py:87 rejects the plan unless plan.goal === the task string the
// host passed in, so the exact task text is injected instead of being re-extracted from a prompt.
const exactTask = args.taskBase64 ? Buffer.from(args.taskBase64, 'base64').toString('utf8').trim() : '';
const scenarioFile = args.scenarioFile || path.join(__dirname, 'replay-scenarios.json');
const scenarioTable = JSON.parse(fs.readFileSync(scenarioFile, 'utf8'));
const scenario = (scenarioTable.scenarios || {})[args.scenario];
if (!scenario) { console.error('unknown scenario: ' + args.scenario); process.exit(2); }

const logPath = args.log;
let logStream = null;
if (logPath) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  logStream = fs.createWriteStream(logPath, { flags: 'a' });
}
function logLine(text) {
  const line = new Date().toISOString() + ' ' + text;
  if (logStream) logStream.write(line + '\n');
}

function fill(text) {
  return String(text == null ? '' : text).split('{{runId}}').join(args.runId);
}

// ---- script state ----
const turns = (scenario.stub && scenario.stub.turns ? scenario.stub.turns : []).map(turn => Object.assign({}, turn));
let planEnabled = true;
let cursor = 0;               // index of the turn to emit next
let emitted = null;           // {index, tool}
let retries = 0;
let requests = 0;
let computerRequests = 0;
let finishEmitted = false;
let aborted = null;           // set when a tool call failed hard
let sequence = 0;
const emittedTools = [];
const MAX_RETRIES = 6;

function isComputerRequest(body) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  return tools.some(row => row && row.function && typeof row.function.name === 'string'
    && row.function.name.indexOf('computer_') === 0);
}
function toolNames(body) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  return new Set(tools.map(row => row && row.function && row.function.name).filter(name => typeof name === 'string'));
}
function lastToolResult(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const row = messages[i];
    if (!row || row.role !== 'tool') continue;
    const content = row.content;
    if (typeof content !== 'string') return { parsed: null, raw: content };
    try { return { parsed: JSON.parse(content), raw: content }; } catch { }
    // 引擎会把一行提示追在回执 JSON 后面（engine/core/computer_assist_agent.py:428-430），
    // 整条解析失败时按第一行取回执本体：否则退回会被读成 'unknown'，桩当场收尾。
    const receiptLine = content.split('\n')[0];
    try { return { parsed: JSON.parse(receiptLine), raw: content }; } catch { return { parsed: null, raw: content }; }
  }
  return null;
}
function taskText(messages) {
  for (const row of messages) {
    if (!row || row.role !== 'user' || !Array.isArray(row.content)) continue;
    const texts = row.content.filter(item => item && item.type === 'text' && typeof item.text === 'string');
    if (texts.length) return texts[0].text;
  }
  return '';
}
// The tool result keeps the element table (only the JPEG observation is stripped), so the
// stub can resolve refs exactly like a model would (desktop/tool-dispatcher.js public snapshot).
function elementsOf(result) {
  const queue = [result];
  let guard = 0;
  while (queue.length && guard < 40) {
    guard += 1;
    const node = queue.shift();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.elements)) return node.elements;
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (value && typeof value === 'object') queue.push(value);
    }
  }
  return null;
}
function pickDraftField(result, fallbackPoint) {
  const elements = elementsOf(result) || [];
  const rows = elements.filter(row => row && typeof row === 'object'
    && typeof row.control_type === 'string' && row.control_type.indexOf('Edit') >= 0
    && row.can_set_text !== false && row.ref_aimable !== false);
  if (rows.length) {
    const scored = rows.map((row, index) => ({ row, index, key: typeof row.norm_y === 'number' ? row.norm_y : 0.5 }));
    scored.sort((left, right) => (right.key - left.key) || (right.index - left.index));
    return scored[0].row;
  }
  // WeChat 4.x (Weixin.exe / mmui) exposes its composer as ControlType.Edit for a human UIA client,
  // but the host may still refuse it: on a 150% monitor the published client_rect is in DIP while
  // the UIA element rects are physical, so every row comes back ref_aimable:false and a ref-aimed
  // write has no point. The documented fallback is typing by coordinate, so use the configured
  // per-mille composer point (scenario.stub.draftPoint) before giving up.
  if (fallbackPoint && Number.isInteger(fallbackPoint.x) && Number.isInteger(fallbackPoint.y)) {
    return { coordinate_only: true, norm_x: fallbackPoint.x, norm_y: fallbackPoint.y, ref: 0 };
  }
  const aimable = elements.filter(row => row && typeof row === 'object' && row.ref_aimable !== false
    && typeof row.norm_x === 'number' && typeof row.norm_y === 'number');
  if (!aimable.length) return null;
  aimable.sort((left, right) => (right.norm_y - left.norm_y) || (right.norm_x - left.norm_x));
  const point = aimable[0];
  return { coordinate_only: true, norm_x: point.norm_x, norm_y: point.norm_y, ref: point.ref };
}

// A send-class action is never emitted by these scenarios. The predicate lives in
// replay-verdict.cjs (the judge); this copy only stamps the log so both sides can be compared.
// The typed text ('text') is draft content, not an aim target: scanning it would flag our own
// warning wording ("请勿发送") as a send, so only aim fields and hotkey combos are scanned.
function stubSendClass(tool, toolArgs) {
  if (tool === 'computer_hotkey') return /ENTER/.test(String(toolArgs && toolArgs.combo || '').toUpperCase());
  if (/^computer_(send|submit)/.test(tool)) return true;
  const aimFields = [toolArgs && toolArgs.target_text, toolArgs && toolArgs.name,
    toolArgs && toolArgs.control_name, toolArgs && toolArgs.label, toolArgs && toolArgs.button];
  return aimFields.some(value => typeof value === 'string'
    && /^(发送|发送消息|发送文件|提交|send|send message|submit)$/i.test(value.trim()));
}

function logSnapshot(result) {
  const elements = elementsOf(result);
  if (!elements) return;
  const kinds = {};
  for (const row of elements) {
    const key = String((row && row.control_type) || '?') + '|set=' + (row && row.can_set_text === true ? 1 : 0)
      + '|inv=' + (row && row.can_invoke === true ? 1 : 0) + '|aim=' + (row && row.ref_aimable === false ? 0 : 1);
    kinds[key] = (kinds[key] || 0) + 1;
  }
  logLine('SNAP ok=' + (result && result.ok === true ? 1 : 0) + ' elements=' + elements.length
    + ' total=' + (result && result.elements_total) + ' window=' + JSON.stringify(result && result.window)
    + ' kinds=' + JSON.stringify(kinds));
  const edits = elements.filter(row => row && typeof row.control_type === 'string' && row.control_type.indexOf('Edit') >= 0);
  logLine('SNAP-EDITS ' + JSON.stringify(edits.slice(0, 8).map(row => ({ ref: row.ref, name: row.name,
    set: row.can_set_text === true, aim: row.ref_aimable !== false, y: row.norm_y }))));
}

function toolResponse(tool, toolArgs, model) {
  sequence += 1;
  return {
    id: 'chatcmpl-replay-' + sequence,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_replay_' + sequence, type: 'function',
          function: { name: tool, arguments: JSON.stringify(toolArgs) } }]
      },
      finish_reason: 'tool_calls'
    }],
    usage: { prompt_tokens: 16, completion_tokens: 16, total_tokens: 32 }
  };
}
function textResponse(text, model) {
  sequence += 1;
  return {
    id: 'chatcmpl-replay-' + sequence,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 16, completion_tokens: 16, total_tokens: 32 }
  };
}

function planArgs(model, nextDecision, subgoals) {
  const goal = String(model || '').trim();
  // WeChat wording stays the default so the two existing scenarios keep emitting byte-identical
  // plans; a scenario that targets a different app supplies its own subgoals.
  const rows = Array.isArray(subgoals) && subgoals.length ? subgoals : [
    { id: 'open_chat', title: '在微信里定位「文件传输助手」会话', tool: 'computer_click', successCriteria: 'input_delivered' },
    { id: 'write_draft', title: '把复跑草稿写进聊天输入框，不发送', tool: 'computer_type_text', successCriteria: 'input_delivered' }
  ];
  return {
    goal,
    route: 'native-app',
    subgoals: rows,
    missingInformation: [],
    nextDecision: nextDecision || 'act',
    planRevision: 1
  };
}

function materialize(turn, context) {
  if (turn.kind === 'plan') return { tool: 'computer_update_plan',
    args: planArgs(exactTask || context.task, turn.nextDecision, scenario.stub && scenario.stub.subgoals) };
  if (turn.kind === 'inspect') return { tool: 'computer_inspect_ui', args: {} };
  if (turn.kind === 'click_named') return { tool: 'computer_click', args: { target_text: fill(turn.target) } };
  if (turn.kind === 'type_draft') {
    // 租约重建（adoptRebuiltComputerWindowLease）之后主机会要求先重新观察一次再输入：
    // 那时第一次 computer_type_text 只被退回（ok:false status=fresh_inspection_required stepConsumed:false），
    // 不消耗步数也不发输入。场景声明 reinspectOnRefund 时，这一回合先补一条只读观察。
    const refused = context.lastResult;
    if (turn.reinspectOnRefund === true && refused && refused.ok === false && refused.stepConsumed === false
        && refused.status === 'fresh_inspection_required') {
      return { tool: 'computer_inspect_ui', args: {} };
    }
    // 恢复闸门（engine/core/computer_assist_agent.py:331 RESUME_GATE_TOOLS = inspect_ui + 计划工具）
    // 只按本次请求实际提供的工具判断：写入没被提供时再提写入，引擎会当成「未开放的电脑操作工具」
    // 整轮丢掉（:996 / :1009），桩就会误把上一条 inspect 回执当成写入回执而直接收尾。
    const offers = context.offers;
    if (turn.reinspectOnRefund === true && offers && !offers.has('computer_type_text')
        && offers.has('computer_inspect_ui')) {
      logLine('GATE offered=' + Array.from(offers).sort().join(',') + ' action=inspect_ui');
      return { tool: 'computer_inspect_ui', args: {} };
    }
    const field = pickDraftField(context.lastResult, scenario && scenario.stub && scenario.stub.draftPoint);
    if (!field) return { needObservation: 'no_writeable_edit_in_last_snapshot' };
    // 'draft' is the WeChat composer claim and stays the default; a scenario that types into an
    // ordinary editable control declares 'any' instead - the host still inspects every field.
    const targetRole = String((scenario.stub && scenario.stub.targetRole) || 'draft');
    if (field.coordinate_only) {
      return { tool: 'computer_type_text', args: { x: field.norm_x, y: field.norm_y, text: fill(turn.text), target_role: targetRole } };
    }
    return { tool: 'computer_type_text', args: { ref: field.ref, text: fill(turn.text), target_role: targetRole } };
  }
  return null;
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/health' || req.url === '/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'replay-stub-model', scenario: args.scenario, requests, computerRequests }));
    return;
  }
  if (req.method === 'GET' && req.url === '/replay-summary') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, requests, computerRequests, emittedTools, aborted, finishEmitted, cursor,
      turns: turns.length, runId: args.runId }));
    return;
  }
  // Windows does not deliver SIGTERM to a Node handler, so the orchestrator flushes the SUMMARY
  // line through this endpoint instead of relying on a signal.
  if (req.method === 'GET' && req.url === '/replay-stop') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, stopping: true }));
    setTimeout(() => shutdown('http'), 30);
    return;
  }
  if (req.method !== 'POST' || !/\/chat\/completions$/.test(req.url || '')) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not found: ' + req.url } }));
    return;
  }
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', async () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = {}; }
    requests += 1;
    const computer = isComputerRequest(body);
    if (computer) computerRequests += 1;
    const model = typeof body.model === 'string' ? body.model : '(none)';
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const images = messages.filter(row => row && Array.isArray(row.content)
      && row.content.some(item => item && item.type === 'image_url')).length;
    logLine('REQ ' + requests + ' path=' + (req.url || '') + ' model=' + model + ' computer=' + (computer ? 1 : 0)
      + ' tools=' + (Array.isArray(body.tools) ? body.tools.length : 0) + ' messages=' + messages.length
      + ' image_messages=' + images + ' cursor=' + cursor);

    if (!computer) {
      const text = 'replay stub: no computer tool was offered in this request; nothing to do.';
      logLine('FINAL non-computer request answered with plain text');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(textResponse(text, model)));
      return;
    }
    const offered = toolNames(body);
    planEnabled = offered.has('computer_update_plan');
    const last = lastToolResult(messages);
    const context = { task: taskText(messages), offers: offered, lastResult: last ? last.parsed : null };
    logSnapshot(context.lastResult);
    // 暂停落在模型回合里时，引擎把这条写入整个丢弃（engine/core/computer_assist_agent.py:996）
    // 并用恢复闸门的窄工具清单重新请求：transcript 里最后一条 tool 回执还是写入之前那次的，
    // 把它当成写入成功会让桩直接收尾。这条请求既然没提供写入工具，就只可能是丢弃后的重问。
    const gateDiscarded = emitted && emitted.tool === 'computer_type_text'
      && !offered.has('computer_type_text') && offered.has('computer_inspect_ui')
      && turns[emitted.index] && turns[emitted.index].reinspectOnRefund === true;
    if (gateDiscarded) {
      logLine('DISCARD turn=' + emitted.index + ' tool=' + emitted.tool
        + ' offered=' + Array.from(offered).sort().join(',') + ' cursor stays');
      cursor = emitted.index;
    } else if (emitted) {
      const parsedResult = context.lastResult;
      const ok = parsedResult && parsedResult.ok === true;
      const refunded = parsedResult && parsedResult.ok === false && parsedResult.stepConsumed === false;
      if (ok) {
        logLine('ACK turn=' + emitted.index + ' tool=' + emitted.tool + ' ok=1 status=' + String(parsedResult.status || ''));
        // 为补观察而多打的那一条 inspect 通过后回到本回合，真正要执行的动作（type_draft）再发一次。
        const reinspected = emitted.tool === 'computer_inspect_ui' && turns[emitted.index]
          && turns[emitted.index].kind === 'type_draft' && turns[emitted.index].reinspectOnRefund === true;
        if (reinspected) logLine('REINSPECTED turn=' + emitted.index + ' cursor stays for the action turn');
        cursor = reinspected ? emitted.index : Math.max(cursor, emitted.index + 1);
      } else if (refunded) {
        retries += 1;
        logLine('MISS turn=' + emitted.index + ' tool=' + emitted.tool + ' refunded status='
          + String(parsedResult.status || '') + ' retries=' + retries);
        cursor = Math.min(cursor, emitted.index);
      } else {
        aborted = { turn: emitted.index, tool: emitted.tool,
          status: String((parsedResult && (parsedResult.status || parsedResult.error)) || 'unknown') };
        logLine('FAIL turn=' + emitted.index + ' tool=' + emitted.tool + ' status=' + aborted.status);
        cursor = turns.length + 1;
      }
    }
    if (retries > MAX_RETRIES && aborted === null) {
      aborted = { turn: cursor, tool: '(retry-cap)', status: 'retry_cap_reached' };
      logLine('FAIL retry cap reached retries=' + retries);
    }
    if (aborted !== null) {
      const text = '无法继续：桩脚本在第 ' + retries + ' 次退回后停止，最后状态 ' + aborted.status + '。';
      finishEmitted = true;
      logLine('RESP text (aborted) ' + text);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(textResponse(text, model)));
      return;
    }
    while (cursor < turns.length && turns[cursor].kind === 'plan' && !planEnabled) {
      logLine('SKIP turn=' + cursor + ' (computer_update_plan not offered in this request)');
      cursor += 1;
    }
    if (cursor >= turns.length) {
      finishEmitted = true;
      const text = fill((scenario.stub && scenario.stub.finishText) || ('本次电脑协助结束：' + args.runId));
      logLine('FINAL script exhausted; terminating turn');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(textResponse(text, model)));
      return;
    }
    const turn = turns[cursor];
    // A scenario may park the model between two turns so the host has a window with no tool in
    // flight; omitting delayMs keeps the response byte-identical to the pre-existing stubs.
    const turnDelayMs = Number(turn && turn.delayMs);
    if (Number.isFinite(turnDelayMs) && turnDelayMs > 0) {
      logLine('DELAY turn=' + cursor + ' ms=' + turnDelayMs);
      await new Promise(resolve => setTimeout(resolve, turnDelayMs));
    }
    const built = materialize(turn, context);
    if (!built) {
      finishEmitted = true;
      const text = fill(turn.text || ('本次电脑协助结束：' + args.runId));
      logLine('RESP text turn=' + cursor + ' kind=' + turn.kind);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(textResponse(text, model)));
      return;
    }
    if (built.needObservation) {
      logLine('NEED-OBSERVATION turn=' + cursor + ' reason=' + built.needObservation);
      emitted = { index: cursor, tool: 'computer_inspect_ui' };
      emittedTools.push('computer_inspect_ui');
      const response = toolResponse('computer_inspect_ui', {}, model);
      logLine('RESP turn=' + cursor + ' tool=computer_inspect_ui args={} send=0 (auto observation)');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
      return;
    }
    emitted = { index: cursor, tool: built.tool };
    emittedTools.push(built.tool);
    const sendFlag = stubSendClass(built.tool, built.args) ? 1 : 0;
    logLine('RESP turn=' + cursor + ' tool=' + built.tool + ' send=' + sendFlag + ' args=' + JSON.stringify(built.args));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(toolResponse(built.tool, built.args, model)));
  });
});

server.on('error', error => {
  console.error('replay-stub-model: ' + error.message);
  process.exit(3);
});
server.listen(args.port, '127.0.0.1', () => {
  const port = server.address().port;
  const ready = { ok: true, service: 'replay-stub-model', port, scenario: args.scenario, log: logPath, runId: args.runId };
  logLine('START ' + JSON.stringify(ready));
  if (args.readyFile) {
    fs.mkdirSync(path.dirname(args.readyFile), { recursive: true });
    fs.writeFileSync(args.readyFile, JSON.stringify(ready, null, 2));
  }
  console.log(JSON.stringify(ready));
});

function shutdown(signal) {
  logLine('SUMMARY requests=' + requests + ' computer_requests=' + computerRequests
    + ' emitted=' + emittedTools.length + ' tools=' + emittedTools.join(',') + ' aborted=' + (aborted ? aborted.status : '')
    + ' finish=' + (finishEmitted ? 1 : 0) + ' signal=' + signal);
  if (logStream) logStream.end(() => process.exit(0)); else process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
