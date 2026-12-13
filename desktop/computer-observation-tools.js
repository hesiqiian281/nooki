'use strict';
// 电脑协助里的只读观察族：条件等待、等待+重拍、局部放大、控件检查。它们只重拍画面或读控件，
// 从不发出输入，因此可以在执行器之外单测。判定顺序与短路点仍留在执行器那一侧 —— 条件等待必须
// 排在前台检查之前，其余三个排在其后，所以这里导出两个入口而不是一个。
// frame.deps 的每个成员都是惰性 getter：只有真的走到那个分支才会解析符号，
// 沙箱里没提供的原生依赖因此不会拖红无关用例。

async function handleComputerConditionWait(frame) {
  const { args, request, context, stillCurrent, wait } = frame;
  if (request.toolName === 'computer_wait_for') {
    // 条件等待（工业界共识：agent-browser "agents fail more often from bad waits than
    // bad selectors"；Power Automate "条件等待才自适应"）。必须排在前台检查之前——
    // 否则"等窗口回到前台"这类请求会被前台检查先行拒绝。只读轮询、免动作步数、
    // 受任务截止与用户停止约束；条件成立后返回新截图，仍是"每步只依据最新画面"。
    const condition = args.condition, seconds = args.timeout_seconds;
    if (!['target_ready', 'target_foreground'].includes(condition)
        || !Number.isInteger(seconds) || seconds < 1 || seconds > 60) {
      return { ok: false, status: 'invalid_request', stepConsumed: false,
        error: '等待参数无效：condition 取 target_ready / target_foreground，timeout_seconds 取 1–60。' };
    }
    // 等待不得吃掉任务收尾时间：夹到"剩余任务时间 − 5 秒"，避免长等待把任务逼进
    // "结果不确定"的终态（引擎侧等待超时会被判为 uncertain）。
    const taskRemainingMs = Math.max(0, (context.session.get().expiresAtMs ?? Infinity) - Date.now());
    const waitMs = Math.max(1000, Math.min(seconds * 1000, Number.isFinite(taskRemainingMs) ? taskRemainingMs - 5000 : seconds * 1000));
    const until = Date.now() + waitMs;
    frame.deps.publishComputerAssistStatus('running', `正在等待条件（${condition}，最多 ${Math.round(waitMs / 1000)} 秒）；不发出输入。`, request.toolName);
    while (stillCurrent() && Date.now() < until) {
      const checked = await wait(() => frame.deps.inspectComputerTargetBinding(context.binding,
        { requireForeground: condition === 'target_foreground' }));
      // 目标变更/锁定/取消属安全类失败：与前台检查同语义，立即停会话，不把等待当挡箭牌。
      // 目标暂时不在前台是等待的正常中间态，不算失败。
      if (!checked.ok) {
        if (['target_changed', 'target_invalid', 'locked', 'cancelled'].includes(checked.status)) {
          frame.deps.stopComputerSessionForSafety(context, checked.status, checked.error);
          return { ok: false, status: checked.status, error: checked.error };
        }
      } else {
        frame.deps.publishComputerAssistStatus('running', '等待条件已满足，正在重新截取同一窗口。', request.toolName);
        return frame.deps.captureComputerAssistNextObservation(context);
      }
      const remaining = until - Date.now();
      if (remaining <= 0) break;
      await wait(() => new Promise(resolve => setTimeout(resolve, Math.min(500, Math.max(0, remaining)))));
    }
    if (!stillCurrent()) return { ok: false, status: 'cancelled', stepConsumed: false, error: '电脑协助已停止。' };
    return { ok: false, status: 'timeout', stepConsumed: false,
      error: `等待 ${Math.round(waitMs / 1000)} 秒后条件仍未满足（${condition}）；可以继续等待、改用其他观察方式，或按当前画面继续。` };
  }
  return null;
}

async function handleComputerReadOnlyObservation(frame) {
  const { args, request, context, stillCurrent, wait } = frame;
  if (['computer_wait', 'computer_screenshot'].includes(request.toolName)) {
    if (request.toolName === 'computer_wait' && !(await frame.deps.waitForComputerState(1000, stillCurrent))) {
      return { ok: false, status: 'paused', stepConsumed: false, error: '等待已中断，没有发出输入。' };
    }
    frame.deps.publishComputerAssistStatus('running', '正在重新截取同一目标窗口。', request.toolName);
    return frame.deps.captureComputerAssistNextObservation(context);
  }

  if (request.toolName === 'computer_zoom') {
    // 局部放大：沿用本项目当前图 0–1000 坐标，重拍安全窗口图后裁剪；不能声称
    // 已恢复被普通截图编码降采样掉的原生细节，也不同于外部 SDK 的整屏坐标协议。
    // 指定区域，mapping 同步切到该区域 —— 后续点击的 0-1000 坐标自动跟随放大图（坐标
    // 空间跟随最新图像）。只读观察：不扣动作步数、不发任何输入。
    const zx = args.x, zy = args.y, zw = args.w, zh = args.h;
    if (![zx, zy, zw, zh].every(Number.isInteger) || zx < 0 || zx > 1000 || zy < 0 || zy > 1000
        || zw < 50 || zw > 1000 || zh < 50 || zh > 1000 || zx + zw > 1000 || zy + zh > 1000) {
      return { ok: false, status: 'invalid_request', stepConsumed: false,
        error: '放大参数无效：x/y/w/h 取 0–1000，w/h ≥50，且区域不得超出截图。' };
    }
    const mapping = context.mapping;
    const clientRect = context.binding?.clientRect;
    if (!mapping?.screenRect || !clientRect?.width) {
      return { ok: false, status: 'zoom_unavailable', stepConsumed: false,
        error: '当前没有可放大的观察帧；请先 computer_screenshot。' };
    }
    const originX = mapping.screenRect.x + Math.round(zx * mapping.screenRect.width / 1000);
    const originY = mapping.screenRect.y + Math.round(zy * mapping.screenRect.height / 1000);
    const width = Math.max(1, Math.round(zw * mapping.screenRect.width / 1000));
    const height = Math.max(1, Math.round(zh * mapping.screenRect.height / 1000));
    // 放大区域必须完全落在客户区内：标题栏与边框上的像素本来就不可点，放大它们只会
    // 诱导模型去点一个必然被拒的坐标。
    if (originX < clientRect.x || originY < clientRect.y
        || originX + width > clientRect.x + clientRect.width
        || originY + height > clientRect.y + clientRect.height) {
      return { ok: false, status: 'zoom_outside_client', stepConsumed: false,
        error: '放大区域超出可交互客户区；请对客户区内的区域放大。' };
    }
    const captured = await wait(() => frame.deps.captureComputerWindowObservation(context.binding.sourceId,
      { expectedBinding: context.binding, leaseBinding: context.binding }));
    if (!captured.ok) {
      if (['target_changed', 'target_invalid', 'locked', 'cancelled'].includes(captured.status)) {
        frame.deps.stopComputerSessionForSafety(context, captured.status, captured.error);
        return { ok: false, status: captured.status, error: captured.error };
      }
      return { ok: false, status: captured.status || 'capture_failed', stepConsumed: false,
        error: captured.error || '无法重新截取窗口；放大未执行。' };
    }
    let zoomed;
    try {
      zoomed = frame.deps.encodeComputerZoom({ currentMapping: mapping, sourceMapping: captured.mapping, clientRect,
        region: args, image: frame.deps.nativeImage.createFromDataURL(captured.observation.dataUrl),
        encode: image => frame.deps.encodeComputerObservation(image, bytes => frame.deps.nativeImage.createFromBuffer(bytes)) });
    } finally { captured.observation.dataUrl = ''; } // Fresh uncropped image is never retained.
    if (!zoomed) return { ok: false, status: 'zoom_geometry_mismatch', stepConsumed: false,
      error: '放大区域或图片超出安全范围；请回到整窗观察后重新定位。' };
    const dataUrl = zoomed.observation.dataUrl;
    const rotated = frame.deps.rotateComputerObservation(context, { ok: true, binding: captured.binding,
      mapping: zoomed.mapping, observation: zoomed.observation });
    if (!rotated) return { ok: false, status: 'cancelled', stepConsumed: false, error: '电脑协助已停止；没有放大。' };
    if (stillCurrent()) frame.deps.publishComputerAssistStatus('running', '已放大指定区域；后续点击坐标以放大图为准。', request.toolName);
    return { ok: true, status: 'zoomed', observation: dataUrl };
  }

  if (request.toolName === 'computer_inspect_ui') {
    frame.deps.desktopToolTargets.clear();
    const targetToken = frame.deps.desktopToolTargets.issue([{
      id: context.binding.sourceId, name: context.binding.title, displayId: context.binding.displayId,
    }])[0]?.target_token;
    if (!targetToken) return { ok: false, status: 'failed', stepConsumed: false, error: '无法创建一次性窗口检查令牌。' };
    const result = await wait(() => frame.deps.inspectDesktopToolUi({ target_token: targetToken }, {
      computerBinding: context.binding, computerMapping: context.mapping, mayPublish: stillCurrent,
    }));
    if (result.ok && typeof result.snapshot_token === 'string' && result.snapshot_token) {
      context.uiaSnapshotToken = result.snapshot_token;
      if (stillCurrent()) context.requiresFreshInputInspection = false;
      if (stillCurrent()) context.freshInspectionRefusals = 0;
      if (stillCurrent()) frame.deps.publishComputerAssistStatus('running', '控件检查完成，正在等待模型判断下一步。');
    } else if (['target_changed', 'target_invalid', 'locked', 'cancelled'].includes(result.status)) {
      frame.deps.stopComputerSessionForSafety(context, result.status, result.error);
    }
    return result;
  }
  return null;
}

module.exports = { handleComputerConditionWait, handleComputerReadOnlyObservation };
