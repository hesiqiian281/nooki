'use strict';
// desktop/computer-lease-rebuild.js 两条「零断言」守卫的最小测试（只加测试，不改实现）。
// 两处都单独做过「把守卫改成空块」的改坏验证：改坏后本文件必然变红，且红的正是对应用例。
//   ① :204 adoptRebuiltComputerWindowLease  输入在飞 / 正在核验 / 工具在飞 → 立刻拒，
//        绝不借重识别路径重放已经发出的输入：getInspectableWindowSources 一次都不许调，
//        更不许读身份、读租约、建租约、挂 watcher、跑输入脚本。
//   ② :143 initializeComputerWindowLease  跨屏移动后读不出新旧矩形映射 → 不建租约，
//        leaseFailure 逐字是 window_lease_rect_changed（窗口动）/ window_lease_client_changed（客户区动），
//        绑定与 mapping 都不许被改，租约 / watcher / 复检也不许发生。
//
// 这两条守卫都在外层 resumeLeaseComputerAssist 后面，外层会先拒，全量测试根本打不到它们，
// 所以这里绕过外层直接调模块导出的两个函数。deps 用普通对象，桩函数的调用计数就是断言对象：
// 「守卫生效」= 计数为 0，「不触发守卫」= 计数 > 0。每个守卫都先跑正例再跑反例 ——
// 只有正例真的走进去了，反例里那个 0 才证明是守卫挡住的，而不是造桩不到位造成的假绿。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createComputerLeaseRebuild } = require('./computer-lease-rebuild');

const NOW = 1_700_000_000_000;
const IDENTITY = Object.freeze({ processId: 99, processStarted: '2026-10-14T04:00:00Z', executable: 'Test.exe' });
// 这两条只是把「同一条矩形 / 同一个进程实例」表达出来，判据本身不是被测对象。
const sameRect = (a, b) => Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
const sameIdentity = (a, b) => Boolean(a && b && a.processId === b.processId
  && a.processStarted === b.processStarted && a.executable === b.executable);
const logCounts = (label, counts) => console.log(label, JSON.stringify(counts));

const BASE_WINDOW_RECT = Object.freeze({ x: 100, y: 100, width: 800, height: 600 });
const BASE_CLIENT_RECT = Object.freeze({ x: 108, y: 131, width: 784, height: 561 });
// 纯平移一个屏幕：宽高不变、位置变了。跨屏那一轮任务死在这里（见实现 :131-139 的注释）。
const MOVED_WINDOW_RECT = Object.freeze({ x: 1980, y: 140, width: 800, height: 600 });
const MOVED_CLIENT_RECT = Object.freeze({ x: 1988, y: 171, width: 784, height: 561 });
// 客户区自己挪（窗口框没动）：钉住 :143 三元表达式的另一条腿。
const CLIENT_ONLY_RECT = Object.freeze({ x: 116, y: 179, width: 784, height: 561 });

// ---------------------------------------------------------------------------
// ① :204 的台子：上下文一份完全合法的租约（没有忙碌标志时它真的会重识别成功）。
// ---------------------------------------------------------------------------
function rebuildFixture() {
  const counts = { lists: 0, identities: 0, snapshots: 0, leases: 0, watches: 0, inputs: 0, invalidates: 0 };
  const logs = [];
  const context = {
    binding: Object.freeze({ sourceId: 'window:1:0', handle: '4242', title: 'Test', displayId: 'physical-1',
      windowRect: BASE_WINDOW_RECT, clientRect: BASE_CLIENT_RECT, imageWidth: 784, imageHeight: 561,
      v2Identity: IDENTITY, v2Grant: { id: 'grant-1' }, v2Lease: { live: () => true } }),
    authorization: { expiresAtMs: NOW + 60_000, signal: undefined },
    applicationScopes: new Map(),
    windowLease: { live: () => true, commit: () => ({ ok: true }), invalidate: () => { counts.invalidates += 1; } },
    session: { get: () => ({ expiresAtMs: NOW + 60_000 }) },
    cancelled: false,
    terminalStatus: null,
  };
  const deps = {
    app: { isPackaged: false }, path,
    preferences: { screenBlockedWindowKeywords: ['blocked-keyword'] },
    REBUILT_WINDOW_CANDIDATE_LIMIT: 8,
    activeComputerAssist: context,
    getInspectableWindowSources: async () => { counts.lists += 1; return [{ id: 'window:9:0', name: 'Test' }]; },
    parseWindowSourceHandle: id => (typeof id === 'string' && id.startsWith('window:9:') ? '5151' : null),
    findBlockedWindowSource: () => null,
    sameWindowTitle: (a, b) => String(a) === String(b),
    readWindowAppIdentity: async () => { counts.identities += 1; return IDENTITY; },
    sameAppIdentity: sameIdentity,
    readWindowLease: async (handle, processId) => {
      counts.snapshots += 1;
      return { ok: true, root: { handle, processId },
        target: { handle, processId, title: 'Test', enabled: true, visible: true } };
    },
    createComputerWindowLease: () => { counts.leases += 1; return { live: () => true, invalidate() {}, commit: () => ({ ok: true }) }; },
    watchComputerApplicationLease: () => { counts.watches += 1; return { ready: Promise.resolve(true), stop() {} }; },
    runWindowsInputScript: async () => { counts.inputs += 1; return { ok: true }; },
    log: (...args) => logs.push(args.join(' ')),
  };
  return { counts, logs, context, deps, api: createComputerLeaseRebuild(deps) };
}

test('computer-lease-rebuild.js:204 — 三个忙碌标志都关着时这条路径真的会重识别并换租约（正例）', async () => {
  const h = rebuildFixture();
  const result = await h.api.adoptRebuiltComputerWindowLease(h.context);
  logCounts('rebuild positive', h.counts);
  assert.equal(result.ok, true);
  assert.equal(result.source.id, 'window:9:0');
  assert.equal(h.counts.lists, 1, '先证明取数函数真的被调用过');
  assert.equal(h.counts.identities, 1, '先证明真的读过身份');
  assert.equal(h.counts.snapshots, 1, '先证明真的读过租约快照');
  assert.equal(h.counts.leases, 1, '先证明真的建过租约');
  assert.equal(h.counts.watches, 1, '先证明真的挂过 watcher');
  assert.equal(h.context.binding.handle, '5151', '换句柄后绑定要跟着走');
  assert.equal(h.context.requiresFreshInputInspection, true);
  assert.equal(h.counts.invalidates, 1, '旧租约必须被作废');
});

test('computer-lease-rebuild.js:204 — 输入在飞 / 正在核验 / 工具在飞时一律拒，且一次重识别都不做', async () => {
  for (const busyFlag of ['inputInFlight', 'verifyingInput', 'toolInFlight']) {
    const h = rebuildFixture();
    h.context[busyFlag] = true;
    const result = await h.api.adoptRebuiltComputerWindowLease(h.context);
    logCounts('rebuild guarded ' + busyFlag, h.counts);
    assert.deepEqual(result, { ok: false, refusal: 'input_in_flight' }, busyFlag + '=true 必须原样拒绝');
    assert.equal(result.refusal, 'input_in_flight', '拒绝原因必须逐字相等');
    assert.equal(h.counts.lists, 0, busyFlag + '=true 时不许列窗口');
    assert.equal(h.counts.identities, 0, busyFlag + '=true 时不许读窗口身份');
    assert.equal(h.counts.snapshots, 0, busyFlag + '=true 时不许读租约快照');
    assert.equal(h.counts.leases, 0, busyFlag + '=true 时不许建租约');
    assert.equal(h.counts.watches, 0, busyFlag + '=true 时不许挂 watcher');
    assert.equal(h.counts.inputs, 0, busyFlag + '=true 时不许产生任何输入脚本调用');
    assert.equal(h.counts.invalidates, 0, '被拒时不许作废现有租约');
    assert.equal(h.context.binding.handle, '4242', '被拒时绑定必须原样');
    assert.notEqual(h.context.requiresFreshInputInspection, true);
    assert.equal(h.deps.activeComputerAssist, h.context, '被拒时任务槽必须原样');
  }
});

test('computer-lease-rebuild.js:204 — 忙碌守卫排在 no_binding 之前（顺序也是安全语义）', async () => {
  const clean = rebuildFixture();
  clean.context.binding = undefined;
  const noBinding = await clean.api.adoptRebuiltComputerWindowLease(clean.context);
  assert.deepEqual(noBinding, { ok: false, refusal: 'no_binding' }, '没有忙碌标志时先撞 no_binding');

  const busy = rebuildFixture();
  busy.context.binding = undefined;
  busy.context.toolInFlight = true;
  const inFlight = await busy.api.adoptRebuiltComputerWindowLease(busy.context);
  logCounts('rebuild guarded + broken binding', busy.counts);
  assert.equal(inFlight.refusal, 'input_in_flight', '忙碌标志必须比「绑定不全」更先拒');
  assert.equal(busy.counts.lists, 0);
  assert.equal(busy.counts.inputs, 0);
});

// ---------------------------------------------------------------------------
// ② :143 的台子：快照说窗口纯平移了（宽高不变），resolveCaptureMapping 读不读得出映射由用例定。
// ---------------------------------------------------------------------------
function initializeFixture(options) {
  const opts = options || {};
  const liveWindowRect = opts.liveWindowRect || BASE_WINDOW_RECT;
  const liveClientRect = opts.liveClientRect || BASE_CLIENT_RECT;
  const mapping = opts.mapping === undefined ? null : opts.mapping;
  const counts = { snapshots: 0, resolves: 0, pureMoves: 0, leases: 0, watches: 0, rechecks: 0, inputs: 0, invalidates: 0 };
  const logs = [];
  const context = {
    authorization: { signal: undefined, expiresAtMs: NOW + 60_000 },
    binding: Object.freeze({ handle: '4242', processId: 99, title: 'Test', dpi: 96,
      windowRect: BASE_WINDOW_RECT, clientRect: BASE_CLIENT_RECT, imageWidth: 784, imageHeight: 561,
      v2Identity: IDENTITY, v2Grant: { id: 'grant-1' }, v2Lease: { live: () => true } }),
    session: { get: () => ({ expiresAtMs: NOW + 60_000 }) },
    cancelled: false,
  };
  const deps = {
    app: { isPackaged: false }, path,
    activeComputerAssist: context,
    computerV2Entry: { isGrantCurrent: () => true },
    sameWindowTitle: (a, b) => String(a) === String(b),
    sameRect,
    isPureWindowMove: (a, b) => { counts.pureMoves += 1; return a.width === b.width && a.height === b.height; },
    resolveCaptureMapping: () => { counts.resolves += 1; return mapping; },
    readWindowLease: async () => {
      counts.snapshots += 1;
      return { ok: true, root: { handle: '4242' },
        target: { handle: '4242', processId: 99, title: 'Test', foreground: true, dpi: 96,
          windowRect: liveWindowRect, clientRect: liveClientRect } };
    },
    createComputerWindowLease: () => {
      counts.leases += 1;
      return { live: () => true, commit: () => ({ ok: true }), invalidate: () => { counts.invalidates += 1; } };
    },
    watchComputerApplicationLease: () => { counts.watches += 1; return { ready: Promise.resolve(true), stop() {} }; },
    inspectComputerTargetBinding: async () => { counts.rechecks += 1; return { ok: true }; },
    runWindowsInputScript: async () => { counts.inputs += 1; return { ok: true }; },
    log: (...args) => logs.push(args.join(' ')),
  };
  return { counts, logs, context, deps, api: createComputerLeaseRebuild(deps), liveWindowRect, liveClientRect };
}

test('computer-lease-rebuild.js:143 — 纯平移且映射读得出时真的重锚绑定并建租约（正例 / 窗口腿）', async () => {
  const h = initializeFixture({ liveWindowRect: MOVED_WINDOW_RECT, liveClientRect: MOVED_CLIENT_RECT,
    mapping: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 } });
  const result = await h.api.initializeComputerWindowLease(h.context);
  logCounts('initialize positive window-move', h.counts);
  assert.equal(result, true);
  assert.equal(h.context.leaseFailure, undefined);
  assert.equal(h.counts.resolves, 1, '先证明真的走到了重锚分支（要比对映射）');
  assert.ok(h.logs.some(entry => entry.startsWith('Computer binding reanchored before lease')), '必须有重锚日志');
  assert.equal(h.counts.leases, 1, '先证明真的建过租约');
  assert.equal(h.counts.watches, 1);
  assert.deepEqual(h.context.mapping, { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 });
  assert.equal(sameRect(h.context.binding.windowRect, MOVED_WINDOW_RECT), true, '绑定要重锚到实时矩形');
  assert.equal(h.context.leaseReady, true);
});

test('computer-lease-rebuild.js:143 — 纯平移但读不出映射时拒建租约，原因逐字是 window_lease_rect_changed', async () => {
  const h = initializeFixture({ liveWindowRect: MOVED_WINDOW_RECT, liveClientRect: MOVED_CLIENT_RECT, mapping: null });
  const result = await h.api.initializeComputerWindowLease(h.context);
  logCounts('initialize guarded window-move', h.counts);
  assert.equal(result, false);
  assert.equal(h.counts.resolves, 1, '必须真的走到那条映射判断上（不是被更早的守卫挡掉）');
  assert.equal(h.context.leaseFailure, 'window_lease_rect_changed', '拒绝原因必须逐字相等');
  assert.equal(h.counts.leases, 0, '读不出映射时不许建租约');
  assert.equal(h.counts.watches, 0, '读不出映射时不许挂 watcher');
  assert.equal(h.counts.rechecks, 0, '读不出映射时不许去复检');
  assert.equal(h.counts.inputs, 0, '这条路径不许产生任何输入脚本调用');
  assert.equal(h.counts.invalidates, 0);
  assert.equal(h.context.mapping, undefined, '被拒时不许改屏幕映射');
  assert.equal(sameRect(h.context.binding.windowRect, BASE_WINDOW_RECT), true, '被拒时绑定必须原样');
  const logs = h.logs.join('\n');
  assert.equal(logs.includes('Computer binding reanchored'), false, '被拒时不许记重锚日志');
});

test('computer-lease-rebuild.js:143 — 只有客户区动、映射读不出时原因是 window_lease_client_changed', async () => {
  const positive = initializeFixture({ liveWindowRect: BASE_WINDOW_RECT, liveClientRect: CLIENT_ONLY_RECT,
    mapping: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 } });
  const okResult = await positive.api.initializeComputerWindowLease(positive.context);
  logCounts('initialize positive client-move', positive.counts);
  assert.equal(okResult, true, '正例：客户区纯平移同样要能重锚');
  assert.equal(positive.counts.resolves, 1);
  assert.equal(sameRect(positive.context.binding.clientRect, CLIENT_ONLY_RECT), true);

  const h = initializeFixture({ liveWindowRect: BASE_WINDOW_RECT, liveClientRect: CLIENT_ONLY_RECT, mapping: null });
  const result = await h.api.initializeComputerWindowLease(h.context);
  logCounts('initialize guarded client-move', h.counts);
  assert.equal(result, false);
  assert.equal(h.counts.resolves, 1, '必须真的走到那条映射判断上');
  assert.equal(h.context.leaseFailure, 'window_lease_client_changed', '拒绝原因必须逐字相等');
  assert.equal(h.counts.leases, 0);
  assert.equal(h.counts.watches, 0);
  assert.equal(h.counts.rechecks, 0);
  assert.equal(h.counts.inputs, 0);
  assert.equal(h.context.mapping, undefined);
  assert.equal(sameRect(h.context.binding.clientRect, BASE_CLIENT_RECT), true, '被拒时客户区必须原样');
});
