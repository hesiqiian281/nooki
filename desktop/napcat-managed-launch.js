'use strict';

const crypto = require('node:crypto');

// 已只读评审的 launcher-user.bat：26 行、896 字节，末尾 pause，内部写 loadNapCat.js 并起 WinBoot。
const AUDITED_LAUNCHER_SHA256 = 'cf78ddc76f7d0828750d753b17be05b880bcff6f5b7a524c63ce612311384a27';
const LAUNCHER_BASENAME = 'launcher-user.bat';
const REQUIRED_SIBLING_FILES = Object.freeze([
  'NapCatWinBootMain.exe',
  'NapCatWinBootHook.dll',
  'napcat.mjs',
  'qqnt.json',
]);
// launcher-user.bat 第 10 行调用 ..\\tools\\find-qq.ps1；loadNapCat.js 由该 bat 自己生成，不要求预先存在。
const REQUIRED_SUPPORT_FILES = Object.freeze([Object.freeze(['../tools/find-qq.ps1'])]);
const ALLOWED_OPTIONS = new Set([
  'fs', 'path', 'spawn', 'confirm', 'preflight', 'launcherPath', 'configDir', 'expectedSha256',
]);
const MAX_BYTE_COUNT = 2 ** 31;
const REVOKED = Symbol('napcat-managed-launch-revoked');

class LaunchRefusal extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'LaunchRefusal';
    this.reason = reason;
  }
}

function requireFunction(value, reason) {
  if (typeof value !== 'function') throw new TypeError(reason);
  return value;
}

function requireFileSystem(value) {
  const promises = value && value.promises;
  if (!promises) throw new TypeError('napcat_fs_required');
  for (const name of ['realpath', 'stat', 'readFile']) {
    if (typeof promises[name] !== 'function') throw new TypeError('napcat_fs_required');
  }
  return value;
}

function normalizeLauncherPath(path, value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new TypeError('napcat_launcher_path_invalid');
  const normalized = path.normalize(value);
  if (path.basename(normalized).toLowerCase() !== LAUNCHER_BASENAME || /["%\r\n\0]/.test(normalized)) {
    throw new TypeError('napcat_launcher_path_invalid');
  }
  return normalized;
}

function normalizeConfigDir(path, value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\r\n\0]/.test(value)) {
    throw new TypeError('napcat_config_dir_invalid');
  }
  return path.normalize(value);
}

function normalizeSha256(value) {
  if (value === undefined) return AUDITED_LAUNCHER_SHA256;
  if (typeof value !== 'string' || !/^[0-9a-fA-F]{64}$/.test(value)) throw new TypeError('napcat_expected_sha256_invalid');
  return value.toLowerCase();
}

function resolveCmdPath(path) {
  const root = typeof process.env.SystemRoot === 'string' && path.isAbsolute(process.env.SystemRoot)
    ? process.env.SystemRoot
    : 'C:\\Windows';
  return path.join(root, 'System32', 'cmd.exe');
}

function createNapCatManagedLaunch(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('napcat_launch_options_required');
  for (const key of Object.keys(options)) {
    if (!ALLOWED_OPTIONS.has(key)) throw new TypeError('napcat_launch_option_forbidden:' + key);
  }

  const fs = requireFileSystem(options.fs);
  const path = options.path;
  if (!path || typeof path.join !== 'function' || typeof path.dirname !== 'function'
    || typeof path.isAbsolute !== 'function' || typeof path.basename !== 'function' || typeof path.normalize !== 'function') {
    throw new TypeError('napcat_path_required');
  }
  const spawn = requireFunction(options.spawn, 'napcat_spawn_required');
  const confirm = requireFunction(options.confirm, 'napcat_confirm_required');
  const preflight = requireFunction(options.preflight, 'napcat_preflight_required');
  const launcherPath = normalizeLauncherPath(path, options.launcherPath);
  const configDir = normalizeConfigDir(path, options.configDir);
  const expectedSha256 = normalizeSha256(options.expectedSha256);
  const cmdPath = resolveCmdPath(path);

  let phase = 'idle';
  let failureCode = null;
  let attempted = false;
  let disposed = false;
  let child = null;
  let childPid = null;
  let exitCode = null;
  let exitSignal = null;
  let startedAt = null;
  let settledAt = null;
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let onStdout = null;
  let onStderr = null;
  let onClose = null;
  let revokeResolve = null;
  const revoked = new Promise(resolve => { revokeResolve = resolve; });

  function status() {
    return Object.freeze({
      state: phase,
      code: failureCode,
      attempt: attempted ? 1 : 0,
      childPid,
      exitCode,
      signal: exitSignal,
      stdoutBytes,
      stderrBytes,
      startedAt,
      settledAt,
      disposed,
    });
  }

  function result(ok) {
    return Object.freeze({ ok, ...status() });
  }

  function fail(reason, nextPhase = 'refused') {
    phase = nextPhase;
    failureCode = reason;
    settledAt = Date.now();
    return result(false);
  }

  function revokedResult() {
    if (phase !== 'disposed') {
      phase = 'disposed';
      failureCode = 'revoked';
      settledAt = Date.now();
    }
    return result(false);
  }

  function guard(value) {
    const pending = Promise.resolve(value);
    pending.catch(() => {});
    return pending;
  }

  async function stage(value) {
    const raced = await Promise.race([guard(value), revoked.then(() => REVOKED)]);
    if (raced === REVOKED || disposed) throw REVOKED;
    return raced;
  }

  async function fsCall(operation, reason) {
    try {
      return await stage(operation());
    } catch (error) {
      if (error === REVOKED) throw error;
      throw new LaunchRefusal(reason);
    }
  }

  function assertSafeTarget(target) {
    if (typeof target !== 'string' || !path.isAbsolute(target)) throw new LaunchRefusal('launcher_path_unsafe');
    if (path.basename(target).toLowerCase() !== LAUNCHER_BASENAME || /["%\r\n\0]/.test(target)) {
      throw new LaunchRefusal('launcher_path_unsafe');
    }
  }

  async function readBinding() {
    const launcherRealPath = await fsCall(() => fs.promises.realpath(launcherPath), 'launcher_unavailable');
    assertSafeTarget(launcherRealPath);
    const launcherStat = await fsCall(() => fs.promises.stat(launcherRealPath), 'launcher_unavailable');
    if (!launcherStat || typeof launcherStat.isFile !== 'function' || !launcherStat.isFile()) {
      throw new LaunchRefusal('launcher_unavailable');
    }
    const bytes = await fsCall(() => fs.promises.readFile(launcherRealPath), 'launcher_unavailable');
    const launcherSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    if (launcherSha256 !== expectedSha256) throw new LaunchRefusal('launcher_hash_mismatch');

    const launcherDir = path.dirname(launcherRealPath);
    const files = REQUIRED_SIBLING_FILES.map(name => path.join(launcherDir, name));
    for (const segments of REQUIRED_SUPPORT_FILES) files.push(path.join(launcherDir, ...segments));
    for (const file of files) {
      const fileStat = await fsCall(() => fs.promises.stat(file), 'required_file_missing');
      if (!fileStat || typeof fileStat.isFile !== 'function' || !fileStat.isFile()) {
        throw new LaunchRefusal('required_file_missing');
      }
    }

    const configDirRealPath = await fsCall(() => fs.promises.realpath(configDir), 'config_dir_invalid');
    const configStat = await fsCall(() => fs.promises.stat(configDirRealPath), 'config_dir_invalid');
    if (!configStat || typeof configStat.isDirectory !== 'function' || !configStat.isDirectory()) {
      throw new LaunchRefusal('config_dir_invalid');
    }

    return Object.freeze({ launcherRealPath, launcherSha256, configDirRealPath, files: Object.freeze(files) });
  }

  function sameBinding(first, second) {
    return first.launcherRealPath === second.launcherRealPath
      && first.launcherSha256 === second.launcherSha256
      && first.configDirRealPath === second.configDirRealPath;
  }

  async function preflightOnce() {
    let verdict;
    try {
      verdict = await stage(preflight());
    } catch (error) {
      if (error === REVOKED) throw error;
      throw new LaunchRefusal('preflight_failed');
    }
    if (verdict && verdict.clear === true) return;
    if (verdict && verdict.clear === false) throw new LaunchRefusal('preflight_blocked');
    throw new LaunchRefusal('preflight_unknown');
  }

  function requestFor(binding) {
    return Object.freeze({
      action: 'start-napcat',
      launcherPath: binding.launcherRealPath,
      expectedSha256: binding.launcherSha256,
      configDir: binding.configDirRealPath,
    });
  }

  function addByteCount(current, chunk) {
    const size = typeof chunk === 'string'
      ? Buffer.byteLength(chunk)
      : (chunk && Number.isInteger(chunk.length) ? chunk.length : 0);
    return Math.min(MAX_BYTE_COUNT, current + size);
  }

  function attachStream(stream, onData) {
    if (!stream || typeof stream.on !== 'function') return;
    stream.on('data', onData);
    stream.on('error', () => {});
  }

  function attach(process) {
    onStdout = chunk => { stdoutBytes = addByteCount(stdoutBytes, chunk); };
    onStderr = chunk => { stderrBytes = addByteCount(stderrBytes, chunk); };
    attachStream(process.stdout, onStdout);
    attachStream(process.stderr, onStderr);

    onClose = (code, term) => {
      if (disposed || (phase !== 'running' && phase !== 'starting')) return;
      exitCode = Number.isInteger(code) ? code : null;
      exitSignal = typeof term === 'string' ? term : null;
      settledAt = Date.now();
      phase = 'exited';
      failureCode = exitCode === 0 ? 'exited' : 'exited_nonzero';
    };
    process.once('close', onClose);

    // dispose 后仍保留这个监听，避免迟到的 error 变成未捕获异常。
    process.once('error', () => {
      if (disposed || (phase !== 'running' && phase !== 'starting')) return;
      phase = 'failed';
      failureCode = 'spawn_error';
      settledAt = Date.now();
    });
  }

  function launch(binding) {
    phase = 'starting';
    const commandLine = '""' + binding.launcherRealPath + '""';
    let spawned;
    try {
      spawned = spawn(cmdPath, ['/d', '/s', '/c', commandLine], {
        windowsHide: true,
        windowsVerbatimArguments: true,
        shell: false,
        detached: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: path.dirname(binding.launcherRealPath),
      });
    } catch {
      return fail('spawn_failed', 'failed');
    }
    if (!spawned || typeof spawned.on !== 'function' || typeof spawned.once !== 'function') {
      return fail('spawn_failed', 'failed');
    }
    child = spawned;
    childPid = Number.isInteger(spawned.pid) ? spawned.pid : null;
    phase = 'running';
    failureCode = null;
    settledAt = null;
    attach(spawned);
    return result(true);
  }

  async function start(...args) {
    if (args.length !== 0) return Object.freeze({ ok: false, ...status(), code: 'arguments_not_accepted' });
    if (disposed) return Object.freeze({ ok: false, ...status(), code: 'disposed' });
    if (attempted) return Object.freeze({ ok: false, ...status(), code: 'already_attempted' });

    attempted = true;
    phase = 'preflight';
    failureCode = null;
    startedAt = Date.now();

    try {
      await preflightOnce();
      const first = await readBinding();

      phase = 'awaiting-confirmation';
      let approved;
      try {
        approved = await stage(confirm(requestFor(first)));
      } catch (error) {
        if (error === REVOKED) throw error;
        throw new LaunchRefusal('confirmation_failed');
      }
      if (approved !== true) throw new LaunchRefusal('confirmation_declined');

      await preflightOnce();
      let second;
      try {
        second = await readBinding();
      } catch (error) {
        if (error === REVOKED) throw error;
        throw new LaunchRefusal('binding_changed');
      }
      if (!sameBinding(first, second)) throw new LaunchRefusal('binding_changed');

      return launch(second);
    } catch (error) {
      if (error === REVOKED) return revokedResult();
      if (error instanceof LaunchRefusal) return fail(error.reason);
      return fail('internal_error');
    }
  }

  function dispose() {
    if (disposed) return status();
    disposed = true;
    revokeResolve();

    if (child) {
      child.unref?.();
      child.stdout?.unref?.();
      child.stderr?.unref?.();
      if (onStdout && child.stdout && typeof child.stdout.removeListener === 'function') {
        child.stdout.removeListener('data', onStdout);
      }
      if (onStderr && child.stderr && typeof child.stderr.removeListener === 'function') {
        child.stderr.removeListener('data', onStderr);
      }
      if (onClose && typeof child.removeListener === 'function') child.removeListener('close', onClose);
      if (phase === 'running' || phase === 'starting') {
        phase = 'detached';
        failureCode = 'app_exit_detached';
        settledAt = Date.now();
      }
    } else if (phase !== 'exited' && phase !== 'failed' && phase !== 'refused') {
      phase = 'disposed';
      failureCode = 'revoked';
      settledAt = Date.now();
    }

    return status();
  }

  return Object.freeze({ start, status, dispose });
}

module.exports = {
  createNapCatManagedLaunch,
  AUDITED_LAUNCHER_SHA256,
  REQUIRED_SIBLING_FILES,
  REQUIRED_SUPPORT_FILES,
};
