// 直接分支单测：只新增本文件，产品源码一行不改。
// :49 / :57 / :59 三条出口（连同各自的对照组）已经由 desktop/computer-assist-observe-guards.test.js 钉住，
// 本文件不重复断言，只补它没覆盖的四个出口：
//   :42 lease.observeEvents 返回 false => recoverLostComputerWindow(context, 'lease_events_lost')
//   :44 !native.alive => recoverLostComputerWindow(context, 'lease_target_destroyed')
//   :47-48 七个守门任一为真 => 静默返回，一个 deps 回调都不发
//   :50-56 documentScope 路径：可见/前台/标题/DPI/两个矩形全等 => 什么都不发；
//          任一不等 => cancelComputerAssist('document_window_changed')
// 每条都用手搭的 context / lease / native 直接调 observeComputerApplicationLease，不靠 vm 整段宿主执行。
// 判据统一是「调用次数 + 实参逐字」：silent 分支断言的是 deps 回调整份日志为空，不是「看上去没做事」
// —— 每条 silent 用例都把下游条件置成「会发东西」，缺一个守门就会漏出来。

const test = require('node:test');
const assert = require('node:assert/strict');

const { createComputerAssistObserve } = require('./computer-assist-observe');

const TITLE = '记笔记 - 记事本';
const RECT = { x: 120, y: 80, width: 900, height: 640 };
const CLIENT = { x: 120, y: 110, width: 900, height: 610 };

function sameRect(a, b) {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

// 一次装配：deps 全是记录型桩（调用按顺序记进 log），context / native 默认全部走正路。
// options 只把某一处改坏，其余保持正路，免得断言分不清是哪一层在起作用。
function build(options = {}) {
  const log = [];
  const record = (name, impl) => (...args) => {
    log.push([name, args]);
    return impl ? impl(...args) : undefined;
  };
  // lease.root.handle 恒等于 binding.handle：:49 那道出口由 guards 文件负责，本文件不开覆盖口。
  const binding = {
    handle: 7001, title: TITLE, dpi: 96,
    windowRect: Object.assign({}, RECT), clientRect: Object.assign({}, CLIENT),
  };
  const lease = {
    root: { handle: binding.handle },
    observeEvents: record('lease.observeEvents', () => options.eventsOk !== false),
  };
  const context = Object.assign({
    cancelled: false,
    binding,
    windowLease: lease,
    leaseReady: true,
    leaseRenewing: false,
    leaseRecoveryPromise: null,
    questionWait: null,
    reviewWait: null,
    applicationScopes: new Map(),
    textFlow: { observe: record('context.textFlow.observe') },
  }, options.context);
  const native = Object.assign({
    events: [], locked: false, alive: true, visible: true, foreground: true,
    title: TITLE, dpi: 96,
    windowRect: Object.assign({}, RECT), clientRect: Object.assign({}, CLIENT),
  }, options.native);
  const deps = {
    activeComputerAssist: context,
    recoverLostComputerWindow: record('recoverLostComputerWindow', () => Promise.resolve()),
    releaseComputerWindowLease: record('releaseComputerWindowLease'),
    cancelComputerAssist: record('cancelComputerAssist', () => Promise.resolve()),
    pauseComputerAssist: record('pauseComputerAssist', () => Promise.resolve()),
    refreshComputerWindowLease: record('refreshComputerWindowLease', () => Promise.resolve()),
    sameRect: record('sameRect', sameRect),
    computerNativeDialogDepth: options.dialogDepth === undefined ? 0 : options.dialogDepth,
  };
  return {
    log, deps, lease, context, native,
    observe: () => createComputerAssistObserve(deps).observeComputerApplicationLease(context, lease, native),
  };
}

function namesOf(log) {
  return log.map((entry) => entry[0]);
}

function callsOf(log, name) {
  return log.filter((entry) => entry[0] === name).map((entry) => entry[1]);
}

function single(log, name, label) {
  const all = callsOf(log, name);
  assert.equal(all.length, 1, (label ? label + '：' : '') + name + ' 必须恰好一次，实际 ' + all.length + ' 次');
  return all[0];
}

test(':42 observeEvents 返回 false => recoverLostComputerWindow(context, lease_events_lost) 恰好一次，其余回调零次', () => {
  const bundle = build({ eventsOk: false });
  bundle.observe();
  assert.deepEqual(namesOf(bundle.log), ['lease.observeEvents', 'recoverLostComputerWindow'], '就这两个调用：locked / alive / 后面所有分支都不该再求值');
  const args = single(bundle.log, 'recoverLostComputerWindow');
  assert.equal(args.length, 2, '换锚只带两个实参');
  assert.equal(args[0], bundle.context, '第一个实参就是被观测的那个 context（同一引用）');
  assert.equal(args[1], 'lease_events_lost', '理由逐字 lease_events_lost');
});

test(':44 native.alive 为假 => recoverLostComputerWindow(context, lease_target_destroyed) 恰好一次，且不释放租约 / 不取消任务', () => {
  const bundle = build({ native: { alive: false, locked: false } });
  bundle.observe();
  assert.deepEqual(namesOf(bundle.log), ['lease.observeEvents', 'recoverLostComputerWindow'], 'alive 之后只有换锚这一个动作');
  const args = single(bundle.log, 'recoverLostComputerWindow');
  assert.equal(args[0], bundle.context);
  assert.equal(args[1], 'lease_target_destroyed', '理由逐字 lease_target_destroyed');
  // :43 的 locked 分支用的是同一个理由字，所以这里必须再钉住「没有走 locked 那条」：
  // locked 分支会先 release 再 cancel，alive 分支两个都不许有。
  assert.equal(callsOf(bundle.log, 'releaseComputerWindowLease').length, 0, 'alive 分支不许释放租约');
  assert.equal(callsOf(bundle.log, 'cancelComputerAssist').length, 0, 'alive 分支不许取消任务');
});

test(':47-48 七个守门任一为真 => 静默返回，deps 回调零次（下游条件全部置真，缺一个守门就会漏出调用）', () => {
  const cases = [
    ['windowLease 已经不是这个 lease', { context: { windowLease: { root: { handle: 7001 } } } }],
    ['leaseReady 为假', { context: { leaseReady: false } }],
    ['原生对话框深度 1', { dialogDepth: 1 }],
    ['leaseRenewing 为真', { context: { leaseRenewing: true } }],
    ['leaseRecoveryPromise 非空', { context: { leaseRecoveryPromise: Promise.resolve() } }],
    ['questionWait 非空', { context: { questionWait: Promise.resolve() } }],
    ['reviewWait 非空', { context: { reviewWait: Promise.resolve() } }],
  ];
  for (const [label, options] of cases) {
    // 不可见会暂停、非前台会续约、dpi 不同会续约 —— 三个下游条件同时置真。
    const bundle = build(Object.assign({ native: { visible: false, foreground: false, dpi: 144 } }, options));
    bundle.observe();
    assert.deepEqual(namesOf(bundle.log), ['lease.observeEvents'], label + '：守门之后一个 deps 回调都不许发');
  }
});

test(':50-56 documentScope 六项全等（可见/前台/标题/DPI/两个矩形）=> 什么都不发', () => {
  const bundle = build({ context: { authorization: { documentScope: { id: 'doc-1' } } } });
  bundle.observe();
  assert.deepEqual(namesOf(bundle.log), ['lease.observeEvents', 'sameRect', 'sameRect'], 'docScope 分支只读两个矩形，一个动作都不发');
  assert.equal(callsOf(bundle.log, 'cancelComputerAssist').length, 0, '六项全等时不许取消');
  assert.equal(callsOf(bundle.log, 'pauseComputerAssist').length, 0, 'docScope 分支在 :55 就 return，:57 不参与');
  assert.equal(callsOf(bundle.log, 'refreshComputerWindowLease').length, 0, '也不许续约');
  assert.equal(callsOf(bundle.log, 'releaseComputerWindowLease').length, 0);
  assert.equal(callsOf(bundle.log, 'recoverLostComputerWindow').length, 0);
});

test(':50-56 documentScope 任一不等 => cancelComputerAssist(document_window_changed)，且其后的暂停 / 续约零次', () => {
  const cases = [
    ['不可见', { native: { visible: false } }, 0],
    ['非前台', { native: { foreground: false } }, 0],
    ['标题不同', { native: { title: '别的窗口 - 记事本' } }, 0],
    ['DPI 不同', { native: { dpi: 144 } }, 0],
    ['windowRect 不同', { native: { windowRect: { x: 1, y: 2, width: 3, height: 4 } } }, 1],
    ['clientRect 不同', { native: { clientRect: { x: 9, y: 9, width: 9, height: 9 } } }, 2],
  ];
  for (const [label, options, expectedRects] of cases) {
    const bundle = build(Object.assign({ context: { authorization: { documentScope: { id: 'doc-1' } } } }, options));
    bundle.observe();
    assert.deepEqual(single(bundle.log, 'cancelComputerAssist', label), ['document_window_changed'], label + '：取消理由逐字 document_window_changed');
    assert.equal(callsOf(bundle.log, 'pauseComputerAssist').length, 0, label + '：docScope 分支吞掉了 :57 的暂停');
    assert.equal(callsOf(bundle.log, 'refreshComputerWindowLease').length, 0, label + '：也不许续约');
    // 六项是短路求值：可见 / 前台 / 标题 / dpi 先判，只有前四项都过才会碰矩形。
    assert.equal(callsOf(bundle.log, 'sameRect').length, expectedRects, label + '：矩形比较按短路顺序求值 ' + expectedRects + ' 次');
  }
});
