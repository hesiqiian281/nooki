'use strict';
const path = require('node:path');
const { createResidentProbe } = require('./native-resident-probe');

// 窗口枚举的原生实现：一个常驻 powershell.exe（windows-window-list.ps1 -Server）替掉 desktopCapturer.getSources。
// 真机实测：常驻 worker 暖态单次往返中位 1.42ms，冷启动首发 576-731ms，而 Electron 同机中位 361ms ——
// 所以收益全靠「一个进程活很久」，这里才把 probe 的 idleMs 从默认 30 秒拉到 5 分钟、maxRequests 拉到 1000。
// 本模块只做三件事：发一次 line-JSON 请求、把结果校成 getSources 那套 { id, name, display_id } 形状、不对劲就返回 null。
// null 只有一个含义：调用方回退 desktopCapturer。本模块从不抛错，从不发输入，从不聚焦或改任何窗口状态。
const DEFAULT_SCRIPT_PATH = path.join(__dirname, 'windows-window-list.ps1');
// 原生 id 与 Electron 落在同一个 HWND 空间：window:<hwnd>:0（真机实测 7/7 命中 parseWindowSourceHandle）。
const SOURCE_ID_PATTERN = /^window:\d{1,20}:0$/;
// 与 computer-input-support.js:44 的 slice(0, 100) 同一个量级：多出来的行对下游没有意义，只该让门更保守。
const MAX_ROWS = 100;
// 与 windows-window-list.ps1 里的标题截断长度一致。
const MAX_NAME_LENGTH = 120;
// 关掉原生路径的环境变量值：WHALE_NATIVE_WINDOW_LIST=0。
const NATIVE_DISABLED_ENV = '0';
const DEFAULT_TIMEOUT_MS = 8000;
// 默认 30 秒会让每个任务里隔一会儿的枚举都重付一次 576ms 冷启动，收益直接归零。
const DEFAULT_IDLE_MS = 300_000;
const DEFAULT_MAX_REQUESTS = 1000;

// probe 的 normalize 在 stdout 的 data 回调里同步执行，抛出去就是未捕获异常 —— 所以整段兜住，坏数据一律 null。
// display_id 恒为空串：Electron 自己给的窗口源 display_id 也是空串（真机 7/7、共 10 次），
// 产品靠窗口几何自己算显示，这里绝不去桥接显示器编号。
function normalizeWindowRows(result) {
  try {
    if (!result || typeof result !== 'object' || result.ok !== true) return null;
    const rows = result.windows;
    // 空列表与超预算都由脚本自己报 ok:false；这里再挡一道，且绝不允许交回半批。
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_ROWS) return null;
    const seen = new Set();
    const normalized = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') return null;
      // hwnd 必须是正整数：0、负数、小数、字符串、超出安全整数范围的全都不合格。
      if (!Number.isSafeInteger(row.hwnd) || row.hwnd < 1) return null;
      const id = 'window:' + row.hwnd + ':0';
      if (!SOURCE_ID_PATTERN.test(id)) return null;
      const name = typeof row.name === 'string' ? row.name.trim() : '';
      if (!name || name.length > MAX_NAME_LENGTH) return null;
      // 同一个 hwnd 出现两次只留一行：重复 id 会让下游按 id 取窗口时拿错那一条。
      if (seen.has(id)) continue;
      seen.add(id);
      normalized.push(Object.freeze({ id, name, display_id: '' }));
    }
    return Object.freeze(normalized);
  } catch {
    return null;
  }
}

function createNativeWindowList({
  scriptPath = DEFAULT_SCRIPT_PATH,
  spawnFn,
  enabled = true,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  idleMs = DEFAULT_IDLE_MS,
  maxRequests = DEFAULT_MAX_REQUESTS,
} = {}) {
  // 两个关闸：构造参数 false，或 WHALE_NATIVE_WINDOW_LIST=0。两者都必须做到一个进程都不 spawn，
  // 所以 active 在碰 probe 之前就先算好，listWindowRows 一看 false 就直接 null（连 probe.request 都不进）。
  const active = enabled !== false && process.env.WHALE_NATIVE_WINDOW_LIST !== NATIVE_DISABLED_ENV;
  const probe = createResidentProbe({
    spawnFn,
    enabled: active,
    timeoutMs,
    idleMs,
    maxRequests,
    normalize: normalizeWindowRows,
  });

  // 成功给冻结数组（每行也冻结），失败给 null。任何异常、超时、协议错行、空列表都是 null，绝不抛给调用方。
  function listWindowRows({ signal } = {}) {
    if (!active || signal?.aborted) return Promise.resolve(null);
    try {
      return probe.request(scriptPath, {}, signal).then(
        outcome => (outcome && !outcome.failed && Array.isArray(outcome.value) ? outcome.value : null),
        // probe 自己从不 reject；这里是给自己留的兜底，异常也只等于「回退 Electron」。
        () => null,
      );
    } catch {
      return Promise.resolve(null);
    }
  }

  return { listWindowRows, status: () => probe.status(), dispose: () => probe.stop() };
}

module.exports = { createNativeWindowList };
