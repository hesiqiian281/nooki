'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { createComputerSessionResources } = require('./computer-session-resources');
const { createComputerObservation } = require('./computer-observation-recovery');

// 三个模块里七条「改坏之后全量仍然全绿」的零覆盖判据（批次 4 第二十刀之后补）。每条都钉在机理上，而不是
// 「返回 ok」这种形状断言：
//   * 模块自己写的账本（recover 的 attempt=N、传给 setTimeout 的毫秒数）或返回对象的引用相等；
//   * deps 的读取次数 —— 守卫是函数体的第一条语句，除了「读过 deps」它什么也不留下，读取账本因此是
//     「真的执行到这条守卫」的唯一直接证据；它同时钉住 || 的短路次序：更早的析取项先返回时，后面的
//     deps 根本读不到，「读到几次」就把「这一条挡住了」和「更早那条挡住了」区分开；
//   * 每组判据都配对照组 —— 只有证明正路真的会发生，「0 次调用」才不是「函数根本没跑」。
// 装配照既有做法：computer-session-resources / computer-observation-recovery 直接 require 再喂 deps；
// backend-lifecycle 头 :18-19 写明 fetch 与 setTimeout 按运行时全局直接用，deps 里没有它们的位置，
// 所以用 new Function 把这两个全局做成形参（同 desktop/backend-bridge-guards.test.js 的 fetch / AbortSignal）。
const lifecycleSource = fs.readFileSync(require.resolve('./backend-lifecycle'), 'utf8')
  .replace(/^module\.exports = .*;?$/mu, '');
const compileLifecycle = new Function('fetch', 'setTimeout', lifecycleSource + '\nreturn createBackendLifecycle;\n');

// 单条 3 秒、整文件 15 秒的硬预算：判据被改坏时要红在一条明确命名的失败上，不许把全量挂到外部超时。
// 预算按累计耗时扣减 —— 前面几条用超了，后面每条立刻以「整文件预算已用尽」失败，而不是继续排队等。
const FILE_BUDGET_MS = 15000;
const FILE_START = Date.now();
const fileElapsedMs = () => Date.now() - FILE_START;
async function budgeted(promise, label) {
  const ms = Math.min(3000, FILE_BUDGET_MS - fileElapsedMs());
  if (ms <= 0) throw Error(label + ': 整文件 ' + FILE_BUDGET_MS + 'ms 预算已用尽');
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' exceeded ' + ms + 'ms')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// deps 视图：取值走 state（实现里既读又写的槽也因此是同一份真相），顺手记下每个名字被读了几次。
function watchSlots(deps, state, names) {
  const reads = {};
  for (const name of names) {
    reads[name] = 0;
    Object.defineProperty(deps, name, {
      get() { reads[name] += 1; return state[name]; },
      set(value) { state[name] = value; },
      enumerable: true, configurable: true,
    });
  }
  return reads;
}

// ── A1 / desktop/computer-session-resources.js:83 换帧前把上一帧就地清掉 ────────────────────────
// 被换下的那一帧并不会因为 context 换了指针就消失：它还挂在捕获结果、诊断日志、待发的工具响应上，
// dataUrl 是几兆字节的字符串。:83 是把它就地清空的那一行，:84 才把 context 指向新帧。
test('rotateComputerObservation clears the previous frame dataUrl before adopting the next frame', () => {
  const ledger = { textObservations: 0, previews: 0, tokens: [] };
  const frameA = { dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(4096) };
  const context = {
    session: { issueObservation(token) { ledger.tokens.push(token); return true; } },
    activeRequestId: 'req-1',
    binding: { sourceId: 'window:1:0', title: 'old' },
    mapping: { old: true },
    observation: frameA,
  };
  const frameB = { dataUrl: 'data:image/jpeg;base64,B' };
  const captured = { ok: true, binding: { sourceId: 'window:1:0', title: 'new' }, mapping: { fresh: true }, observation: frameB };
  const api = createComputerSessionResources({
    crypto,
    computerRequestIsCurrent: () => true,
    recordComputerTextObservation: () => { ledger.textObservations += 1; return true; },
    publishComputerTaskPreview: () => { ledger.previews += 1; },
  });

  assert.equal(api.rotateComputerObservation(context, captured), true);
  assert.equal(frameA.dataUrl, '', '被换下的上一帧必须就地清空（不是只把 context 指向新帧）');
  assert.equal(context.observation, frameB, 'context.observation 必须就是新帧这个引用');
  assert.equal(frameB.dataUrl, 'data:image/jpeg;base64,B', '新帧自己不许被清 —— :83 在 :84 之前跑');
  assert.equal(context.mapping, captured.mapping);
  assert.equal(context.binding, captured.binding);
  assert.equal(ledger.tokens.length, 1, '轮转真的走完了 token 发放');
  assert.deepEqual([ledger.textObservations, ledger.previews], [1, 1]);
});

// ── A2 / desktop/computer-session-resources.js:59 toolInFlight 期间不 abort 工具控制器 ─────────────
// toolAbortController 属于正在跑的那个请求：在它自己的请求里 abort 它，会把这次停止还要解开的 await
// 变成拒绝，并把收据变成 thrown 'cancelled'。只有「停止发生在请求之外」时才轮到这里 abort。
function abortProbe() {
  const controller = new AbortController();
  const realAbort = controller.abort.bind(controller);
  const probe = { controller, attempts: 0 };
  controller.abort = () => { probe.attempts += 1; realAbort(); };
  return probe;
}

test('releaseComputerSessionResources keeps the tool abort controller alive while a request is in flight', () => {
  const cleared = [];
  const api = createComputerSessionResources({ clearTimeout: timer => { cleared.push(timer); } });
  const deadline = { name: 'deadline-timer' };
  const main = abortProbe(); const resume = abortProbe(); const tool = abortProbe();
  const context = { deadlineTimer: deadline, abortController: main.controller, resumeAbortController: resume.controller,
    toolInFlight: true, toolAbortController: tool.controller,
    observation: { dataUrl: 'data:image/jpeg;base64,frame' }, mapping: { m: 1 }, actionWait: { wait: 1 } };

  api.releaseComputerSessionResources(context);

  // 函数体确实执行到了 :59 之后：:51-:54 的三件事发生了，:62-:64 的复位也发生了。
  assert.deepEqual(cleared, [deadline], ':51 deadline 定时器真的被清掉');
  assert.equal(main.attempts, 1, ':53 主 abort controller 照旧 abort 一次');
  assert.equal(resume.attempts, 1, ':54 resume 控制器照旧 abort 一次');
  assert.equal(context.deadlineTimer, null);
  assert.equal(context.observation, null, ':62 观察照样被摘掉');
  assert.equal(context.mapping, null);
  assert.equal(context.actionWait, null);
  // 判据本身。
  assert.equal(tool.attempts, 0, 'toolInFlight === true 时 toolAbortController 一次都不许 abort');
  assert.equal(tool.controller.signal.aborted, false, 'signal 必须还没被 abort');
});

test('releaseComputerSessionResources aborts the tool controller exactly once when no request is in flight', () => {
  for (const inFlight of [false, undefined]) {
    const api = createComputerSessionResources({ clearTimeout: () => {} });
    const tool = abortProbe();
    api.releaseComputerSessionResources({ toolInFlight: inFlight, toolAbortController: tool.controller, observation: null });
    assert.equal(tool.attempts, 1, 'toolInFlight=' + String(inFlight) + ' 时应当 abort 恰一次');
    assert.equal(tool.controller.signal.aborted, true, 'toolInFlight=' + String(inFlight) + ' 时 signal 必须已 abort');
  }
});

// ── B / desktop/computer-observation-recovery.js:89 与 :92 的两条入口守卫 ────────────────────────
const ROOT_HANDLE = 'window:1000:7';
// 复拍看见的「目标不在前台」：真机 run 764319c6904d 里租约监视器抢回前台的中间态。
const FAILED_INSPECTION = { ok: false, status: 'target_not_foreground' };

function recoveryHarness() {
  const ledger = { inspect: 0, captureWindow: 0, rotate: 0, defer: 0, live: 0, publish: [], log: [] };
  const context = {
    session: { settlePause() {}, get: () => ({ status: 'running' }) },
    windowLease: { root: { handle: ROOT_HANDLE }, live: () => { ledger.live += 1; return true; } },
    binding: { handle: ROOT_HANDLE, sourceId: ROOT_HANDLE, processId: 1, title: '无害标靶' },
    verifyingInput: false, inputInFlight: false, manualPause: false, cancelled: false,
    terminalStatus: '', authorization: { grantId: 'grant-1' },
    observation: { dataUrl: 'data:image/jpeg;base64,frame' },
  };
  const state = { activeComputerAssist: context, systemScreenLocked: false, quitting: false };
  const deps = {
    computerV2Entry: { isGrantCurrent: () => true },
    COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS: 2, COMPUTER_POST_INPUT_RECOVERY_WAIT_MS: 1,
    // :34 的取源核验：进了 captureComputerAssistNextObservation 就一定会走它一次，所以这个计数就是
    // 那个函数的调用次数（:114 是模块内的词法调用，从外面包不住）。
    inspectComputerTargetBinding: async () => { ledger.inspect += 1; return { ok: true, status: 'foreground' }; },
    clearComputerStrayWindow: async () => false,
    captureComputerWindowObservation: async () => { ledger.captureWindow += 1;
      return { ok: true, observation: { dataUrl: 'data:image/jpeg;base64,next' } }; },
    rotateComputerObservation: () => { ledger.rotate += 1; return true; },
    publishComputerAssistStatus: (status, message) => { ledger.publish.push({ status, message }); },
    deferComputerPostInputObservation: () => { ledger.defer += 1; return false; },
    observationFailureDiagnostic: () => 'target_not_foreground',
    logComputerDiagnostic: () => {},
    log: (message, detail) => { ledger.log.push({ message, detail }); },
  };
  const reads = watchSlots(deps, state, ['activeComputerAssist', 'systemScreenLocked', 'quitting']);
  const api = createComputerObservation(deps);
  return { api, context, state, ledger, reads };
}

// 模块自己在 :115 写下 attempt=N —— 这就是它自己的复拍序号账本；空数组＝一次都没排。
function attemptsOf(ledger) {
  return ledger.log.map(entry => Number((entry.detail.match(/attempt=(\d+)/u) || [])[1]));
}

test('recoverComputerPostInputObservation returns null without capturing once the round is terminal', async () => {
  const h = recoveryHarness();
  h.context.terminalStatus = 'blocked';
  const result = await budgeted(h.api.recoverComputerPostInputObservation(h.context, 'computer_click', FAILED_INSPECTION),
    'recover terminalStatus');

  assert.equal(result, null, ':89 的 terminalStatus 必须交回 null（fail closed）');
  assert.equal(h.ledger.inspect, 0, 'captureComputerAssistNextObservation 调用 0 次');
  assert.equal(h.ledger.captureWindow, 0, '真取帧 0 次');
  assert.deepEqual(attemptsOf(h.ledger), [], '模块自己的 attempt 账本为空');
  assert.deepEqual(h.ledger.log, [], '一行复拍日志都没写');
  assert.equal(h.ledger.defer, 0);
  assert.deepEqual(h.ledger.publish, []);
  // 守卫真的被求值：activeComputerAssist 读到恰一次，说明 :89 的第一个析取项没有先拦住；
  // systemScreenLocked / quitting 一次都没读 —— 短路点正是 terminalStatus 这一项。
  assert.equal(h.reads.activeComputerAssist, 1, ':89 被求值过（不是更早的 !context 先返回）');
  assert.equal(h.reads.systemScreenLocked, 0, '短路在 :89，:92 的名字都读不到');
  assert.equal(h.reads.quitting, 0);
  assert.equal(h.ledger.live, 0, ':93 的租约探针也读不到');
});

test('recoverComputerPostInputObservation captures and retries when the same round is not terminal', async () => {
  const h = recoveryHarness();
  const result = await budgeted(h.api.recoverComputerPostInputObservation(h.context, 'computer_click', FAILED_INSPECTION),
    'recover not terminal');

  assert.equal(result.ok, true);
  assert.equal(result.status, 'input_sent');
  assert.deepEqual(attemptsOf(h.ledger), [1], '对照组：:113 的重拍循环真的排了第 1 次');
  assert.equal(h.ledger.inspect, 1, '取源核验真的发生了');
  assert.equal(h.ledger.captureWindow, 1, '真取帧真的发生了');
  assert.equal(h.ledger.rotate, 1);
  // 正路里 systemScreenLocked 会被读不止一次（:92 的入口 + :36 那句 capture_check 诊断），
  // 所以对照组只要求「读到过」；零读数的判据留在上面那条入口守卫用例里。
  assert.ok(h.reads.systemScreenLocked >= 1, 'terminalStatus 为空时 :92 的第一个名字照旧被读');
  assert.equal(h.reads.quitting, 1, 'quitting 读一次并放行');
  assert.ok(h.reads.activeComputerAssist >= 3, 'recover + 两次 capture 入口检查都读过 activeComputerAssist');
});

test('recoverComputerPostInputObservation returns null without capturing while the app is quitting', async () => {
  const h = recoveryHarness();
  h.state.quitting = true;
  const result = await budgeted(h.api.recoverComputerPostInputObservation(h.context, 'computer_type', FAILED_INSPECTION),
    'recover quitting');

  assert.equal(result, null, ':92 的 quitting 必须交回 null');
  assert.equal(h.ledger.inspect, 0, 'captureComputerAssistNextObservation 调用 0 次');
  assert.equal(h.ledger.captureWindow, 0, '真取帧 0 次');
  assert.deepEqual(attemptsOf(h.ledger), [], '模块自己的 attempt 账本为空');
  assert.deepEqual(h.ledger.log, []);
  assert.equal(h.ledger.defer, 0);
  assert.deepEqual(h.ledger.publish, []);
  // 守卫真的被求值到 :92 的第二项：terminalStatus 为空让前三个析取项全部放行，
  // systemScreenLocked 与 quitting 各读一次；quitting 为真后 || 短路，:93 的租约探针读不到。
  assert.equal(h.reads.activeComputerAssist, 1, ':89 被求值并放行');
  assert.equal(h.reads.systemScreenLocked, 1, ':92 的第一项被求值并放行');
  assert.equal(h.reads.quitting, 1, ':92 的第二项被求值 —— 短路点就是它');
  assert.equal(h.ledger.live, 0, '短路在 quitting，租约 live() 一次都没问');
});

test('recoverComputerPostInputObservation captures when the same round is not quitting', async () => {
  const h = recoveryHarness();
  const result = await budgeted(h.api.recoverComputerPostInputObservation(h.context, 'computer_type', FAILED_INSPECTION),
    'recover not quitting');

  assert.equal(result.ok, true);
  assert.equal(result.status, 'input_sent');
  assert.deepEqual(attemptsOf(h.ledger), [1], '对照组：quitting 为 false 时重拍循环真的排了第 1 次');
  assert.equal(h.ledger.inspect, 1);
  assert.equal(h.ledger.captureWindow, 1);
  assert.ok(h.ledger.live >= 1, '租约探针真的被问过（:93 入口与 :105 retryable 各一次）');
});

// ── C5 / desktop/backend-lifecycle.js:112 的 !deps.appToken 早退 ────────────────────────────────
const BASE_URL = 'http://127.0.0.1:54321';

function uploadHarness(overrides = {}) {
  const ledger = { fetch: [], log: [] };
  const state = { backendReady: true, appToken: 'tok-9f3c', ...overrides };
  const deps = {
    BASE_URL,
    createProgressBody: (bytes, onProgress) => ({ progressBodyBytes: bytes.length, hasProgress: typeof onProgress === 'function' }),
    log: (message, detail) => { ledger.log.push({ message, detail }); },
  };
  const reads = watchSlots(deps, state, ['backendReady', 'appToken']);
  const fetchStub = (url, init) => {
    ledger.fetch.push({ url, init });
    return Promise.resolve({ ok: true, status: 201, json: async () => ({ ok: true, id: 'att-1' }) });
  };
  const api = compileLifecycle(fetchStub, setTimeout)(deps);
  return { api, state, ledger, reads };
}

test('requestAttachmentUpload never reaches fetch when the backend has no app token yet', async () => {
  for (const token of ['', null, undefined]) {
    const h = uploadHarness({ appToken: token });
    const result = await budgeted(h.api.requestAttachmentUpload(Buffer.from('abc'), { signal: null }),
      'upload without token ' + String(token));

    assert.deepEqual(result, { ok: false, error: '机器人服务还没有启动完成。' }, 'appToken=' + String(token));
    assert.equal(h.ledger.fetch.length, 0, 'appToken=' + String(token) + ' 时 fetch 一次都不许调用');
    assert.deepEqual(h.ledger.log, [], '早退不写日志');
    // 守卫真的被求值：backendReady 与 appToken 各读一次（不是「函数没跑」那种 0）。
    assert.equal(h.reads.backendReady, 1, 'backendReady 被读一次并放行');
    assert.equal(h.reads.appToken, 1, 'appToken 被读一次 —— 短路点就是它');
  }
});

test('requestAttachmentUpload posts the progress body to the attachments route with the bearer token', async () => {
  const h = uploadHarness();
  const controller = new AbortController();
  const result = await budgeted(h.api.requestAttachmentUpload(Buffer.from('abcd'),
    { signal: controller.signal, onProgress: () => {}, headers: { 'x-trace': 't1' } }), 'upload with token');

  assert.equal(h.ledger.fetch.length, 1, '对照组：:114 的 fetch 真的会被调用');
  const [request] = h.ledger.fetch;
  assert.equal(request.url, BASE_URL + '/app/api/attachments');
  assert.equal(request.init.method, 'POST');
  assert.deepEqual(request.init.body, { progressBodyBytes: 4, hasProgress: true });
  assert.equal(request.init.duplex, 'half');
  assert.deepEqual(request.init.headers, { authorization: 'Bearer tok-9f3c', 'content-length': '4', 'x-trace': 't1' });
  assert.equal(request.init.signal, controller.signal);
  assert.deepEqual(result, { ok: true, id: 'att-1' });
  assert.equal(h.reads.appToken, 2, 'token 被读两次：:112 的守卫与 :119 的请求头');
});

// ── C6 / desktop/backend-lifecycle.js:93 的 hasExited 早退 ────────────────────────────────────
function stopHarness(options = {}) {
  const ledger = { invalidate: 0, clearRecovery: [], cancelAssist: 0, cancelTool: [], stop: [], taskkill: [], settle: [] };
  const child = { pid: 4242, exitCode: 1 };
  const state = { backend: child, backendReady: true, backendReadySince: 111, appToken: 'tok-9f3c', backendExitExpected: null };
  const deps = {
    computerOwnedDraftHost: { invalidate: () => { ledger.invalidate += 1; } },
    clearBackendRecovery: (...args) => { ledger.clearRecovery.push(args); },
    computerV2Entry: { isBusy: () => false },
    activeComputerAssist: null,
    cancelComputerAssist: async () => { ledger.cancelAssist += 1; },
    cancelActiveDesktopToolRequest: reason => { ledger.cancelTool.push(reason); },
    hasExited: () => options.hasExited === true,
    stopChildProcess: async (previous, force, opts) => { ledger.stop.push({ previous, force, opts }); return options.stopped !== false; },
    taskkillTree: (target, opts) => { ledger.taskkill.push({ target, opts }); return true; },
    settleExpectedExit: (expected, previous, stopped) => { ledger.settle.push({ expected, previous, stopped }); return { settled: true }; },
    log: () => {},
  };
  const reads = watchSlots(deps, state, ['backend', 'backendReady', 'backendReadySince', 'appToken', 'backendExitExpected']);
  const api = compileLifecycle(() => { throw Error('stopManagedBackend must not fetch'); }, setTimeout)(deps);
  return { api, state, ledger, reads, child };
}

test('stopManagedBackend does not call stopChildProcess for a child that already exited', async () => {
  const h = stopHarness({ hasExited: true });
  const result = await budgeted(h.api.stopManagedBackend(), 'stop already-exited child');

  assert.equal(result, true);
  assert.equal(h.ledger.stop.length, 0, 'stopChildProcess 一次都不许调用');
  assert.equal(h.ledger.taskkill.length, 0, 'taskkillTree 一次都不许调用');
  assert.deepEqual(h.ledger.settle, [], 'settleExpectedExit 也不许调用');
  assert.equal(h.state.backend, null, ':94 把已退出的子进程从槽里清掉');
  assert.equal(h.state.backendExitExpected, null, ':98 没来得及把「期望退出」标记挂上去');
  // 函数体确实执行到了 :93 之后：:83-:92 的七件事都生效了，所以上面的 0 不是「函数没跑」。
  assert.equal(h.ledger.invalidate, 1, ':83 草稿宿主照旧失效');
  assert.deepEqual(h.ledger.clearRecovery, [[true]], ':84 恢复计时器照旧清');
  assert.deepEqual(h.ledger.cancelTool, ['backend_stopping'], ':88 桌面工具请求照旧取消');
  assert.equal(h.ledger.cancelAssist, 0, '没有在跑的电脑协助时不动它');
  assert.equal(h.state.appToken, '', ':92 token 先被清掉');
  assert.equal(h.state.backendReady, false);
  assert.equal(h.state.backendReadySince, 0);
});

test('stopManagedBackend stops a live child through stopChildProcess and wires both taskkill arms', async () => {
  const h = stopHarness({ hasExited: false });
  const result = await budgeted(h.api.stopManagedBackend(), 'stop live child');

  assert.equal(result, true);
  assert.equal(h.ledger.stop.length, 1, '对照组：:99 的 stopChildProcess 真的会被调用');
  const [call] = h.ledger.stop;
  assert.equal(call.previous, h.child, '停的是槽里那个子进程');
  assert.equal(call.opts.forceAfterMs, 2000);
  assert.equal(call.opts.timeoutMs, 8000);
  assert.equal(typeof call.force, 'function', ':99 第二个实参是强制收尾臂');
  assert.equal(typeof call.opts.gentleKill, 'function', ':104 温柔收尾臂接的是 taskkill 不带 /f');
  assert.equal(call.opts.gentleKill(h.child), true);
  assert.equal(call.force(h.child), true);
  assert.deepEqual(h.ledger.taskkill, [{ target: h.child, opts: { force: false } }, { target: h.child, opts: { force: true } }],
    '两支分别以 force:false / force:true 落地');
  assert.deepEqual(h.ledger.settle, [{ expected: h.child, previous: h.child, stopped: true }],
    ':106 把「期望退出」与上一任子进程、停止结果一起交给结算');
  assert.deepEqual(h.state.backendExitExpected, { settled: true }, '结算的返回值写回槽里');
  assert.equal(h.state.backend, null, ':107 停成功且槽没易主时清空');
});

// ── C7 / desktop/backend-lifecycle.js:22 的早退（quitting 或 退出事件来自别的子进程）──────────────
function scheduleHarness(options = {}) {
  const ledger = { timeouts: [], callback: null, policy: 0, uptimeMs: null, clear: 0, publish: [], log: [], start: 0 };
  const child = { pid: 5150, exitCode: 1 };
  // 同形不同引用：判据是 ===，不是长得像。
  const stale = { pid: 5150, exitCode: 1 };
  const state = { backend: options.backend === 'stale' ? stale : child, quitting: options.quitting === true,
    backendRecoveryTimer: 'timer-previous', backendError: '' };
  const deps = {
    backendRecoveryPolicy: { onUnexpectedExit: uptimeMs => {
      ledger.policy += 1; ledger.uptimeMs = uptimeMs;
      return { delayMs: 2500, attempt: 2, maxAttempts: 5 };
    } },
    readEngineErrorLogTail: () => 'tail',
    log: (message, detail) => { ledger.log.push({ message, detail }); },
    publishBackendState: next => { ledger.publish.push(next); },
    clearBackendRecovery: () => { ledger.clear += 1; },
    startBackend: async () => { ledger.start += 1; return { ready: true, port: 9000 }; },
  };
  const reads = watchSlots(deps, state, ['backend', 'quitting', 'backendRecoveryTimer', 'backendError']);
  const timerStub = (fn, ms) => { ledger.timeouts.push(ms); ledger.callback = fn; return { timer: 'timer-next' }; };
  const api = compileLifecycle(() => { throw Error('scheduleBackendRecovery must not fetch'); }, timerStub)(deps);
  return { api, state, ledger, reads, child, stale };
}

test('scheduleBackendRecovery ignores an exit reported for a child the slot no longer holds', () => {
  const h = scheduleHarness({ backend: 'stale' });
  h.api.scheduleBackendRecovery(h.child, 1234, 1, null);

  assert.deepEqual(h.ledger.timeouts, [], 'setTimeout 一次都不许挂');
  assert.equal(h.state.backendRecoveryTimer, 'timer-previous', '恢复计时器槽没被覆盖 —— 恢复没有排队');
  assert.equal(h.ledger.policy, 0, ':23 的恢复策略一次都没问');
  assert.equal(h.ledger.clear, 0, ':36 的 clearBackendRecovery 一次都没调');
  assert.deepEqual(h.ledger.publish, [], '状态一次都没发');
  assert.deepEqual(h.ledger.log, [], '一行日志都没写');
  assert.equal(h.state.backendError, '');
  // 守卫真的被求值：两个析取项都读到（短路不在 quitting，而是第二个析取项）。
  assert.equal(h.reads.quitting, 1);
  assert.equal(h.reads.backend, 1, '第二个析取项被求值 —— 短路点就是它');
});

test('scheduleBackendRecovery ignores an exit while the app is quitting', () => {
  const h = scheduleHarness({ quitting: true });
  h.api.scheduleBackendRecovery(h.child, 1234, 1, null);

  assert.deepEqual(h.ledger.timeouts, [], 'setTimeout 一次都不许挂');
  assert.equal(h.state.backendRecoveryTimer, 'timer-previous', '恢复没有排队');
  assert.equal(h.ledger.policy, 0);
  assert.equal(h.ledger.clear, 0);
  assert.deepEqual(h.ledger.publish, []);
  assert.equal(h.reads.quitting, 1, '第一个析取项被求值并短路');
  assert.equal(h.reads.backend, 0, 'quitting 为真时 || 短路，backend 一次都不读');
});

test('scheduleBackendRecovery queues one delayed restart for the child it still owns', async () => {
  const h = scheduleHarness();
  h.api.scheduleBackendRecovery(h.child, 1234, 1, null);

  assert.deepEqual(h.ledger.timeouts, [2500], '对照组：setTimeout 用 policy 给的 delayMs 挂一次');
  assert.equal(h.ledger.uptimeMs, 1234, 'policy 拿到的就是这次上电时长');
  assert.equal(h.ledger.clear, 1);
  const expectedError = '机器人服务意外退出；将在 3 秒后自动重试（2/5）。';
  assert.equal(h.state.backendError, expectedError);
  assert.deepEqual(h.ledger.publish, [{ ready: false, error: expectedError }]);
  assert.deepEqual(h.state.backendRecoveryTimer, { timer: 'timer-next' }, '计时器句柄进了槽');
  await budgeted(h.ledger.callback(), 'recovery timer callback');
  assert.equal(h.ledger.start, 1, '定时器回调真的接到 startBackend');
  assert.deepEqual(h.ledger.publish[1], { ready: true, port: 9000 });
  assert.equal(h.state.backendRecoveryTimer, null, '回调先把自己从槽里摘掉');
});

test('this file stays inside its 15 second wall-clock budget', () => {
  assert.ok(fileElapsedMs() < FILE_BUDGET_MS, '整文件耗时 ' + fileElapsedMs() + 'ms 必须小于 ' + FILE_BUDGET_MS + 'ms');
});
