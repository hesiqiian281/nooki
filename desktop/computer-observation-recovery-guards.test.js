'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs');

// 观测回收族的三个零断言守卫（desktop/computer-observation-recovery.js 的 :51 / :104-107 / :91）。
// 装配方式与 computer-assist-flow.test.js 里 observationSource 那段同型：读模块源码、去掉 module.exports、
// 在 new Function 里原样执行，再用 createComputerObservation(deps) 装回三个名字 ——
// 工厂体一字不动地跑，所以这些用例量的是实现本身，不是测试自己的桩。
const source = fs.readFileSync(require.resolve('./computer-observation-recovery'), 'utf8')
  .replace(/^module\.exports = .*;?$/mu, '');
const createComputerObservation = new Function(source + '\nreturn createComputerObservation;\n')();

// 每个 await 都套硬预算：判据改坏时要红在一条明确命名的失败上，不允许挂住。
async function budgeted(promise, label, ms = 2000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' exceeded ' + ms + 'ms')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

const ROOT_HANDLE = 'window:1000:7';
const FRAME = { dataUrl: 'data:image/jpeg;base64,frame' };
// 复拍看见的「目标不在前台」：真机 run 764319c6904d 里租约监视器抢回前台的中间态。
const FAILED_INSPECTION = { ok: false, status: 'target_not_foreground' };

// 每个用例自己造一份最小 deps 视图：用到的名字一律给显式桩，没用到的一个也不省 ——
// 拿 {} 兜底会让「守卫没生效」变成 TypeError，而不是一条能读出判据的断言失败。
function harness() {
  const ledger = { captureAttempts: 0, captureWindow: 0, log: [], pause: [], resume: 0, settlePause: 0,
    defer: 0, publish: [], diagnostic: [] };
  const context = {
    session: { settlePause() { ledger.settlePause += 1; }, get: () => ({ status: 'running' }) },
    windowLease: { root: { handle: ROOT_HANDLE }, live: () => true },
    binding: { handle: ROOT_HANDLE, sourceId: ROOT_HANDLE, processId: 1, title: '无害标靶' },
    verifyingInput: true, inputInFlight: false, manualPause: false, cancelled: false,
    terminalStatus: '', authorization: { grantId: 'grant-1' }, observation: FRAME,
  };
  const deps = {
    activeComputerAssist: context, systemScreenLocked: false, quitting: false,
    computerV2Entry: { isGrantCurrent: () => true },
    COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS: 2, COMPUTER_POST_INPUT_RECOVERY_WAIT_MS: 1,
    // :34 的取源核验：每次真的进了 captureComputerAssistNextObservation 都会先走它一次，
    // 所以这个计数就是那个函数的调用次数（:114 是模块内的词法调用，从外面包不住）。
    // 前置 clearComputerStrayWindow 恒为 false，:40 的第二次核验不会发生，计数才干净。
    inspectComputerTargetBinding: async () => { ledger.captureAttempts += 1; return { ok: true, status: 'foreground' }; },
    clearComputerStrayWindow: async () => false,
    captureComputerWindowObservation: async () => { ledger.captureWindow += 1;
      return { ok: true, observation: { dataUrl: 'data:image/jpeg;base64,next' } }; },
    rotateComputerObservation: () => true,
    publishComputerAssistStatus: (status, message) => { ledger.publish.push({ status, message }); },
    pauseComputerAssist: async reason => { ledger.pause.push({ reason }); return { ok: true }; },
    resumeLeaseComputerAssist: async () => { ledger.resume += 1; return { ok: true, reobserveRequired: false }; },
    deferComputerPostInputObservation: () => { ledger.defer += 1; return false; },
    observationFailureDiagnostic: () => 'target_not_foreground',
    logComputerDiagnostic: (_, phase) => { ledger.diagnostic.push(phase); },
    log: (message, detail) => { ledger.log.push({ message, detail }); },
  };
  const observation = createComputerObservation(deps);
  return { deps, context, ledger, failure: { status: 'target_not_foreground' },
    capture: observation.captureComputerAssistNextObservation,
    recover: observation.recoverComputerPostInputObservation };
}

// 模块自己在 :115 写下 attempt=N，这就是它自己的复拍序号账本。
function attemptsOf(ledger) {
  return ledger.log.map(entry => Number((entry.detail.match(/attempt=(\d+)/u) || [])[1]));
}

// ── :51 租约监视器申请暂停的返程里用户自己按了暂停：fail closed，不许把手动暂停顶掉 ──────────────
test('captureComputerAssistNextObservation keeps a user pause that lands while window_refresh pause settles', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.captureAttempts += 1; return FAILED_INSPECTION; };
  // 用户按下的暂停正好落在 deps.pauseComputerAssist 的返程上 —— :51 第二个判据就是这一刻。
  h.deps.pauseComputerAssist = async reason => {
    h.ledger.pause.push({ reason });
    h.context.manualPause = true;
    return { ok: true };
  };
  const result = await budgeted(h.capture(h.context), 'capture manualPause race');

  assert.equal(result, FAILED_INSPECTION, '必须原样交回 current，不许换成自愈后的 {ok:true,paused:true}');
  assert.equal(h.context.manualPause, true, '用户按下的暂停必须留着');
  assert.deepEqual(h.ledger.pause.map(entry => entry.reason), ['window_refresh'], '只以 window_refresh 的理由申请过暂停');
  assert.equal(h.ledger.resume, 0, 'resumeLeaseComputerAssist 一次都不许调用');
  assert.equal(h.ledger.settlePause, 0, 'settlePause 一次都不许调用（那是把暂停顶掉的第一步）');
  assert.equal(h.ledger.captureAttempts, 1, '只做了一次取源核验，没有复拍第二张');
});

// ── :104-107 重拍之间租约换了窗口：不许拍第二张 ────────────────────────────────────
test('recoverComputerPostInputObservation stops after the first retry when the lease switched windows', async () => {
  const h = harness();
  // 不落进 :50 的租约自愈分支：这里量的是重拍循环的再判据，不是那边。
  h.context.verifyingInput = false;
  h.deps.inspectComputerTargetBinding = async () => {
    h.ledger.captureAttempts += 1;
    if (h.ledger.captureAttempts === 1) {
      // 第一张复拍途中，租约监视器把窗口重锁到了另一个窗口（refreshComputerWindowLease 的下一步）。
      h.context.windowLease.root = { handle: 'window:2000:9' };
      return FAILED_INSPECTION;
    }
    return { ok: true, status: 'foreground' };
  };
  const result = await budgeted(h.recover(h.context, 'computer_click', h.failure), 'recover lease switched');

  assert.equal(result, null, '租约换了窗口之后必须交回 null（fail closed），不许把新窗口的帧当这一步的证据');
  assert.deepEqual(attemptsOf(h.ledger), [1], '复拍只发生 1 次；删掉 handle 判据后会变成 [1,2] 并返回 input_sent');
  assert.equal(h.ledger.captureAttempts, 1, 'captureComputerAssistNextObservation 的调用次数必须是 1');
  assert.equal(h.ledger.captureWindow, 0, '窗口换了之后一次都不许真的取帧');
});

// ── :91 已发出但结果不确定的输入绝不重拍 ───────────────────────────────────────
test('recoverComputerPostInputObservation never retries a failure whose status is input_uncertain', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.captureAttempts += 1; return FAILED_INSPECTION; };
  // 把 :90 的 failure.uncertain 显式关掉，红只可能来自 :91 状态字集合里少了 input_uncertain。
  const result = await budgeted(h.recover(h.context, 'computer_type', { status: 'input_uncertain', uncertain: false }),
    'recover input_uncertain');

  assert.equal(result, null, '必须交回 null，交给调用方 stop');
  assert.equal(h.ledger.captureAttempts, 0, 'captureComputerAssistNextObservation 一次都不许调用');
  assert.deepEqual(attemptsOf(h.ledger), [], '模块自己那条 attempt 账本必须是空的');
  assert.equal(h.ledger.log.length, 0, 'log 一次都不许调用（一行重拍日志都不该出现）');
  assert.equal(h.ledger.defer, 0, '也不许落到 defer（那会给用户留一条「已暂停」的假象）');
});

// ── 对照组：入口判据全放行时复拍真的会跑，上面那些 0 次不是「函数压根没跑」 ──────────────────
test('recoverComputerPostInputObservation does retry when nothing is wrong (control for the zero-count cases)', async () => {
  const h = harness();
  h.context.verifyingInput = false;
  // 第一张看见 target_not_foreground，第二张看见前台：一路走通，这一步落成 input_sent。
  h.deps.inspectComputerTargetBinding = async () => {
    h.ledger.captureAttempts += 1;
    return h.ledger.captureAttempts === 1 ? FAILED_INSPECTION : { ok: true, status: 'foreground' };
  };
  const result = await budgeted(h.recover(h.context, 'computer_click', h.failure), 'recover control');

  assert.equal(result.ok, true, '对照组必须真的重拍成功');
  assert.equal(result.status, 'input_sent');
  assert.equal(result.observation, FRAME.dataUrl, '交回的观测就是这一步的新帧');
  assert.deepEqual(attemptsOf(h.ledger), [1, 2], '对照组必须留下两条 attempt（证明账本能区分 1 次与 2 次）');
  assert.equal(h.ledger.captureWindow, 1, '只取了一张帧');
});

// ── :89-:96 的其余入口判据：每个都只用「复拍次数 / 日志条数为 0」当判据 ─────────────────────
const entryGuards = [
  ['activeComputerAssist 已经不是这一轮', h => { h.deps.activeComputerAssist = { stale: true }; }],
  ['整轮已取消', h => { h.context.cancelled = true; }],
  ['整轮已判死（terminalStatus 非空）', h => { h.context.terminalStatus = 'failed'; }],
  ['failure.uncertain 为真', h => { h.failure.uncertain = true; }],
  ['failure.status 是 cancelled', h => { h.failure.status = 'cancelled'; }],
  ['屏幕已锁', h => { h.deps.systemScreenLocked = true; }],
  ['应用正在退出', h => { h.deps.quitting = true; }],
  ['窗口租约已经不活', h => { h.context.windowLease.live = () => false; }],
  ['窗口租约整个没了', h => { h.context.windowLease = undefined; }],
  ['绑定窗口不是租约的根窗口', h => { h.context.binding.handle = 'window:3000:11'; }],
  ['没有电脑 v2 入口', h => { h.deps.computerV2Entry = undefined; }],
  ['授权已经过期', h => { h.deps.computerV2Entry = { isGrantCurrent: () => false }; }],
  ['用户已手动暂停', h => { h.context.manualPause = true; }],
];
for (const [name, breakIt] of entryGuards) {
  test('recoverComputerPostInputObservation makes zero retries when ' + name, async () => {
    const h = harness();
    h.deps.inspectComputerTargetBinding = async () => { h.ledger.captureAttempts += 1; return FAILED_INSPECTION; };
    breakIt(h);
    const result = await budgeted(h.recover(h.context, 'computer_click', h.failure), name);

    assert.equal(result, null, name + '：必须交回 null');
    assert.equal(h.ledger.captureAttempts, 0, name + '：captureComputerAssistNextObservation 一次都不许调用');
    assert.equal(h.ledger.log.length, 0, name + '：log 一次都不许调用');
    assert.equal(h.ledger.captureWindow, 0, name + '：一次都不许真的取帧');
  });
}

// ── :108-112 等完并发自愈之后还要再判一次 ──────────────────────────────────────
test('recoverComputerPostInputObservation makes zero retries when the awaited pause promise ends in a cancel', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.captureAttempts += 1; return FAILED_INSPECTION; };
  h.context.pausePromise = Promise.resolve().then(() => { h.context.cancelled = true; });
  const result = await budgeted(h.recover(h.context, 'computer_click', h.failure), 'recover cancel during pause wait');

  assert.equal(result, null, '等出取消之后必须交回 null');
  assert.equal(h.ledger.captureAttempts, 0, '这种「等着等着被取消」一张都不许拍');
  assert.equal(h.ledger.log.length, 0, 'log 一次都不许调用');
});

// ── :123 重拍之后再判：第一张之后整轮被取消，不许拍第二张 ────────────────────────────
test('recoverComputerPostInputObservation stops at the second gate when the retry itself cancels the round', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => {
    h.ledger.captureAttempts += 1;
    h.context.cancelled = true;
    return FAILED_INSPECTION;
  };
  const result = await budgeted(h.recover(h.context, 'computer_click', h.failure), 'recover cancel mid loop');

  assert.equal(result, null, '第一张之后就该收手，交回 null');
  assert.equal(h.ledger.captureAttempts, 1, ':123 的再判据要拦住第二张（实测只能是 1，不能是 2）');
  assert.deepEqual(attemptsOf(h.ledger), [1], '账本上只该有一条 attempt=1');
});
