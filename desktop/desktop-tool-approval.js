'use strict';

// 桌面工具审批泵与取消族整段从 main.js 原样搬出（批次 4 第二十一刀）：三个函数体除自由标识符
// 改成注入的 deps 之外逐字未动。依赖全部惰性注入 —— 工厂创建时一个都不取值。
// approvalPumpRunning / activeDesktopToolRequest / activeDesktopActionRequestId 在段内会被赋值，
// 所以这三个是 getter + setter 成对；其余 17 个只有 getter。
// catch 里的恢复回调是本模块内的自引用（同一个函数对象），不走 deps：否则会调度到 main.js 注入的同名
// 值，拿不到本模块的闭包状态。
// 与 desktop-tool-pump.js 的 runDesktopToolPump 是两个不同的泵：那个轮询 /app/api/tools/next，
// 这个轮询 /app/api/approvals/next，别混。

function createDesktopToolApproval(deps) {
async function runDesktopApprovalPump() {
  if (deps.approvalPumpRunning) return;
  deps.approvalPumpRunning = true;
  try {
    while (!deps.quitting) {
      if (!deps.backendReady || !deps.appToken) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
      const result = await deps.requestApi('/app/api/approvals/next');
      if (result?.ok) deps.approvalPumpRecovery.reset();
      if (!result?.ok) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
      if (!result.request) continue;

      const approval = deps.normalizeDshApprovalRequest(result.request);
      if (!approval) {
        deps.log('Rejected malformed DSH approval request.');
        continue;
      }
      let approved = false;
      try {
        if (!deps.systemScreenLocked && deps.mainWindow && !deps.mainWindow.isDestroyed()) {
          deps.mainWindow.show();
          deps.mainWindow.focus();
          const answer = await deps.dialog.showMessageBox(
            deps.mainWindow, deps.dshApprovalDialogOptions(approval),
          );
          approved = deps.shouldApproveDshRequest(approval, answer.response, deps.systemScreenLocked);
        }
      } catch (error) {
        deps.log('DSH approval dialog failed; rejecting request.', error.message);
      }
      const response = await deps.requestApi('/app/api/approvals/respond', {
        method: 'POST',
        body: JSON.stringify({ request_id: approval.requestId, approved }),
      });
      if (!response?.ok) {
        deps.log('DSH approval response failed', response?.error || 'unknown error');
      } else {
        deps.log(approved ? 'DSH tool request approved once' : 'DSH tool request rejected');
      }
    }
  } catch (error) {
    deps.log('DSH approval pump stopped unexpectedly', error.message);
    deps.approvalPumpRecovery.schedule(runDesktopApprovalPump, error);
  } finally {
    deps.approvalPumpRunning = false;
  }
}

function cancelActiveDesktopToolRequest(reason = 'cancelled') {
  deps.desktopToolTargets.clear();
  deps.desktopToolSnapshots.clear();
  const pending = deps.activeDesktopToolRequest;
  deps.activeDesktopToolRequest = null;
  if (pending?.deadlineTimer) clearTimeout(pending.deadlineTimer);
  if (pending && deps.activeDesktopActionRequestId === pending.requestId) {
    deps.activeDesktopActionRequestId = null;
    if (deps.activeUiaChild) deps.activeUiaChild.kill();
  }
  if (!pending || !deps.backendReady || !deps.appToken) return;
  void deps.requestApi('/app/api/tools/cancel', {
    method: 'POST',
    body: JSON.stringify({
      request_id: pending.requestId,
      run_id: pending.runId,
      step_id: pending.stepId,
    }),
  }).then((result) => {
    if (!result?.ok && result?.error) deps.log('Desktop tool cancellation was not acknowledged', result.error);
    else deps.log('Cancelled pending desktop tool request', reason);
  });
}

async function handleDesktopToolAction(args, actionType, requestId, { requireConfirmation = true, mayExecute = () => true, onInputIssued = () => {}, computerBinding, wait } = {}) {
  if (deps.systemScreenLocked) return { ok: false, status: 'denied', error: '系统已锁屏，控件操作已拒绝。' };
  const pending = deps.activeDesktopToolRequest;
  if (!pending || pending.requestId !== requestId || pending.expiresAtMs <= Date.now()) {
    return { ok: false, status: 'cancelled', error: '桌面操作请求已取消或过期。' };
  }
  deps.activeDesktopActionRequestId = requestId;
  try {
    return await deps.computerOverlay.withoutDecoration(() => deps.performUiaActionRequest(deps.desktopToolSnapshots, {
      snapshotId: args.snapshot_token,
      ref: args.ref,
      text: args.text,
    }, actionType, {
      requireConfirmation,
      onInputIssued,
      computerBinding,
      wait,
      requestIsCurrent: () => {
        const current = deps.activeDesktopToolRequest;
        return !deps.quitting && !deps.systemScreenLocked && mayExecute() && current?.requestId === requestId
          // Leave room for the 7 s UIA timeout and the result response. If the
          // user approves too late, ask the agent to inspect again instead.
          && current.expiresAtMs > Date.now() + 9_000;
      },
    }), 0);
  } finally {
    if (deps.activeDesktopActionRequestId === requestId) deps.activeDesktopActionRequestId = null;
  }
}

  return {
    runDesktopApprovalPump,
    cancelActiveDesktopToolRequest,
    handleDesktopToolAction,
  };
}

module.exports = { createDesktopToolApproval };
