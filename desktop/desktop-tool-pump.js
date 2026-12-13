'use strict';

// 桌面工具轮询整段从 main.js 原样搬出（批次 4 第六刀）：函数体除自由标识符改成注入的 deps
// 之外逐字未动。依赖全部惰性注入 —— 注册时一个都不取值，否则会把主进程状态提前读一遍。
// desktopToolPumpRunning / activeDesktopToolRequest 仍是 main.js 的模块级状态（取消、退出和
// 清理路径都要读写它们），所以这两个用 getter + setter 成对注入。
// runDesktopToolPump 在 catch 里把自己交给 desktopToolPumpRecovery.schedule 当恢复回调，那一处
// 是本模块内的自引用，不走 deps：否则会调度到 main.js 的同名常量，拿不到本模块的闭包状态。

function createDesktopToolPump(deps) {
async function runDesktopToolPump() {
  if (deps.desktopToolPumpRunning) return;
  deps.desktopToolPumpRunning = true;
  try {
    while (!deps.quitting) {
      if (!deps.backendReady || !deps.appToken) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
      const polled = await deps.requestApi('/app/api/tools/next');
      if (polled?.ok) deps.desktopToolPumpRecovery.reset();
      if (!polled?.ok) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
      if (!polled.request) continue;

      const task = polled.request;
      const request = deps.normalizeDesktopToolRequest(task);
      if (!request) {
        // Dropping a request without answering leaves the engine's future unresolved until
        // its own deadline, so a single unsupported tool name looks like "the task hangs"
        // instead of "this step was rejected" (2026-10-13: computer_wait_for and
        // computer_zoom were unreachable for their whole lifetime this way). Answer with
        // the raw ids when they are well-formed so the failure is immediate and visible.
        const rawId = typeof task?.request_id === 'string' && /^[a-f0-9]{48}$/.test(task.request_id)
          ? task.request_id : null;
        deps.log('Rejected malformed desktop tool request',
          `tool=${typeof task?.tool_name === 'string' ? task.tool_name.slice(0, 40) : 'unknown'}`);
        if (rawId) {
          await deps.requestApi('/app/api/tools/respond', {
            method: 'POST',
            body: JSON.stringify({
              request_id: rawId,
              run_id: typeof task.run_id === 'string' ? task.run_id : '',
              step_id: typeof task.step_id === 'string' ? task.step_id : '',
              result: { ok: false, status: 'invalid_request',
                error: '这个桌面工具请求没有通过本机校验（工具名或参数不受支持）；没有执行。' },
            }),
          });
        }
        continue;
      }
      const evidenceContext = deps.activeComputerAssist?.sessionId === request.runId ? deps.activeComputerAssist : null;
      // Public plan summaries, not private reasoning; foreign runs cannot publish them.
      if (evidenceContext && !evidenceContext.cancelled && typeof task.thinking === 'string' && task.thinking.trim()) {
        deps.publishComputerAssistStatus('running', evidenceContext.goalEvidence ? task.thinking.trim().slice(0, 350)
          : `模型说明（非证据）：${task.thinking.trim().slice(0, 300)}`, request.toolName);
      }
      deps.activeDesktopToolRequest = {
        requestId: request.requestId,
        runId: request.runId,
        stepId: request.stepId,
        expiresAtMs: deps.resolveDesktopToolDeadline(
          request.toolName,
          Number.isFinite(task.expires_at) ? task.expires_at * 1000 : null,
        ),
      };
      deps.activeDesktopToolRequest.deadlineTimer = setTimeout(() => {
        if (deps.activeDesktopToolRequest?.requestId === request.requestId) {
          deps.log('Desktop tool request expired before local confirmation completed', request.toolName);
          deps.cancelActiveDesktopToolRequest('request_expired');
        }
      }, Math.max(0, deps.activeDesktopToolRequest.expiresAtMs - Date.now()));
      deps.activeDesktopToolRequest.deadlineTimer.unref?.();
      const { result } = await deps.executeDesktopToolRequest(task, {
        list_windows: deps.listDesktopToolWindows,
        inspect_ui: deps.inspectDesktopToolUi,
        invoke_element: (args) => deps.handleDesktopToolAction(args, 'invoke', request.requestId),
        set_text: (args) => deps.handleDesktopToolAction(args, 'setValue', request.requestId),
        computer_inspect_ui: (args) => deps.handleComputerToolRequest(args, request),
        computer_invoke_element: (args) => deps.handleComputerToolRequest(args, request),
        computer_set_text: (args) => deps.handleComputerToolRequest(args, request),
        computer_click: (args) => deps.handleComputerToolRequest(args, request),
        computer_double_click: (args) => deps.handleComputerToolRequest(args, request),
        computer_scroll: (args) => deps.handleComputerToolRequest(args, request),
        computer_drag: (args) => deps.handleComputerToolRequest(args, request),
        computer_type_text: (args) => deps.handleComputerToolRequest(args, request),
        computer_hotkey: (args) => deps.handleComputerToolRequest(args, request),
        computer_wait: (args) => deps.handleComputerToolRequest(args, request),
        computer_wait_for: (args) => deps.handleComputerToolRequest(args, request),
        computer_screenshot: (args) => deps.handleComputerToolRequest(args, request),
        computer_zoom: (args) => deps.handleComputerToolRequest(args, request),
        computer_switch_app: (args) => deps.handleComputerToolRequest(args, request),
        computer_transfer_text: (args) => deps.handleComputerToolRequest(args, request),
        computer_ask_user: (args) => deps.handleComputerToolRequest(args, request),
      });
      // An action that was dispatched but refused before any input must not cost the run
      // a step, nor invalidate the screenshot it was based on.
      if (evidenceContext && result && typeof result === 'object') {
        if (result.ok === true) evidenceContext.session?.commitAction?.();
        // A refused step is handed back inside settleComputerToolStep, with the exact token that
        // request consumed. A refund here has no token, so it would return whatever token is still
        // pending - and that one belongs to a step some earlier request really spent, because a
        // refusal before the consume call never took a step at all.
      }
      if (deps.activeDesktopToolRequest?.requestId !== request.requestId) continue;
      let toolResult = result;
      if (evidenceContext?.goalEvidence && deps.activeComputerAssist === evidenceContext && !evidenceContext.cancelled) {
        const hostReceipt = evidenceContext.goalEvidence.record(request, result, evidenceContext.session.get().generation);
        toolResult = { ...result, ...(hostReceipt ? { hostReceipt } : {}) };
      }
      if (deps.systemScreenLocked || deps.quitting) {
        deps.desktopToolTargets.clear();
        toolResult = { ok: false, status: 'cancelled', error: '屏幕状态已改变；没有继续读取。' };
      }
      if (deps.activeScreenAssistRun?.displayId
          && request.toolName === 'invoke_element'
          && ['executed_unverified', 'uncertain'].includes(toolResult.status)) {
        deps.activeScreenAssistRun.actionStatus = toolResult.status;
      }
      if (request.toolName.startsWith('computer_')) {
        toolResult = { ...toolResult, outcome: deps.computerStepOutcome(toolResult) };
      }
      const response = await deps.requestApi('/app/api/tools/respond', {
        method: 'POST',
        body: JSON.stringify({
          request_id: request.requestId,
          run_id: request.runId,
          step_id: request.stepId,
          result: toolResult,
        }),
      });
      if (deps.activeDesktopToolRequest?.requestId === request.requestId) {
        if (deps.activeDesktopToolRequest.deadlineTimer) clearTimeout(deps.activeDesktopToolRequest.deadlineTimer);
        deps.activeDesktopToolRequest = null;
      }
      if (request.toolName.startsWith('computer_')) deps.logComputerDiagnostic({ sessionId: request.runId }, 'result_ack', {
        tool: request.toolName, requestId: request.requestId, generation: request.generation,
        ok: response?.ok, status: toolResult.status, reason: response?.error, uncertain: toolResult.uncertain === true });
      if (!response?.ok) deps.log('Desktop tool result was not accepted', request.toolName.startsWith('computer_')
        ? 'computer result acknowledgement failed; see correlated result_ack' : response?.error || 'unknown error');
      else deps.log('Completed desktop tool request', `${request.toolName}; status=${toolResult.status || (toolResult.ok ? 'ok' : 'failed')}${!request.toolName.startsWith('computer_') && typeof toolResult.error === 'string' && toolResult.error ? `; reason=${toolResult.error.slice(0, 160)}` : ''}`);
    }
  } catch (error) {
    deps.log('Desktop tool pump stopped unexpectedly', error.message);
    deps.desktopToolPumpRecovery.schedule(runDesktopToolPump, error);
  } finally {
    deps.desktopToolPumpRunning = false;
  }
}

  return {
    runDesktopToolPump,
  };
}

module.exports = { createDesktopToolPump };
