'use strict';
// 本模块会被十个按源码文本切片进 vm 的用例直接 vm.runInContext 执行（computer-assist-flow / multi-app /
// assist-cleanup / action-lifecycle …），那个沙箱里没有 require、path、__dirname，也没有 process.resourcesPath。
// 所以模块内零 require、零路径解析：常驻原生枚举器一律由 deps.nativeWindowList 注入（创建与打包版脚本路径
// 都在 main.js 里做完）。顶部再加一行 require，那批 vm 用例就会整片 ReferenceError。

// 观测回收族三个函数整段从 main.js 原样搬出（批次 4 第十六刀）：
// getInspectableWindowSources（main.js 1402-1413）、captureComputerAssistNextObservation（3235-3286）
// 与 recoverComputerPostInputObservation（3302-3350，含它上面那段 target_not_foreground 自愈前言）。
// 三段不连续，函数体一字未动，只有自由标识符改成注入的 deps。依赖全部惰性注入 —— 工厂创建时一个都不取值，
// 否则会把主进程状态（activeComputerAssist 这个单任务槽、quitting、systemScreenLocked 等）提前读一遍。
// 19 个自由标识符里没有一个在段内会被赋值（三个函数只读那份状态），所以全部只有 getter，没有 setter。
// 段内互调（recoverComputerPostInputObservation 里那 1 处复拍）直接调本模块函数名，不走 deps：
// 走 deps 会绕回 main.js 的同名绑定，而 main.js 里已经没有那段实现，取到的是 undefined。
// 周边常量（COMPUTER_POST_INPUT_RECOVERY_WAIT_MS / COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS）留在 main.js ——
// 只被复拍自愈读，所以经 deps 只读注入。
// 文件名叫 -recovery 而不是 computer-observation.js：后者已经被 JPEG 观测编码模块占用。

// 窗口枚举在真机上一趟 400-560ms，而同一步骤里同一份列表会被要好几遍，所以这里留一个极短的结果缓存。
// 缓存里只放简化过的纯字符串元组 { id, name, display_id } —— 那正是 selectInspectableWindowSources
// 读的全部字段，不含 Electron 对象、不含像素、不冻结外部对象。
// 关键：隐私门与自带窗口排除仍然每次照跑（命中也要跑），缓存省的只是 desktopCapturer 往返；
// 返回给调用方的永远是新建数组 + 冻结副本，调用方改不动缓存。
// 凡是可能紧接着就要发出输入（click/type/key/scroll/drag）的调用点一律传 { fresh: true } 绕缓存。
const SOURCES_CACHE_MS_LIMIT = 750;

function sourcesCacheTtlMs() {
  const raw = process.env.WHALE_SOURCES_CACHE_MS;
  if (raw === undefined || raw === '') return SOURCES_CACHE_MS_LIMIT;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return SOURCES_CACHE_MS_LIMIT;
  // 0 = 直通：每次真枚举，与加缓存之前逐字节等价（非零值也不许超过硬上限）。
  return Math.min(Math.floor(parsed), SOURCES_CACHE_MS_LIMIT);
}

// 常驻原生枚举器（powershell.exe · 暖态往返约 1.4ms）由 deps.nativeWindowList 注入：main.js 用懒创建 getter
// 装配它（模块被 require、单测装配 deps、应用启动时一个进程都不许起），打包版的脚本路径也在那里解析完
// —— powershell.exe 读不了 app.asar 虚拟路径，打包版必须指向 resources\desktop 的那份真身。
// 本模块不持有单例、不解析路径、不 require（见文件顶部那条 vm 切片契约）。

function createComputerObservation(deps) {
// 只活在这一个工厂里。窗口标题是隐私数据，所以会话、锁屏、退出、显示器换代任何一条变化都让它作废，
// 而不是留着保温。
let sourcesCache = null;

// 缓存行只留 selectInspectableWindowSources 会读的三个字段，且全是字符串：
// 没有 Electron 对象，没有像素，也就没有调用方能摸到的引用。
function cacheableWindowRows(sources) {
  return Object.freeze(sources.map((source) => Object.freeze({
    id: String(source?.id ?? ''),
    name: typeof source?.name === 'string' ? source.name : '',
    display_id: source?.display_id ? String(source.display_id) : '',
  })));
}

// 每次都新建数组与每行副本：调用方拿去排序或改写都不会污染下一次缓存。
function freezeInspectableRows(rows, cached, native = false) {
  const copy = rows.map((row) => Object.freeze({ ...row }));
  // 非枚举属性：只给日志用（Computer capture timing 的 sourcesCached / sourcesNative），不进 deepEqual 与 JSON。
  Object.defineProperty(copy, 'sourcesCached', { value: cached, enumerable: false });
  Object.defineProperty(copy, 'sourcesNative', { value: native, enumerable: false });
  return Object.freeze(copy);
}

// 枚举抛错或隐私门拒绝时，产生它的那批缓存行一行都不许留下。
function dropSourcesCache() {
  sourcesCache = null;
}

// 「拿到原始 sources 数组」这一步换实现：先问常驻原生枚举器，拿不到就照旧走 desktopCapturer。
// 返回 { rows, native }：rows 与 getSources 交回的形状一致（{ id, name, display_id }），native 只用来挂诊断标记。
// 原生那条路整段兜住 —— 抛错、返回 null、返回半批、协议错行都只等于「回退 Electron」，一个都不许冒泡。
// 命中缓存不走这里，所以命中那一次的 sourcesNative 恒为 false（与 sourcesCached=true 一起说明这一趟没有真枚举）。
async function readWindowSources() {
  try {
    // deps 可以注入裸对象，也可以注入返回对象的工厂（main.js 注入的就是「取值时懒创建」的 getter 形态）。
    // 没注入（或注入 null）只等于「这台机器没有原生枚举」：直接走 Electron，行为与接线前逐字一致。
    const candidate = typeof deps.nativeWindowList === 'function' ? deps.nativeWindowList() : deps.nativeWindowList;
    // 本函数没有取消信号可传（下面 Electron 那条路同样没传），所以请求不带 signal。
    const nativeRows = await (typeof candidate === 'function' ? candidate() : candidate)?.listWindowRows?.() ?? null;
    // 原生交回的是冻结数组，而 :101 的 sources.length = 0 要能写，所以只在这条路上做一次浅拷贝。
    if (Array.isArray(nativeRows) && nativeRows.length > 0) return { rows: [...nativeRows], native: true };
  } catch { /* 原生路径的任何异常都只意味着回退，绝不冒泡 */ }
  return {
    rows: await deps.desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    }),
    native: false,
  };
}

async function getInspectableWindowSources({ fresh = false } = {}) {
  const ttlMs = sourcesCacheTtlMs();
  const session = deps.activeComputerAssist;
  const sessionState = session
    ? (session.manualPause ? 'paused' : '-') + '/' + (session.cancelled ? 'cancelled' : '-')
      + '/' + String(session.terminalStatus || '')
    : '';
  // 锁屏、退出、换会话、会话暂停或结束：任何一条成立，手里的列表就不再代表现在。
  const reusable = ttlMs > 0 && !deps.quitting && !deps.systemScreenLocked;
  if (!reusable || !sourcesCache || sourcesCache.session !== session
      || sourcesCache.sessionState !== sessionState || sourcesCache.epoch !== deps.screenCaptureEpoch) {
    sourcesCache = null;
  }
  if (!fresh && sourcesCache && Date.now() - sourcesCache.startedAtMs < ttlMs) {
    // 命中也照样过隐私门：命中只省掉 desktopCapturer 那一趟往返。
    try {
      return freezeInspectableRows(deps.selectInspectableWindowSources(sourcesCache.rows), true);
    } catch (error) {
      dropSourcesCache();
      throw error;
    }
  }
  // TTL 从上一次枚举的起始时刻算，不是结束时刻，否则慢往返会把窗口总量放大。
  const startedAtMs = Date.now();
  const epoch = deps.screenCaptureEpoch;
  try {
    const { rows: sources, native } = await readWindowSources();
    try {
      const rows = deps.selectInspectableWindowSources(sources);
      // 空结果不进缓存：隐私门拿到空列表是抛错的（computer-input-support.js:25-27），空缓存一旦喂回门，
      // 就会把「返回 []」变成「抛错」；而绕过门又违背「命中也要过门」那条铁律。
      // 所以空结果只能每次重新枚举 —— 与加缓存之前的行为完全一致。
      if (reusable && rows.length > 0) {
        sourcesCache = { startedAtMs, session, sessionState, epoch, rows: cacheableWindowRows(sources) };
      }
      return freezeInspectableRows(rows, false, native);
    } finally {
      sources.length = 0;
    }
  } catch (error) {
    dropSourcesCache();
    throw error;
  }
}

async function captureComputerAssistNextObservation(context) {
  const actionWait = context.actionWait || (operation => operation());
  const wait = (operation, releaseLate) => context.telemetry
    ? context.telemetry.measure('recaptureMs', () => actionWait(operation, releaseLate)) : actionWait(operation, releaseLate);
  if (context.cancelled || deps.activeComputerAssist !== context) return { ok: false, status: 'cancelled' };
  let current = await wait(() => deps.inspectComputerTargetBinding(context.binding, { requireForeground: true }));
  deps.logComputerDiagnostic(context, 'capture_check', { ok: current?.ok, status: current?.status, reason: current?.error,
    inputInFlight: context.inputInFlight, cancelled: context.cancelled, locked: deps.systemScreenLocked });
  if (!current.ok && !context.manualPause && !context.cancelled && !context.terminalStatus) {
    // A transient search window left in front of the target is closable, not a reason to pause.
    if (await deps.clearComputerStrayWindow(context)) {
      const retried = await wait(() => deps.inspectComputerTargetBinding(context.binding, { requireForeground: true }));
      if (retried?.ok) current = retried;
    }
  }
  if (!current.ok) {
    if (context.manualPause && context.verifyingInput && context.inputInFlight) {
      if (context.pausePromise) await context.pausePromise;
      if (deps.deferComputerPostInputObservation(context)) return { ok: true, paused: true };
      return current;
    }
    if (context.windowLease && context.verifyingInput && !context.manualPause && !context.cancelled && !context.terminalStatus) {
      if (!(await deps.pauseComputerAssist('window_refresh')).ok || context.manualPause || context.cancelled) return current;
      context.session.settlePause();
      const renewed = await deps.resumeLeaseComputerAssist(context, true, { verifyCompletedInput: true });
      return renewed.ok || renewed.reobserveRequired ? { ok: true, paused: true } : current;
    }
    return current;
  }
  if (context.cancelled || deps.activeComputerAssist !== context) return { ok: false, status: 'cancelled' };
  const captured = await wait(() => deps.captureComputerWindowObservation(context.binding.sourceId, {
    expectedBinding: context.binding,
    expectedProcessId: context.binding.processId,
    expectedTitle: context.binding.title,
    requireForeground: true,
  }), captured => { if (captured?.observation) captured.observation.dataUrl = ''; });
  deps.logComputerDiagnostic(context, 'capture_result', { ok: captured?.ok, status: captured?.status, reason: captured?.error,
    hasObservation: Boolean(captured?.observation?.dataUrl) });
  if (!captured.ok) return captured;
  if (context.verifyingInput && ['paused', 'pause_requested', 'resume_pending'].includes(context.session.get().status)) {
    captured.observation.dataUrl = '';
    context.session.settlePause();
    deps.publishComputerAssistStatus('paused', '当前动作已核对，后续动作保持暂停。');
    return { ok: true, paused: true };
  }
  if (!deps.rotateComputerObservation(context, captured)) {
    captured.observation.dataUrl = '';
    return { ok: false, status: 'cancelled', error: '本次电脑协助已取消或达到授权上限。' };
  }
  deps.publishComputerAssistStatus('running', '新截图已核验，正在等待模型判断下一步。');
  return { ok: true, observation: context.observation.dataUrl };
}

// 输入已经发出去、复拍却看见 target_not_foreground 时，不要一次就判死整轮。
// 真机 run 764319c6904d：丢前台是窗口租约监视器自己发现的（refreshComputerWindowLease ->
// pauseComputerAssist('window_refresh') -> 重锁 -> 抢回前台），而后台复拍在同一刻看见
// target_not_foreground，就把整轮记成 uncertain —— 系统正在自愈，任务却被判死。
// 这里先把并发的自愈有界地等完，再有界地重拍（最多两次），绝不重放任何已发出的输入。
// 返回 null 表示不可自愈，调用方照旧 stop 并 fail closed。
async function recoverComputerPostInputObservation(context, toolName, failure) {
  if (!context || deps.activeComputerAssist !== context || context.cancelled || context.terminalStatus
    // 已发出但结果不确定的输入绝不重拍：那一步只能由用户核对。
    || failure?.uncertain || ['cancelled', 'input_uncertain'].includes(failure?.status)
    || deps.systemScreenLocked || deps.quitting
    || !context.windowLease?.live()
    || context.binding?.handle !== context.windowLease.root.handle
    || typeof deps.computerV2Entry === 'undefined' || !deps.computerV2Entry.isGrantCurrent(context.authorization)
    || context.manualPause) return null;
  // 租约监视器的 pause -> 重锁 -> 抢回前台是并发进行的：不等它把这两步走完，
  // 重拍只会再看见同一个中间态。两个 promise 自己的失败由它们各自记账，这里一律吞掉。
  // 等不到也必须自己往下走：它们是帮手，不能让这一步无限挂住。
  const waitBounded = (promise) => Promise.race([promise,
    new Promise(resolve => setTimeout(resolve, deps.COMPUTER_POST_INPUT_RECOVERY_WAIT_MS * 4))]);
  // 重拍的每一步都要重新确认：期间用户按了暂停、整轮已经判死、租约换了窗口、授权过期，
  // 都不许再拍第二张，交回调用方 fail closed。
  const retryable = () => deps.activeComputerAssist === context && !context.cancelled && !context.terminalStatus
    && !context.manualPause && Boolean(context.windowLease?.live())
    && context.binding?.handle === context.windowLease.root.handle
    && typeof deps.computerV2Entry !== 'undefined' && deps.computerV2Entry.isGrantCurrent(context.authorization);
  try {
    if (context.pausePromise) await waitBounded(context.pausePromise);
    if (context.leaseRecoveryPromise) await waitBounded(context.leaseRecoveryPromise);
  } catch { /* 只关心有没有等出新帧 */ }
  if (!retryable()) return null;
  for (let attempt = 1; attempt <= deps.COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS; attempt += 1) {
    const retry = await captureComputerAssistNextObservation(context);
    deps.log('Computer post-input observation retried', 'tool=' + String(toolName || 'unknown').slice(0, 40)
      + '; attempt=' + attempt + '; first=' + deps.observationFailureDiagnostic(failure) + '; ok=' + (retry?.ok ? 1 : 0)
      + '; paused=' + (retry?.paused ? 1 : 0));
    if (retry?.ok) {
      // 与成功分支同形状：新帧确实看到同一目标，这一步就是 input_sent。
      return retry.paused ? { ok: false, status: 'paused', stepConsumed: true }
        : { ok: true, status: 'input_sent', observation: retry.observation };
    }
    if (!retryable()) return null;
    // 用户可能还在拖：给他一个节奏再拍一次，次数上限保证这一步一定收尾。
    if (attempt < deps.COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS) {
      await new Promise(resolve => setTimeout(resolve, deps.COMPUTER_POST_INPUT_RECOVERY_WAIT_MS));
    }
  }
  // 重拍次数用尽仍不成，但会话还能落到「暂停 + 等用户把原窗口放回前台」：这比判 uncertain 诚实，
  // 也把「已经发出的输入不会重放」讲清楚。
  if (deps.deferComputerPostInputObservation(context)) {
    return { ok: false, status: 'paused', stepConsumed: true,
      error: '动作已发出，画面还没核实；已暂停，不会重放已发出的输入。请把原窗口完整放到前台后点「继续」。' };
  }
  return null;
}

  return {
    captureComputerAssistNextObservation,
    getInspectableWindowSources,
    recoverComputerPostInputObservation,
  };
}

module.exports = { createComputerObservation };
