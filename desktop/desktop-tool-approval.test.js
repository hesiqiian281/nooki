'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

// desktop/desktop-tool-approval.js 的行为测试：审批泵 :13-:64、取消族 :66-:88、动作入口 :90-:118。
// 装配照 desktop/backend-bridge-guards.test.js:12-14 —— 读模块源码 → 去掉 module.exports → new Function 里
// 原样执行 → createDesktopToolApproval(deps)。工厂体一字不动，量的是实现本身，且全程不 require electron。
// setTimeout / clearTimeout / Date 必须走形参：模块 :19 :25 直接调全局 setTimeout（700ms 退避）、:71 调
// clearTimeout、:93 :109 :112 调 Date.now，deps 里没有它们的位置 —— 形参是不碰实现文件唯一能换成桩的缝
// （同 zero-coverage-guards.test.js:19-21 对 backend-lifecycle 的 fetch / setTimeout）。:19 的 700ms 因此不会真等。
const source = fs.readFileSync(require.resolve('./desktop-tool-approval'), 'utf8')
  .replace(/^module\.exports = .*;?$/mu, '');
const compileApproval = new Function('setTimeout', 'clearTimeout', 'Date',
  source + '\nreturn createDesktopToolApproval;\n');

const NOW = 1_700_000_000_000;
// 脚本用尽 = 这一轮之后不许再轮。泵是 while (!deps.quitting) 死循环 + 700ms 睡眠，每条例题都必须自带
// 收尾条件：脚本耗尽时把 quitting 立起来，让 :17 在看门处退出，泵的 Promise 才会 resolve。
const TERMINATE = Symbol('approval-script-exhausted');
const tick = () => new Promise((resolve) => setImmediate(resolve));

// 每条 await 都套 2 秒硬预算：判据被改坏时要红在一条明确命名的失败上，不许把全量挂到外部超时。
async function budgeted(promise, label, ms = 2000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' exceeded ' + ms + 'ms')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// 审批泵的应答脚本：/app/api/approvals/next 按调用次序取一条，respond 单独给一份答案；
// 脚本用尽 → TERMINATE（由 deps.requestApi 桩翻译成「这一轮之后退出」）。
function approvalsScript(steps, respondResult) {
  const queue = steps.slice();
  return (call) => {
    if (call.path === '/app/api/approvals/respond') {
      return respondResult === undefined ? { ok: true } : respondResult;
    }
    if (call.path !== '/app/api/approvals/next') return { ok: true };
    if (queue.length === 0) return TERMINATE;
    const step = queue.shift();
    return typeof step === 'function' ? step(call) : step;
  };
}

function pendingRequest(overrides) {
  return Object.assign({
    requestId: 'req-1', runId: 'run-7', stepId: 'step-3', deadlineTimer: { timer: 11 },
  }, overrides || {});
}

// deps 视图照 main.js 的注入块（desktop/main.js:3259-3283）装配：既读又写的三个槽
// （approvalPumpRunning / activeDesktopToolRequest / activeDesktopActionRequestId）走访问器，
// 顺手把 approvalPumpRunning 的每一次写入记进账本 —— :15 与 :62 是同一个槽的两端。
function harness(options) {
  const opts = options || {};
  const ledger = {
    log: [], requests: [], delays: [], sleeps: 0, resets: 0, schedules: [], dialogs: [], dialogOptions: [],
    verdicts: [], shown: 0, focused: 0, kills: 0, decorations: [], uia: [], clearedTimers: [],
    pumpRunningWrites: [],
  };
  const clock = { now: opts.now === undefined ? NOW : opts.now };
  const state = {
    approvalPumpRunning: opts.approvalPumpRunning === true,
    activeDesktopToolRequest: opts.pending === undefined ? null : opts.pending,
    activeDesktopActionRequestId: opts.activeDesktopActionRequestId === undefined
      ? null : opts.activeDesktopActionRequestId,
  };
  const mainWindow = opts.mainWindow === undefined ? {
    isDestroyed: () => opts.mainWindowDestroyed === true,
    show: () => { ledger.shown += 1; },
    focus: () => { ledger.focused += 1; },
  } : opts.mainWindow;

  const deps = {};
  Object.defineProperty(deps, 'approvalPumpRunning', {
    get: () => state.approvalPumpRunning,
    set: (value) => { ledger.pumpRunningWrites.push(value); state.approvalPumpRunning = value; },
    enumerable: true, configurable: true,
  });
  Object.defineProperty(deps, 'activeDesktopToolRequest', {
    get: () => state.activeDesktopToolRequest,
    set: (value) => { state.activeDesktopToolRequest = value; },
    enumerable: true, configurable: true,
  });
  Object.defineProperty(deps, 'activeDesktopActionRequestId', {
    get: () => state.activeDesktopActionRequestId,
    set: (value) => { state.activeDesktopActionRequestId = value; },
    enumerable: true, configurable: true,
  });
  Object.assign(deps, {
    quitting: false,
    backendReady: opts.backendReady === undefined ? true : opts.backendReady,
    appToken: opts.appToken === undefined ? 'tok-app-token' : opts.appToken,
    activeUiaChild: opts.activeUiaChild === undefined ? null : opts.activeUiaChild,
    desktopToolTargets: opts.desktopToolTargets || new Set(['target-a']),
    desktopToolSnapshots: opts.desktopToolSnapshots || new Map([['snap-1', { refs: [] }]]),
    approvalPumpRecovery: {
      reset: () => { ledger.resets += 1; },
      schedule: (run, error) => { ledger.schedules.push({ run, error }); },
    },
    log: (message, detail) => { ledger.log.push({ message, detail }); },
    normalizeDshApprovalRequest: opts.normalize
      || ((request) => ({ requestId: 'req-1', summary: 'open notepad', raw: request })),
    dshApprovalDialogOptions: (approval) => {
      const built = { question: 'allow ' + approval.summary };
      ledger.dialogOptions.push(built);
      return built;
    },
    shouldApproveDshRequest: (approval, response, locked) => {
      ledger.verdicts.push({ approval, response, locked });
      return opts.verdict === undefined ? true : opts.verdict;
    },
    dialog: {
      showMessageBox: async (parent, built) => {
        ledger.dialogs.push({ parent, built });
        if (opts.dialogError) throw Error(opts.dialogError);
        return opts.dialogAnswer || { response: 0 };
      },
    },
    mainWindow,
    systemScreenLocked: opts.systemScreenLocked === true,
    computerOverlay: {
      withoutDecoration: async (...args) => {
        ledger.decorations.push(args);
        return await args[0]();
      },
    },
    performUiaActionRequest: (snapshots, payload, actionType, actionOptions) => {
      ledger.uia.push({
        snapshots, payload, actionType, options: actionOptions,
        overlayDepth: ledger.decorations.length, actionRequestId: state.activeDesktopActionRequestId,
      });
      if (opts.uiaError) throw Error(opts.uiaError);
      if (opts.duringAction) opts.duringAction(deps, actionOptions);
      return opts.uiaResult === undefined ? { ok: true, status: 'executed' } : opts.uiaResult;
    },
  });
  // 请求桩是唯一的出网口：记下每一笔 (path, options)，并在返回前让出一个宏任务。
  // 让出宏任务这件事是安全网的一部分 —— 泵若在微任务里空转，budgeted 的定时器永远轮不到。
  deps.requestApi = async (path, requestOptions) => {
    const call = { path, options: requestOptions, sleepsBefore: ledger.sleeps };
    ledger.requests.push(call);
    await tick();
    if (opts.requestThrows && path === '/app/api/approvals/next') throw Error(opts.requestThrows);
    const answer = opts.respond ? opts.respond(call) : { ok: true };
    if (answer === TERMINATE) { deps.quitting = true; return { ok: false }; }
    return answer;
  };

  const clockApi = {
    setTimeout: (fn, ms) => {
      ledger.delays.push(ms);
      ledger.sleeps += 1;
      const maxSleeps = opts.maxSleeps === undefined ? 2 : opts.maxSleeps;
      if (ledger.sleeps >= maxSleeps) deps.quitting = true;
      setImmediate(fn);
      return { delayMs: ms, sleep: ledger.sleeps };
    },
    clearTimeout: (handle) => { ledger.clearedTimers.push(handle); },
    date: { now: () => clock.now },
  };
  const createApproval = compileApproval(clockApi.setTimeout, clockApi.clearTimeout, clockApi.date);
  return { deps, ledger, state, clock, mainWindow, api: createApproval(deps) };
}

function paths(ledger) { return ledger.requests.map((call) => call.path); }

// ═══ runDesktopApprovalPump ═══════════════════════════════════════════════════════════════════

test(':14 approvalPumpRunning 已为 true 时直接返回，一次 requestApi 都不发', async () => {
  const h = harness({ approvalPumpRunning: true });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump early return');
  assert.deepEqual(h.ledger.requests, [], ':14 早退发生在 :22 之前，出网 0 次');
  assert.deepEqual(h.ledger.delays, [], ':18 的退避也一次没睡');
  assert.deepEqual(h.ledger.pumpRunningWrites, [], ':14 早退在 :15 的赋值之前，槽没有被重新写 true');
  assert.equal(h.state.approvalPumpRunning, true, '早退不许把别人的运行标记清掉（:62 的 finally 没进）');
});

test(':18 backendReady 为假时等 700ms 再轮，且不发请求', async () => {
  const h = harness({ backendReady: false, maxSleeps: 2 });
  // 这条分支的循环体里只有 await 睡眠、没有 requestApi，所以「把 :19 的 await 删掉」会变成同步死循环 ——
  // 外部定时器和测试进程都没有插话的机会，只能挂到超时。把 deps.backendReady 换成计数 getter：
  // 同步空转会把读次数瞬间推过上限，异常从 :58 抛出，于是「删掉 await」红成一条断言，而不是一次挂死。
  let reads = 0;
  Object.defineProperty(h.deps, 'backendReady', {
    get() {
      reads += 1;
      if (reads > 6) throw Error('backendReady 被反复读：:19 的 await 不见了，泵在同步空转');
      return false;
    },
    enumerable: true, configurable: true,
  });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump backend not ready');
  assert.deepEqual(h.ledger.requests, [], '后端没起来时不许打 /app/api/approvals/next');
  assert.deepEqual(h.ledger.delays, [700, 700], ':19 传给 setTimeout 的毫秒数逐字是 700，且是 continue 再轮');
  assert.deepEqual(h.ledger.pumpRunningWrites, [true, false], ':15 起泵、:62 finally 复位');
  assert.deepEqual(h.ledger.schedules, [], ':60 的恢复没被触发：读次数停在上限之下，循环每轮都真的让出了');
  assert.deepEqual(h.ledger.log, [], ':59 的异常日志没有出现');
  assert.equal(reads, 2, '每轮开头读一次、两轮都在睡眠后 continue；第三轮在看门处就退出了，不再读');
});

test(':18 appToken 为空时同样退避 700ms 不发请求', async () => {
  const h = harness({ appToken: '', maxSleeps: 1 });
  // 同一条防线：这条分支里也没有 requestApi，删掉 :19 的 await 就是同步空转。
  let reads = 0;
  Object.defineProperty(h.deps, 'appToken', {
    get() {
      reads += 1;
      if (reads > 6) throw Error('appToken 被反复读：:19 的 await 不见了，泵在同步空转');
      return '';
    },
    enumerable: true, configurable: true,
  });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump no token');
  assert.deepEqual(h.ledger.requests, [], '没有 appToken 时不许打请求（:18 的第二个析取项）');
  assert.deepEqual(h.ledger.delays, [700], ':19 的 700ms');
  assert.deepEqual(h.ledger.schedules, [], ':60 的恢复没被触发');
  assert.equal(reads, 1, '一轮睡眠后 quit 置位，第二轮在看门处退出');
});

test(':22 成功轮次调用 approvalPumpRecovery.reset()，:28 无 request 时继续轮', async () => {
  const h = harness({ respond: approvalsScript([{ ok: true }]) });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump reset');
  assert.equal(h.ledger.resets, 1, ':23 ok 才 reset，且只 reset 一次');
  assert.deepEqual(paths(h.ledger), ['/app/api/approvals/next', '/app/api/approvals/next'],
    ':28 结果里没有 request 时 continue，所以又打了一轮');
  assert.equal(h.ledger.requests[1].sleepsBefore, 0, ':28 的 continue 不睡（第二笔请求发出前睡眠次数仍是 0）');
  assert.equal(h.ledger.log.length, 0, '无 request 不是异常，不记日志');
});

test(':24 失败轮次不 reset、不 respond，睡 700ms 后继续轮', async () => {
  const h = harness({ respond: approvalsScript([{ ok: false, error: 'backend down' }, { ok: false, error: 'backend down' }]), maxSleeps: 2 });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump failure backoff');
  assert.equal(h.ledger.resets, 0, ':22 的 if (result?.ok) 不成立，不许 reset');
  assert.deepEqual(h.ledger.delays, [700, 700], ':25 失败后退避 700ms，且真的再轮了一次（两段退避）');
  assert.deepEqual(paths(h.ledger), ['/app/api/approvals/next', '/app/api/approvals/next'], '失败之后继续轮');
  assert.equal(h.ledger.log.length, 0, '失败轮次本身不写日志');
});

test(':31 畸形审批请求记日志并拒绝：不弹框、不 respond', async () => {
  const h = harness({ respond: approvalsScript([{ ok: true, request: { kind: 'nope' } }]), normalize: () => null });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump malformed');
  assert.deepEqual(h.ledger.log, [{ message: 'Rejected malformed DSH approval request.', detail: undefined }],
    ':32 的日志正文逐字');
  assert.equal(h.ledger.dialogs.length, 0, '畸形请求不许弹框');
  assert.equal(h.ledger.verdicts.length, 0, 'shouldApproveDshRequest 没被调用');
  assert.deepEqual(paths(h.ledger), ['/app/api/approvals/next', '/app/api/approvals/next'],
    ':33 continue 之后继续轮，一次 respond 都没发');
});

test(':37 锁屏时不弹框，approved 保持 false', async () => {
  const h = harness({ systemScreenLocked: true, respond: approvalsScript([{ ok: true, request: { kind: 'open' } }]) });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump locked');
  assert.equal(h.ledger.dialogs.length, 0, ':37 锁屏不弹框');
  assert.equal(h.ledger.shown, 0, '锁屏时连 show() 都不该发生');
  assert.equal(h.ledger.focused, 0);
  assert.equal(h.ledger.verdicts.length, 0, 'approved 不是由 shouldApproveDshRequest 得出的（它没被调用）');
  const respond = h.ledger.requests.find((call) => call.path === '/app/api/approvals/respond');
  assert.deepEqual(JSON.parse(respond.options.body), { request_id: 'req-1', approved: false },
    ':50 approved 保持 false 并照发');
  assert.deepEqual(h.ledger.log, [{ message: 'DSH tool request rejected', detail: undefined }], ':55 拒绝日志');
});

test(':37 主窗口已销毁时不弹框', async () => {
  const h = harness({ mainWindowDestroyed: true, respond: approvalsScript([{ ok: true, request: { kind: 'open' } }]) });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump destroyed window');
  assert.equal(h.ledger.dialogs.length, 0, ':37 isDestroyed() 为真时不弹框');
  assert.equal(h.ledger.shown, 0);
  assert.equal(h.ledger.focused, 0);
  const respond = h.ledger.requests.find((call) => call.path === '/app/api/approvals/respond');
  assert.deepEqual(JSON.parse(respond.options.body), { request_id: 'req-1', approved: false });
});

test(':37 没有主窗口时同样不弹框', async () => {
  const h = harness({ mainWindow: null, respond: approvalsScript([{ ok: true, request: { kind: 'open' } }]) });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump no window');
  assert.equal(h.ledger.dialogs.length, 0, ':37 mainWindow 为空是同一个合取项');
  const respond = h.ledger.requests.find((call) => call.path === '/app/api/approvals/respond');
  assert.deepEqual(JSON.parse(respond.options.body), { request_id: 'req-1', approved: false });
});

test(':40-:43 正常弹框：选项来自 dshApprovalDialogOptions，approved 取自 shouldApproveDshRequest 的返回值', async () => {
  const h = harness({
    dialogAnswer: { response: 1 },
    verdict: true,
    respond: approvalsScript([{ ok: true, request: { kind: 'open' } }]),
  });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump approve');
  assert.equal(h.ledger.dialogs.length, 1);
  assert.equal(h.ledger.dialogs[0].parent, h.deps.mainWindow, ':40 弹框挂在主窗口上');
  assert.equal(h.ledger.dialogs[0].built, h.ledger.dialogOptions[0], ':41 第二实参就是 dshApprovalDialogOptions(approval) 的返回值');
  assert.equal(h.ledger.shown, 1, ':38 show() 一次');
  assert.equal(h.ledger.focused, 1, ':39 focus() 一次');
  assert.deepEqual(h.ledger.verdicts[0].approval,
    { requestId: 'req-1', summary: 'open notepad', raw: { kind: 'open' } }, ':43 第一实参是 normalize 之后的 approval');
  assert.equal(h.ledger.verdicts[0].response, 1, ':43 第二实参是 dialog 的 answer.response');
  assert.equal(h.ledger.verdicts[0].locked, false, ':43 第三实参是 systemScreenLocked');
  const respond = h.ledger.requests.find((call) => call.path === '/app/api/approvals/respond');
  assert.equal(respond.options.method, 'POST');
  assert.deepEqual(JSON.parse(respond.options.body), { request_id: 'req-1', approved: true }, ':50 approved 由返回值决定');
  assert.deepEqual(h.ledger.log, [{ message: 'DSH tool request approved once', detail: undefined }], ':55 批准日志');
});

test(':43 shouldApproveDshRequest 返回假时 approved 为假', async () => {
  const h = harness({
    dialogAnswer: { response: 0 },
    verdict: false,
    respond: approvalsScript([{ ok: true, request: { kind: 'open' } }]),
  });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump reject by verdict');
  assert.equal(h.ledger.dialogs.length, 1, '弹过框');
  const respond = h.ledger.requests.find((call) => call.path === '/app/api/approvals/respond');
  assert.deepEqual(JSON.parse(respond.options.body), { request_id: 'req-1', approved: false },
    'approved 是 :43 的返回值，不是 response 本身');
  assert.deepEqual(h.ledger.log, [{ message: 'DSH tool request rejected', detail: undefined }], ':55 拒绝日志');
});

test(':45 弹框抛错时记日志并按 approved=false 继续发响应', async () => {
  const h = harness({ dialogError: 'dialog exploded', respond: approvalsScript([{ ok: true, request: { kind: 'open' } }]) });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump dialog failure');
  assert.deepEqual(h.ledger.log, [
    { message: 'DSH approval dialog failed; rejecting request.', detail: 'dialog exploded' },
    { message: 'DSH tool request rejected', detail: undefined },
  ], ':46 的日志正文与 error.message');
  const respond = h.ledger.requests.find((call) => call.path === '/app/api/approvals/respond');
  assert.deepEqual(JSON.parse(respond.options.body), { request_id: 'req-1', approved: false },
    '弹框炸了也照样把拒绝发回去');
});

test(':52-:53 响应失败时记后端错误', async () => {
  const h = harness({
    respond: approvalsScript([{ ok: true, request: { kind: 'open' } }], { ok: false, error: 'approvals queue full' }),
  });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump respond failure');
  assert.deepEqual(h.ledger.log, [{ message: 'DSH approval response failed', detail: 'approvals queue full' }],
    ':53 第二实参是 response.error');
});

test(':53 响应失败且没有 error 时退回 unknown error', async () => {
  const h = harness({ respond: approvalsScript([{ ok: true, request: { kind: 'open' } }], { ok: false }) });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump respond failure without error');
  assert.deepEqual(h.ledger.log, [{ message: 'DSH approval response failed', detail: 'unknown error' }],
    ':53 的 || 兜底逐字');
});

test(':60 catch 里调度的是本模块闭包里的同一个函数对象，不是 deps 注入的同名绑定', async () => {
  const h = harness({ requestThrows: 'backend socket closed' });
  const injected = () => { throw Error('deps 里的同名绑定不该被调度'); };
  h.deps.runDesktopApprovalPump = injected;
  await budgeted(h.api.runDesktopApprovalPump(), 'pump throws');
  assert.deepEqual(h.ledger.log, [{ message: 'DSH approval pump stopped unexpectedly', detail: 'backend socket closed' }],
    ':59 的日志正文');
  assert.equal(h.ledger.schedules.length, 1, ':60 恢复只调度一次');
  assert.equal(h.ledger.schedules[0].run, h.api.runDesktopApprovalPump,
    ':60 第一个实参是模块内自引用的同一个函数对象（模块头 :7-:8 写明了理由）');
  assert.notEqual(h.ledger.schedules[0].run, injected, '走 deps 会拿到 main.js 的同名绑定');
  assert.equal(h.ledger.schedules[0].error.message, 'backend socket closed', ':60 第二个实参是 error 本身');
});

test(':62 finally 在抛错之后也把 approvalPumpRunning 复位为 false', async () => {
  const h = harness({ requestThrows: 'boom' });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump finally after throw');
  assert.deepEqual(h.ledger.pumpRunningWrites, [true, false], ':15 写 true、:62 写 false');
  assert.equal(h.state.approvalPumpRunning, false);
});

test(':62 finally 在正常退出之后把 approvalPumpRunning 复位为 false', async () => {
  const h = harness({ respond: approvalsScript([{ ok: true }]) });
  await budgeted(h.api.runDesktopApprovalPump(), 'pump normal exit');
  assert.deepEqual(h.ledger.pumpRunningWrites, [true, false]);
  assert.equal(h.state.approvalPumpRunning, false);
});

// ═══ cancelActiveDesktopToolRequest ═══════════════════════════════════════════════════════════

test(':67-:68 清掉 desktopToolTargets 与 desktopToolSnapshots', async () => {
  const h = harness({ pending: pendingRequest() });
  assert.equal(h.deps.desktopToolTargets.size, 1);
  assert.equal(h.deps.desktopToolSnapshots.size, 1);
  h.api.cancelActiveDesktopToolRequest();
  assert.equal(h.deps.desktopToolTargets.size, 0, ':67 目标表就地清空（不是换个空表）');
  assert.equal(h.deps.desktopToolSnapshots.size, 0, ':68 快照表就地清空');
  await tick();
});

test(':71 清掉 pending 的 deadlineTimer', async () => {
  const pending = pendingRequest();
  const h = harness({ pending });
  h.api.cancelActiveDesktopToolRequest();
  assert.equal(h.ledger.clearedTimers.length, 1, ':71 只清一次');
  assert.equal(h.ledger.clearedTimers[0], pending.deadlineTimer, ':71 清的就是这个 pending 的定时器句柄');
  assert.equal(h.deps.activeDesktopToolRequest, null, ':70 槽被置空');
  await tick();
});

test(':71 没有 deadlineTimer 时不调 clearTimeout', async () => {
  const h = harness({ pending: pendingRequest({ deadlineTimer: null }) });
  h.api.cancelActiveDesktopToolRequest();
  assert.deepEqual(h.ledger.clearedTimers, [], ':71 的 pending?.deadlineTimer 短路');
  await tick();
});

test(':72-:74 requestId 匹配时清 activeDesktopActionRequestId 并 kill activeUiaChild', async () => {
  const h = harness({
    pending: pendingRequest(),
    activeDesktopActionRequestId: 'req-1',
    activeUiaChild: { kill: () => { h.ledger.kills += 1; } },
  });
  h.api.cancelActiveDesktopToolRequest();
  assert.equal(h.ledger.kills, 1, ':74 子进程被 kill 一次');
  assert.equal(h.deps.activeDesktopActionRequestId, null, ':73 动作槽被清空');
  await tick();
});

test(':72 requestId 不匹配时既不清动作槽也不 kill', async () => {
  const h = harness({
    pending: pendingRequest(),
    activeDesktopActionRequestId: 'req-other',
    activeUiaChild: { kill: () => { h.ledger.kills += 1; } },
  });
  h.api.cancelActiveDesktopToolRequest();
  assert.equal(h.ledger.kills, 0, '别的请求在跑时不许 kill');
  assert.equal(h.deps.activeDesktopActionRequestId, 'req-other', ':72 的相等判断挡在这里');
  await tick();
});

test(':76 pending 为空时清表但一个请求都不发', async () => {
  const h = harness({ pending: null });
  h.api.cancelActiveDesktopToolRequest();
  await tick();
  assert.deepEqual(h.ledger.requests, [], ':76 pending 为空早退');
  assert.equal(h.deps.desktopToolTargets.size, 0, '清表在 :76 之前，照样发生');
  assert.equal(h.deps.desktopToolSnapshots.size, 0);
});

test(':76 backendReady 为假时不发取消请求', async () => {
  const h = harness({ pending: pendingRequest(), backendReady: false });
  h.api.cancelActiveDesktopToolRequest();
  await tick();
  assert.deepEqual(h.ledger.requests, [], ':76 的 !deps.backendReady');
  assert.equal(h.deps.desktopToolSnapshots.size, 0, '清表不受这条早退影响');
});

test(':76 appToken 为空时不发取消请求', async () => {
  const h = harness({ pending: pendingRequest(), appToken: '' });
  h.api.cancelActiveDesktopToolRequest();
  await tick();
  assert.deepEqual(h.ledger.requests, [], ':76 的 !deps.appToken');
});

test(':77-:83 取消请求打 /app/api/tools/cancel，body 三个字段逐字', async () => {
  const h = harness({ pending: pendingRequest() });
  h.api.cancelActiveDesktopToolRequest();
  await tick();
  assert.equal(h.ledger.requests.length, 1);
  assert.equal(h.ledger.requests[0].path, '/app/api/tools/cancel', ':77 的路径逐字（不是 approvals/cancel）');
  assert.equal(h.ledger.requests[0].options.method, 'POST', ':78 的方法是 POST');
  assert.equal(h.ledger.requests[0].options.body,
    JSON.stringify({ request_id: 'req-1', run_id: 'run-7', step_id: 'step-3' }),
    ':79-:83 三个字段的名字、次序与取值都逐字一致');
  assert.deepEqual(JSON.parse(h.ledger.requests[0].options.body),
    { request_id: 'req-1', run_id: 'run-7', step_id: 'step-3' });
});

test(':85 取消没被确认时记后端错误', async () => {
  const h = harness({ pending: pendingRequest(), respond: () => ({ ok: false, error: 'cancel rejected' }) });
  h.api.cancelActiveDesktopToolRequest();
  await tick();
  await tick();
  assert.deepEqual(h.ledger.log, [{ message: 'Desktop tool cancellation was not acknowledged', detail: 'cancel rejected' }],
    ':85 的日志正文与 result.error');
});

test(':86 取消被确认时记 reason；不带 error 的失败也走这一支', async () => {
  const ok = harness({ pending: pendingRequest(), respond: () => ({ ok: true }) });
  ok.api.cancelActiveDesktopToolRequest('user aborted');
  await tick();
  await tick();
  assert.deepEqual(ok.ledger.log, [{ message: 'Cancelled pending desktop tool request', detail: 'user aborted' }],
    ':86 第二实参是调用方给的 reason');
  const silent = harness({ pending: pendingRequest(), respond: () => ({ ok: false }) });
  silent.api.cancelActiveDesktopToolRequest();
  await tick();
  await tick();
  assert.deepEqual(silent.ledger.log, [{ message: 'Cancelled pending desktop tool request', detail: 'cancelled' }],
    ':85 的 && result?.error 缺一半时落到 else，reason 默认 cancelled');
});

// ═══ handleDesktopToolAction ══════════════════════════════════════════════════════════════════

function actionHarness(overrides) {
  return harness(Object.assign({ pending: pendingRequest({ expiresAtMs: NOW + 60_000 }) }, overrides || {}));
}

test(':91 锁屏时直接返回 denied，不碰 pending 也不派发动作', async () => {
  const h = actionHarness({ systemScreenLocked: true });
  const pending = h.deps.activeDesktopToolRequest;
  const result = await budgeted(h.api.handleDesktopToolAction({ snapshot_token: 'snap-1', ref: 'e5' }, 'type', 'req-1'),
    'locked denied');
  assert.deepEqual(result, { ok: false, status: 'denied', error: '系统已锁屏，控件操作已拒绝。' }, ':91 的返回体逐字');
  assert.equal(h.ledger.uia.length, 0, '锁屏时动作不派发');
  assert.equal(h.ledger.decorations.length, 0);
  assert.equal(h.deps.activeDesktopToolRequest, pending, '锁屏早退不改 pending');
  assert.equal(h.deps.activeDesktopActionRequestId, null, ':96 没执行');
});

test(':93 pending 为空时返回 cancelled', async () => {
  const h = actionHarness({ pending: null });
  const result = await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'no pending cancelled');
  assert.deepEqual(result, { ok: false, status: 'cancelled', error: '桌面操作请求已取消或过期。' });
  assert.equal(h.ledger.uia.length, 0);
  assert.equal(h.deps.activeDesktopActionRequestId, null);
});

test(':93 requestId 不匹配时返回 cancelled', async () => {
  const h = actionHarness();
  const result = await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-9'), 'mismatched cancelled');
  assert.deepEqual(result, { ok: false, status: 'cancelled', error: '桌面操作请求已取消或过期。' });
  assert.equal(h.ledger.uia.length, 0);
  assert.equal(h.deps.activeDesktopActionRequestId, null, ':96 在判断之后，不许先写上');
});

test(':93 expiresAtMs 正好等于现在时返回 cancelled（<= 而不是 <）', async () => {
  const h = actionHarness({ pending: pendingRequest({ expiresAtMs: NOW }) });
  const result = await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'expired cancelled');
  assert.deepEqual(result, { ok: false, status: 'cancelled', error: '桌面操作请求已取消或过期。' });
  assert.equal(h.ledger.uia.length, 0, '过期的请求不许派发');
});

test(':93 剩 1 毫秒过期的请求仍然放行（<= 而不是 <）', async () => {
  const h = actionHarness({ pending: pendingRequest({ expiresAtMs: NOW + 1 }) });
  const result = await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'one ms left');
  assert.deepEqual(result, { ok: true, status: 'executed' }, ':93 用的是 <=，剩 1ms 不算过期');
  assert.equal(h.ledger.uia.length, 1);
});

test(':98 动作经 computerOverlay.withoutDecoration 执行，第二个实参是 0', async () => {
  const h = actionHarness();
  const args = { snapshot_token: 'snap-1', ref: 'e5', text: 'hello' };
  const result = await budgeted(h.api.handleDesktopToolAction(args, 'setText', 'req-1'), 'overlay suspended');
  assert.equal(h.ledger.decorations.length, 1, '只包一次');
  assert.equal(h.ledger.decorations[0].length, 2, ':114 恰好两个实参');
  assert.equal(h.ledger.decorations[0][1], 0, ':114 的第二个实参必须是 0');
  assert.equal(typeof h.ledger.decorations[0][0], 'function', '第一个实参是动作闭包');
  assert.equal(h.ledger.uia.length, 1);
  assert.equal(h.ledger.uia[0].overlayDepth, 1, '动作确实在 withoutDecoration 内部执行');
  assert.equal(h.ledger.uia[0].snapshots, h.deps.desktopToolSnapshots, ':98 第一实参是 deps.desktopToolSnapshots 本体');
  assert.deepEqual(h.ledger.uia[0].payload,
    { snapshotId: 'snap-1', ref: 'e5', text: 'hello' }, ':99-:101 三字段从 args 逐字映射');
  assert.equal(h.ledger.uia[0].actionType, 'setText', ':102 的 actionType 原样传下去');
  assert.deepEqual(result, { ok: true, status: 'executed' }, '返回值就是 withoutDecoration 的返回值');
  assert.equal(h.ledger.decorations.length, 1, '动作返回后不再重复包裹');
});

test(':102 第四实参的键集合与默认值，调用方给出的值原样透传', async () => {
  const h = actionHarness();
  await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'option defaults');
  const defaults = h.ledger.uia[0].options;
  assert.deepEqual(Object.keys(defaults),
    ['requireConfirmation', 'onInputIssued', 'computerBinding', 'wait', 'requestIsCurrent'],
    ':102-:113 只装这五个键（mayExecute 只活在闭包里，不下传）');
  assert.equal(defaults.requireConfirmation, true, ':90 的默认 true');
  assert.equal(typeof defaults.onInputIssued, 'function', ':90 的默认空函数');
  assert.equal(defaults.computerBinding, undefined);
  assert.equal(defaults.wait, undefined);

  const onInputIssued = () => 'issued';
  const binding = { appId: 'binding-x' };
  const second = actionHarness();
  await budgeted(second.api.handleDesktopToolAction({}, 'click', 'req-1', {
    requireConfirmation: false, onInputIssued, computerBinding: binding, wait: { timeoutMs: 40 },
  }), 'option pass-through');
  const options = second.ledger.uia[0].options;
  assert.equal(options.requireConfirmation, false, ':103 透传');
  assert.equal(options.onInputIssued, onInputIssued, ':104 透传的是同一个函数对象');
  assert.equal(options.computerBinding, binding, ':105 透传');
  assert.deepEqual(options.wait, { timeoutMs: 40 }, ':106 透传');
});

test(':109 requestIsCurrent：全部满足时为真，quitting 为真时为假', async () => {
  const h = actionHarness();
  const pinged = [];
  h.deps.performUiaActionRequest = (snapshots, payload, actionType, options) => {
    h.ledger.uia.push({ options });
    pinged.push(options.requestIsCurrent());
    h.deps.quitting = true;
    pinged.push(options.requestIsCurrent());
    return { ok: true };
  };
  await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'requestIsCurrent quitting');
  assert.deepEqual(pinged, [true, false], ':109 的 !deps.quitting 是第一个析取项');
});

test(':109 requestIsCurrent：锁屏时为假', async () => {
  const h = actionHarness();
  const pinged = [];
  h.deps.performUiaActionRequest = (snapshots, payload, actionType, options) => {
    pinged.push(options.requestIsCurrent());
    h.deps.systemScreenLocked = true;
    pinged.push(options.requestIsCurrent());
    return { ok: true };
  };
  await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'requestIsCurrent locked');
  assert.deepEqual(pinged, [true, false]);
});

test(':109 requestIsCurrent：mayExecute() 返回假时为假', async () => {
  for (const [mayExecute, expected] of [[() => false, false], [() => true, true]]) {
    const h = actionHarness();
    let verdict = null;
    h.deps.performUiaActionRequest = (snapshots, payload, actionType, options) => {
      verdict = options.requestIsCurrent();
      return { ok: true };
    };
    await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1', { mayExecute }), 'requestIsCurrent mayExecute');
    assert.equal(verdict, expected, ':109 mayExecute() 为假时整条为假；为真时它是中性项（对照组）');
  }
});

test(':109 requestIsCurrent：requestId 变了或 pending 被清掉时为假', async () => {
  const h = actionHarness();
  const pinged = [];
  h.deps.performUiaActionRequest = (snapshots, payload, actionType, options) => {
    pinged.push(options.requestIsCurrent());
    h.deps.activeDesktopToolRequest = pendingRequest({ requestId: 'req-2', expiresAtMs: NOW + 60_000 });
    pinged.push(options.requestIsCurrent());
    h.deps.activeDesktopToolRequest = null;
    pinged.push(options.requestIsCurrent());
    return { ok: true };
  };
  await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'requestIsCurrent replaced');
  assert.deepEqual(pinged, [true, false, false], ':109 的 current?.requestId === requestId');
});

test(':112 requestIsCurrent：剩余不到 9 秒时为假（9 秒整为假，9 秒零 1 毫秒为真）', async () => {
  const h = actionHarness();
  const pinged = [];
  h.deps.performUiaActionRequest = (snapshots, payload, actionType, options) => {
    for (const remaining of [60_000, 9_001, 9_000, 8_999]) {
      h.deps.activeDesktopToolRequest = pendingRequest({ expiresAtMs: h.clock.now + remaining });
      pinged.push([remaining, options.requestIsCurrent()]);
    }
    return { ok: true };
  };
  await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'requestIsCurrent reserve');
  assert.deepEqual(pinged, [[60000, true], [9001, true], [9000, false], [8999, false]],
    ':112 的 expiresAtMs > Date.now() + 9_000 是严格不等号');
});

test(':116 finally 在 requestId 仍是自己时清 activeDesktopActionRequestId', async () => {
  const h = actionHarness();
  let during = null;
  h.deps.performUiaActionRequest = (snapshots, payload, actionType, options) => {
    during = h.deps.activeDesktopActionRequestId;
    return { ok: true };
  };
  await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'action id cleared');
  assert.equal(during, 'req-1', ':96 动作期间槽里是自己的 requestId');
  assert.equal(h.deps.activeDesktopActionRequestId, null, ':116 finally 清掉');
});

test(':116 finally 在动作抛错时也清 activeDesktopActionRequestId', async () => {
  const h = actionHarness({ uiaError: 'uia exploded' });
  await assert.rejects(budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'action id cleared on error'),
    /uia exploded/);
  assert.equal(h.deps.activeDesktopActionRequestId, null, ':116 清槽在 finally 里，抛错也走');
});

test(':116 finally 在槽已被别的请求接管时不覆盖', async () => {
  const h = actionHarness({ duringAction: (deps) => { deps.activeDesktopActionRequestId = 'req-2'; } });
  await budgeted(h.api.handleDesktopToolAction({}, 'click', 'req-1'), 'action id preserved');
  assert.equal(h.deps.activeDesktopActionRequestId, 'req-2', ':116 的相等判断挡住了这次的清理');
});
