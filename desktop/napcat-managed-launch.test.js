'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const nodeCrypto = require('node:crypto');
const nodePath = require('node:path');
const { EventEmitter } = require('node:events');

const {
  createNapCatManagedLaunch,
  AUDITED_LAUNCHER_SHA256,
  REQUIRED_SIBLING_FILES,
  REQUIRED_SUPPORT_FILES,
} = require('./napcat-managed-launch');

const LAUNCHER = 'C:\\bot\\napcat\\launcher-user.bat';
const CONFIG = 'C:\\bot\\napcat\\config';
const SAMPLE = Buffer.from('@echo off\r\necho napcat sample\r\npause\r\n');
const SAMPLE_HASH = nodeCrypto.createHash('sha256').update(SAMPLE).digest('hex');
const LAUNCHER_DIR = nodePath.dirname(LAUNCHER);
const REQUIRED_PATHS = [
  ...REQUIRED_SIBLING_FILES.map(name => nodePath.join(LAUNCHER_DIR, name)),
  ...REQUIRED_SUPPORT_FILES.map(segments => nodePath.join(LAUNCHER_DIR, ...segments)),
];
const STATUS_KEYS = [
  'attempt', 'childPid', 'code', 'disposed', 'exitCode', 'settledAt', 'signal',
  'startedAt', 'state', 'stderrBytes', 'stdoutBytes',
].sort();

function makeWorld(overrides = {}) {
  const world = {
    launcherBytes: SAMPLE,
    realLauncher: LAUNCHER,
    realConfig: CONFIG,
    missing: new Set(),
    configIsDirectory: true,
    launcherIsFile: true,
    launcherStatFails: false,
    ...overrides,
  };
  const calls = { realpath: [], stat: [], readFile: [] };
  const promises = {
    async realpath(target) {
      calls.realpath.push(target);
      if (target === LAUNCHER) return world.realLauncher;
      if (target === CONFIG) return world.realConfig;
      throw new Error('ENOENT');
    },
    async stat(target) {
      calls.stat.push(target);
      if (target === world.realLauncher || target === LAUNCHER) {
        if (world.launcherStatFails) throw new Error('EACCES');
        return { isFile: () => world.launcherIsFile, isDirectory: () => false };
      }
      if (target === world.realConfig || target === CONFIG) {
        return { isFile: () => false, isDirectory: () => world.configIsDirectory };
      }
      if (REQUIRED_PATHS.includes(target)) {
        if (world.missing.has(target)) throw new Error('ENOENT');
        return { isFile: () => true, isDirectory: () => false };
      }
      throw new Error('ENOENT');
    },
    async readFile(target) {
      calls.readFile.push(target);
      if (target !== world.realLauncher && target !== LAUNCHER) throw new Error('ENOENT');
      return world.launcherBytes;
    },
  };
  return { state: world, calls, fs: { promises } };
}

function makeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {
    throw new Error('kill_must_not_be_called');
  };
  return child;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(rounds = 8) {
  for (let index = 0; index < rounds; index += 1) await new Promise(resolve => setImmediate(resolve));
}

function harness(settings = {}) {
  const created = makeWorld(settings.world);
  const world = created.state;
  const child = settings.child || makeChild();
  const calls = { preflight: 0, confirm: [], spawn: [] };
  const preflight = async () => {
    calls.preflight += 1;
    if (settings.preflight) return settings.preflight(calls.preflight);
    return { clear: true };
  };
  const confirm = async request => {
    calls.confirm.push(request);
    if (settings.confirm) return settings.confirm(request, calls.confirm.length);
    return true;
  };
  const spawn = (file, args, options) => {
    calls.spawn.push({ file, args, options });
    if (settings.spawnThrows) throw new Error('spawn_boom');
    if (settings.spawnReturnsChild === false) return undefined;
    return child;
  };
  const options = {
    fs: created.fs,
    path: nodePath,
    spawn,
    confirm,
    preflight,
    launcherPath: settings.launcherPath || LAUNCHER,
    configDir: settings.configDir || CONFIG,
  };
  if (settings.useAuditedHash) {
    // 不传 expectedSha256，走固定已审摘要。
  } else if ('expectedSha256' in settings) {
    options.expectedSha256 = settings.expectedSha256;
  } else {
    options.expectedSha256 = SAMPLE_HASH;
  }
  const manager = createNapCatManagedLaunch(options);
  return { manager, world, child, calls };
}

function baseOptions(world) {
  return {
    fs: world.fs,
    path: nodePath,
    spawn: () => makeChild(),
    confirm: () => true,
    preflight: () => ({ clear: true }),
    launcherPath: LAUNCHER,
    configDir: CONFIG,
  };
}

test('pinned hash and required launcher support files are exact', () => {
  assert.equal(AUDITED_LAUNCHER_SHA256, 'cf78ddc76f7d0828750d753b17be05b880bcff6f5b7a524c63ce612311384a27');
  assert.deepEqual([...REQUIRED_SIBLING_FILES], [
    'NapCatWinBootMain.exe',
    'NapCatWinBootHook.dll',
    'napcat.mjs',
    'qqnt.json',
  ]);
  assert.deepEqual(REQUIRED_SUPPORT_FILES.map(parts => nodePath.join(LAUNCHER_DIR, ...parts)),
    [nodePath.join(LAUNCHER_DIR, '..', 'tools', 'find-qq.ps1')]);
  assert.equal(Object.isFrozen(REQUIRED_SIBLING_FILES), true);
  assert.equal(Object.isFrozen(REQUIRED_SUPPORT_FILES), true);
});

test('constructor requires every injected dependency and trusted absolute bindings', () => {
  const world = makeWorld();
  const base = baseOptions(world);
  assert.throws(() => createNapCatManagedLaunch(), /napcat_launch_options_required/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, fs: undefined }), /napcat_fs_required/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, fs: { promises: { stat() {} } } }), /napcat_fs_required/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, path: undefined }), /napcat_path_required/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, spawn: undefined }), /napcat_spawn_required/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, confirm: undefined }), /napcat_confirm_required/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, preflight: undefined }), /napcat_preflight_required/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, command: 'calc.exe' }), /napcat_launch_option_forbidden:command/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, account: '123456789' }), /napcat_launch_option_forbidden:account/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, launcherPath: 'napcat\\launcher-user.bat' }), /napcat_launcher_path_invalid/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, launcherPath: 'C:\\bot\\napcat\\other.bat' }), /napcat_launcher_path_invalid/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, launcherPath: 'C:\\bot\\napcat\\launcher-user.bat%TEMP%' }), /napcat_launcher_path_invalid/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, configDir: 'config' }), /napcat_config_dir_invalid/);
  assert.throws(() => createNapCatManagedLaunch({ ...base, expectedSha256: 'abc' }), /napcat_expected_sha256_invalid/);
  const manager = createNapCatManagedLaunch(base);
  assert.equal(typeof manager.start, 'function');
  assert.equal(typeof manager.status, 'function');
  assert.equal(typeof manager.dispose, 'function');
  assert.equal(Object.isFrozen(manager), true);
});

test('status before any start is idle, bounded and contains no output text', () => {
  const h = harness();
  const status = h.manager.status();
  assert.deepEqual(Object.keys(status).sort(), STATUS_KEYS);
  assert.equal(status.state, 'idle');
  assert.equal(status.code, null);
  assert.equal(status.attempt, 0);
  assert.equal(status.childPid, null);
  assert.equal(status.exitCode, null);
  assert.equal(status.signal, null);
  assert.equal(status.stdoutBytes, 0);
  assert.equal(status.stderrBytes, 0);
  assert.equal(status.startedAt, null);
  assert.equal(status.settledAt, null);
  assert.equal(status.disposed, false);
  assert.equal(Object.isFrozen(status), true);
});

test('start accepts no renderer command or account arguments', async () => {
  const h = harness();
  for (const argument of [{ command: 'calc.exe' }, { account: '123456789' }, '123456789']) {
    const refused = await h.manager.start(argument);
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'arguments_not_accepted');
  }
  assert.equal(h.calls.preflight, 0);
  assert.equal(h.manager.status().attempt, 0);
});

test('clear preflight, pinned binding, confirm and recheck lead to one fixed cmd launch', async () => {
  const h = harness();
  const started = await h.manager.start();
  assert.equal(started.ok, true);
  assert.equal(started.state, 'running');
  assert.equal(started.childPid, 4242);
  assert.equal(h.calls.preflight, 2);
  assert.equal(h.calls.confirm.length, 1);
  assert.equal(h.calls.spawn.length, 1);

  const request = h.calls.confirm[0];
  assert.deepEqual(Object.keys(request).sort(), ['action', 'configDir', 'expectedSha256', 'launcherPath']);
  assert.equal(request.action, 'start-napcat');
  assert.equal(request.launcherPath, LAUNCHER);
  assert.equal(request.expectedSha256, SAMPLE_HASH);
  assert.equal(request.configDir, CONFIG);
  assert.equal(Object.isFrozen(request), true);

  const call = h.calls.spawn[0];
  assert.match(call.file, /System32\\cmd\.exe$/i);
  assert.deepEqual(call.args, ['/d', '/s', '/c', '""C:\\bot\\napcat\\launcher-user.bat""']);
  assert.equal(call.options.windowsHide, true);
  assert.equal(call.options.windowsVerbatimArguments, true);
  assert.equal(call.options.shell, false);
  assert.equal(call.options.detached, false);
  assert.deepEqual(call.options.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(call.options.cwd, LAUNCHER_DIR);

  const status = h.manager.status();
  assert.equal(status.state, 'running');
  assert.equal(status.code, null);
  assert.equal(status.attempt, 1);
  assert.equal(Object.isFrozen(status), true);
});

test('unknown, malformed or blocked preflight refuses before any confirmation', async () => {
  const cases = [
    { preflight: () => { throw new Error('checker unavailable'); }, code: 'preflight_failed' },
    { preflight: () => null, code: 'preflight_unknown' },
    { preflight: () => ({ clear: 'yes' }), code: 'preflight_unknown' },
    { preflight: () => ({ clear: false, reason: 'qq_running' }), code: 'preflight_blocked' },
  ];
  for (const entry of cases) {
    const h = harness({ preflight: entry.preflight });
    const refused = await h.manager.start();
    assert.equal(refused.ok, false);
    assert.equal(refused.state, 'refused');
    assert.equal(refused.code, entry.code);
    assert.equal(h.calls.confirm.length, 0);
    assert.equal(h.calls.spawn.length, 0);
    assert.equal(JSON.stringify(refused).includes('qq_running'), false);
  }
});

test('the audited default hash rejects synthetic launcher bytes', async () => {
  const h = harness({ useAuditedHash: true });
  const refused = await h.manager.start();
  assert.equal(refused.code, 'launcher_hash_mismatch');
  assert.equal(h.calls.confirm.length, 0);
  assert.equal(h.calls.spawn.length, 0);
});

test('missing required sibling or support files refuse before confirmation', async () => {
  for (const missing of REQUIRED_PATHS) {
    const h = harness();
    h.world.missing.add(missing);
    const refused = await h.manager.start();
    assert.equal(refused.code, 'required_file_missing');
    assert.equal(h.calls.confirm.length, 0);
    assert.equal(h.calls.spawn.length, 0);
  }
});

test('unreadable launcher or invalid config directory refuse before confirmation', async () => {
  const unreadable = harness({ world: { launcherStatFails: true } });
  assert.equal((await unreadable.manager.start()).code, 'launcher_unavailable');
  const notFile = harness({ world: { launcherIsFile: false } });
  assert.equal((await notFile.manager.start()).code, 'launcher_unavailable');
  const notDir = harness({ world: { configIsDirectory: false } });
  assert.equal((await notDir.manager.start()).code, 'config_dir_invalid');
  for (const h of [unreadable, notFile, notDir]) {
    assert.equal(h.calls.confirm.length, 0);
    assert.equal(h.calls.spawn.length, 0);
  }
});

test('only a literal true confirmation proceeds; decline, throw and objects all refuse', async () => {
  const cases = [
    { confirm: () => false, code: 'confirmation_declined' },
    { confirm: () => ({ approved: true }), code: 'confirmation_declined' },
    { confirm: () => undefined, code: 'confirmation_declined' },
    { confirm: () => { throw new Error('dialog failed'); }, code: 'confirmation_failed' },
  ];
  for (const entry of cases) {
    const h = harness({ confirm: entry.confirm });
    const refused = await h.manager.start();
    assert.equal(refused.code, entry.code);
    assert.equal(h.calls.preflight, 1);
    assert.equal(h.calls.spawn.length, 0);
  }
});

test('binding is re-read after confirmation and launcher hash changes refuse before spawn', async () => {
  const approval = deferred();
  const h = harness({ confirm: () => approval.promise });
  const running = h.manager.start();
  await flush(6);
  assert.equal(h.calls.confirm.length, 1);
  h.world.launcherBytes = Buffer.from('tampered launcher');
  approval.resolve(true);
  const refused = await running;
  assert.equal(refused.code, 'binding_changed');
  assert.equal(h.calls.preflight, 2);
  assert.equal(h.calls.spawn.length, 0);
});

test('config directory identity changes after confirmation refuse before spawn', async () => {
  const approval = deferred();
  const h = harness({ confirm: () => approval.promise });
  const running = h.manager.start();
  await flush(6);
  h.world.realConfig = 'C:\\bot\\other-config';
  approval.resolve(true);
  const refused = await running;
  assert.equal(refused.code, 'binding_changed');
  assert.equal(h.calls.spawn.length, 0);
});

test('second preflight failure or rejection after confirmation refuses before spawn', async () => {
  const blocked = harness({ preflight: round => (round === 1 ? { clear: true } : { clear: false }) });
  assert.equal((await blocked.manager.start()).code, 'preflight_blocked');
  assert.equal(blocked.calls.spawn.length, 0);

  const throws = harness({
    preflight: round => {
      if (round === 1) return { clear: true };
      throw new Error('checker unavailable');
    },
  });
  assert.equal((await throws.manager.start()).code, 'preflight_failed');
  assert.equal(throws.calls.spawn.length, 0);
});

test('single-instance lock rejects concurrent starts and never retries after a refusal', async () => {
  const approval = deferred();
  const h = harness({ confirm: () => approval.promise });
  const first = h.manager.start();
  await flush(6);
  const concurrent = await h.manager.start();
  assert.equal(concurrent.ok, false);
  assert.equal(concurrent.code, 'already_attempted');
  approval.resolve(true);
  const done = await first;
  assert.equal(done.ok, true);
  assert.equal(h.calls.spawn.length, 1);

  const retry = await h.manager.start();
  assert.equal(retry.code, 'already_attempted');
  assert.equal(h.calls.spawn.length, 1);

  const refused = harness({ preflight: () => ({ clear: false }) });
  assert.equal((await refused.manager.start()).code, 'preflight_blocked');
  const later = await refused.manager.start();
  assert.equal(later.code, 'already_attempted');
  assert.equal(refused.calls.preflight, 1);
});

test('dispose during preflight revokes the attempt without confirmation or spawn', async () => {
  const pending = deferred();
  const h = harness({ preflight: () => pending.promise });
  const running = h.manager.start();
  await flush(2);
  const disposed = h.manager.dispose();
  assert.equal(disposed.state, 'disposed');
  assert.equal(disposed.code, 'revoked');
  pending.reject(new Error('late preflight failure'));
  const result = await running;
  assert.equal(result.ok, false);
  assert.equal(result.state, 'disposed');
  assert.equal(result.code, 'revoked');
  assert.equal(h.calls.confirm.length, 0);
  assert.equal(h.calls.spawn.length, 0);
  await flush(2);
  assert.equal(h.calls.spawn.length, 0);
});

test('dispose while confirmation is pending revokes it and ignores late approval', async () => {
  const approval = deferred();
  const h = harness({ confirm: () => approval.promise });
  const running = h.manager.start();
  await flush(6);
  assert.equal(h.calls.confirm.length, 1);
  assert.equal(h.manager.status().state, 'awaiting-confirmation');

  const disposed = h.manager.dispose();
  assert.equal(disposed.state, 'disposed');
  assert.equal(disposed.code, 'revoked');
  assert.equal(disposed.disposed, true);
  approval.resolve(true);

  const result = await running;
  assert.equal(result.code, 'revoked');
  assert.equal(h.calls.preflight, 1);
  assert.equal(h.calls.spawn.length, 0);
  await flush(4);
  assert.equal(h.calls.spawn.length, 0);
});

test('dispose while running detaches observation without killing the shell', async () => {
  const h = harness();
  let killCalls = 0;
  h.child.kill = () => {
    killCalls += 1;
  };
  const started = await h.manager.start();
  assert.equal(started.ok, true);

  const disposed = h.manager.dispose();
  assert.equal(disposed.state, 'detached');
  assert.equal(disposed.code, 'app_exit_detached');
  assert.equal(disposed.disposed, true);
  assert.equal(killCalls, 0);

  assert.doesNotThrow(() => h.child.emit('close', 0, null));
  assert.doesNotThrow(() => h.child.emit('error', new Error('late child error')));
  assert.equal(h.manager.status().state, 'detached');
  assert.equal(h.manager.status().exitCode, null);
  assert.equal(killCalls, 0);
});

test('close records exit code while output stays bounded to byte counters', async () => {
  const h = harness();
  await h.manager.start();
  h.child.stdout.emit('data', Buffer.from('hello'));
  h.child.stdout.emit('data', 'world');
  h.child.stderr.emit('data', Buffer.from('err!'));
  const during = h.manager.status();
  assert.equal(during.stdoutBytes, 10);
  assert.equal(during.stderrBytes, 4);

  h.child.emit('close', 0, null);
  const settled = h.manager.status();
  assert.deepEqual(Object.keys(settled).sort(), STATUS_KEYS);
  assert.equal(settled.state, 'exited');
  assert.equal(settled.code, 'exited');
  assert.equal(settled.exitCode, 0);
  assert.equal(settled.signal, null);
  assert.equal(settled.settledAt >= settled.startedAt, true);
  assert.equal(JSON.stringify(settled).includes('hello'), false);
  assert.equal(JSON.stringify(settled).includes('err!'), false);
});

test('nonzero close is reported and never retried automatically', async () => {
  const h = harness();
  await h.manager.start();
  h.child.emit('close', 20, null);
  const status = h.manager.status();
  assert.equal(status.state, 'exited');
  assert.equal(status.code, 'exited_nonzero');
  assert.equal(status.exitCode, 20);
  const retry = await h.manager.start();
  assert.equal(retry.code, 'already_attempted');
  assert.equal(h.calls.spawn.length, 1);
});

test('child error marks the launch failed and a later start is not a retry', async () => {
  const h = harness();
  await h.manager.start();
  h.child.emit('error', new Error('spawn blew up'));
  const status = h.manager.status();
  assert.equal(status.state, 'failed');
  assert.equal(status.code, 'spawn_error');
  assert.equal(JSON.stringify(status).includes('spawn blew up'), false);
  const retry = await h.manager.start();
  assert.equal(retry.code, 'already_attempted');
  assert.equal(h.calls.preflight, 2);
  assert.equal(h.calls.spawn.length, 1);
});

test('thrown or absent spawn results are failures without retry', async () => {
  const thrown = harness({ spawnThrows: true });
  const thrownResult = await thrown.manager.start();
  assert.equal(thrownResult.state, 'failed');
  assert.equal(thrownResult.code, 'spawn_failed');
  assert.equal((await thrown.manager.start()).code, 'already_attempted');
  assert.equal(thrown.calls.spawn.length, 1);

  const absent = harness({ spawnReturnsChild: false });
  const absentResult = await absent.manager.start();
  assert.equal(absentResult.state, 'failed');
  assert.equal(absentResult.code, 'spawn_failed');
  assert.equal(absent.calls.spawn.length, 1);
});

test('dispose is idempotent and start after dispose is refused', async () => {
  const h = harness();
  const first = h.manager.dispose();
  const second = h.manager.dispose();
  assert.equal(first.state, 'disposed');
  assert.equal(second.state, 'disposed');
  assert.equal(second.disposed, true);
  const refused = await h.manager.start();
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'disposed');
  assert.equal(h.calls.preflight, 0);
});
