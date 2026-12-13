'use strict';
// 准备阶段停止的诊断是纯观测：返回渲染进程的结果逐字不变，宿主日志多一行机器可读记录。
// 现场是复跑台最近 4 次 FAIL 全卡在准备阶段，而 desktop.log 里一条 Computer diagnostic 都没有，
// 三种真实成因（期限到 / 任务已取消 / 授权或作用域变了）到了渲染进程只剩一句「已停止」。
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerTaskEntry } = require('./computer-task-entry');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const { formatComputerDiagnostic, trace } = require('./computer-diagnostics');
const policyIO = require('./computer-authorization-policy');
const intent = extra => ({ protocolVersion: 2, mode: 'operate', task: '在记事本输入你好，不保存', ...extra });
const identity = { imagePath: 'C:\\Windows\\notepad.exe', imageSha256: 'a'.repeat(64), processId: 23, processStarted: '133000000000000000' };
const recipient = { configured: true, recipient: 'https://model.example', model: 'test-vision', revision: 'b'.repeat(64) };
const context = { sessionId: 'd'.repeat(48) };
const turn = () => new Promise(resolve => setImmediate(resolve));
const CANCEL_MESSAGE = '任务准备已停止，没有继续读取画面或输入。';
const EXPIRED_MESSAGE = '原任务准备期限已到，没有继续读取画面或输入；不会自动重试。';
const UNCERTAIN_MESSAGE = '任务准备已停止，应用可能已启动或激活；结果未核实，没有继续截图或输入，不自动重试或关闭应用，请自行核对。';
function host() {
  let time = 1000, enabled = true;
  const calls = [], logs = [], timers = [], windows = [{ id: 'window:23:0', name: '私有文档标题' }];
  const policy = { version: 1, revision: 'c'.repeat(48), recipientRevision: recipient.revision, apps: [policyIO.appRecord(identity)] };
  const deps = {
    now: () => time, enabled: () => enabled, unavailable: () => false, busy: () => false,
    readPolicy: () => policy, record: policyIO.appRecord,
    preparationClock: { setTimer: (callback, ms) => { const timer = { callback, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer() {} },
    listWindows: async () => { calls.push('list'); return windows; },
    identity: async () => { calls.push('identity'); return identity; },
    modelStatus: async () => { calls.push('model-status'); return recipient; },
    confirm: async () => true, approve: () => {}, revoke: () => {},
    publish: stage => { calls.push('publish:' + stage); },
    logPreparationStop: fields => logs.push(fields),
    execute: async () => { calls.push('execute'); return { ok: true, text: '模拟完成' }; },
  };
  const entry = createComputerTaskEntry(deps);
  return { entry, deps, calls, logs, timers, tick: value => { time = value; }, disable: () => { enabled = false; } };
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; }
// mode: 走到真实 startInternal 准备路径上，按四种方式停下。
async function prepare(mode) {
  const h = host(), late = deferred();
  h.deps.telemetry = createComputerTaskTelemetry({ kind: 'entry' });
  if (mode === 'activating') {
    // 一直走到激活那一步才停：这一步之后窗口可能真的被改了，所以码是 preparation_uncertain。
    h.deps.activate = () => new Promise(() => {});
    const pending = h.entry.start(intent());
    await turn(); h.entry.cancel();
    return { h, result: await pending, late };
  }
  h.deps.modelStatus = () => late.promise;
  const pending = h.entry.start(intent());
  await turn();
  if (mode === 'expired') { h.tick(121000); h.timers[0].callback(); }
  else if (mode === 'aborted') h.entry.cancel();
  else if (mode === 'scope_changed') { h.disable(); late.resolve(recipient); }
  return { h, result: await pending, late };
}
const table = [
  { mode: 'expired', reason: 'expired', code: 'time_limit', flag: 0, stage: 'resolving',
    result: { ok: false, code: 'time_limit', error: EXPIRED_MESSAGE } },
  { mode: 'aborted', reason: 'aborted', code: 'cancelled', flag: 0, stage: 'resolving',
    result: { ok: false, code: 'cancelled', error: CANCEL_MESSAGE, cancelled: true } },
  { mode: 'scope_changed', reason: 'scope_changed', code: 'cancelled', flag: 0, stage: 'resolving',
    result: { ok: false, code: 'cancelled', error: CANCEL_MESSAGE, cancelled: true } },
  { mode: 'activating', reason: 'aborted', code: 'preparation_uncertain', flag: 1, stage: 'activating',
    result: { ok: false, code: 'preparation_uncertain', uncertain: true, error: UNCERTAIN_MESSAGE } },
];
test('each preparation cause logs its own reason and code, and the renderer result stays byte-identical', async () => {
  for (const row of table) {
    const { h, result } = await prepare(row.mode);
    assert.equal(h.logs.length, 1, row.mode + ': 准备停止只写一行诊断');
    // runId 在这一条里单独断言（见下面的归因用例），这里只把它抹掉，其余字段一个都不许多。
    assert.deepEqual({ ...h.logs[0], runId: undefined }, { reason: row.reason, code: row.code, mayHaveChangedWindow: row.flag === 1,
      stage: row.stage, requestId: undefined, runId: undefined }, row.mode + ': 诊断字段');
    // 纯观测：返回渲染进程的那个对象一个字都没变（同样的 code、文案、uncertain、cancelled）。
    assert.deepEqual(result, row.result, row.mode + ': 渲染进程结果');
    // 同一条字段走真正的格式化器：日志行里 reason/code/mayHaveChangedWindow/stage 都读得出来。
    const line = formatComputerDiagnostic(context, 'preparation_stop', h.logs[0]);
    const parsed = JSON.parse(line);
    assert.deepEqual({ event: parsed.event, reason: parsed.reason, code: parsed.code, status: parsed.status,
      mayHaveChangedWindow: parsed.mayHaveChangedWindow, stage: parsed.stage },
    { event: 'preparation_stop', reason: row.reason, code: row.code, status: row.code,
      mayHaveChangedWindow: row.flag, stage: row.stage });
    assert.doesNotMatch(line, /unknown|private|notepad|model\.example/, row.mode + ': 日志行不带未注册码或私有内容');
    assert.equal(h.entry.isBusy(), false);
  }
});
test('the logged stage is the last published phase, not a guess', async () => {
  const { h } = await prepare('activating');
  assert.deepEqual(h.calls.filter(value => String(value).startsWith('publish:')),
    ['publish:resolving', 'publish:activating']);
  assert.equal(h.logs[0].stage, 'activating');
});
test('an error that is not a preparation stop is rethrown untouched and logs nothing', async () => {
  for (const failure of [Error('backend exploded'), Error('preparation_cancelled')]) {
    const h = host();
    h.deps.modelStatus = async () => { throw failure; };
    await assert.rejects(h.entry.start(intent()), error => error === failure, '原始异常必须原样抛出');
    assert.deepEqual(h.logs, [], '非准备停止不写这条诊断');
    assert.equal(h.entry.isBusy(), false);
  }
});
test('preparation_stop is registered, its causes are registered, and unknown stays reserved for the truly unknown', () => {
  assert.notEqual(formatComputerDiagnostic(context, 'preparation_stop', { reason: 'aborted', code: 'cancelled', stage: 'resolving' }), '');
  assert.equal(formatComputerDiagnostic(context, 'not_a_registered_event', {}), '');
  for (const reason of ['expired', 'aborted', 'scope_changed']) {
    const row = JSON.parse(formatComputerDiagnostic(context, 'preparation_stop', { reason, code: 'cancelled' }));
    assert.equal(row.reason, reason);
    assert.doesNotMatch(JSON.stringify(row), /unknown/);
  }
  assert.equal(JSON.parse(formatComputerDiagnostic(context, 'preparation_stop', { reason: 'not_a_registered_code' })).reason, 'unknown');
});
test('the window-risk flag is 0 or 1 and the stage only comes from the closed set', () => {
  const row = fields => JSON.parse(formatComputerDiagnostic(context, 'preparation_stop', { reason: 'aborted', code: 'cancelled', ...fields }));
  for (const [value, expected] of [[true, 1], [false, 0], [undefined, 0], ['yes', 0], [1, 0]]) {
    assert.equal(row({ mayHaveChangedWindow: value }).mayHaveChangedWindow, expected, JSON.stringify(value));
  }
  for (const stage of ['resolving', 'launching', 'activating']) assert.equal(row({ stage }).stage, stage);
  for (const stage of [undefined, '', 'executing', 'PRIVATE stage', 42, null, {}]) assert.equal(row({ stage }).stage, 'none');
  // 未注册的码不许把 unknown 带进日志行，也不许悄悄改掉 status。
  for (const code of [undefined, 'not_a_code', 42]) {
    const unknownCode = row({ code });
    assert.equal(unknownCode.code, 'cancelled'); assert.equal(unknownCode.status, 'cancelled');
  }
});

// 改动前的老格式化器当场打印的原文：四个闭集字段的既有取值与非法回落，一个字都不许动。
const CLOSED_SET_LINES = {
  expired: '{"v":1,"run":"c131b0ba03eb","request":"none","event":"preparation_stop","tool":"none","mode":"none","reason":"expired","status":"time_limit","code":"time_limit","mayHaveChangedWindow":0,"stage":"resolving"}',
  aborted: '{"v":1,"run":"c131b0ba03eb","request":"none","event":"preparation_stop","tool":"none","mode":"none","reason":"aborted","status":"cancelled","code":"cancelled","mayHaveChangedWindow":0,"stage":"launching"}',
  scopeChanged: '{"v":1,"run":"c131b0ba03eb","request":"none","event":"preparation_stop","tool":"none","mode":"none","reason":"scope_changed","status":"cancelled","code":"cancelled","mayHaveChangedWindow":0,"stage":"activating"}',
  uncertain: '{"v":1,"run":"c131b0ba03eb","request":"none","event":"preparation_stop","tool":"none","mode":"none","reason":"aborted","status":"preparation_uncertain","code":"preparation_uncertain","mayHaveChangedWindow":1,"stage":"activating"}',
  windowRisk: '{"v":1,"run":"c131b0ba03eb","request":"none","event":"preparation_stop","tool":"none","mode":"none","reason":"aborted","status":"cancelled","code":"cancelled","mayHaveChangedWindow":1,"stage":"none"}',
  invalid: '{"v":1,"run":"c131b0ba03eb","request":"none","event":"preparation_stop","tool":"none","mode":"none","reason":"unknown","status":"cancelled","code":"cancelled","mayHaveChangedWindow":0,"stage":"none"}',
};
test('四个闭集字段的既有取值与非法回落逐字节不变', () => {
  const cases = [
    [CLOSED_SET_LINES.expired, { reason: 'expired', code: 'time_limit', mayHaveChangedWindow: false, stage: 'resolving' }],
    [CLOSED_SET_LINES.aborted, { reason: 'aborted', code: 'cancelled', mayHaveChangedWindow: false, stage: 'launching' }],
    // status 是这一条事件的结论，外面传什么都不能改写它。
    [CLOSED_SET_LINES.aborted, { reason: 'aborted', code: 'cancelled', status: 'PRIVATE', mayHaveChangedWindow: false, stage: 'launching' }],
    [CLOSED_SET_LINES.scopeChanged, { reason: 'scope_changed', code: 'cancelled', mayHaveChangedWindow: false, stage: 'activating' }],
    [CLOSED_SET_LINES.uncertain, { reason: 'aborted', code: 'preparation_uncertain', mayHaveChangedWindow: true, stage: 'activating' }],
    [CLOSED_SET_LINES.windowRisk, { reason: 'aborted', code: 'cancelled', mayHaveChangedWindow: true, stage: undefined }],
    [CLOSED_SET_LINES.invalid, { reason: 'PRIVATE', code: 'PRIVATE-code', mayHaveChangedWindow: 'yes', stage: 'executing' }],
    [CLOSED_SET_LINES.invalid, { reason: undefined, code: 42, mayHaveChangedWindow: 1, stage: null }],
    [CLOSED_SET_LINES.invalid, {}],
  ];
  for (const [expected, fields] of cases) assert.equal(formatComputerDiagnostic(context, 'preparation_stop', fields), expected, JSON.stringify(fields));
});

// (a) 归因：准备阶段停止时还没有任务 context，这一行靠 runId 指向具体这一次请求。
// 落盘的是 48 位 id 的 12 位哈希，不是 id 本身。
test('没有任务 context 时 preparation_stop 也指向具体这一次请求', async () => {
  const { h } = await prepare('aborted');
  const runId = h.logs[0].runId;
  assert.match(runId, /^[a-f0-9]{48}$/, '诊断字段里带的是这一次 run 的 48 位 id');
  const line = formatComputerDiagnostic(null, 'preparation_stop', h.logs[0]);
  const row = JSON.parse(line);
  assert.match(row.run, /^[a-f0-9]{12}$/, '日志里是哈希后的 12 位');
  assert.equal(row.run, trace(runId), '哈希算法与 trace 一致');
  assert.notEqual(row.run, runId, '原始 id 不许落到日志行上');
  assert.doesNotMatch(line, new RegExp(runId));
  assert.equal(row.request, 'none', 'request 仍然只代表引擎请求 id，没有被 runId 顶掉');
  assert.deepEqual(Object.keys(row), ['v', 'run', 'request', 'event', 'tool', 'mode', 'reason', 'status', 'code',
    'mayHaveChangedWindow', 'stage'], '除了 run 之外不多出任何字段');
  assert.equal(trace(runId), trace(h.logs[0].runId), '同一条 id 每次都算出同一个前缀');
});
test('同一个 entry 实例上的两次准备停止各有自己的 runId', async () => {
  const h = host();
  for (let index = 0; index < 2; index += 1) {
    h.deps.modelStatus = () => new Promise(() => {});
    const pending = h.entry.start(intent()); await turn(); h.entry.cancel();
    assert.equal((await pending).code, 'cancelled');
  }
  assert.equal(h.logs.length, 2);
  for (const log of h.logs) assert.match(log.runId, /^[a-f0-9]{48}$/);
  assert.notEqual(h.logs[0].runId, h.logs[1].runId, '固定串或进程级常量会让两条准备停止撞成一个 id');
  assert.notEqual(formatComputerDiagnostic(null, 'preparation_stop', h.logs[0]),
    formatComputerDiagnostic(null, 'preparation_stop', h.logs[1]), '两次停止在日志里必须能分开');
});

// (b) 只认 48 位小写十六进制：缺失、长度不对、含大写、非十六进制一律 none。
test('runId 缺失或不合规时 run 仍是 none', () => {
  const fields = { reason: 'scope_changed', code: 'cancelled', mayHaveChangedWindow: false, stage: 'resolving' };
  for (const runId of [undefined, null, '', 'x'.repeat(48), 'A'.repeat(48), 'a'.repeat(47), 'a'.repeat(49),
    'a'.repeat(46) + 'zz', 'a'.repeat(24) + 'Z' + 'a'.repeat(23), 'a'.repeat(48) + '\n', 42, {}, [],
    ['a'.repeat(48)], { toString: () => 'a'.repeat(48) }]) {
    assert.equal(JSON.parse(formatComputerDiagnostic(null, 'preparation_stop', { ...fields, runId })).run, 'none', String(runId));
  }
  assert.equal(JSON.parse(formatComputerDiagnostic(null, 'preparation_stop', fields)).run, 'none');
});

// (c) 有 context 时 run 仍取 sessionId：既有的行不变，runId 只在无 context 时兜底。
test('有会话 context 时 run 仍是 sessionId，runId 不会顶掉它', () => {
  const runId = 'e'.repeat(48);
  const fields = { reason: 'aborted', code: 'cancelled', mayHaveChangedWindow: false, stage: 'launching', runId };
  const withContext = JSON.parse(formatComputerDiagnostic(context, 'preparation_stop', fields));
  assert.equal(withContext.run, trace(context.sessionId));
  assert.notEqual(withContext.run, trace(runId));
  // 带 runId 与不带 runId 在 context 存在时是同一条字节，和改动前的老行一模一样。
  assert.equal(formatComputerDiagnostic(context, 'preparation_stop', fields), CLOSED_SET_LINES.aborted);
  assert.equal(JSON.parse(formatComputerDiagnostic(null, 'preparation_stop', fields)).run, trace(runId));
});
