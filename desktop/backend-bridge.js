'use strict';

// 后端启动与引擎 HTTP 桥族四个函数整段从 main.js 原样搬出（批次 4 第十七刀）：
// 启动后端（main.js 1055-1170，116 行）、迁移应用数据目录（1298-1350，53 行）、
// 引擎 HTTP 请求（3710-3749，40 行）与引擎 HTTP 视频上传（3852-3882，31 行）。
// 四段不连续，函数体一字未动，只有自由标识符改成注入的 deps。唯一一处改写：env 字面量里的简写属性
// HOST（main.js 1105 行）展开成 HOST: deps.HOST —— 简写属性没法直接改成成员表达式，语义相同。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值，
// 否则会把主进程状态（backend 子进程槽、appToken、backendReady、appDataDir 等）在装配那一刻就拍死。
// 43 个自由标识符里 7 个在段内既读又写（appToken / backend / backendError / backendExitExpected /
// backendReady / backendReadySince / appDataDir），所以这 7 个在 main.js 侧 getter + setter 成对；4 个只被写
// （appLog / backendLaunchFailed / backendQqEnabled / preferencesPath）只有 setter；其余 32 个只有 getter。
// 四个函数之间没有任何互调（互相引用 0 处），所以这里没有「段内互调直呼本名」的情形。
// 留在 main.js 的邻居照旧经 deps 读：HOST / PORT / BASE_URL 常量、inspectNapcatDirectory（原 1172）、
// stopManagedBackend（1269）、startBackend（1234）、publishBackendState（948）、scheduleBackendRecovery（994）、
// resolvePython（1022）、cancelActiveDesktopToolRequest（3804）、publishComputerAssistStatus（2257）。
// __dirname / process / Date / String / Boolean / Math / Number / Error / SyntaxError / AbortSignal / fetch /
// encodeURIComponent 不注入，按运行时全局直接用：本文件与 main.js 同处 desktop/，加载同一份全局。

function createBackendBridge(deps) {
function launchBackend() {
  const python = deps.resolvePython();
  if (!python) {
    // 打包后缺自带运行时是一个「装坏了」的状态，必须点名，而不是让用户去猜 Python 版本。
    const missingBundled = deps.app.isPackaged === true
      && !deps.fs.existsSync(deps.path.join(process.resourcesPath, 'runtime', 'python.exe'));
    deps.log('No supported Python runtime found; backend is not started.', `packaged=${deps.app.isPackaged === true} missingBundled=${missingBundled}`);
    deps.backendError = missingBundled
      ? '安装包缺少自带的 Python 运行时（resources/runtime/python.exe），请重新安装；程序不会退到系统 Python。'
      : '没有找到可用的机器人运行环境（开发环境需 Python 3.12，正式包内置 Python 3.13）。';
    return { ok: false, error: deps.backendError };
  }
  deps.log('Using Python runtime', python.version);
  const engine = deps.engineDir();
  const botFile = deps.path.join(engine, 'bot.py');
  if (!deps.fs.existsSync(botFile)) {
    deps.log('Bot entry not found', botFile);
    deps.backendError = '机器人核心文件不完整，请修复应用安装。';
    return { ok: false, error: deps.backendError };
  }
  const busy = deps.spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `if (Get-NetTCPConnection -LocalPort ${deps.PORT} -State Listen -ErrorAction SilentlyContinue) { exit 1 } else { exit 0 }`],
  { windowsHide: true, encoding: 'utf8' });
  if (busy.status !== 0) {
    deps.log('App backend port is already occupied', String(deps.PORT));
    deps.backendError = `本机端口 ${deps.PORT} 已被其他程序占用。应用没有连接或关闭那个程序，请更换端口后重试。`;
    return { ok: false, error: deps.backendError };
  }

  const envFile = deps.path.join(deps.appDataDir, 'settings', '.env');
  const dataDir = deps.path.join(deps.appDataDir, 'data');
  const logDir = deps.path.join(deps.appDataDir, 'logs');
  const workspace = deps.path.join(deps.appDataDir, 'workspace');
  const stickerDir = deps.path.join(deps.appDataDir, 'stickers');
  for (const dir of [deps.path.dirname(envFile), dataDir, logDir, workspace, stickerDir]) {
    deps.fs.mkdirSync(dir, { recursive: true });
  }
  deps.appToken = deps.crypto.randomBytes(32).toString('hex');
  const out = deps.createBackendLogSink(deps.path.join(logDir, 'engine-out.log'), { onError: () => deps.log('Backend stdout log write or rotation failed') });
  const err = deps.createBackendLogSink(deps.path.join(logDir, 'engine-error.log'), { onError: () => deps.log('Backend stderr log write or rotation failed') });
    deps.backend = deps.spawn(python.command, deps.buildPythonLaunchArgs(python, engine, botFile), {
      cwd: engine,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONFAULTHANDLER: '1',
        PYTHONUNBUFFERED: '1',
        PYTHONPATH: [deps.path.dirname(engine), process.env.PYTHONPATH].filter(Boolean).join(deps.path.delimiter),
        HOST: deps.HOST,
        PORT: String(deps.PORT),
        BOT_ENV_FILE: envFile,
        BOT_DATA_DIR: dataDir,
        BOT_LOG_DIR: logDir,
        BOT_STICKER_DIR: stickerDir,
        NAPCAT_DIR: deps.preferences.napcatDir || '',
        DESKTOP_APP_MODE: '1',
        DESKTOP_PARENT_PID: String(process.pid),
        DESKTOP_QQ_ENABLED: deps.preferences.qqChannelEnabled === true ? '1' : '0',
        DESKTOP_APP_TOKEN: deps.appToken,
        R24_DSH_HOST_TOKEN: require('./r24-host-secret').token,
        DSH_CWD: workspace,
        CODEX_CWD: workspace,
      },
    });
  deps.backend.stdout?.on('data', chunk => out.write(chunk));
  deps.backend.stderr?.on('data', chunk => err.write(chunk));
  const launchedBackend = deps.backend;
  deps.backendQqEnabled = deps.preferences.qqChannelEnabled === true;
  deps.backendReadySince = 0;
  launchedBackend.once('error', (error) => {
    deps.log('Backend spawn failed', error.message);
    // A spawn that never produced a process emits no 'exit': without this the caller
    // waits out the whole readiness timeout for a backend that will never answer.
    if (deps.backend === launchedBackend) {
      deps.backendLaunchFailed = launchedBackend;
      deps.backendReady = false;
      deps.backendReadySince = 0;
      deps.backendError = `机器人服务启动失败：${error.message}`;
    }
  });
  launchedBackend.once('close', (code, signal) => {
    void out.flush();
    void err.flush();
    deps.log('Backend streams closed', `code=${code} signal=${signal}`);
  });
  launchedBackend.once('exit', (code, signal) => {
    deps.ownedDraftModelTransport.backendExited(String(launchedBackend.pid));
    deps.computerSemanticHost.backendExited(String(launchedBackend.pid));
    const expectedExit = deps.backendExitExpected === launchedBackend;
    if (expectedExit) deps.backendExitExpected = null;
    if (deps.backend === launchedBackend) { deps.computerOwnedDraftHost.invalidate(); deps.cancelActiveDesktopToolRequest('backend_exited'); }
    let healthyUptimeMs = 0;
    if (deps.backend === launchedBackend) {
      if (deps.backendReadySince) healthyUptimeMs = Date.now() - deps.backendReadySince;
      deps.backendReady = false;
      deps.backendReadySince = 0;
    }
    deps.log('Backend exited', `code=${code} signal=${signal}`);
    // 后端挂了/重启时，任何"正在运行"的电脑协助都不可能继续：把进度收敛成终态，
    // 否则界面会永远停在上一轮的 running 文案上（用户看到的"卡住"就是这个）。
    if (deps.computerAssistProgress.get().status !== 'idle'
        && !['stopped', 'failed', 'expired', 'uncertain', 'completed', 'business_verified', 'search_results', 'cancelled', 'partial', 'needs_user', 'blocked'].includes(deps.computerAssistProgress.get().status)) {
      try { deps.publishComputerAssistStatus('uncertain', '本机后端已退出或重启：上一次任务没有继续，也没有自动重试；请核对目标窗口后重新发送任务。'); }
      catch { /* status publish must never break backend exit handling */ }
    }
    if (expectedExit || deps.quitting || deps.backend !== launchedBackend) {
      deps.log('Backend exit suppressed', `expectedExit=${expectedExit} quitting=${deps.quitting} stale=${deps.backend !== launchedBackend}`);
      return;
    }
    deps.scheduleBackendRecovery(launchedBackend, healthyUptimeMs, code, signal);
  });
  deps.log('Backend started', `pid=${deps.backend.pid}`);
  deps.backendError = '';
  return { ok: true };
}

async function migrateAppDataDirectory(destination) {
  const sourceReal = deps.fs.realpathSync(deps.appDataDir);
  const destinationReal = deps.fs.realpathSync(destination);
  const checked = deps.validateDataLocation(sourceReal, destinationReal);
  if (checked.unchanged) return { ok: true, unchanged: true };
  const targetStat = deps.fs.statSync(destinationReal);
  if (!targetStat.isDirectory()) throw new Error('新位置必须是文件夹。');
  if (deps.fs.readdirSync(destinationReal).length) {
    throw new Error('请选择一个空文件夹；为避免覆盖，新位置不能已有文件。');
  }

  const confirmed = deps.mainWindow && !deps.mainWindow.isDestroyed()
    ? await deps.dialog.showMessageBox(deps.mainWindow, {
      type: 'warning',
      title: '迁移本地数据目录',
      message: '要把「栖隅 · Nooki」的数据复制到新位置并重启应用吗？',
      detail: `将复制聊天记录、附件、应用设置、机器人配置（可能含 API 密钥）和日志。\n\n新位置：${destinationReal}\n旧位置会完整保留，不会删除。请勿选择共享或他人可访问的文件夹。`,
      buttons: ['取消', '复制并重启'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    : { response: 0 };
  if (confirmed.response !== 1) return { ok: true, canceled: true };

  const stopped = await deps.stopManagedBackend();
  if (!stopped) throw new Error('机器人服务没有按时停止，数据未迁移。请检查日志后重试。');

  try {
    const flushMigrationLogs = deps.appLogSink.begin();
    let copied = false;
    try {
      await deps.copyDataDirectory(sourceReal, destinationReal, deps.dataLocationPointerPath);
      copied = true;
    } finally {
      if (copied) {
        deps.appDataDir = destinationReal;
        deps.appLog = deps.path.join(deps.appDataDir, 'desktop.log');
        deps.preferencesPath = deps.path.join(deps.appDataDir, 'preferences.json');
      }
      flushMigrationLogs();
    }
  } catch (error) {
    const oldState = await deps.startBackend();
    deps.publishBackendState(oldState);
    throw error;
  }

  deps.log('Application data directory migrated', `${sourceReal} -> ${destinationReal}`);
  deps.app.relaunch();
  deps.app.quit();
  return { ok: true, restarting: true };
}

async function requestApi(route, options = {}) {
  if (!deps.backendReady || !deps.appToken) return { ok: false, code: 'backend_down', error: '机器人服务还没有启动完成。' };
  // 这三个原本声明在 try 里，而下面的 catch 要用它们判断「是取消还是超时」并拼出耗时文案：
  // 一旦请求失败，catch 里就会 ReferenceError，把「超时/取消/后端没起」统统吞成一句通用错误。
  // 提到 try 外面，失败路径才真的能给出具体原因。
  const { timeoutMs, signal: requestSignal, ...fetchOptions } = options;
  const duration = Number.isFinite(timeoutMs) ? Math.max(1000, Math.min(620_000, timeoutMs)) : 120_000;
  try {
    const timeoutSignal = AbortSignal.timeout(duration);
    const signal = requestSignal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([requestSignal, timeoutSignal]) : (requestSignal || timeoutSignal);
    const response = await fetch(`${deps.BASE_URL}${route}`, {
      ...fetchOptions,
      headers: {
        authorization: `Bearer ${deps.appToken}`,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      signal,
    });
    const body = await response.json();
    if (response.ok) return body;
    const failure = { ok: false, error: body.error || `服务返回 ${response.status}` };
    // A host input receipt is context retention, never a completed model reply.
    if (route === '/app/api/chat' && body.input_recorded === true
        && typeof body.user_message_id === 'string' && /^[a-f0-9]{32}$/.test(body.user_message_id)) {
      failure.input_recorded = true;
      failure.user_message_id = body.user_message_id;
    }
    return failure;
  } catch (error) {
    // Four different failures used to collapse into one sentence, so nothing could tell
    // 'took too long' from 'the backend died' from 'the reply was not JSON'.
    const abortedByCaller = Boolean(requestSignal && requestSignal.aborted);
    const code = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      ? (abortedByCaller ? 'cancelled' : 'timeout')
      : (error instanceof SyntaxError ? 'bad_response' : 'backend_down');
    deps.log('Local API request failed', `code=${code} route=${route} message=${error.message}`);
    const error_ = code === 'timeout'
      ? `机器人在 ${Math.round(duration / 1000)} 秒内没有回话，这次请求按失败处理（没有重发）。`
      : code === 'cancelled'
        ? '这次请求被取消了。'
        : code === 'bad_response'
          ? '机器人服务返回的内容不是有效数据，请查看状态页和日志。'
          : '连接机器人服务失败，请查看状态页和日志。';
    return { ok: false, code, error: error_ };
  }
}

async function requestVideoUpload(filePath, expectedSize, { signal, onProgress, name }) {
  if (!deps.backendReady || !deps.appToken) return { ok: false, error: '机器人服务还没有启动完成。' };
  const file = deps.fs.createReadStream(filePath, { highWaterMark: 1024 * 1024, signal });
  let sent = 0;
  async function* body() {
    for await (const chunk of file) {
      sent += chunk.length;
      if (sent > expectedSize) throw new Error('视频文件在上传期间发生变化。');
      onProgress(sent, expectedSize);
      yield chunk;
    }
    if (sent !== expectedSize) throw new Error('视频文件在上传期间发生变化。');
  }
  try {
    const response = await fetch(`${deps.BASE_URL}/app/api/attachments`, {
      method: 'POST', body: body(), duplex: 'half', signal,
      headers: {
        authorization: `Bearer ${deps.appToken}`,
        'content-type': 'application/octet-stream',
        'content-length': String(expectedSize),
        'x-desktop-stream-video': '1',
        'x-file-name': encodeURIComponent(name.slice(0, 160)),
        'x-file-content-type': 'application/octet-stream',
      },
    });
    const result = await response.json().catch(() => ({}));
    return response.ok ? result : { ok: false, error: result.error || `服务返回 ${response.status}` };
  } finally {
    file.destroy();
  }
}

  return {
    launchBackend,
    migrateAppDataDirectory,
    requestApi,
    requestVideoUpload,
  };
}

module.exports = { createBackendBridge };
