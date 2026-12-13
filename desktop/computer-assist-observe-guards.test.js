'use strict';

// 零覆盖守卫补测（只新增本文件，实现一行不改）。三处目标守卫，判据钉的是「调用次数 + 实参逐字」，
// 不是「状态字看起来对」：
//   desktop/computer-assist-observe.js:19
//     deps.computerTaskPreview.clear(); deps.computerOverlay.phase('paused');
//     暂停族状态（paused / pause_requested / resume_pending / stopping）必须让遮罩停在 paused。
//     把 'paused' 改成 'running' 全量 3430 条一条不红 —— 后果是暂停态下遮罩停在运行相位。
//   desktop/computer-assist-observe.js:57
//     if (!native.visible) { void deps.pauseComputerAssist('lease_focus_lost'); return; }
//     目标窗口看不见时必须暂停，而且这个 return 之后的行一次都不许执行，
//     否则任务会朝看不见的窗口继续发输入。
//   desktop/computer-assist-observe.js:49
//     if (context.binding.handle !== lease.root.handle && !native.foreground) return;
//     句柄不属于当前绑定且不在前台时，不许按那个窗口的状态去暂停或刷新租约 / 换锚。
//   desktop/computer-assist-observe.js:62
//     native.dpi !== context.binding.dpi
//     续约三项比较里的 dpi：只有 dpi 变（跨显示器 96 ↔ 144）也必须续约。去掉这一项后本文件 8/8、
//     全量 3438 条仍全绿 —— 后果是窗口换到另一块显示器后，仍按旧 DPI 记下的矩形继续输入。
//     这一条只看窗口面（dpi + 两个矩形），标题不在其中：标题是显示文本，记事本一输入就加 "*"。
//     只剩标题变时走 desktop/computer-assist-observe.js:68 的更新分支，见本文件末尾两条标题用例。
// 每条守卫用例都配一个「正路真的发生」的对照组：先证明函数确实走进了守卫之后的代码，
// 再断言被守卫拦住的调用数是 0 —— 否则「函数根本没跑」也能绿。

const test = require('node:test');
const assert = require('node:assert/strict');

const { createComputerAssistObserve } = require('./computer-assist-observe');

const RECT = { x: 120, y: 80, width: 900, height: 640 };
const CLIENT = { x: 120, y: 110, width: 900, height: 610 };
const TITLE = '记笔记 - 记事本';

// 记录型桩：每次调用把实参数组 push 进日志，断言一律 deepEqual 整份日志 ——
// 一次就能同时钉住「调用几次」和「每次的实参逐字是什么」。
function spy(logs, key, impl) {
  return function recorded(...args) {
    if (!logs[key]) logs[key] = [];
    logs[key].push(args);
    return impl ? impl(...args) : undefined;
  };
}

function calls(logs, key) {
  return logs[key] || [];
}

function count(logs, key) {
  return calls(logs, key).length;
}

// 第 58 行和第 63 行都调用 refreshComputerWindowLease(context)：只带一个实参，且必须是同一引用。
function assertLeaseRefreshOnce(logs, context, message) {
  const refresh = calls(logs, 'refreshComputerWindowLease');
  assert.equal(refresh.length, 1, `${message}：续约恰好一次`);
  assert.equal(refresh[0].length, 1, `${message}：续约只带一个实参`);
  assert.equal(refresh[0][0], context, `${message}：实参就是被观测的那个 context（同一引用）`);
}

// 一份装配：deps 全部是记录型桩，context / lease / native 是能真正走到守卫的完整对象。
function assemble(options = {}) {
  const logs = {};
  const binding = {
    handle: 7001,
    title: TITLE,
    dpi: 96,
    windowRect: { ...RECT },
    clientRect: { ...CLIENT },
    ...(options.binding || {}),
  };
  // 默认让 lease.root.handle 与 binding.handle 相同：第 49 行放行，可以走到第 57 行。
  // 传 rootHandle 就变成「窗口句柄不属于当前绑定」。
  const rootHandle = options.rootHandle === undefined ? binding.handle : options.rootHandle;
  const lease = {
    root: { handle: rootHandle },
    observeEvents: spy(logs, 'lease.observeEvents', () => options.observeEvents !== false),
  };
  const context = {
    branch: 'computer',
    cancelled: false,
    binding,
    windowLease: lease,
    leaseReady: true,
    leaseRenewing: false,
    leaseRecoveryPromise: null,
    questionWait: null,
    reviewWait: null,
    applicationScopes: new Map(),
    textFlow: { observe: spy(logs, 'context.textFlow.observe') },
    session: { get: spy(logs, 'context.session.get', () => ({ status: 'running', generation: 4 })) },
  };
  const native = {
    events: [],
    locked: false,
    alive: true,
    visible: true,
    foreground: true,
    title: TITLE,
    dpi: 96,
    windowRect: { ...RECT },
    clientRect: { ...CLIENT },
    ...(options.native || {}),
  };
  const deps = {
    // publishComputerAssistStatus 用到的依赖
    activeComputerAssist: context,
    computerProgressSession: spy(logs, 'computerProgressSession', () => ({ status: 'running', generation: 4 })),
    computerTaskPreview: { clear: spy(logs, 'computerTaskPreview.clear') },
    computerOverlay: {
      phase: spy(logs, 'computerOverlay.phase'),
      dispose: spy(logs, 'computerOverlay.dispose'),
    },
    computerAssistProgress: { publish: spy(logs, 'computerAssistProgress.publish', () => ({ published: true })) },
    activeComputerWebTask: null,
    computerV2Entry: {
      intentProgress: spy(logs, 'computerV2Entry.intentProgress', () => ({ phase: 'running' })),
      isGrantCurrent: spy(logs, 'computerV2Entry.isGrantCurrent', () => false),
    },
    mainWindow: {
      isDestroyed: () => false,
      webContents: { send: spy(logs, 'mainWindow.webContents.send') },
    },
    log: spy(logs, 'log'),
    tray: { isDestroyed: () => false, setContextMenu: spy(logs, 'tray.setContextMenu') },
    buildTrayMenu: spy(logs, 'buildTrayMenu', () => ({ rebuilt: true })),
    petWindow: { isDestroyed: () => false, webContents: { send: spy(logs, 'petWindow.webContents.send') } },
    syncComputerNotification: spy(logs, 'syncComputerNotification'),
    // observeComputerApplicationLease 用到的依赖
    recoverLostComputerWindow: spy(logs, 'recoverLostComputerWindow', () => Promise.resolve()),
    releaseComputerWindowLease: spy(logs, 'releaseComputerWindowLease'),
    cancelComputerAssist: spy(logs, 'cancelComputerAssist', () => Promise.resolve()),
    computerNativeDialogDepth: 0,
    sameRect: spy(logs, 'sameRect', (a, b) => JSON.stringify(a) === JSON.stringify(b)),
    pauseComputerAssist: spy(logs, 'pauseComputerAssist', () => Promise.resolve()),
    refreshComputerWindowLease: spy(logs, 'refreshComputerWindowLease', () => Promise.resolve()),
    // 本文件不直接测的两个函数的依赖，装配仍按真实现补齐，免得 typeof 分支意外走到别的路
    STEP_ROLLBACK_ISSUED_STATUSES: new Set(['issued', 'uncertain']),
    systemScreenLocked: false,
    quitting: false,
    logComputerDiagnostic: spy(logs, 'logComputerDiagnostic'),
    desktopToolSnapshots: { clear: spy(logs, 'desktopToolSnapshots.clear') },
  };
  return { deps, logs, context, lease, native };
}

function observeOnce(options = {}) {
  const bundle = assemble(options);
  createComputerAssistObserve(bundle.deps).observeComputerApplicationLease(bundle.context, bundle.lease, bundle.native);
  return bundle;
}

function publishOnce(status, message = '', actionKind = '') {
  const bundle = assemble();
  createComputerAssistObserve(bundle.deps).publishComputerAssistStatus(status, message, actionKind);
  return bundle;
}

test('装配走真模块；工厂构造期一个依赖都不读（Proxy get 抛错仍能建出五个函数）', () => {
  let reads = 0;
  const proxy = new Proxy({}, {
    get(target, key) {
      reads += 1;
      throw new Error(`eager dependency read at construction: ${String(key)}`);
    },
  });
  const api = createComputerAssistObserve(proxy);
  assert.equal(reads, 0, '工厂创建时不许取任何依赖');
  assert.deepEqual(Object.keys(api).sort(), [
    'computerStepInputIssued',
    'deferComputerPostInputObservation',
    'observeComputerApplicationLease',
    'publishComputerAssistStatus',
    'waitForPreparationResume',
  ]);
  for (const name of Object.keys(api)) assert.equal(typeof api[name], 'function', name);
  // 惰性是真的：同一个 proxy 一旦真被调用，第一次取依赖立刻炸 —— 说明依赖确实被消费而不是没人用。
  assert.throws(() => api.publishComputerAssistStatus('paused'), /eager dependency read at construction: activeComputerAssist/);
  assert.equal(reads, 1);
});

test('第 19 行守卫：四个暂停族状态让 overlay.phase 收到逐字 paused 恰好一次，dispose 零次', () => {
  for (const status of ['paused', 'pause_requested', 'resume_pending', 'stopping']) {
    const { logs } = publishOnce(status, '已暂停', 'manual');
    assert.deepEqual(calls(logs, 'computerOverlay.phase'), [['paused']], `status=${status}：遮罩相位必须恰好一次且实参逐字 paused`);
    assert.equal(count(logs, 'computerOverlay.dispose'), 0, `status=${status}：暂停族不许走 dispose`);
    assert.deepEqual(calls(logs, 'computerTaskPreview.clear'), [[]], `status=${status}：预览清一次、零实参`);
    assert.deepEqual(calls(logs, 'computerAssistProgress.publish').map((args) => args[0]), [status], `status=${status}：函数跑到了最后一步`);
  }
});

test('第 21 行对照组：终态走 clear + dispose，phase 一次都不收', () => {
  for (const status of ['completed', 'stopped', 'failed', 'cancelled']) {
    const { logs } = publishOnce(status, '已结束', 'auto');
    assert.deepEqual(calls(logs, 'computerOverlay.dispose'), [[]], `status=${status}：dispose 恰好一次、零实参`);
    assert.equal(count(logs, 'computerOverlay.phase'), 0, `status=${status}：终态绝不许留下 paused 相位`);
    assert.deepEqual(calls(logs, 'computerTaskPreview.clear'), [[]], `status=${status}：预览清一次`);
    assert.deepEqual(calls(logs, 'computerAssistProgress.publish').map((args) => args[0]), [status], `status=${status}：函数跑到了最后一步`);
  }
});

test('第 18/20 行链：运行中间态两条分支都不走（证明 else-if 不是兜底）', () => {
  for (const status of ['resolving', 'launching', 'activating', 'running']) {
    const { logs } = publishOnce(status);
    assert.equal(count(logs, 'computerTaskPreview.clear'), 0, `status=${status}：中间态不许清预览`);
    assert.equal(count(logs, 'computerOverlay.phase'), 0, `status=${status}：中间态不许改遮罩相位`);
    assert.equal(count(logs, 'computerOverlay.dispose'), 0, `status=${status}：中间态不许 dispose`);
    assert.deepEqual(calls(logs, 'computerAssistProgress.publish').map((args) => args[0]), [status], `status=${status}：函数跑到了最后一步`);
  }
});

test('第 57 行守卫：窗口不可见时 pauseComputerAssist 恰好一次、理由逐字 lease_focus_lost，后续租约分支零次', () => {
  // 同时把第 58 行（非前台）与第 63 行（矩形变了）的条件都置真：只要那个 return 缺位，两处都会留下调用。
  const { logs } = observeOnce({
    native: { visible: false, foreground: false, windowRect: { x: 300, y: 200, width: 500, height: 400 } },
  });
  assert.equal(count(logs, 'lease.observeEvents'), 1, '正路：函数确实走进了观测主体');
  assert.deepEqual(calls(logs, 'pauseComputerAssist'), [['lease_focus_lost']], '暂停恰好一次，理由逐字 lease_focus_lost');
  assert.equal(count(logs, 'refreshComputerWindowLease'), 0, 'return 之后第 58/60 行的续约一次都没走');
  assert.equal(count(logs, 'sameRect'), 0, '第 63 行的矩形比较根本没被求值');
  assert.equal(count(logs, 'recoverLostComputerWindow'), 0);
  assert.equal(count(logs, 'releaseComputerWindowLease'), 0);
  assert.equal(count(logs, 'cancelComputerAssist'), 0);
});

test('第 57 行对照组：窗口可见时不暂停，第 58/63 行的续约分支确实可达', () => {
  const byForeground = observeOnce({ native: { visible: true, foreground: false } });
  assert.equal(count(byForeground.logs, 'pauseComputerAssist'), 0, '可见时不许暂停');
  assertLeaseRefreshOnce(byForeground.logs, byForeground.context, '第 58 行');

  const byRect = observeOnce({ native: { visible: true, foreground: true, windowRect: { x: 1, y: 2, width: 3, height: 4 } } });
  assert.equal(count(byRect.logs, 'pauseComputerAssist'), 0);
  assertLeaseRefreshOnce(byRect.logs, byRect.context, '第 63 行');
  // 第 62-63 行是 dpi/windowRect/clientRect 三连比较：windowRect 先判不等就短路，clientRect 不再比。
  assert.equal(count(byRect.logs, 'sameRect'), 1, '第 63 行的矩形比较真的发生了');

  const untouched = observeOnce();
  assert.equal(count(untouched.logs, 'refreshComputerWindowLease'), 0, '一切未变时不发续约');
  assert.equal(count(untouched.logs, 'pauseComputerAssist'), 0);
  assert.equal(count(untouched.logs, 'sameRect'), 2, '两个矩形都判等，所以一次续约都不发');
});

test('第 49 行守卫：句柄不属于当前绑定且非前台时，暂停与任何租约刷新 / 换锚都是零次', () => {
  for (const visible of [true, false]) {
    const { logs } = observeOnce({
      rootHandle: 9002,
      native: { visible, foreground: false, title: '别的窗口 - 记事本', windowRect: { x: 5, y: 6, width: 320, height: 240 } },
    });
    assert.equal(count(logs, 'lease.observeEvents'), 1, '正路：函数确实走进了观测主体');
    assert.equal(count(logs, 'pauseComputerAssist'), 0, `visible=${visible}：不许按别家句柄的可见性去暂停`);
    assert.equal(count(logs, 'refreshComputerWindowLease'), 0, `visible=${visible}：不许按别家句柄去刷新租约`);
    assert.equal(count(logs, 'recoverLostComputerWindow'), 0, `visible=${visible}：不许换锚`);
    assert.equal(count(logs, 'releaseComputerWindowLease'), 0);
    assert.equal(count(logs, 'cancelComputerAssist'), 0);
    assert.equal(count(logs, 'sameRect'), 0);
  }
});

test('第 49 行对照组：同样的跨句柄场景，foreground = true 时续约分支真的走到', () => {
  const { logs, context } = observeOnce({
    rootHandle: 9002,
    native: { visible: true, foreground: true, title: '别的窗口 - 记事本', windowRect: { x: 5, y: 6, width: 320, height: 240 } },
  });
  assertLeaseRefreshOnce(logs, context, '第 58 行（跨句柄、前台）');
  assert.equal(count(logs, 'pauseComputerAssist'), 0, '前台时第 57 行不触发');
  assert.equal(count(logs, 'sameRect'), 0, '续约后立即 return，第 63 行不再求值');
});

test('第 62 行守卫：三项里只有 dpi 变（96→144 与 144→96 两个方向）时续约恰好一次', () => {
  for (const [bindingDpi, nativeDpi] of [[96, 144], [144, 96]]) {
    const { logs, context, native } = observeOnce({ binding: { dpi: bindingDpi }, native: { dpi: nativeDpi } });
    const label = `dpi ${bindingDpi}→${nativeDpi}`;
    assertLeaseRefreshOnce(logs, context, label);
    // 另外两项逐个证明真的相等，标题也相同：这一条续约不可能是被标题 / 矩形触发的。
    assert.equal(native.title, context.binding.title, `${label}：title 相同`);
    assert.deepEqual(native.windowRect, context.binding.windowRect, `${label}：windowRect 相同`);
    assert.deepEqual(native.clientRect, context.binding.clientRect, `${label}：clientRect 相同`);
    // dpi 那一项为真就在那里短路了：两个矩形根本没被求值 —— 这正是「不是矩形变了」的直接证据。
    assert.equal(count(logs, 'sameRect'), 0, `${label}：dpi 已经证伪，矩形比较一次都不该发生`);
    assert.equal(count(logs, 'pauseComputerAssist'), 0, `${label}：可见且前台，不许暂停`);
    assert.equal(count(logs, 'recoverLostComputerWindow'), 0, `${label}：窗口没丢，不许换锚`);
    assert.equal(count(logs, 'releaseComputerWindowLease'), 0, `${label}：不许释放租约`);
    assert.equal(count(logs, 'cancelComputerAssist'), 0, `${label}：不许取消任务`);
  }
});

test('第 62 行对照组：dpi / windowRect / clientRect 三项全等时续约零次，两个矩形各判等一次', () => {
  const { logs, context, native } = observeOnce();
  assert.equal(count(logs, 'refreshComputerWindowLease'), 0, '三项全等：一次续约都不许发');
  assert.deepEqual(calls(logs, 'sameRect'), [
    [native.windowRect, context.binding.windowRect],
    [native.clientRect, context.binding.clientRect],
  ], '两个矩形都被求值且都判等（任意一个不等都会走第 63 行的续约）');
  assert.equal(native.title, context.binding.title);
  assert.equal(native.dpi, context.binding.dpi, 'dpi 相同');
  assert.equal(count(logs, 'pauseComputerAssist'), 0);
  assert.equal(count(logs, 'cancelComputerAssist'), 0);
  assert.equal(count(logs, 'recoverLostComputerWindow'), 0);
});

test('第 68 行新分支：只有标题变（记事本输入后加 "*"）时不续约、不暂停，只更新绑定标题并记一条旧→新日志', () => {
  const bundle = assemble({ native: { title: '*记笔记 - 记事本' } });
  const { logs, context, native } = bundle;
  const observe = createComputerAssistObserve(bundle.deps);
  observe.observeComputerApplicationLease(bundle.context, bundle.lease, bundle.native);
  assert.equal(count(logs, 'refreshComputerWindowLease'), 0, '标题不是窗口面：一次续约都不许发');
  assert.equal(count(logs, 'pauseComputerAssist'), 0, '标题变不许暂停（否则每写一次字都要人工点继续）');
  assert.equal(count(logs, 'cancelComputerAssist'), 0, '标题变不许取消任务');
  assert.equal(count(logs, 'recoverLostComputerWindow'), 0, '窗口没丢，不许换锚');
  assert.equal(count(logs, 'releaseComputerWindowLease'), 0, '不许释放租约');
  // 三项窗口面逐项证明真的没变：这一条只可能是标题触发的。
  assert.equal(native.dpi, 96); assert.equal(context.binding.dpi, native.dpi);
  assert.deepEqual(calls(logs, 'sameRect'), [
    [native.windowRect, context.binding.windowRect],
    [native.clientRect, context.binding.clientRect],
  ], '两个矩形照旧各判等一次，且都判等');
  assert.equal(context.binding.title, '*记笔记 - 记事本', '绑定标题必须跟着快照更新，否则后续枚举名/文本流会按旧标题判身份');
  assert.deepEqual(calls(logs, 'log'), [['Computer target title updated', 'from=记笔记 - 记事本; to=*记笔记 - 记事本']],
    '日志逐字：一条，带旧→新');
  // 同一个快照再观察一次：标题没再变，就既不再记日志也不续约。
  observe.observeComputerApplicationLease(bundle.context, bundle.lease, bundle.native);
  assert.equal(count(logs, 'refreshComputerWindowLease'), 0);
  assert.equal(count(logs, 'log'), 1, '标题没再变就不许重复记日志');
});

test('第 68 行对照组：标题变了但矩形也变时必须走续约，标题更新分支一次都不执行', () => {
  const { logs, context } = observeOnce({ native: { title: '*记笔记 - 记事本', windowRect: { x: 1, y: 2, width: 3, height: 4 } } });
  assertLeaseRefreshOnce(logs, context, '标题 + 矩形同时变');
  assert.equal(count(logs, 'log'), 0, '几何变了就走续约，不许顺手把标题写进绑定');
  assert.equal(context.binding.title, TITLE, 'binding 保持原样，由续约重新换锚');
  assert.equal(count(logs, 'pauseComputerAssist'), 0);
  assert.equal(count(logs, 'cancelComputerAssist'), 0);
});
