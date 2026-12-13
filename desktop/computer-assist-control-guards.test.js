'use strict';

// 零断言守卫的回归覆盖（只新增测试文件，实现一行不改）。两处目标守卫：
//   desktop/computer-assist-control.js:35
//     if (context.preparationPausePromise) return { ok: true, paused: true, deferred: true };
//     准备阶段连点两次「暂停」必须复用第一次挂的那个等待 promise，否则第一次的等待永远醒不过来。
//   desktop/computer-assist-control.js:188
//     if (deps.tray && !deps.tray.isDestroyed()) deps.tray.setContextMenu(deps.buildTrayMenu());
//     取消任务后托盘菜单必须按 buildTrayMenu 现算的结果刷新恰好一次。
// 顺带把同模块里其它此前零覆盖的早退分支一起钉住。deps 一律普通对象，桩函数各自累计调用计数：
// 每个用例先证明正常路径真的走进去（计数 > 0、状态真的变了），再断言守卫生效。

const test = require('node:test');
const assert = require('node:assert/strict');

const { createComputerAssistControl } = require('./computer-assist-control');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => { setImmediate(resolve); });

function createSession(options = {}) {
  const calls = { get: 0, pause: [], cancel: [], pauseState: [] };
  let state = { status: 'active', generation: 1, expiresAtMs: Date.now() + 60000 };
  const session = {
    get() {
      calls.get += 1;
      const scripted = options.statuses ? options.statuses[calls.get - 1] : undefined;
      return scripted ? { ...state, status: scripted } : state;
    },
    pause(reason, inputInFlight) {
      calls.pause.push({ reason, inputInFlight });
      const next = options.pauseState
        ? options.pauseState(state, calls.pause.length)
        : { status: 'paused', generation: state.generation, expiresAtMs: state.expiresAtMs };
      calls.pauseState.push(next);
      return next;
    },
    cancel(reason) {
      calls.cancel.push(reason);
      return { ok: true, status: 'cancelled' };
    },
    set(next) {
      state = { ...state, ...next };
      return state;
    },
  };
  return { session, calls };
}

function createHarness(options = {}) {
  const counts = {
    log: 0, status: 0, diagnostic: 0, snapshots: 0, targets: 0, requestApi: 0, lifecycle: 0, dispose: 0,
    clarifications: 0, reviews: 0, draft: 0, preview: 0, overlay: 0, stopAutoResume: 0, releaseLease: 0,
    clearCapture: 0, selectable: 0, cancelToolRequest: 0, buildTrayMenu: 0, telemetryFinish: 0,
  };
  const events = { logs: [], statuses: [], diagnostics: [], requests: [], menus: [], captureArgs: [] };
  const sessionBundle = createSession(options.sessionOptions || {});
  const context = options.activeTask === false ? null : {
    sessionId: 'a'.repeat(48),
    session: sessionBundle.session,
    cancelled: false,
    inputInFlight: false,
    pausePromise: null,
    pauseAcknowledged: false,
    observationToken: 'token-1',
    uiaSnapshotToken: 'uia-1',
    abortController: new AbortController(),
    toolAbortController: new AbortController(),
    resumeAbortController: new AbortController(),
    telemetry: { finish(payload) { counts.telemetryFinish += 1; events.telemetry = payload; } },
    ...(options.context || {}),
  };
  const deps = {
    activeComputerAssist: context,
    activeComputerStartupWait: options.startupWait === undefined ? null : options.startupWait,
    backendReady: false,
    appToken: '',
    quitting: false,
    systemScreenLocked: false,
    computerV2Entry: options.computerV2Entry,
    computerSemanticHost: options.computerSemanticHost,
    tray: options.tray === undefined ? null : options.tray,
    buildTrayMenu() {
      counts.buildTrayMenu += 1;
      return options.trayMenu === undefined ? { label: 'tray-after-cancel' } : options.trayMenu;
    },
    log(...args) { counts.log += 1; events.logs.push(args); },
    publishComputerAssistStatus(status, message) { counts.status += 1; events.statuses.push([status, message]); },
    logComputerDiagnostic(ctx, name, payload) { counts.diagnostic += 1; events.diagnostics.push([name, payload]); },
    desktopToolSnapshots: { clear() { counts.snapshots += 1; } },
    desktopToolTargets: { clear() { counts.targets += 1; } },
    computerClarifications: { cancel() { counts.clarifications += 1; } },
    computerActionReviews: { cancel() { counts.reviews += 1; } },
    computerOwnedDraftHost: { cancel() { counts.draft += 1; return options.draftOwned === true; } },
    computerTaskPreview: { clear() { counts.preview += 1; } },
    computerOverlay: { dispose() { counts.overlay += 1; } },
    createComputerResourceLifecycle(init) {
      counts.lifecycle += 1;
      events.lifecycleInit = init;
      return { wait: (fn) => fn(init.signal), dispose() { counts.dispose += 1; } };
    },
    requestApi(route, request) {
      counts.requestApi += 1;
      events.requests.push({ route, body: JSON.parse(request.body) });
      return options.requestApi ? options.requestApi(route, request) : Promise.resolve({ ok: true });
    },
    stopAutoResume(ctx, why) { counts.stopAutoResume += 1; events.stopAutoResume = [ctx, why]; },
    releaseComputerWindowLease(ctx) { counts.releaseLease += 1; },
    clearActiveComputerTargetCapture(capture) { counts.clearCapture += 1; events.captureArgs.push(capture); },
    clearComputerSelectableWindows() { counts.selectable += 1; },
    cancelActiveDesktopToolRequest(reason) { counts.cancelToolRequest += 1; events.cancelToolReason = reason; },
  };
  const control = createComputerAssistControl(deps);
  return { control, deps, counts, events, context, sessionCalls: sessionBundle.calls };
}

test(':17 没有活动任务或任务已取消时，暂停立刻报错且不留任何副作用', async () => {
  const idle = createHarness({ activeTask: false });
  assert.deepEqual(await idle.control.pauseComputerAssist(), { ok: false, error: '没有可暂停的任务。' });
  assert.equal(idle.counts.log + idle.counts.status + idle.counts.diagnostic + idle.counts.requestApi, 0);

  const stopped = createHarness({ context: { cancelled: true } });
  assert.deepEqual(await stopped.control.pauseComputerAssist('user_paused'),
    { ok: false, error: '没有可暂停的任务。' });
  assert.equal(stopped.sessionCalls.pause.length, 0, '已取消的任务不许再问引擎');
  assert.equal(stopped.counts.status, 0);
});

test(':18 只读新文档任务按「暂停」走停止路径，并说清恢复要重新选文', async () => {
  const { control, counts, events, deps, sessionCalls } = createHarness({
    context: { authorization: { documentScope: { kind: 'text-observe' } } },
  });
  const result = await control.pauseComputerAssist('user_paused');
  assert.equal(result.ok, false);
  assert.equal(result.error, '只读新文档任务已停止；恢复须重新选择文本并确认截图范围。');
  // 暂停没有自己去问引擎：只读文档任务根本没有可暂停的引擎会话。
  assert.equal(sessionCalls.pause.length, 0);
  // 正例：确实走了取消收尾（task_cancel 诊断带着这个原因，会话被 cancel，状态被发布）。
  const cancelDiag = events.diagnostics.find((entry) => entry[0] === 'task_cancel');
  assert.ok(cancelDiag, '取消路径必须留下 task_cancel 诊断');
  assert.equal(cancelDiag[1].reason, 'document_observation_stopped');
  assert.deepEqual(sessionCalls.cancel, ['document_observation_stopped']);
  assert.equal(counts.status, 1);
  assert.equal(deps.activeComputerAssist, null);
});

test(':35 准备阶段连点两次「暂停」复用同一个等待 promise，第二次不重挂不重记', async () => {
  const { control, counts, events, context } = createHarness({ context: { preparing: true } });
  const first = await control.pauseComputerAssist('user_paused');
  // 正例：第一次真的走了「挂 promise + 记日志 + 通知界面」的正常路径。
  assert.equal(counts.log, 1);
  assert.equal(counts.status, 1);
  assert.equal(context.preparationPaused, true);
  assert.equal(typeof context.resolvePreparationPause, 'function');
  assert.deepEqual(events.statuses[0],
    ['paused', '已在准备阶段暂停；点「继续」才会请求模型、发出输入。']);
  assert.deepEqual(first, { ok: true, paused: true, deferred: true });
  const heldPromise = context.preparationPausePromise;
  const heldResolver = context.resolvePreparationPause;
  assert.equal(heldPromise instanceof Promise, true);

  const second = await control.pauseComputerAssist('user_paused');
  assert.deepEqual(second, { ok: true, paused: true, deferred: true });
  // 守卫：第二次必须复用第一次那一个，不许换掉。
  assert.equal(context.preparationPausePromise, heldPromise,
    '第二次暂停不许换掉已在等的那一个 promise');
  assert.equal(context.resolvePreparationPause, heldResolver,
    '等待的出口也必须是同一个 resolve');
  assert.equal(counts.log, 1, '第二次暂停不许再记一次 deferred 日志');
  assert.equal(counts.status, 1, '第二次暂停不许再发一次已暂停状态');
  // 第一次的等待仍然能被叫醒（promise 没被第二次调用孤儿化）。
  context.resolvePreparationPause('resumed-once');
  assert.equal(await context.preparationPausePromise, 'resumed-once');
});

test(':44 准备阶段里非用户暂停的原因直接跳过，不挂等待 promise', async () => {
  const { control, counts, events, context } = createHarness({ context: { preparing: true } });
  const result = await control.pauseComputerAssist('window_refresh');
  assert.deepEqual(result, { ok: true, deferred: true });
  assert.equal(result.paused, undefined);
  // 正例：跳过这件事本身有日志，证明真的走进准备了准备阶段分支。
  assert.equal(counts.log, 1);
  assert.deepEqual(events.logs[0], ['Computer pause skipped during preparation', 'reason=window_refresh']);
  assert.equal(counts.status, 0, '跳过暂停不许发已暂停状态');
  assert.equal(context.preparationPausePromise, undefined);
  assert.equal(context.preparationPaused, undefined);
});

test(':53 引擎停在 resume_pending 时先撤掉等人状态，旧 pausePromise 不许被复用', async () => {
  const stale = Promise.resolve('stale-pause');
  const seen = {};
  const h = createHarness({
    sessionOptions: {
      statuses: ['resume_pending', 'active'],
      pauseState: () => {
        seen.pausePromise = h.context.pausePromise;
        seen.pauseAcknowledged = h.context.pauseAcknowledged;
        return { status: 'paused', generation: 1, expiresAtMs: Date.now() + 60000 };
      },
    },
    context: { pausePromise: stale, pauseAcknowledged: true },
  });
  const result = await h.control.pauseComputerAssist('user_paused');
  assert.deepEqual(result, { ok: true });
  // 正例：重置之后真的重新问了一次引擎。
  assert.equal(h.sessionCalls.pause.length, 1);
  assert.equal(seen.pausePromise, null, '等人状态里的 pausePromise 必须先清掉');
  assert.equal(seen.pauseAcknowledged, false, 'pauseAcknowledged 也必须先复位');
  assert.equal(h.context.resumeAbortController.signal.aborted, true, '等人状态必须被中止');
  assert.notEqual(h.context.pausePromise, stale, '旧 promise 不许被当成新的复用');
});

test(':59 引擎说任务已结束时不写诊断、不清快照，直接报错', async () => {
  const { control, counts, context, sessionCalls } = createHarness({
    sessionOptions: { pauseState: () => ({ status: 'settled', generation: 1, expiresAtMs: Date.now() + 60000 }) },
  });
  const result = await control.pauseComputerAssist('user_paused');
  assert.deepEqual(result, { ok: false, error: '任务已结束。' });
  // 正例：确实问了引擎一次，这条是早退而不是没走到。
  assert.equal(sessionCalls.pause.length, 1);
  assert.equal(counts.diagnostic, 0, '早退发生在写 pause_state 诊断之前');
  assert.equal(counts.snapshots, 0, '早退发生在清快照之前');
  assert.equal(counts.status, 0);
  assert.equal(context.observationToken, 'token-1', '早退不许动坐标冻结标记');
  assert.equal(context.pausePromise, null);
});

test(':57 握手未完成时第二次暂停复用同一个 pausePromise，不再向引擎发一次暂停', async () => {
  const gate = deferred();
  const { control, counts, events, context, sessionCalls } = createHarness({
    requestApi: () => gate.promise,
  });
  const first = control.pauseComputerAssist('user_paused');
  // 正例：第一次真的把握手发出去了。
  assert.equal(counts.diagnostic, 1);
  assert.equal(counts.lifecycle, 1);
  assert.equal(counts.requestApi, 1);
  assert.deepEqual(sessionCalls.pause, [{ reason: 'user_paused', inputInFlight: false }]);
  assert.deepEqual(events.requests[0].body, { session_id: 'a'.repeat(48), generation: 1, operation: 'pause' });
  const held = context.pausePromise;
  assert.ok(held, '第一次暂停必须把 pausePromise 挂上去');

  const second = control.pauseComputerAssist('user_paused');
  assert.equal(context.pausePromise, held, '第二次暂停不许换掉正在握手的 promise');
  assert.equal(sessionCalls.pause.length, 1, '第二次暂停不许再问引擎一次');
  assert.equal(counts.requestApi, 1);

  gate.resolve({ ok: true });
  assert.deepEqual(await first, { ok: true });
  assert.deepEqual(await second, { ok: true });
  assert.equal(context.pauseAcknowledged, true);
  assert.equal(counts.dispose, 1, '两次暂停只可能释放一次握手资源');
});

test(':83 握手回来时任务代际已经变了，就当作已取消而不是确认暂停', async () => {
  const gate = deferred();
  const { control, counts, context, sessionCalls } = createHarness({ requestApi: () => gate.promise });
  const pending = control.pauseComputerAssist('user_paused');
  assert.equal(counts.requestApi, 1, '正例：握手确实发出去了');
  context.session.set({ generation: 2 });
  gate.resolve({ ok: true });
  assert.deepEqual(await pending, { ok: false, cancelled: true });
  assert.equal(context.pauseAcknowledged, false, '代际对不上不算确认暂停');
  assert.deepEqual(sessionCalls.cancel, [], '这不是握手失败，不许顺带取消任务');
});

test(':84 后台不认暂停时停止整个任务，并把状态码记进日志', async () => {
  const { control, counts, events, context, sessionCalls } = createHarness({
    requestApi: () => Promise.resolve({ ok: false, status: 409 }),
  });
  const result = await control.pauseComputerAssist('user_paused');
  assert.deepEqual(result, { ok: false, error: '后台未确认暂停；已停止任务。' });
  const logged = events.logs.find((entry) => entry[0] === 'Computer pause not acknowledged');
  assert.ok(logged, '未确认暂停必须留日志');
  assert.equal(logged[1], 'status=409');
  await tick();
  assert.deepEqual(sessionCalls.cancel, ['pause_not_acknowledged']);
  assert.equal(context.cancelled, true);
  assert.equal(counts.status, 2, '暂停状态一次 + 取消状态一次');
});

test(':91 握手抛错时按未确认处理，释放资源且不继续输入', async () => {
  const failure = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const { control, counts, events, context, sessionCalls } = createHarness({
    requestApi: () => Promise.reject(failure),
  });
  const result = await control.pauseComputerAssist('user_paused');
  assert.deepEqual(result, { ok: false, error: '暂停握手已取消或超时；不会继续输入。' });
  const logged = events.logs.find((entry) => entry[0] === 'Computer pause handshake aborted');
  assert.ok(logged, '握手失败必须留日志');
  assert.equal(logged[1], 'name=AbortError');
  assert.equal(counts.dispose, 1, 'finally 必须释放握手资源');
  await tick();
  assert.deepEqual(sessionCalls.cancel, ['pause_not_acknowledged']);
  assert.equal(context.cancelled, true);
});

test(':118 没有活动任务时取消也要给终止反馈，并叫停停等的准备流程', async () => {
  const parked = { reasons: [], capture: { id: 'capture-1' }, cancel(reason) { parked.reasons.push(reason); } };
  const { control, counts, events } = createHarness({ activeTask: false, startupWait: parked });
  const result = await control.cancelComputerAssist('user_stopped');
  assert.deepEqual(result, { ok: true, cancelled: false });
  assert.deepEqual(parked.reasons, ['user_stopped'], '停等的准备流程必须先被叫停');
  assert.equal(counts.clearCapture, 1);
  assert.equal(events.captureArgs[0], parked.capture, '清捕获要清这一份');
  assert.deepEqual(events.statuses[0],
    ['stopped', '当前没有正在运行的任务（上一次任务已结束或在应用重启前中止）；已清空上一次任务的显示。']);
});

test(':118 准备阶段被取消时按准备阶段收尾，超时原因映射成 expired', async () => {
  const preparingCalls = { cancel: 0 };
  const preparing = createHarness({
    activeTask: false,
    computerV2Entry: { cancel() { preparingCalls.cancel += 1; return true; } },
  });
  const prepared = await preparing.control.cancelComputerAssist('user_stopped');
  assert.equal(preparingCalls.cancel, 1, '正例：准备流程确实被叫停');
  assert.deepEqual(prepared, { ok: true, cancelled: true });
  assert.deepEqual(preparing.events.statuses[0],
    ['stopped', '你已停止任务：本次停留在准备阶段，没有发出任何输入。']);

  const generic = createHarness({ activeTask: false });
  assert.deepEqual(await generic.control.cancelComputerAssist('deadline_passed'), { ok: true, cancelled: false });
  assert.deepEqual(generic.events.statuses[0],
    ['stopped', '当前没有正在运行的任务；已清空上一次任务的显示。']);

  const expired = createHarness({ activeTask: false, computerV2Entry: { cancel: () => true } });
  assert.deepEqual(await expired.control.cancelComputerAssist('time_limit'), { ok: true, cancelled: true });
  assert.deepEqual(expired.events.statuses[0], ['expired', '任务准备已停止，未发出输入。'],
    '到点结束要报 expired 而不是 stopped');
});

test(':135 输入还在飞时连点两次「停止」，第二次直接复用同一个 cancelPromise', async (t) => {
  const { control, counts, context, deps, sessionCalls } = createHarness({ context: { inputInFlight: true } });
  // 断言失败也要把 drain 放掉，否则收尾循环会一直轮询、把测试进程吊住。
  t.after(() => { context.inputInFlight = false; });
  const first = control.cancelComputerAssist('user_stopped');
  // 正例：第一次真的把收尾跑完了，而槽位仍被占着（输入还没回来）。
  assert.equal(context.cancelled, true);
  assert.equal(deps.activeComputerAssist, context);
  assert.equal(counts.status, 1);
  assert.equal(counts.stopAutoResume, 1);
  assert.equal(counts.releaseLease, 1);
  assert.deepEqual(sessionCalls.cancel, ['user_stopped']);
  const held = context.cancelPromise;
  assert.ok(held, '第一次取消必须把 cancelPromise 挂上去');

  const second = control.cancelComputerAssist('user_stopped');
  assert.equal(context.cancelPromise, held, '第二次取消不许换掉 cancelPromise');
  // 收尾（诊断 / 状态发布 / 释放租约 / 取消引擎会话）只许跑一遍。stopAutoResume 在那个守卫
  // 之前，重复点停止本来就会再叫一次，它自己是幂等的，所以这里不拿它当守卫证据。
  assert.equal(counts.diagnostic, 1, 'task_cancel 诊断只写一次');
  assert.equal(counts.status, 1, '状态只发一次');
  assert.equal(counts.releaseLease, 1);
  assert.deepEqual(sessionCalls.cancel, ['user_stopped']);

  context.inputInFlight = false;
  assert.deepEqual(await first, { ok: true, cancelled: true });
  assert.deepEqual(await second, { ok: true, cancelled: true });
  assert.equal(deps.activeComputerAssist, null);
});

test(':188 取消任务后托盘菜单按 buildTrayMenu 的新结果刷新恰好一次', async () => {
  const menu = { label: 'tray-after-cancel' };
  const trayCalls = { isDestroyed: 0, setContextMenu: 0, menus: [] };
  const tray = {
    isDestroyed() { trayCalls.isDestroyed += 1; return false; },
    setContextMenu(next) { trayCalls.setContextMenu += 1; trayCalls.menus.push(next); },
  };
  const { control, deps, counts, events, sessionCalls } = createHarness({ tray, trayMenu: menu });
  const result = await control.cancelComputerAssist('user_stopped');
  // 正例：取消收尾真的跑完了（否则「菜单没刷新」说明不了守卫，只说明没走到）。
  assert.deepEqual(result, { ok: true, cancelled: true });
  assert.equal(counts.stopAutoResume, 1);
  assert.equal(counts.releaseLease, 1);
  assert.deepEqual(sessionCalls.cancel, ['user_stopped']);
  assert.equal(deps.activeComputerAssist, null, '单任务槽必须被腾空');
  assert.equal(events.statuses[0][0], 'stopped');
  // 守卫：按现算的菜单刷新，而且只刷一次。
  assert.equal(trayCalls.setContextMenu, 1, '取消任务后托盘菜单必须刷新，且只刷一次');
  assert.equal(counts.buildTrayMenu, 1);
  assert.equal(trayCalls.menus[0], menu, '刷新的必须是 buildTrayMenu 现算出来的那份菜单');
  assert.equal(trayCalls.isDestroyed, 1);
});

test(':188 托盘不存在或已销毁时不去碰托盘，连菜单都不现算', async () => {
  const absent = createHarness({ tray: null });
  assert.deepEqual(await absent.control.cancelComputerAssist('user_stopped'), { ok: true, cancelled: true });
  assert.equal(absent.counts.buildTrayMenu, 0, '没有托盘时不该白算一份菜单');

  const destroyedCalls = { setContextMenu: 0 };
  const destroyed = createHarness({
    tray: { isDestroyed() { return true; }, setContextMenu() { destroyedCalls.setContextMenu += 1; } },
  });
  assert.deepEqual(await destroyed.control.cancelComputerAssist('user_stopped'), { ok: true, cancelled: true });
  assert.equal(destroyedCalls.setContextMenu, 0, '已销毁的托盘不许再设菜单');
  assert.equal(destroyed.counts.buildTrayMenu, 0);
});

test(':187 收尾期间槽位给了新任务时不清空新任务，托盘刷新推迟到输入回来之后', async (t) => {
  const menu = { label: 'after-drain' };
  const trayCalls = [];
  const { control, deps, counts, context } = createHarness({
    context: { inputInFlight: true },
    tray: { isDestroyed: () => false, setContextMenu: (next) => trayCalls.push(next) },
    trayMenu: menu,
  });
  t.after(() => { context.inputInFlight = false; });
  const pending = control.cancelComputerAssist('user_stopped');
  assert.equal(trayCalls.length, 0, '输入还在飞，托盘菜单先别刷');
  const replacement = { sessionId: 'b'.repeat(48), cancelled: false };
  deps.activeComputerAssist = replacement;
  context.inputInFlight = false;
  assert.deepEqual(await pending, { ok: true, cancelled: true });
  assert.equal(deps.activeComputerAssist, replacement, '新任务的槽位不许被旧任务的收尾清掉');
  assert.equal(counts.buildTrayMenu, 1, 'drain 之后照常刷新一次');
  assert.equal(trayCalls.length, 1);
  assert.equal(trayCalls[0], menu);
});

test(':104 浏览器打开请求已发出时按「不确定」收尾，提示用户自己核对', async () => {
  let entryCancel = 0;
  const { control, events } = createHarness({
    activeTask: false,
    computerV2Entry: {
      cancel: () => { entryCancel += 1; return true; },
      intentProgress: () => ({ targetDisplayName: '系统默认浏览器（仅打开网址）', steps: 1 }),
    },
  });
  assert.deepEqual(await control.cancelComputerAssist('user_stopped'), { ok: true, cancelled: true });
  assert.equal(entryCancel, 1, '准备阶段入口只取消一次');
  assert.deepEqual(events.statuses, [['uncertain', '网址打开请求可能已经发出；已停止，不自动重试，请自行查看浏览器。']],
    '网址可能已发出时不许说「已停止」，要说「不确定」');
});
