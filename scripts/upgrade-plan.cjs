'use strict';

// 「安装版升级」的纯逻辑：参数解析、进程筛选、安装命令拼装、asar 校验判定。
// 这里没有 I/O 与副作用，真正执行在 scripts/upgrade-installed.cjs，
// 单测（desktop/release-upgrade.test.js）只覆盖这四个函数。

const path = require('node:path');

const DEFAULT_TIMEOUT_MS = 120000;
const MIN_TIMEOUT_MS = 10000;
const MAX_TIMEOUT_MS = 600000;
const SHA256_HEX = /^[0-9a-f]{64}$/i;
const OPTION_NAMES = new Set(['--setup', '--target', '--expect-asar', '--expect-current-asar', '--timeout-ms']);

function fail(error, options) {
  return { ok: false, error, options };
}

function missingValueError(name) {
  if (name === '--setup') return 'missing_setup';
  if (name === '--target') return 'missing_target';
  if (name === '--expect-asar') return 'invalid_expect_asar';
  if (name === '--expect-current-asar') return 'invalid_expect_current_asar';
  return 'invalid_timeout_ms';
}

function parseUpgradeArgs(argv) {
  const options = { setup: '', target: '', expectAsar: '', expectCurrentAsar: '', apply: false, timeoutMs: DEFAULT_TIMEOUT_MS };
  const args = Array.isArray(argv) ? argv : [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--apply') {
      options.apply = true;
      continue;
    }
    if (!OPTION_NAMES.has(arg)) return fail('unknown_argument', options);
    const value = args[index + 1];
    if (typeof value !== 'string' || value === '' || value.startsWith('--')) return fail(missingValueError(arg), options);
    index += 1;
    if (arg === '--setup') {
      options.setup = value;
      continue;
    }
    if (arg === '--target') {
      options.target = value;
      continue;
    }
    if (arg === '--expect-asar') {
      if (!SHA256_HEX.test(value)) return fail('invalid_expect_asar', options);
      options.expectAsar = value.toLowerCase();
      continue;
    }
    if (arg === '--expect-current-asar') {
      if (!SHA256_HEX.test(value)) return fail('invalid_expect_current_asar', options);
      options.expectCurrentAsar = value.toLowerCase();
      continue;
    }
    const timeoutMs = Number(value);
    if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
      return fail('invalid_timeout_ms', options);
    }
    options.timeoutMs = timeoutMs;
  }
  if (!options.setup) return fail('missing_setup', options);
  if (!options.setup.toLowerCase().endsWith('.exe')) return fail('setup_not_exe', options);
  if (!path.isAbsolute(options.setup)) return fail('setup_not_absolute', options);
  if (!options.target) return fail('missing_target', options);
  if (!path.isAbsolute(options.target)) return fail('target_not_absolute', options);
  return { ok: true, error: '', options };
}

// Win32_Process 的 ExecutablePath 用反斜杠，调用方可能用正斜杠；比较前统一折叠成小写反斜杠。
function normalizeProcessPath(value) {
  return String(value).replace(/\//g, '\\').toLowerCase();
}

function stopFilter(target) {
  const base = normalizeProcessPath(target).replace(/\\+$/, '');
  const prefix = `${base}\\`;
  return (processPath) => {
    if (typeof processPath !== 'string' || processPath === '') return false;
    if (!path.isAbsolute(processPath)) return false;
    const candidate = normalizeProcessPath(processPath);
    if (!candidate.endsWith('.exe')) return false;
    // node.exe 是引擎/工具链的子进程，停掉它只会让升级过程自己掉线。
    if (path.win32.basename(candidate) === 'node.exe') return false;
    return candidate.startsWith(prefix);
  };
}

function installerCommandLine(setup, target) {
  // plan/install 全程可能拿到正斜杠路径，但此前装成功过的命令行都是反斜杠形式，NSIS 对 /D= 里的 / 未实测，统一转换。
  const windowsPath = (value) => String(value).replace(/\//g, '\\');
  const exe = windowsPath(setup);
  // NSIS 硬要求：/D= 必须是最后一个参数且不加引号，所以只给安装包路径按需加引号。
  const quotedExe = /\s/.test(exe) ? `"${exe}"` : exe;
  const directory = windowsPath(target).replace(/\\+$/, '');
  return `cmd.exe /c ${quotedExe} /S /D=${directory}`;
}

// 「停进程」成不成功看它最后还在不在：退出中的进程会先消失、停止时报「找不到进程标识符」，
// 把这条当失败会让一次真的升级成功却以 1 退出（2026-10-20 实测）。
function stopOutcome({ victims = [], stopped = [], failures = [], remaining = [] }) {
  const stillRunning = victims.filter((pid) => remaining.includes(pid));
  return { ok: stillRunning.length === 0, stopped, stillRunning, toleratedFailures: failures.length };
}
function compareAsar({ expected, actual, installedBytes, packageBytes }) {
  if (!installedBytes) return { ok: false, verdict: 'missing_installed' };
  if (!expected) return { ok: false, verdict: 'no_expected' };
  if (typeof packageBytes === 'number' && packageBytes !== installedBytes) return { ok: false, verdict: 'mismatch' };
  if (String(actual || '').toLowerCase() !== String(expected).toLowerCase()) return { ok: false, verdict: 'mismatch' };
  return { ok: true, verdict: 'match' };
}

// 「判不过就不装」的真前置门：--apply 必须先能确定期望值；给了起点期望就要求当前装的东西与之一致。
// 干跑不受影响（它本来就什么都不做），所以返回 ok 让调用方照常打印计划。
function preApplyGate(input) {
  const { apply, expectedAvailable, expectCurrentAsar, installedHash } = input || {};
  if (apply !== true) return { ok: true, error: '' };
  if (expectedAvailable !== true) return { ok: false, error: 'missing_expectation' };
  if (expectCurrentAsar && String(expectCurrentAsar) !== String(installedHash || '')) {
    return { ok: false, error: 'current_asar_mismatch' };
  }
  return { ok: true, error: '' };
}

// 「装完」不等于 asar 对上：15 秒强杀的半装里 asar 完好、runtime 缺 825 个文件、没有卸载器
// （2026-10-21 实测）。这三个存在性是安装机上能拿到的下限证据，缺一个就不能判 match。
function layoutVerdict(present) {
  const state = present || {};
  const missing = [];
  if (state.uninstaller !== true) missing.push('uninstaller');
  if (state.mainExe !== true) missing.push('main_exe');
  if (state.runtimePython !== true) missing.push('runtime_python');
  return { ok: missing.length === 0, missing };
}

// asar 对上了、目录却半装（缺卸载器 / 主程序 / 引擎运行时）时，判定不能还是 match。
function foldLayout(verdict, layout) {
  if (verdict !== 'match') return verdict;
  return layout && layout.ok === true ? verdict : 'incomplete';
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  preApplyGate,
  compareAsar,
  layoutVerdict,
  foldLayout,
  installerCommandLine,
  parseUpgradeArgs,
  stopFilter,
  stopOutcome,
};
