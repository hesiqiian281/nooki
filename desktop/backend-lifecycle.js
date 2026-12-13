'use strict';

// 后端生命周期与附件上传四个函数整段从 main.js 原样搬出（批次 4 第十九刀，全局收尾）：
// 意外退出后的自动恢复排程（原 996-1019，24 行）、Python 运行时解析（原 1024-1055，32 行）、
// 受管后端停止（原 1221-1248，28 行）与附件上传请求（原 3513-3535，23 行）。四段函数体一字未动，
// 只有自由标识符改成注入的 deps；四个函数之间没有任何互调（互相引用 0 处），所以没有直呼本名的情形。
// map（desktop/main-function-map.json）记的 28 / 100 / 29 / 83 行是「本函数起到下一个顶层函数前一行」
// 的跨度，里面含注释块与邻接的注入块，不是函数真实长度；espree 取的真实边界是 24 / 32 / 28 / 23 行。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值，否则会把主进程状态（backend 子进程槽、appToken、
// backendReady、后端恢复计时器等）在装配那一刻就拍死。
// 31 个自由标识符里 5 个在段内既读又写（appToken / backend / backendError / backendExitExpected /
// backendReady），getter + setter 成对；2 个只被写（backendRecoveryTimer / backendReadySince），只有
// setter；其余 24 个只读，只有 getter。
// 留在 main.js 的邻居照旧经 deps 读：startBackend / publishBackendState / clearBackendRecovery /
// readEngineErrorLogTail / taskkillTree / hasExited / log / quitting 等。引擎 HTTP 桥族
// （desktop/backend-bridge.js）反过来注入其中的 resolvePython / scheduleBackendRecovery /
// stopManagedBackend —— 它拿到的是 getter，取值发生在 launchBackend 被调用那一刻，装配顺序无影响。
// __dirname / process / Math / setTimeout / String / Boolean / fetch 不注入，按运行时全局直接用；
// 本文件与 main.js 同处 desktop/，加载同一份全局。
function createBackendLifecycle(deps) {
function scheduleBackendRecovery(child, uptimeMs, code, signal) {
  if (deps.quitting || deps.backend !== child) return;
  const retry = deps.backendRecoveryPolicy.onUnexpectedExit(uptimeMs);
  if (!retry) {
    const logTail = deps.readEngineErrorLogTail();
    deps.backendError = `机器人服务意外退出（${code ?? signal ?? '未知原因'}）；已达到自动恢复上限，请检查日志后手动重试。${logTail ? `引擎日志尾部：${logTail}` : ''}`;
    deps.log('Backend recovery stopped', deps.backendError);
    deps.publishBackendState({ ready: false, error: deps.backendError });
    return;
  }

  const delaySeconds = Math.ceil(retry.delayMs / 1000);
  deps.backendError = `机器人服务意外退出；将在 ${delaySeconds} 秒后自动重试（${retry.attempt}/${retry.maxAttempts}）。`;
  deps.log('Backend recovery scheduled', `attempt=${retry.attempt}/${retry.maxAttempts} delayMs=${retry.delayMs}`);
  deps.publishBackendState({ ready: false, error: deps.backendError });
  deps.clearBackendRecovery();
  deps.backendRecoveryTimer = setTimeout(async () => {
    deps.backendRecoveryTimer = null;
    if (deps.quitting || (deps.backend && deps.backend.exitCode === null)) return;
    deps.log('Backend recovery attempt', `${retry.attempt}/${retry.maxAttempts}`);
    const state = await deps.startBackend();
    deps.publishBackendState(state);
  }, retry.delayMs);
}

// 打包后只认自带运行时：2026-10-22 实测，把 resources/runtime/python.exe 改名后，程序会静默退到
// 系统 python 3.12.10，三次重试后只报「机器人服务意外退出（1）」并盖成 ModuleNotFoundError: dotenv ——
// 用户看到的是一句「本机聊天服务尚未就绪」，真实原因（安装包缺运行时）完全消失。
function resolvePython() {
  const engine = deps.engineDir();
  const bundled = {
    command: deps.path.join(process.resourcesPath, 'runtime', 'python.exe'),
    args: [], allowedVersions: ['3.13'], launchMode: 'embedded',
  };
  const candidates = (deps.app.isPackaged ? [
    process.env.APP_PYTHON && {
      command: process.env.APP_PYTHON, args: [], allowedVersions: ['3.12', '3.13'],
    },
    bundled,
  ] : [
    process.env.APP_PYTHON && {
      command: process.env.APP_PYTHON, args: [], allowedVersions: ['3.12', '3.13'],
    },
    {
      command: deps.path.join(engine, '.venv', 'Scripts', 'python.exe'),
      args: [], allowedVersions: ['3.12'],
    },
    bundled,
    { command: 'py', args: ['-3.12'], allowedVersions: ['3.12'] },
    { command: 'python', args: [], allowedVersions: ['3.12'] },
  ]).filter(Boolean);
  const probe = 'import sys; print(".".join(map(str, sys.version_info[:3])))';
  return deps.selectPythonCandidate(candidates, (command, args) => {
    if (deps.path.isAbsolute(command) && !deps.fs.existsSync(command)) return '';
    const result = deps.spawnSync(command, [...args, '-c', probe], {
      windowsHide: true, encoding: 'utf8', timeout: 5000,
    });
    return result.status === 0 ? result.stdout.trim() : '';
  });
}

async function stopManagedBackend() {
  // The optional, default-disabled local lifecycle must revoke before token removal.
  deps.localAgentLifecycle?.backendStopping();
  const auditHost = deps.localAgentAuditHost;
  const auditCleanup = auditHost ? (async () => {
    try {
      auditHost.dispose();
      const result = await auditHost.waitForCleanup();
      if (result.ok === true) return true;
    } catch { /* unknown audit cleanup cannot authorize data migration */ }
    deps.log('Local audit owner cleanup not confirmed; data migration must not continue.');
    return false;
  })() : Promise.resolve(true);
  deps.computerOwnedDraftHost.invalidate();
  deps.clearBackendRecovery(true);
  if (typeof deps.computerV2Entry !== 'undefined' && (deps.activeComputerAssist || deps.computerV2Entry.isBusy())) {
    await deps.cancelComputerAssist('backend_stopping');
  }
  deps.cancelActiveDesktopToolRequest('backend_stopping');
  const previous = deps.backend;
  deps.backendReady = false;
  deps.backendReadySince = 0;
  deps.appToken = '';
  if (deps.hasExited(previous)) {
    if (deps.backend === previous) deps.backend = null;
    return await auditCleanup;
  }

  deps.backendExitExpected = previous;
  const stopped = await deps.stopChildProcess(previous, (child) => deps.taskkillTree(child, { force: true }), {
    forceAfterMs: 2000,
    timeoutMs: 8000,
    // Ask politely first (taskkill without /f posts WM_CLOSE, so a windowed child can save
    // state); only the forced tree kill after the grace period uses /f.
    gentleKill: (child) => deps.taskkillTree(child, { force: false }) || child.kill(),
  });
  deps.backendExitExpected = deps.settleExpectedExit(deps.backendExitExpected, previous, stopped);
  if (stopped && deps.backend === previous) deps.backend = null;
  const auditStopped = await auditCleanup;
  return stopped && auditStopped;
}

async function requestAttachmentUpload(bytes, { signal, onProgress, headers }) {
  if (!deps.backendReady || !deps.appToken) return { ok: false, error: '机器人服务还没有启动完成。' };
  try {
    const response = await fetch(`${deps.BASE_URL}/app/api/attachments`, {
      method: 'POST',
      body: deps.createProgressBody(bytes, onProgress),
      duplex: 'half',
      headers: {
        authorization: `Bearer ${deps.appToken}`,
        'content-length': String(bytes.length),
        ...headers,
      },
      signal,
    });
    let body = {};
    try { body = await response.json(); } catch { /* server may close a cancelled upload */ }
    return response.ok ? body : { ok: false, error: body.error || `服务返回 ${response.status}` };
  } catch (error) {
    if (signal?.aborted) throw error;
    deps.log('Attachment upload request failed', error.message);
    return { ok: false, error: '连接机器人服务失败，请查看状态页和日志。' };
  }
}

  return {
    scheduleBackendRecovery,
    resolvePython,
    stopManagedBackend,
    requestAttachmentUpload,
  };
}

module.exports = { createBackendLifecycle };
