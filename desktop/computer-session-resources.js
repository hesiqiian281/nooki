// 电脑协助会话资源与观察轮转族四个函数整段从 main.js 原样搬出（批次 4 第二十刀）：
// 租约观察（main.js 2251-2273，23 行）、释放会话资源（2729-2746，18 行）、
// 零输入已消耗步（2777-2784，8 行）、复拍轮转（2920-2933，14 行）。
// 四段在 main.js 里互不相邻，函数体一字未动，只有自由标识符改成注入的 deps。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值：activeComputerAssist 是主进程的运行时槽，
// 取值那一刻就会把「现在到底是谁在跑」拍死；其余名字也都是运行时才需要。
// 本模块刻意不写 'use strict'：四段函数体一字未动，而原实现活在 main.js 的非严格模式里。加严格模式会把
// 「对冻结的 observation 赋 dataUrl」从静默失败变成抛错，整个 try 直接跳到 catch，随后的 observation /
// mapping / actionWait 复位一并跳过（desktop/computer-assist-cleanup.test.js 的 D4 正的这条）。
// 搬运只改取值方式，不改运行时语义。
// 16 个自由标识符在段内全是只读引用（对它们既无赋值也无 ++/--）：getter 16 个，
// getter + setter 0 对，只写 setter 0 个 —— 释放与轮转写的是 context 自己的字段，从不回写 main.js 的绑定。
// 四段之间互相调用 0 处；留在 main.js 的邻居（租约观察的 onState 回调、释放租约、找回丢失窗口、
// 取消协助、请求是否仍是当前、文本观察记账、任务预览发布、零输入判据）与两个租约恢复常量照旧经 deps 读。
// clearTimeout 也注入了：既有测试靠替换这个符号证明「释放自己永不抛」，留在全局会让那条断言变成空转。
// process / __dirname / Date 不注入：模块与 main.js 同在 desktop/，__dirname 指向同一个目录，
// 两个 overlay 脚本路径因此与原实现一致，其余是运行时全局。

function createComputerSessionResources(deps) {
function watchComputerApplicationLease(context, lease, binding) {
  return deps.watchOverlayTarget(binding, lease.expiresAtMs, {
    trackLifetime: true, processStarted: lease.identity.processStarted,
    scriptPath: deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-overlay-watch.ps1')
      : deps.path.join(__dirname, 'windows-overlay-watch.ps1'),
    onFailure: () => {
      if (deps.activeComputerAssist !== context || context.cancelled) return;
      const now = Date.now();
      if (!(context.watcherFailedAtMs && now - context.watcherFailedAtMs <= deps.WATCH_RECOVERY_WINDOW_MS)) {
        context.watcherRecoveries = 0;
      }
      context.watcherFailedAtMs = now;
      context.watcherRecoveries = (context.watcherRecoveries || 0) + 1;
      if (context.watcherRecoveries > deps.WATCH_RECOVERY_LIMIT) {
        deps.releaseComputerWindowLease(context);
        void deps.cancelComputerAssist('lease_watch_failed');
        return;
      }
      void deps.recoverLostComputerWindow(context, 'lease_watch_failed');
    },
    onState: native => deps.observeComputerApplicationLease(context, lease, native),
  });
}

// A safety stop used to leave the run's resources behind: the wall-clock deadline timer kept firing
// cancelComputerAssist on a run that was already over, the entry's abort controller stayed live, and
// the last screenshot - a multi-megabyte data URL - plus its pixel mapping stayed reachable from a
// context nobody reads again. Release all of it here, and never let the release itself throw: a stop
// must always finish its bookkeeping.
function releaseComputerSessionResources(context) {
  if (!context || typeof context !== 'object') return;
  try { if (context.deadlineTimer) deps.clearTimeout(context.deadlineTimer); } catch { /* nothing to clear */ }
  try { context.deadlineTimer = null; } catch { /* frozen context */ }
  try { context.abortController?.abort(); } catch { /* already aborted */ }
  try { context.resumeAbortController?.abort(); } catch { /* already aborted */ }
  // toolAbortController belongs to whatever request is in flight. Aborting it from inside that
  // request would reject the waits this stop still has to unwind and turn its own receipt into a
  // thrown 'cancelled'; that handler's finally disposes the scope and nulls the field, so only a stop
  // that happens outside a request has to abort it here.
  try { if (context.toolInFlight !== true) context.toolAbortController?.abort(); } catch { /* already aborted */ }
  try {
    if (context.observation) context.observation.dataUrl = '';
    context.observation = null;
    context.mapping = null;
    context.actionWait = null;
  } catch { /* frozen observation */ }
}

function zeroInputCaughtStep(context, status, consumed) {
  // A throw leaves no receipt, but the per-request stamp still answers the only question that
  // matters: nativeInputOutcome === 'not_issued' means the native path was never entered, so the
  // step did no work and is handed back. Anything else keeps the charge (replay is the expensive
  // mistake, one wasted step is not).
  if (deps.computerStepInputIssued(context, status)) return consumed === true;
  return false;
}

function rotateComputerObservation(context, captured) {
  if (!captured?.ok || !deps.computerRequestIsCurrent(context, context.activeRequestId)) return false;
  const token = deps.crypto.randomBytes(24).toString('hex');
  if (!context.session.issueObservation(token)) return false;
  context.binding = captured.binding;
  context.mapping = captured.mapping;
  if (context.observation) context.observation.dataUrl = '';
  context.observation = captured.observation;
  context.observationCapturedAtMs = Date.now();
  context.observationToken = token;
  if (!deps.recordComputerTextObservation(context)) return false;
  deps.publishComputerTaskPreview(context);
  return true;
}

  return {
    releaseComputerSessionResources,
    zeroInputCaughtStep,
    watchComputerApplicationLease,
    rotateComputerObservation,
  };
}

module.exports = { createComputerSessionResources };
