'use strict';

// 桌面工具的「UIA 族」整段从 main.js 原样搬出（批次 4 第十刀）：窗口检查、窗口列表、
// 控件枚举（inspectDesktopToolUi，带绑定核验与屏摄映射）、控件调用、控件写值，
// 以及 UIA 动作的统一入口 performUiaActionRequest（互斥标志 + 快照消费 + 确认弹窗 + 分发）。
// 六个函数一字未动，只有自由标识符改成注入的 deps。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值（mainWindow / dialog 也不例外：
// 只有真的需要确认弹窗时才会被读到）。
// 段内只有 uiaScanInProgress、uiaActionInProgress 两个标志会被赋值
//（检查开始/结束、动作开始/结束各一次），所以只有这两个成对提供 setter，其余 19 个只有 getter。
// 段内互相调用（inspectDesktopToolUi → inspectWindowWithUia；performUiaActionRequest →
// setWindowTextWithUia / invokeWindowButtonWithUia）直接调本模块函数名，不走 deps：
// 它们就是这里的闭包，走 deps 会绕回 main.js 的同名绑定。

function createDesktopToolUia(deps) {
async function inspectWindowWithUia(handle) {
  const result = await deps.runUiaScript(['-WindowHandle', handle, '-Mode', 'inspect'], 7000);
  if (!result.ok) {
    return {
      ...result,
      error: result.timeout ? '目标应用响应太慢，已停止本次只读检查。' : result.error,
    };
  }
  try {
    const snapshot = deps.normalizeUiaSnapshot(JSON.parse(result.output));
    if (!snapshot) throw new Error('invalid snapshot');
    return { ok: true, snapshot };
  } catch {
    return { ok: false, error: '控件检查器返回了无效数据。' };
  }
}

async function listDesktopToolWindows(args) {
  const captureEpoch = deps.screenCaptureEpoch;
  if (deps.systemScreenLocked) return { ok: false, status: 'locked', error: '系统已锁屏；没有读取窗口信息。' };
  const displayId = typeof args?.display_id === 'string' ? args.display_id : '';
  if (!displayId || displayId.length > 80 || /[^\x21-\x7e]/.test(displayId)) {
    return { ok: false, status: 'invalid_display', error: '显示器范围无效；没有读取窗口信息。' };
  }
  try {
    const sources = deps.filterSourcesToDisplay(await deps.getInspectableWindowSources(), displayId);
    if (deps.screenCaptureEpoch !== captureEpoch || deps.systemScreenLocked) {
      return { ok: false, status: 'cancelled', error: '屏幕状态已改变；窗口列表已丢弃。' };
    }
    const candidateWindows = sources.slice(0, 20);
    const windows = deps.desktopToolTargets.issue(candidateWindows);
    if (deps.screenCaptureEpoch !== captureEpoch || deps.systemScreenLocked) {
      deps.desktopToolTargets.clear();
      return { ok: false, status: 'cancelled', error: '读取期间屏幕状态已改变；结果已丢弃。' };
    }
    return {
      ok: true,
      windows,
      display_id: displayId,
      truncated: sources.length > candidateWindows.length,
      message: windows.length ? '' : '所选显示器上没有可检查的应用窗口；仅可依据截图回答。',
    };
  } catch (error) {
    deps.desktopToolTargets.clear();
    return { ok: false, status: 'blocked', error: error.message || '无法安全读取窗口列表。' };
  }
}

async function inspectDesktopToolUi(args, { computerBinding, computerMapping, mayPublish = () => true } = {}) {
  const captureEpoch = deps.screenCaptureEpoch;
  if (deps.systemScreenLocked) return { ok: false, status: 'locked', error: '系统已锁屏；没有读取控件信息。' };
  if (deps.uiaActionInProgress) return { ok: false, status: 'busy', error: '已有控件操作正在确认或执行。' };
  if (deps.uiaScanInProgress) return { ok: false, status: 'busy', error: '已有本机控件检查正在运行。' };
  const target = deps.desktopToolTargets.consume(args?.target_token);
  if (!target) return { ok: false, status: 'target_expired', error: '窗口选择已过期，请在本机重新选择。' };

  deps.uiaScanInProgress = true;
  try {
    const before = await deps.getInspectableWindowSources();
    if (!mayPublish()) return { ok: false, status: 'cancelled' };
    const targetBefore = before.find((item) => item.id === target.id);
    if (!targetBefore || targetBefore.name !== target.name
        || (computerBinding ? (targetBefore.displayId && targetBefore.displayId !== target.displayId)
          : targetBefore.displayId !== target.displayId)) {
      return { ok: false, status: 'target_changed', error: '目标窗口已变化；请在本机重新选择。' };
    }
    if (computerBinding) {
      const verified = await deps.inspectComputerTargetBinding(computerBinding, { requireForeground: true });
      if (!verified.ok) return verified;
      if (!mayPublish()) return { ok: false, status: 'cancelled' };
    }
    const handle = deps.parseWindowSourceHandle(targetBefore.id);
    if (!handle) return { ok: false, status: 'target_invalid', error: '目标窗口身份无效。' };
    const inspected = await inspectWindowWithUia(handle);
    if (!mayPublish()) return { ok: false, status: 'cancelled' };
    if (!inspected.ok) {
      return { ok: false, status: inspected.timeout ? 'timeout' : 'unavailable', error: inspected.error };
    }
    if (deps.systemScreenLocked || deps.screenCaptureEpoch !== captureEpoch) {
      return { ok: false, status: 'cancelled', error: '检查期间屏幕状态已改变；结果已丢弃。' };
    }
    const after = await deps.getInspectableWindowSources();
    if (!mayPublish()) return { ok: false, status: 'cancelled' };
    const targetAfter = after.find((item) => item.id === target.id);
    if (!targetAfter || targetAfter.name !== target.name
        || (computerBinding ? (targetAfter.displayId && targetAfter.displayId !== target.displayId)
          : targetAfter.displayId !== target.displayId)) {
      return { ok: false, status: 'target_changed', error: '检查期间目标窗口发生变化；结果已丢弃。' };
    }
    if (computerBinding) {
      const verified = await deps.inspectComputerTargetBinding(computerBinding, { requireForeground: true });
      if (!verified.ok) return verified;
      if (inspected.snapshot.window.processId !== computerBinding.processId) {
        return { ok: false, status: 'target_changed', error: '控件提供程序与授权进程不匹配。' };
      }
    }
    if (!mayPublish()) return { ok: false, status: 'cancelled' };
    const actionSnapshot = {
      sourceId: targetAfter.id,
      electronTitle: targetAfter.name,
      handle,
      uiaTitle: inspected.snapshot.window.title,
      processId: inspected.snapshot.window.processId,
      elements: new Map(inspected.snapshot.elements.map((element) => [element.ref, element])),
    };
    const snapshotToken = deps.desktopToolSnapshots.issue(actionSnapshot);
    if (!snapshotToken) {
      return { ok: false, status: 'invalid_result', error: '无法安全绑定控件快照。' };
    }
    const safeElements = inspected.snapshot.elements.map((element) => ({
      ...element,
      can_invoke: deps.canOfferUiaInvoke(element),
      can_set_text: deps.canOfferUiaValue(element),
    }));
    const mappingInput = computerBinding && { imageWidth: computerBinding.imageWidth,
      imageHeight: computerBinding.imageHeight, windowRect: computerBinding.windowRect,
      clientRect: computerBinding.clientRect };
    const popupMapping = computerBinding?.v2Lease && computerBinding.v2Lease.root.handle !== computerBinding.handle;
    const mapping = computerMapping || (mappingInput && (popupMapping
      ? deps.resolveOwnedPopupCaptureMapping(mappingInput) : deps.resolveCaptureMapping(mappingInput)));
    const summary = deps.publicReadOnlySnapshot({
      window: inspected.snapshot.window,
      elements: safeElements,
      snapshot_token: snapshotToken,
    }, targetAfter.name, computerBinding?.clientRect || null, mapping?.screenRect || null);
    if (!summary) deps.desktopToolSnapshots.clear();
    return summary || { ok: false, status: 'invalid_result', error: '控件摘要无法安全生成。' };
  } catch (error) {
    return { ok: false, status: 'failed', error: error.message || '本机只读检查失败。' };
  } finally {
    deps.uiaScanInProgress = false;
  }
}

function invokeWindowButtonWithUia(snapshot, element, computerBinding) {
  const runtimeId = deps.formatUiaRuntimeId(element.runtimeId.join(','));
  if (!runtimeId || !Number.isInteger(snapshot.processId) || snapshot.processId <= 0) {
    return Promise.resolve({ ok: false, error: '目标控件身份信息不完整，已拒绝执行。' });
  }
  const titleBase64 = Buffer.from(snapshot.uiaTitle, 'utf8').toString('base64');
  const nameBase64 = Buffer.from(element.name, 'utf8').toString('base64');
  return deps.runUiaScript([
    '-WindowHandle', snapshot.handle,
    '-Mode', 'invoke',
    '-RuntimeId', runtimeId,
    '-ExpectedTitleBase64', titleBase64,
    '-ExpectedNameBase64', nameBase64,
    '-ExpectedProcessId', String(snapshot.processId),
    ...(computerBinding ? ['-ExpectedGeometryBase64', Buffer.from(JSON.stringify({ windowRect: computerBinding.windowRect,
      clientRect: computerBinding.clientRect, dpi: computerBinding.dpi,
      ...(computerBinding.v2Lease ? { lease: computerBinding.v2Lease.inputProof() } : {}) })).toString('base64')] : []),
  ], 7000, true).then((result) => {
    if (!result.ok) {
      return {
        ok: false,
        status: 'uncertain',
        uncertain: true,
        error: '执行结果无法确认，按钮可能已经触发。请先检查目标应用，不要直接重试。',
      };
    }
    try {
      const outcome = JSON.parse(result.output);
      if (outcome?.ok === true && outcome.invoked === true) return { ok: true };
    } catch { /* handled by the fail-closed result below */ }
    return {
      ok: false,
      status: 'uncertain',
      uncertain: true,
      error: '执行结果无法确认，按钮可能已经触发。请先检查目标应用，不要直接重试。',
    };
  });
}

function setWindowTextWithUia(snapshot, element, text, computerBinding) {
  const runtimeId = deps.formatUiaRuntimeId(Array.isArray(element.runtimeId) ? element.runtimeId.join(',') : '');
  if (!runtimeId || !Number.isInteger(snapshot.processId) || snapshot.processId <= 0) {
    return Promise.resolve({ ok: false, error: '目标控件身份信息不完整，已拒绝写入。' });
  }
  const titleBase64 = Buffer.from(snapshot.uiaTitle, 'utf8').toString('base64');
  const labelBase64 = Buffer.from(element.name, 'utf8').toString('base64');
  return deps.runUiaScript([
    '-WindowHandle', snapshot.handle,
    '-Mode', 'setValue',
    '-RuntimeId', runtimeId,
    '-ExpectedTitleBase64', titleBase64,
    '-ExpectedNameBase64', labelBase64,
    '-ExpectedProcessId', String(snapshot.processId),
    ...(computerBinding ? ['-ExpectedGeometryBase64', Buffer.from(JSON.stringify({ windowRect: computerBinding.windowRect,
      clientRect: computerBinding.clientRect, dpi: computerBinding.dpi,
      ...(computerBinding.v2Lease ? { lease: computerBinding.v2Lease.inputProof() } : {}) })).toString('base64')] : []),
  ], 7000, true, text).then((result) => {
    if (!result.ok) {
      return {
        ok: false,
        status: 'uncertain',
        uncertain: true,
        error: '写入结果无法确认，文本可能已进入目标字段。请先检查应用，不要直接重试。',
      };
    }
    try {
      const outcome = JSON.parse(result.output);
      if (outcome?.ok === true && outcome.set === true) return { ok: true };
    } catch { /* handled as an uncertain result below */ }
    return {
      ok: false,
      status: 'uncertain',
      uncertain: true,
      error: '写入结果无法确认，文本可能已进入目标字段。请先检查应用，不要直接重试。',
    };
  });
}

async function performUiaActionRequest(snapshotStore, payload, actionType, options = {}) {
  const wait = options.wait || (operation => operation());
  const requestIsCurrent = typeof options.requestIsCurrent === 'function'
    ? options.requestIsCurrent : () => true;
  const expectedWindowId = options.windowId;
  const requireConfirmation = options.requireConfirmation !== false;
  if (deps.systemScreenLocked) return { ok: false, status: 'denied', error: '系统已锁屏，控件操作已拒绝。' };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || typeof payload.snapshotId !== 'string' || !/^[a-f0-9]{48}$/.test(payload.snapshotId)
      || (expectedWindowId !== undefined
        && (typeof expectedWindowId !== 'string' || expectedWindowId.length > 100))
      || !Number.isInteger(payload.ref) || payload.ref < 1 || payload.ref > 250) {
    return { ok: false, status: 'denied', error: '控件操作请求无效，请重新扫描目标窗口。' };
  }
  if (actionType === 'setValue' && deps.normalizeUiaTextInput(payload.text) === null) {
    return { ok: false, status: 'denied', error: '文本需为 1–280 个字符，且不能包含不支持的控制字符。' };
  }
  const snapshot = snapshotStore.consume(payload.snapshotId);
  if (!snapshot) return { ok: false, status: 'denied', error: '扫描结果已失效或已使用，请重新扫描。' };
  if (expectedWindowId !== undefined && expectedWindowId !== snapshot.sourceId) {
    return { ok: false, status: 'denied', error: '当前选择的窗口与扫描目标不同；请重新扫描。' };
  }
  if (!requestIsCurrent()) return { ok: false, status: 'cancelled', error: '桌面操作请求已取消或过期。' };
  if (deps.uiaActionInProgress || deps.uiaScanInProgress) {
    return { ok: false, status: 'denied', error: '已有控件操作或扫描正在进行，请重新检查目标。' };
  }
  const element = snapshot.elements.get(payload.ref);
  const eligible = actionType === 'setValue' ? deps.canOfferUiaValue(element) : deps.canOfferUiaInvoke(element);
  if (!eligible) {
    return { ok: false, status: 'denied', error: actionType === 'setValue'
      ? '写值拒绝：这个控件不是可写的普通输入框（控件类型、可写性或标签校验未通过），没有写入。零输入：改用 computer_type_text 按坐标输入。'
      : '调用拒绝：只有带安全标签的按钮才能被调用，列表行和输入框都不行，没有触发。零输入：打开会话或点列表行用 computer_click（x/y 或 target_text），写文字用 computer_set_text 或 computer_type_text。' };
  }

  deps.uiaActionInProgress = true;
  let actionAttempted = false;
  try {
    const windowsBefore = await wait(() => deps.getInspectableWindowSources());
    if (!requestIsCurrent()) return { ok: false, status: 'cancelled', error: '桌面操作请求已取消或过期；没有执行动作。' };
    const targetBefore = windowsBefore.find((item) => item.id === snapshot.sourceId);
    if (deps.systemScreenLocked || !targetBefore || targetBefore.name !== snapshot.electronTitle
        || deps.parseWindowSourceHandle(targetBefore.id) !== snapshot.handle) {
      return { ok: false, status: 'target_changed', error: '目标窗口已变化或不可用；操作已拒绝。' };
    }

    const writingText = actionType === 'setValue';
    const confirmationOptions = {
      type: 'warning',
      title: writingText ? '确认向文本框写入内容' : '确认一次性桌面操作',
      message: writingText ? '要把以下文本写入所选应用字段吗？' : '要在所选应用中触发这个按钮一次吗？',
      detail: writingText
        ? `目标：${snapshot.electronTitle}\n字段标签：${element.name}\n文本（${payload.text.length} 字符）：\n${payload.text}\n\n写入会替换该字段现有内容（应用不会读取或备份原值）。不模拟回车或提交；应用自身的自动保存行为仍可能发生。`
        : `目标：${snapshot.electronTitle}\n控件：${element.name}\n仅执行这一次。应用会再次核对窗口和控件身份；没有通用键盘输入或坐标点击。`,
      buttons: ['拒绝', writingText ? '写入这一次' : '仅允许这一次'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    if (requireConfirmation) {
      const confirmation = deps.mainWindow && !deps.mainWindow.isDestroyed()
        ? await deps.dialog.showMessageBox(deps.mainWindow, confirmationOptions)
        : await deps.dialog.showMessageBox(confirmationOptions);
      if (confirmation.response !== 1) return { ok: false, status: 'denied', canceled: true, error: '已取消，没有修改目标应用。' };
    }
    if (!requestIsCurrent()) return { ok: false, status: 'cancelled', error: '桌面操作请求已取消或过期；没有执行动作。' };
    if (deps.systemScreenLocked) return { ok: false, status: 'denied', error: '确认期间系统已锁屏；操作已拒绝。' };

    const windowsAfter = await wait(() => deps.getInspectableWindowSources({ fresh: true }));
    const targetAfter = windowsAfter.find((item) => item.id === snapshot.sourceId);
    if (deps.systemScreenLocked || !targetAfter || targetAfter.name !== snapshot.electronTitle
        || deps.parseWindowSourceHandle(targetAfter.id) !== snapshot.handle) {
      return { ok: false, status: 'target_changed', error: '确认后目标窗口发生变化；操作已拒绝。' };
    }

    if (!requestIsCurrent()) return { ok: false, status: 'cancelled', error: '桌面操作请求已取消或过期；没有执行动作。' };
    actionAttempted = true;
    options.onInputIssued?.();
    const result = writingText
      ? await setWindowTextWithUia(snapshot, element, payload.text, options.computerBinding)
      : await invokeWindowButtonWithUia(snapshot, element, options.computerBinding);
    if (!result.ok) return result;
    return {
      ok: true,
      status: 'executed_unverified',
      message: writingText ? `文本已写入字段“${element.name}”。` : `已在“${snapshot.electronTitle}”触发“${element.name}”一次。`,
    };
  } catch (error) {
    return actionAttempted
      ? { ok: false, status: 'uncertain', uncertain: true, error: '动作结果无法确认；请先检查目标应用，不要重试。' }
      : { ok: false, status: 'action_failed', error: error.message || '控件操作失败；没有自动重试。' };
  } finally {
    deps.uiaActionInProgress = false;
  }
}
  return {
    inspectWindowWithUia,
    listDesktopToolWindows,
    inspectDesktopToolUi,
    invokeWindowButtonWithUia,
    setWindowTextWithUia,
    performUiaActionRequest,
  };
}

module.exports = { createDesktopToolUia };
