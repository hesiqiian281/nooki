'use strict';

// Windows 输入助手的一次性启动与结果归一从 main.js 原样搬出：函数体除自由标识符改成注入的
// deps 之外逐字未动。依赖全部惰性注入 —— 注册时取值会把 electron 原生能力和主进程状态提前读
// 一遍，而这些分支只在真正发起输入时才需要。activeWindowsInputChild 仍然是 main.js 的模块级
// 状态（中断路径要读它），所以这里只用 getter + setter 读写，不把状态搬进本模块。
function createComputerInputRunner(deps) {
function runWindowsInputScriptRaw(mode, target, { action, x, y, timeoutMs = 10_000, forceOneShot = false } = {}) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, status: 'unsupported', error: '电脑操作仅支持 Windows。' });
      return;
    }
    if (!['inspect', 'hitTest', 'focus', 'focusTest', 'execute', 'search'].includes(mode)
        || !target || typeof target.handle !== 'string' || typeof target.title !== 'string'
        || !Number.isInteger(Number(target.processId)) || Number(target.processId) < 0) {
      resolve({ ok: false, status: 'invalid_request', error: 'Windows 输入请求格式无效。' });
      return;
    }
    const scriptPath = deps.app.isPackaged
      ? deps.path.join(process.resourcesPath, 'desktop', 'windows-input.ps1')
      : deps.path.join(__dirname, 'windows-input.ps1');
    // Private per-task metadata, never accepted from the model/action payload.
    const isNativeInputMode = mode === 'execute' || mode === 'search';
    const inputMarker = isNativeInputMode ? deps.activeComputerAssist?.inputMarker : null;
    if (isNativeInputMode && !deps.validInputMarker(inputMarker)) {
      resolve({ ok: false, status: 'invalid_request', error: '本次任务输入来源标记不可用，没有启动输入助手。' });
      return;
    }
    const titleBase64 = Buffer.from(target.title, 'utf8').toString('base64');
    const actionBase64 = action === undefined
      ? '' : Buffer.from(JSON.stringify(action), 'utf8').toString('base64');
    const args = [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Mode', mode,
      '-WindowHandle', target.handle,
      '-ExpectedProcessId', String(Number(target.processId) || 0),
      '-ExpectedTitleBase64', titleBase64,
      '-ActionBase64', actionBase64,
    ];
    if (mode === 'hitTest') args.push('-X', String(x), '-Y', String(y));
    if (isNativeInputMode) args.push('-InputMarker', String(inputMarker));
    if (deps.COMPUTER_INPUT_WORKER_ENABLED && !forceOneShot) {
      // A resident background worker may lack Windows foreground eligibility, so `focus`
      // tries the resident path first and keeps a one-shot fallback. Focus emits no click,
      // keystroke, invoke or text, so retrying it cannot double-fire input - unlike
      // `execute`, which is never replayed. Error semantics below match the one-shot path.
      const residentTimeoutMs = mode === 'focus' ? Math.min(timeoutMs, 4000) : timeoutMs;
      deps.computerInputWorkerRequest({
        mode, windowHandle: target.handle, expectedProcessId: Number(target.processId) || 0,
        expectedTitleBase64: titleBase64, actionBase64,
        inputMarker: isNativeInputMode ? inputMarker : 0,
        x: mode === 'hitTest' ? x : -1, y: mode === 'hitTest' ? y : -1,
      }, { timeoutMs: residentTimeoutMs, isInputAction: isNativeInputMode }).then((result) => {
        if (result?.ok || mode !== 'focus') { resolve(result); return; }
        deps.log('Computer focus fallback', 'resident=' + (result?.status || 'unknown') + '; retry=one_shot');
        resolve(runWindowsInputScriptRaw(mode, target, { action, x, y, timeoutMs, forceOneShot: true }));
      });
      return;
    }
    let child;
    try {
      child = deps.spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve({ ok: false, status: 'helper_unavailable', error: '无法启动独立 Windows 输入助手。' });
      return;
    }
    const isInputAction = isNativeInputMode;
    if (isInputAction) deps.activeWindowsInputChild = child;
    let output = '';
    let outputBytes = 0;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (deps.activeWindowsInputChild === child) deps.activeWindowsInputChild = null;
      resolve(result);
    };
    const timer = setTimeout(() => {
      // Input is intentionally atomic and tightly time-bounded. A timed-out action
      // is uncertain and is never retried; target state must be checked manually.
      child.kill();
      finish({
        ok: false,
        status: isInputAction ? 'uncertain' : 'timeout',
        uncertain: isInputAction,
        error: isInputAction ? 'Windows 输入等待超时；动作可能已发出，请先检查目标窗口。' : 'Windows 窗口检查超时。',
      });
    }, Math.max(1000, Math.min(15_000, timeoutMs)));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      outputBytes += Buffer.byteLength(chunk, 'utf8');
      if (outputBytes > 64 * 1024) {
        child.kill();
        finish({ ok: false, status: 'invalid_result', error: 'Windows 输入助手结果超过上限。' });
        return;
      }
      output += chunk;
    });
    child.on('error', () => finish({ ok: false, status: 'helper_unavailable', error: '无法启动 Windows 输入助手。' }));
    child.on('close', (code) => {
      if (code !== 0) {
        finish({
          ok: false,
          status: isInputAction ? 'uncertain' : 'helper_failed',
          uncertain: isInputAction,
          error: isInputAction ? 'Windows 输入助手中断；动作是否发出无法确认，请检查目标窗口。' : 'Windows 输入助手未能安全完成。',
        });
        return;
      }
      try {
        const outcome = JSON.parse(output.trim());
        if (!outcome || typeof outcome !== 'object' || typeof outcome.ok !== 'boolean') throw new Error('invalid');
        finish(outcome.ok ? { ok: true, ...outcome } : {
          ok: false,
          status: outcome.status || 'rejected',
          uncertain: outcome.uncertain === true,
          error: outcome.error || 'Windows 输入助手拒绝了本次请求。',
          // C4: the helper's anonymous geometry block is carried through so a refusal
          // can be explained. It is numbers only and never reaches the model.
          ...(outcome.geometry && typeof outcome.geometry === 'object' ? { geometry: outcome.geometry } : {}),
        });
      } catch {
        finish({ ok: false, status: 'invalid_result', error: 'Windows 输入助手没有返回有效的安全结果。' });
      }
    });
  });
}

  return {
    runWindowsInputScriptRaw,
  };
}

module.exports = { createComputerInputRunner };
