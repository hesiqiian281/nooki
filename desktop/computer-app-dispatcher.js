'use strict';
const { sameAppIdentity } = require('./windows-app-identity');
const { normalizeLaunch } = require('./computer-app-catalog');
const error = (code, message) => ({ ok: false, code, error: message, ...(code === 'cancelled' ? { cancelled: true } : {}) });
// 启动后的窗口等待：工业界共识（Power Automate / agent-browser）是"条件等待 + 宽限时限"，
// 而不是定长短等待。45 秒足够慢应用初始化，同时仍受任务截止约束。
const LAUNCH_WAIT_MS = 45000;
function createComputerAppDispatcher(deps) {
  const now = deps.now || Date.now;
  const sleep = deps.sleep || ((ms, signal) => new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
    signal?.addEventListener('abort', done, { once: true }); if (signal?.aborted) done();
  }));
  const launchCooldown = new Map();
  async function find(apps, signal, current) {
    if (!current() || signal.aborted) return error('cancelled', '任务准备已停止。');
    const windows = await deps.listWindows(signal);
    if (!Array.isArray(windows) || windows.length > 20) return error('too_many_windows', '运行窗口过多，不能完整核验唯一目标，请使用高级手动入口。');
    const available = [];
    for (const window of windows) {
      if (!current() || signal.aborted) return error('cancelled', '任务准备已停止。');
      const identity = await deps.identity(window.id, signal);
      const app = apps.find(row => sameAppIdentity(row, identity, false));
      if (app) available.push({ app, identity, window });
    }
    return current() && !signal.aborted ? { ok: true, available, windowsSeen: windows.length } : error('cancelled', '任务准备已停止。');
  }
  async function launchAndWait(app, { signal, current, expiresAtMs, consumeStep }) {
    const descriptor = normalizeLaunch(app.launch, app);
    if (!descriptor || !deps.launch) return error('launch_not_allowed', '应用未运行，且尚未单独批准无参数启动。请登记应用文件与启动权限。');
    if (!current() || signal.aborted) return error('cancelled', '任务准备已停止。');
    if ((launchCooldown.get(app.id) || 0) > now()) return error('launch_pending', '上次启动尚在等待或结果不确定；没有再次启动，请核对应用后再试。');
    if (!consumeStep()) return error('step_limit', '步骤预算不足，未启动应用。');
    const deadline = Math.min(expiresAtMs, now() + LAUNCH_WAIT_MS);
    launchCooldown.set(app.id, now() + LAUNCH_WAIT_MS);
    if (launchCooldown.size > 16) launchCooldown.delete(launchCooldown.keys().next().value);
    const result = await deps.launch(descriptor, signal, current);
    if (!current() || signal.aborted) return error('cancelled', '启动等待已停止；应用可能已打开，没有继续输入，也不会关闭该应用。');
    if (!result?.ok) return error('launch_uncertain', '应用启动未确认，没有自动重试；应用可能已经打开，请核对。');
    let polls = 0, windowsSeen = 0;
    while (now() < deadline && current() && !signal.aborted) {
      const found = await find([app], signal, () => current() && now() < deadline);
      if (!found.ok && current() && !signal.aborted && now() >= deadline) break;
      if (!found.ok) return found;
      if (now() >= deadline) break;
      if (found.available.length) return found;
      polls += 1;
      windowsSeen = Math.max(windowsSeen, found.windowsSeen || 0);
      await sleep(Math.min(750, deadline - now()), signal);
    }
    // 诊断：超时到底是"窗口还没出现"还是"枚举/身份没匹配上"——只记数字，不记窗口内容。
    deps.onTimeoutDiagnostics?.({ code: 'launch_timeout', polls, windowsSeen, imagePath: app.imagePath || '' });
    return error(signal.aborted || !current() ? 'cancelled' : 'launch_timeout',
      '启动后未在时限内找到可核验窗口；应用可能仍在初始化。应用已启动且未被关闭，再次发送同一任务即可从那一步继续。');
  }
  return Object.freeze({ find, launchAndWait });
}
module.exports = { createComputerAppDispatcher };
