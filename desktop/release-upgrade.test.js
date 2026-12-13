'use strict';

// 只测 scripts/upgrade-plan.cjs 的纯函数；真正安装的入口（upgrade-installed.cjs）不在这里跑。
const assert = require('node:assert/strict');
const test = require('node:test');
const {
  compareAsar,
  preApplyGate,
  layoutVerdict,
  foldLayout,
  installerCommandLine,
  stopOutcome,
  parseUpgradeArgs,
  stopFilter,
} = require('../scripts/upgrade-plan.cjs');

const SETUP = 'D:/chengku2/codexxm/qq-deepseek-desktop/release-installer-g5-17/鲸鱼娘工作台 Setup 0.1.0.exe';
const TARGET = 'D:/chengku2/aazongxm';
const WIN_SETUP = 'D:\\chengku2\\codexxm\\qq-deepseek-desktop\\release-installer-g5-17\\鲸鱼娘工作台 Setup 0.1.0.exe';
const WIN_TARGET = 'D:\\chengku2\\aazongxm';
const SHA = '0123456789abcdef'.repeat(4);

test('parseUpgradeArgs accepts a complete valid argv', () => {
  const result = parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--expect-asar', SHA, '--apply', '--timeout-ms', '300000']);
  assert.equal(result.ok, true);
  assert.equal(result.error, '');
  assert.equal(result.options.setup, SETUP);
  assert.equal(result.options.target, TARGET);
  assert.equal(result.options.expectAsar, SHA);
  assert.equal(result.options.apply, true);
  assert.equal(result.options.timeoutMs, 300000);
});

test('parseUpgradeArgs defaults to a dry run with the default timeout', () => {
  const result = parseUpgradeArgs(['--setup', SETUP, '--target', TARGET]);
  assert.equal(result.ok, true);
  assert.equal(result.options.apply, false);
  assert.equal(result.options.expectAsar, '');
  assert.equal(result.options.timeoutMs, 120000);
});

test('parseUpgradeArgs rejects a missing --setup', () => {
  const result = parseUpgradeArgs(['--target', TARGET]);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'missing_setup');
});

test('parseUpgradeArgs rejects a setup path that is not .exe', () => {
  const result = parseUpgradeArgs(['--setup', 'D:/build/release/鲸鱼娘工作台 Setup 0.1.0.msi', '--target', TARGET]);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'setup_not_exe');
});

test('parseUpgradeArgs rejects a relative setup path', () => {
  const result = parseUpgradeArgs(['--setup', 'release-installer-g5-17/setup.exe', '--target', TARGET]);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'setup_not_absolute');
});

test('parseUpgradeArgs rejects a missing --target', () => {
  const result = parseUpgradeArgs(['--setup', SETUP]);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'missing_target');
});

test('parseUpgradeArgs rejects a relative target path', () => {
  const result = parseUpgradeArgs(['--setup', SETUP, '--target', 'aazongxm']);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'target_not_absolute');
});

test('parseUpgradeArgs rejects an --expect-asar that is not 64 hex digits', () => {
  assert.equal(parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--expect-asar', SHA.slice(1)]).error, 'invalid_expect_asar');
  assert.equal(parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--expect-asar', SHA + '00']).error, 'invalid_expect_asar');
  assert.equal(parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--expect-asar', 'z'.repeat(64)]).error, 'invalid_expect_asar');
});

test('parseUpgradeArgs lowercases an uppercase --expect-asar', () => {
  const result = parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--expect-asar', 'ABCDEF0123456789'.repeat(4)]);
  assert.equal(result.ok, true);
  assert.equal(result.options.expectAsar, 'abcdef0123456789'.repeat(4));
});

test('parseUpgradeArgs rejects an out of range --timeout-ms', () => {
  assert.equal(parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--timeout-ms', '9999']).error, 'invalid_timeout_ms');
  assert.equal(parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--timeout-ms', '600001']).error, 'invalid_timeout_ms');
  assert.equal(parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--timeout-ms', 'abc']).error, 'invalid_timeout_ms');
  assert.equal(parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--timeout-ms', '10000']).options.timeoutMs, 10000);
  assert.equal(parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--timeout-ms', '600000']).options.timeoutMs, 600000);
});

test('parseUpgradeArgs rejects an unknown argument', () => {
  const result = parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--force']);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'unknown_argument');
});

test('stopFilter matches an exe sitting directly in the target', () => {
  assert.equal(stopFilter(TARGET)(TARGET + '/鲸鱼娘工作台.exe'), true);
});

test('stopFilter matches an exe in a subdirectory of the target', () => {
  assert.equal(stopFilter(TARGET)(TARGET + '/resources/runtime/whale-helper.exe'), true);
});

test('stopFilter ignores a sibling directory that only shares the prefix', () => {
  assert.equal(stopFilter(TARGET)(TARGET + '2/鲸鱼娘工作台.exe'), false);
});

test('stopFilter ignores files that are not exe', () => {
  assert.equal(stopFilter(TARGET)(TARGET + '/resources/app.asar'), false);
});

test('stopFilter ignores node.exe', () => {
  assert.equal(stopFilter(TARGET)(TARGET + '/resources/runtime/node.exe'), false);
});

test('stopFilter ignores a relative process path', () => {
  assert.equal(stopFilter(TARGET)('resources/runtime/whale.exe'), false);
});

test('stopFilter compares case-insensitively and ignores slash direction', () => {
  assert.equal(stopFilter('D:/Chengku2/AAzongXM')('d:\\chengku2\\aazongxm\\WHALE.EXE'), true);
  assert.equal(stopFilter('D:\\chengku2\\aazongxm\\')('D:/chengku2/aazongxm/whale.exe'), true);
});

test('installerCommandLine keeps /D= last and unquoted', () => {
  const line = installerCommandLine(SETUP, TARGET);
  assert.equal(line, 'cmd.exe /c "' + WIN_SETUP + '" /S /D=' + WIN_TARGET);
  assert.ok(line.endsWith(' /S /D=' + WIN_TARGET));
  assert.ok(!/\/D="/.test(line));
});

test('installerCommandLine quotes a setup path containing spaces', () => {
  const line = installerCommandLine(SETUP, TARGET);
  assert.ok(line.includes('"' + WIN_SETUP + '"'));
});

test('installerCommandLine leaves a space-free setup path and a spaced /D= value unquoted', () => {
  const line = installerCommandLine('D:/build/setup.exe', 'D:/Program Files/Whale App');
  assert.ok(!line.includes('"'));
  assert.ok(line.endsWith('/D=D:\\Program Files\\Whale App'));
});

test('compareAsar reports match', () => {
  assert.deepEqual(compareAsar({ expected: SHA, actual: SHA, installedBytes: 7054983, packageBytes: 7054983 }), { ok: true, verdict: 'match' });
});

test('compareAsar reports mismatch', () => {
  assert.deepEqual(compareAsar({ expected: SHA, actual: 'f'.repeat(64), installedBytes: 7054983, packageBytes: 7054983 }), { ok: false, verdict: 'mismatch' });
  assert.deepEqual(compareAsar({ expected: SHA, actual: SHA, installedBytes: 100, packageBytes: 7054983 }), { ok: false, verdict: 'mismatch' });
});

test('compareAsar reports missing_installed', () => {
  assert.deepEqual(compareAsar({ expected: SHA, actual: '', installedBytes: 0, packageBytes: 7054983 }), { ok: false, verdict: 'missing_installed' });
});

test('compareAsar reports no_expected', () => {
  assert.deepEqual(compareAsar({ expected: '', actual: SHA, installedBytes: 7054983, packageBytes: null }), { ok: false, verdict: 'no_expected' });
});

test('stopOutcome tolerates a victim that vanished during the stop', () => {
  const state = stopOutcome({ victims: [10, 11], stopped: [10], failures: ['11 找不到进程标识符为 11 的进程。'], remaining: [] });
  assert.deepEqual(state.stillRunning, []);
  assert.equal(state.ok, true);
  assert.equal(state.toleratedFailures, 1);
});

test('stopOutcome fails only when a victim is still running', () => {
  const state = stopOutcome({ victims: [10, 11], stopped: [10], failures: [], remaining: [11, 99] });
  assert.deepEqual(state.stillRunning, [11]);
  assert.equal(state.ok, false);
});

test('stopOutcome with no victims is a success', () => {
  assert.deepEqual(stopOutcome({ victims: [], stopped: [], failures: [], remaining: [] }), { ok: true, stopped: [], stillRunning: [], toleratedFailures: 0 });
});

test('parseUpgradeArgs 接受 --expect-current-asar 并统一小写', () => {
  const upper = SHA.toUpperCase();
  const result = parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--expect-current-asar', upper, '--apply']);
  assert.equal(result.ok, true);
  assert.equal(result.options.expectCurrentAsar, SHA);
  assert.equal(result.options.expectAsar, '');
});

test('parseUpgradeArgs 拒绝不是 64 位十六进制的 --expect-current-asar', () => {
  const result = parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--expect-current-asar', 'not-a-hash']);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'invalid_expect_current_asar');
  const missing = parseUpgradeArgs(['--setup', SETUP, '--target', TARGET, '--expect-current-asar']);
  assert.equal(missing.error, 'invalid_expect_current_asar');
});

test('preApplyGate 只在 --apply 时拦人，干跑永远放行', () => {
  assert.deepEqual(preApplyGate({ apply: false, expectedAvailable: false }), { ok: true, error: '' });
  assert.deepEqual(preApplyGate({ apply: false, expectedAvailable: false, expectCurrentAsar: SHA, installedHash: '' }), { ok: true, error: '' });
});

test('preApplyGate 在 --apply 但确定不了期望值时拦下', () => {
  assert.equal(preApplyGate({ apply: true, expectedAvailable: false }).error, 'missing_expectation');
});

test('preApplyGate 给了起点期望就要求当前 asar 一致', () => {
  assert.deepEqual(preApplyGate({ apply: true, expectedAvailable: true, expectCurrentAsar: '', installedHash: '' }), { ok: true, error: '' });
  assert.deepEqual(preApplyGate({ apply: true, expectedAvailable: true, expectCurrentAsar: SHA, installedHash: SHA }), { ok: true, error: '' });
  assert.equal(preApplyGate({ apply: true, expectedAvailable: true, expectCurrentAsar: SHA, installedHash: '' }).error, 'current_asar_mismatch');
  assert.equal(preApplyGate({ apply: true, expectedAvailable: true, expectCurrentAsar: SHA, installedHash: 'f'.repeat(64) }).error, 'current_asar_mismatch');
});

test('upgrade-installed 在停进程之前就调用 preApplyGate', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'scripts', 'upgrade-installed.cjs'), 'utf8');
  const gateAt = source.indexOf('const gate = preApplyGate({');
  const stopAt = source.indexOf('const stopResult = stopProcesses(');
  assert.ok(gateAt > 0, '必须调用 preApplyGate');
  assert.ok(stopAt > 0, '必须有停进程的那一步');
  assert.ok(gateAt < stopAt, '前置门必须排在停进程之前');
});

test('layoutVerdict 三样都在才算装好', () => {
  assert.deepEqual(layoutVerdict({ uninstaller: true, mainExe: true, runtimePython: true }), { ok: true, missing: [] });
  assert.deepEqual(layoutVerdict({ uninstaller: true, mainExe: true, runtimePython: false }), { ok: false, missing: ['runtime_python'] });
  assert.deepEqual(layoutVerdict({ uninstaller: true }), { ok: false, missing: ['main_exe', 'runtime_python'] });
});

test('layoutVerdict 缺省与乱传都按缺失处理', () => {
  assert.deepEqual(layoutVerdict(), { ok: false, missing: ['uninstaller', 'main_exe', 'runtime_python'] });
  assert.equal(layoutVerdict({ uninstaller: 'true', mainExe: 1, runtimePython: 'yes' }).missing.length, 3);
});

test('upgrade-installed 装完不只比 asar，还要看安装目录完整性', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'scripts', 'upgrade-installed.cjs'), 'utf8');
  const installAt = source.indexOf('const install = runInstaller(');
  const layoutAt = source.lastIndexOf('layout = inspectLayout(options.target);');
  const foldAt = source.lastIndexOf('verdict = foldLayout(verdict, layout);');
  assert.ok(installAt > 0, '必须有真正安装的那一步');
  assert.ok(layoutAt > installAt, '完整性检查必须排在安装之后');
  assert.ok(foldAt > installAt, '装完要按目录完整性折一次判定');
  assert.ok(source.includes('const ok = stopState.ok && install.ok && layout.ok && verdict'), '完整性要进最终的 ok');
  assert.ok(source.includes("'  安装完整性 : '"), '干跑输出也要有一行完整性');
});

test('foldLayout 不掩盖不匹配，但半装不能判 match', () => {
  assert.equal(foldLayout('mismatch', { ok: true }), 'mismatch');
  assert.equal(foldLayout('no_expected', { ok: false }), 'no_expected');
  assert.equal(foldLayout('match', { ok: true }), 'match');
  assert.equal(foldLayout('match', { ok: false, missing: ['runtime_python'] }), 'incomplete');
  assert.equal(foldLayout('match', null), 'incomplete');
});
