// 电脑输入支撑族五个函数整段从 main.js 原样搬出（批次 4 第二十三刀）：
// 可检查窗口枚举（main.js 1238-1258，21 行）、销毁输入 worker（1364-1388，25 行）、
// 归一化 worker 结果（1390-1422，33 行）、坐标吸附（2438-2460，23 行）、
// 失效引用身份判定（2503-2523，21 行）。五段在 main.js 里互不相邻，函数体一字未动，
// 只有自由标识符改成注入的 deps，合计 123 行。窗口枚举与失效判定上面那两段说明注释随实现一起搬来（原文照抄）。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值：preferences / mainWindow / petWindow / computerOverlay /
// computerInputWorker 都是主进程运行时状态，创建期取值会把当时的值拍死。取值发生在函数真正运行时。
// 本模块刻意不写 'use strict'：五段函数体一字未动，而原实现活在 main.js 的非严格模式里。
// 坐标吸附会往传入的 point 上直接写 screenX / screenY，严格模式下对冻结对象赋值会抛错，
// 而原实现在非严格模式下是静默失败 —— 保持原语义，不引入严格模式。
// 23 处注入取值分布在 17 个名字上：只有 computerInputWorker 在段内被赋值（销毁时置 null），
// 所以它成对提供 getter + setter；其余 16 个只有 getter。
// 逐段计数：窗口枚举 9 处（7 个名字）/ 销毁 5 处（2 个）/ 归一化 2 处（2 个）/
// 坐标吸附 5 处（4 个）/ 失效判定 2 处（2 个，readComputerHitMetadata 与坐标吸附共用）。
// clearTimeout 也注入了：既有测试靠替换这个符号观察销毁路径，留在全局会让那条断言变成空转。
// Array / Set / Boolean / Error / String / Number / Math 按运行时全局直接用，不注入。
// 五段之间互不调用（段内互调 0 处）：搬走之后 main.js 里没有这些实现，跨段调用一律经 deps 回 main.js 的绑定。

function createComputerInputSupport(deps) {
// One gate for both enumerations: the fresh zero-thumbnail list and the thumbnail
// list taken for the capture itself. Same privacy check, same identity fields, so
// the post-capture re-check can reuse the frame's own list instead of paying a
// second desktopCapturer round trip (~400-700ms on every capture).
function selectInspectableWindowSources(sources) {
  if (!Array.isArray(sources) || !sources.length) {
    throw new Error('没有读取到可选择的应用窗口。');
  }
  if (deps.findBlockedWindowSource(sources, deps.preferences.screenBlockedWindowKeywords)) {
    throw new Error('检测到受保护窗口；为保护隐私，暂不读取任何应用控件。');
  }
  const ownHandles = new Set([
    deps.getWindowHandleString(deps.mainWindow),
    deps.getWindowHandleString(deps.petWindow),
    ...deps.computerOverlay.windows().map(deps.getWindowHandleString),
  ].filter(Boolean));
  return sources.flatMap((source) => {
    const handle = deps.parseWindowSourceHandle(source?.id);
    const name = typeof source?.name === 'string'
      ? source.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 240)
      : '';
    if (!handle || !name || ownHandles.has(handle)) return [];
    return [{ id: source.id, name, displayId: String(source.display_id || '') }];
  }).slice(0, 100);
}
function destroyComputerInputWorker(reason, worker = deps.computerInputWorker) {
  if (!worker || deps.computerInputWorker !== worker) return;
  deps.computerInputWorker = null;
  deps.clearTimeout(worker.idleTimer);
  try { worker.child.kill(); } catch { /* already gone */ }
  // A helper that died before its ready handshake never entered its read loop, so nothing
  // in this batch was executed: that is a zero-input refusal the run can retry, not the
  // uncertainty that has to stop it. Once ready was seen, a death can race a keystroke and
  // stays uncertain on purpose. Only a death that produced no output at all counts: a broken
  // pipe or a garbled line means the helper was running, so the request may have reached it.
  const diedSilently = reason === '中断' || reason === '无法启动';
  const neverServed = worker.ready !== true && worker.spoke !== true && diedSilently;
  for (const entry of worker.pending.values()) {
    deps.clearTimeout(entry.timer);
    entry.settle({
      ok: false,
      status: neverServed ? 'helper_unavailable' : entry.isInputAction ? 'uncertain' : 'helper_failed',
      uncertain: neverServed ? false : entry.isInputAction,
      error: neverServed
        ? `Windows 输入助手${reason}，在它开始服务之前；这次请求没有发出去，也不会重放。`
        : `Windows 输入助手${reason}；${entry.isInputAction ? '动作是否发出无法确认，请检查目标窗口。' : '后续请求将重新启动助手。'}`,
    });
  }
  worker.pending.clear();
}
function normalizeComputerInputWorkerResult(result, isInputAction) {
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') {
    return { ok: false, status: isInputAction ? 'uncertain' : 'invalid_result', uncertain: isInputAction,
      error: 'Windows 输入助手没有返回有效的安全结果；不重试输入。' };
  }
  const textDiagnostic = deps.normalizeNativeTextDiagnostic(result.textDiagnostic);
  const targetDiagnostic = deps.normalizeNativeTargetDiagnostic(result.targetDiagnostic);
  if (result.ok) {
    const { textDiagnostic: ignored, targetDiagnostic: ignoredTarget, ...receipt } = result;
    return { ...receipt, ...(textDiagnostic ? { textDiagnostic } : {}), ...(targetDiagnostic ? { targetDiagnostic } : {}) };
  }
  return {
    ok: false,
    status: result.status || 'rejected',
    uncertain: result.uncertain === true,
    error: result.error || 'Windows 输入助手拒绝了本次请求。',
    // A refusal that cannot say what carries the name leaves the model nothing to act on:
    // "several controls have this name" without their coordinates is not resolvable, and the
    // caller cannot even tell a real duplicate from a window caught mid-repaint. These are the
    // helper own measurements; labels never reach the log, only their lengths.
    ...(Array.isArray(result.namedCandidates) ? { namedCandidates: result.namedCandidates } : {}),
    ...(typeof result.namedScan === 'string' ? { namedScan: result.namedScan } : {}),
    ...(result.namedScanTruncated === true ? { namedScanTruncated: true } : {}),
    ...(Number.isInteger(result.namedScanErrors) ? { namedScanErrors: result.namedScanErrors } : {}),
    ...(typeof result.refScan === 'string' ? { refScan: result.refScan } : {}),
    ...(typeof result.foundControlType === 'string' ? { foundControlType: result.foundControlType } : {}),
    ...(typeof result.obscuredBy === 'string' ? { obscuredBy: result.obscuredBy } : {}),
    ...(typeof result.popupReason === 'string' ? { popupReason: result.popupReason.replace(/[^\w]/g, '').slice(0, 40) } : {}),
    ...(result.geometry && typeof result.geometry === 'object' ? { geometry: result.geometry } : {}),
    ...(textDiagnostic ? { textDiagnostic } : {}),
    ...(targetDiagnostic ? { targetDiagnostic } : {}),
  };
}
async function snapComputerPoint(wait, context, hit, point, toolName) {
  const snap = hit?.snapPoint;
  if (!snap || !Number.isInteger(snap.x) || !Number.isInteger(snap.y)) return null;
  if (deps.readComputerHitMetadata(hit).controlType === 'ControlType.Edit') return null;
  const fromX = Math.round(point.screenX), fromY = Math.round(point.screenY);
  const distance = Math.hypot(snap.x - fromX, snap.y - fromY);
  if (!(distance > 0) || distance > 120) return null;
  const confirmed = await wait(() => deps.runWindowsInputScript('hitTest', deps.computerNativeTarget(context.binding), {
    x: snap.x,
    y: snap.y,
    action: {
      expectedWindowRect: context.binding.windowRect,
      expectedClientRect: context.binding.clientRect,
      expectedDpi: context.binding.dpi,
    },
  }));
  if (!confirmed?.ok || deps.readComputerHitMetadata(confirmed).controlType !== 'ControlType.Edit') return null;
  if (Number.isInteger(hit.processId) && confirmed.processId !== hit.processId) return null;
  point.screenX = snap.x; point.screenY = snap.y;
  deps.log('Computer pointer snapped',
    `tool=${toolName}; from=${fromX},${fromY}; to=${snap.x},${snap.y}; distance=${Math.round(distance)}; reason=${hit.obscuredByOwnPopup ? 'own_popup_over_point' : 'container_over_single_edit'}`);
  return confirmed;
}
// A rebuilt control keeps its kind: WeChat recreates mmui::ChatInputField whenever it takes
// focus, so the runtime id changes and it is still the same Edit. field_policy, field_scope and
// anchorHash already prove that case, and refusing on the runtime id alone turned an input that
// would have worked into two handed-back steps and a blocked run. Only a different kind at that
// point is the real machine failure (run 377589a5c1d8: snapshot Edit, hit ListItem).
function staleRefIdentity(expectedRuntimeId, expectedProcessId, hit, expectedControlType) {
  const drift = deps.refIdentityDrift(expectedRuntimeId, expectedProcessId, hit);
  const kind = value => String(value || '').trim().toLowerCase();
  const expectedKind = kind(expectedControlType);
  const actualKind = kind(deps.readComputerHitMetadata(hit).controlType);
  // A different known kind at that point is the machine failure itself, and it does not need the
  // runtime id to be proved. Run 9f5f5d6c3f9b named an Edit, the point landed on a ListItem, and
  // the host had no runtime id at all (the inspect script had silently stringified every one),
  // so this rule used to return null and the step walked into the field policy instead.
  if (expectedKind && actualKind && expectedKind !== actualKind) {
    return { kindMismatch: true,
      expectedRuntimeId: drift ? drift.expectedRuntimeId : '',
      actualRuntimeId: drift ? drift.actualRuntimeId : '',
      expectedProcessId: drift ? drift.expectedProcessId : 0,
      actualProcessId: drift ? drift.actualProcessId : 0 };
  }
  if (!drift) return null;
  // A kind missing on either side cannot prove it is the same control, so it stays a refusal.
  if (!expectedKind || !actualKind) return drift;
  return null;
}

  return {
    selectInspectableWindowSources,
    destroyComputerInputWorker,
    normalizeComputerInputWorkerResult,
    snapComputerPoint,
    staleRefIdentity,
  };
}

module.exports = { createComputerInputSupport };
