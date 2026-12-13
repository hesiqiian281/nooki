'use strict';

// 采集 / 脚本桥（批次 4 第十四刀）：屏幕采集预览、UIA 脚本执行、输入 worker 请求。
// 三个函数从 main.js 原样搬出，函数体一字未动，只有自由标识符改成注入的 deps。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值；其中 activeScreenCapture、activeUiaChild、computerInputWorker、screenCaptureExpiryTimer、screenCaptureInProgress
// 由 main.js 独占持有（单一所有权：写方仍只有 main.js 模块作用域里的那一个变量），
// 段内会赋值，所以成对提供 getter/setter，其余 25 个只有 getter。
// computerInputWorkerSeq 段内只用在这一处（main.js 别处从不读它），因此由本模块持有，
// main.js 已删掉那个模块级变量，避免同一个计数器在两处各存一份。
// 段内三个函数互不调用；clearActiveScreenCapture、killTreeOrChild、destroyComputerInputWorker、
// normalizeComputerInputWorkerResult 仍留在 main.js，按需注入，本模块不 require 任何东西。

function createComputerScriptBridge(deps) {
  let computerInputWorkerSeq = 0;
async function captureScreenForDisplay(displayIdValue) {
  if (deps.screenCaptureInProgress) return { ok: false, error: '截图正在处理中，请稍等。' };
  if (deps.activeComputerAssist || deps.computerV2Entry.isBusy()) return { ok: false, error: '电脑协助准备或运行期间不能并行截取其他屏幕。' };
  if (deps.quitting) return { ok: false, error: '应用正在退出；没有继续截图。' };
  if (deps.systemScreenLocked) return { ok: false, error: '系统已锁屏，屏幕观察已暂停。解锁后请重新截取。' };
  const displayId = String(displayIdValue || '');
  if (!deps.screen.getAllDisplays().some((display) => String(display.id) === displayId)) {
    return { ok: false, error: '原目标显示器已断开；没有改拍其他屏幕。' };
  }

  deps.screenCaptureInProgress = true;
  const captureEpoch = deps.screenCaptureEpoch;
  deps.clearActiveScreenCapture();
  try {
    return await deps.withAppWindowsHiddenForCapture(
      deps.BrowserWindow.getAllWindows(),
      async () => {
        const assertPrivacyClear = async () => {
          const windowSources = await deps.desktopCapturer.getSources({
            types: ['window'],
            thumbnailSize: { width: 0, height: 0 },
            fetchWindowIcons: false,
          });
          let blockedWindow;
          try {
            blockedWindow = deps.findBlockedWindowSource(
              windowSources,
              deps.preferences.screenBlockedWindowKeywords,
            );
          } finally {
            windowSources.length = 0;
          }
          if (blockedWindow) {
            throw new Error('检测到窗口标题命中隐私拦截规则（全显示器本机检查）；请先关闭相关窗口后重试，截图已取消。');
          }
        };

        await assertPrivacyClear();
        deps.assertScreenCaptureCurrent(captureEpoch, deps.screenCaptureEpoch, deps.systemScreenLocked);
        const sources = await deps.desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: 1600, height: 1200 },
        });
        try {
          deps.assertScreenCaptureCurrent(captureEpoch, deps.screenCaptureEpoch, deps.systemScreenLocked);
          const source = deps.findSelectedScreenSource(sources, displayId, deps.screen.getAllDisplays());
          await assertPrivacyClear();
          deps.assertScreenCaptureCurrent(captureEpoch, deps.screenCaptureEpoch, deps.systemScreenLocked);
          const dataUrl = deps.encodeScreenPreview(source.thumbnail);
          deps.assertScreenCaptureCurrent(captureEpoch, deps.screenCaptureEpoch, deps.systemScreenLocked);
          const captureId = deps.crypto.randomBytes(18).toString('hex');
          const displayLabel = deps.getDisplayOptions().find((display) => display.id === displayId)?.label || '所选显示器';
          deps.activeScreenCapture = { captureId, displayId, displayLabel, dataUrl };
          deps.screenCaptureExpiryTimer = setTimeout(() => {
            if (deps.activeScreenCapture?.captureId === captureId) deps.clearActiveScreenCapture();
          }, 5 * 60 * 1000);
          deps.screenCaptureExpiryTimer.unref?.();
          deps.log('Screen captured for local preview', `display=${displayLabel}; expires=5m`);
          return {
            ok: true,
            captureId,
            displayId,
            previewDataUrl: dataUrl,
            displayLabel,
            expiresInSeconds: 300,
          };
        } finally {
          sources.length = 0;
        }
      },
      {
        settleMs: 250,
        restoreWindow: (window) => {
          if (deps.systemScreenLocked) {
            deps.windowsToRestoreAfterUnlock.add(window);
            deps.log('Application window restore deferred until unlock');
            return;
          }
          window.showInactive();
        },
      },
    );
  } catch (error) {
    deps.clearActiveScreenCapture();
    deps.log('Screen capture failed', error.message);
    return { ok: false, error: error.message || '截图失败；没有切换到其他显示器。' };
  } finally {
    deps.screenCaptureInProgress = false;
  }
}

function runUiaScript(args, timeoutMs, isAction = false, stdinText = '') {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: '只读控件检查目前仅支持 Windows。' });
      return;
    }
    const scriptPath = deps.app.isPackaged
      ? deps.path.join(process.resourcesPath, 'desktop', 'windows-uia.ps1')
      : deps.path.join(__dirname, 'windows-uia.ps1');
    let child;
    try {
      child = deps.spawn('powershell.exe', [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath, ...args,
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      resolve({ ok: false, error: '无法启动 Windows 控件检查器。' });
      return;
    }
    if (isAction) deps.activeUiaChild = child;
    child.stdin.on('error', () => {});
    child.stdin.end(stdinText);

    let output = '';
    let outputBytes = 0;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (deps.activeUiaChild === child) deps.activeUiaChild = null;
      resolve(result);
    };
    const timer = setTimeout(() => {
      deps.killTreeOrChild(child);
      finish({ ok: false, timeout: true, error: '目标应用响应超时。' });
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      outputBytes += Buffer.byteLength(chunk, 'utf8');
      if (outputBytes > 1024 * 1024) {
        deps.killTreeOrChild(child);
        finish({ ok: false, error: '控件信息超过安全上限，已停止本次操作。' });
        return;
      }
      output += chunk;
    });
    child.on('error', () => finish({ ok: false, error: '无法启动 Windows 控件检查器。' }));
    child.on('close', (code) => {
      if (code !== 0) return finish({ ok: false, error: 'Windows 控件检查器拒绝或无法完成本次操作。' });
      finish({ ok: true, output });
    });
  });
}

function computerInputWorkerRequest(payload, { timeoutMs = 10_000, isInputAction = false } = {}) {
  return new Promise((resolve) => {
    if (!deps.computerInputWorker) {
      const scriptPath = deps.app.isPackaged
        ? deps.path.join(process.resourcesPath, 'desktop', 'windows-input.ps1')
        : deps.path.join(__dirname, 'windows-input.ps1');
      let child;
      try {
        child = deps.spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', scriptPath, '-Mode', 'server'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch {
        resolve({ ok: false, status: 'helper_unavailable', error: '无法启动独立 Windows 输入助手。' });
        return;
      }
      const ownedWorker = { child, pending: new Map(), buffer: '', idleTimer: null, ready: false, spoke: false };
      deps.computerInputWorker = ownedWorker;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        const worker = deps.computerInputWorker;
        if (worker !== ownedWorker) return;
        worker.spoke = true;
        worker.buffer += chunk;
        if (worker.buffer.length > 128 * 1024) { deps.destroyComputerInputWorker('结果超过上限', ownedWorker); return; }
        let index;
        while ((index = worker.buffer.indexOf('\n')) >= 0) {
          const line = worker.buffer.slice(0, index).trim();
          worker.buffer = worker.buffer.slice(index + 1);
          if (!line) continue;
          let message;
          try { message = JSON.parse(line); } catch { deps.destroyComputerInputWorker('结果协议无效', ownedWorker); return; }
          if (!message || typeof message !== 'object' || !Number.isSafeInteger(message.id)) {
            deps.destroyComputerInputWorker('结果协议无效', ownedWorker); return;
          }
          // id 0 is the startup handshake, never a request: it is the only line the helper
          // writes before it starts reading, so a worker that never set ready cannot have
          // run anything and its pending requests are zero-input refusals, not uncertainty.
          if (Number(message.id) === 0) {
            if (message.ready === true) worker.ready = true;
            else worker.startupStatus = typeof message.status === 'string' ? message.status : 'helper_failed';
            continue;
          }
          const entry = worker.pending.get(Number(message.id));
          if (!entry) continue;
          worker.pending.delete(Number(message.id));
          clearTimeout(entry.timer);
          entry.settle(deps.normalizeComputerInputWorkerResult(message.result, entry.isInputAction));
          if (!worker.pending.size) {
            worker.idleTimer = setTimeout(() => {
              if (!worker.pending.size) deps.destroyComputerInputWorker('空闲回收', ownedWorker);
            }, 30_000);
            worker.idleTimer.unref?.();
          }
        }
      });
      child.on('error', () => deps.destroyComputerInputWorker('无法启动', ownedWorker));
      child.on('close', () => deps.destroyComputerInputWorker('中断', ownedWorker));
      child.stdin.on('error', () => deps.destroyComputerInputWorker('输入管道中断', ownedWorker));
      child.stdout.on('error', () => deps.destroyComputerInputWorker('结果管道中断', ownedWorker));
      child.stderr.on('error', () => deps.destroyComputerInputWorker('诊断管道中断', ownedWorker));
      child.stderr.on('data', () => {}); // Drain without retaining potentially sensitive helper diagnostics.
    }
    const worker = deps.computerInputWorker;
    clearTimeout(worker.idleTimer);
    if (worker.pending.size >= 16) {
      resolve({ ok: false, status: 'busy', error: 'Windows 输入助手请求过多；本次未投递。' }); return;
    }
    const id = ++computerInputWorkerSeq;
    const entry = { isInputAction, timer: null, settle: resolve };
    worker.pending.set(id, entry);
    entry.timer = setTimeout(() => {
      worker.pending.delete(id);
      // A timed-out worker may be mid-SendInput: it can never be trusted again, and a
      // timed-out action is never retried (same semantics as the one-shot spawn).
      deps.destroyComputerInputWorker('请求超时', worker);
      resolve({
        ok: false,
        status: isInputAction ? 'uncertain' : 'timeout',
        uncertain: isInputAction,
        error: isInputAction ? 'Windows 输入等待超时；动作可能已发出，请先检查目标窗口。' : 'Windows 窗口检查超时。',
      });
    }, Math.max(1000, Math.min(15_000, timeoutMs)));
    try {
      worker.child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    } catch {
      deps.destroyComputerInputWorker('无法连接', worker);
    }
  });
}

  // 只读访问器：常驻 worker 是否已就绪（进程在、id 0 握手已到）。抓帧快路用它做冷启动门控 ——
  // worker 冷时首帧要付 spawn 与 Add-Type，比 Electron 缩略图更慢。不写任何状态、不改既有语义。
  // 唯一残留：windows-input.ps1 的 WhaleCapture 是第一次 capture 请求才编译（Initialize-CaptureScanner），
  // ready 只能证明进程与握手，证明不了 capture 路径已编译。
  function computerInputWorkerWarm() {
    return deps.computerInputWorker?.ready === true;
  }

  return {
    captureScreenForDisplay,
    computerInputWorkerRequest,
    computerInputWorkerWarm,
    runUiaScript,
  };
}

module.exports = { createComputerScriptBridge };
