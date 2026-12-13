'use strict';

// 安装版升级入口：默认干跑，只有 --apply 才停进程、静默安装、校验 asar。
// 用法：node scripts/upgrade-installed.cjs --setup <安装包.exe> --target <目录> [--expect-asar <sha256>] [--expect-current-asar <sha256>] [--apply]
// --expect-asar 是装完之后核对的目标值；--expect-current-asar 是动手之前核对起点（给错就不停进程、不安装）。

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseUpgradeArgs, stopFilter, installerCommandLine, compareAsar, stopOutcome, preApplyGate, layoutVerdict, foldLayout } = require('./upgrade-plan.cjs');

const ERROR_MESSAGES = {
  unknown_argument: '未知参数；只支持 --setup / --target / --expect-asar / --expect-current-asar / --apply / --timeout-ms',
  missing_setup: '缺少 --setup <安装包 exe>',
  missing_target: '缺少 --target <安装目录>',
  setup_not_exe: '--setup 必须指向 .exe 安装包',
  setup_not_absolute: '--setup 必须是绝对路径',
  target_not_absolute: '--target 必须是绝对路径',
  invalid_expect_asar: '--expect-asar 必须是 64 位十六进制 sha256',
  invalid_expect_current_asar: '--expect-current-asar 必须是 64 位十六进制 sha256',
  invalid_timeout_ms: '--timeout-ms 必须是 10000~600000 之间的整数',
};

const GATE_MESSAGES = {
  missing_expectation: '要 --apply 就必须能确定期望值：给 --expect-asar，或让安装包旁边有 win-unpacked/resources/app.asar。这条在动手之前就拦下来。',
  current_asar_mismatch: '当前安装的 asar 与 --expect-current-asar 不符：这台机器不是你以为的那台/那个版本，没有停进程、没有安装。',
};

// 所有 PowerShell 调用只走这里：脚本一行传进去，超时与 stderr 原样带出来。
// 显式把控制台输出编码钉成 UTF-8，否则子进程里含中文的路径会按 OEM 代码页出来变成乱码。
function runPowerShell(script, timeoutMs) {
  const preamble = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', preamble + script], {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '', error: result.error };
}

// Get-Process 拿不到可执行路径，只有 Win32_Process.ExecutablePath 能按目录过滤。
function listProcesses(timeoutMs) {
  const script = '$ErrorActionPreference = "Stop"; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { [string]$_.ProcessId + [char]9 + $_.ExecutablePath }';
  const result = runPowerShell(script, timeoutMs);
  if (result.status !== 0) return { ok: false, items: [], stderr: result.stderr || String((result.error && result.error.message) || '') };
  const items = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const pid = Number(line.slice(0, tab));
    if (!Number.isInteger(pid) || pid <= 0) continue;
    items.push({ pid, path: line.slice(tab + 1) });
  }
  return { ok: true, items, stderr: result.stderr };
}

function stopProcesses(pids, timeoutMs) {
  if (pids.length === 0) return { ok: true, stopped: [], failures: [], stderr: '' };
  const script = [
    '$ErrorActionPreference = "Continue"',
    '$targets = @(' + pids.join(', ') + ')',
    'foreach ($procId in $targets) { try { Stop-Process -Id $procId -Force -ErrorAction Stop; Write-Output ("STOPPED " + $procId) } catch { Write-Output ("STOPFAIL " + $procId + " " + $_.Exception.Message) } }',
  ].join('; ');
  const result = runPowerShell(script, timeoutMs);
  const stopped = [];
  const failures = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith('STOPPED ')) {
      const pid = Number(line.slice('STOPPED '.length));
      if (Number.isInteger(pid) && pid > 0) stopped.push(pid);
    } else if (line.startsWith('STOPFAIL ')) {
      failures.push(line.slice('STOPFAIL '.length));
    }
  }
  return { ok: result.status === 0 && failures.length === 0, stopped, failures, stderr: result.stderr };
}

// Invoke-CimMethod 起的进程挂在 WMI 提供程序下，不会跟着当前 shell 的 job 对象一起被杀。
function runInstaller(commandLine, timeoutMs) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    "$cmd = '" + commandLine.replace(/'/g, "''") + "'",
    '$created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd }',
    'if ($created.ReturnValue -ne 0) { Write-Output ("CREATE_FAIL " + $created.ReturnValue); exit 1 }',
    '$installerPid = $created.ProcessId',
    '$deadline = (Get-Date).AddMilliseconds(' + timeoutMs + ')',
    'while ((Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500; if (-not (Get-CimInstance Win32_Process -Filter ("ProcessId=" + $installerPid) -ErrorAction SilentlyContinue)) { Write-Output ("EXITED " + $installerPid); exit 0 } }',
    'Write-Output ("TIMEOUT " + $installerPid)',
    'exit 2',
  ].join('; ');
  const result = runPowerShell(script, timeoutMs + 60000);
  const marker = result.stdout.trim();
  const stderr = result.stderr;
  if (marker.includes('EXITED')) return { ok: true, reason: 'exited', stdout: marker, stderr };
  if (marker.includes('TIMEOUT')) return { ok: false, reason: 'timeout', stdout: marker, stderr };
  if (marker.includes('CREATE_FAIL')) return { ok: false, reason: 'create_failed', stdout: marker, stderr };
  const detail = result.error ? String(result.error.message || result.error) : 'exit ' + result.status;
  return { ok: false, reason: detail, stdout: marker, stderr };
}

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function fileSha256(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}

// 期望值优先级：--expect-asar > 安装包同目录的 win-unpacked/resources/app.asar。
function resolveExpected(options) {
  if (options.expectAsar) return { hash: options.expectAsar, bytes: null, source: '--expect-asar' };
  const candidate = path.join(path.dirname(options.setup), 'win-unpacked', 'resources', 'app.asar');
  const bytes = fileSize(candidate);
  if (!bytes) return null;
  return { hash: fileSha256(candidate), bytes, source: candidate };
}

// 「装完」的下限不是 asar 对上：15 秒强杀的半装里 asar 完好、却缺 825 个 runtime 文件、
// 没有卸载器和卸载项（2026-10-21 实测）。这三样才是「装完了」的最小证据。
const LAYOUT_RUNTIME_PYTHON = path.join('resources', 'runtime', 'python.exe');

function inspectLayout(target) {
  let entries = [];
  try {
    entries = fs.readdirSync(target);
  } catch {
    entries = [];
  }
  const names = entries.map((name) => name.toLowerCase());
  const uninstaller = names.some((name) => name.startsWith('uninstall ') && name.endsWith('.exe'));
  const mainExe = names.some((name) => name.endsWith('.exe') && !name.startsWith('uninstall '));
  const runtimePython = fileSize(path.join(target, LAYOUT_RUNTIME_PYTHON)) > 0;
  const verdict = layoutVerdict({ uninstaller, mainExe, runtimePython });
  return { ok: verdict.ok, missing: verdict.missing, present: { uninstaller, mainExe, runtimePython }, entries: entries.length };
}

function inspectInstalled(target) {
  const asarPath = path.join(target, 'resources', 'app.asar');
  const bytes = fileSize(asarPath);
  return { asarPath, bytes, hash: bytes ? fileSha256(asarPath) : '' };
}

function judge(expected, installed) {
  return compareAsar({
    expected: expected ? expected.hash : '',
    actual: installed.hash,
    installedBytes: installed.bytes,
    packageBytes: expected ? expected.bytes : null,
  }).verdict;
}

function printPlan({ options, commandLine, victims, installed, expected, verdict, layout }) {
  const lines = [
    'PLAN 安装版升级（干跑：不杀进程、不安装、不改文件）',
    '  安装包     : ' + options.setup,
    '  目标目录   : ' + options.target,
    '  超时       : ' + options.timeoutMs + ' ms',
    '  待停进程   : ' + victims.length + ' 个',
  ];
  for (const item of victims) lines.push('    pid ' + item.pid + '  ' + item.path);
  lines.push('  命令行     : ' + commandLine);
  lines.push('  安装后校验 : ' + installed.asarPath);
  lines.push('  期望 sha256: ' + (expected ? expected.hash + '（来源 ' + expected.source + '）' : '（无，无法校验）'));
  lines.push('  当前 sha256: ' + (installed.hash || '（文件不存在）'));
  lines.push('  当前判定   : ' + verdict);
  lines.push('  安装完整性 : ' + (layout.ok ? '主程序 / 卸载器 / 引擎运行时都在' : '缺 ' + layout.missing.join(', ')));
  console.log(lines.join('\n'));
}

function main(argv) {
  const parsed = parseUpgradeArgs(argv);
  if (!parsed.ok) {
    console.error('错误：' + (ERROR_MESSAGES[parsed.error] || parsed.error));
    return 2;
  }
  const options = parsed.options;
  const startedAt = Date.now();
  const commandLine = installerCommandLine(options.setup, options.target);
  const matchesTarget = stopFilter(options.target);
  const listing = listProcesses(options.timeoutMs);
  if (!listing.ok) {
    console.error('错误：读取进程列表失败');
    if (listing.stderr) console.error(listing.stderr);
    return 1;
  }
  const victims = listing.items.filter((item) => matchesTarget(item.path));
  const expected = resolveExpected(options);
  let installed = inspectInstalled(options.target);
  let verdict = judge(expected, installed);
  let layout = inspectLayout(options.target);
  verdict = foldLayout(verdict, layout);

  // 真前置门：停在动手之前。--expect-asar 本身只能装完再核对，所以起点要另说一句。
  const gate = preApplyGate({
    apply: options.apply,
    expectedAvailable: Boolean(expected),
    expectCurrentAsar: options.expectCurrentAsar,
    installedHash: installed.hash,
  });
  if (!gate.ok) {
    console.error('错误：' + (GATE_MESSAGES[gate.error] || gate.error));
    if (gate.error === 'current_asar_mismatch') {
      console.error('  期望当前值: ' + options.expectCurrentAsar);
      console.error('  实际当前值: ' + (installed.hash || '（文件不存在）'));
    }
    console.log(JSON.stringify({
      ok: false,
      applied: false,
      blockedBy: gate.error,
      installedAsar: installed.asarPath,
      expectedAsar: expected ? expected.hash : '',
      elapsedMs: Date.now() - startedAt,
    }));
    return gate.error === 'missing_expectation' ? 2 : 1;
  }

  if (!options.apply) {
    printPlan({ options, commandLine, victims, installed, expected, verdict, layout });
    console.log('干跑结束：没有杀任何进程、没有安装、没有改动任何文件。');
    console.log(JSON.stringify({
      ok: true,
      applied: false,
      stopped: [],
      installedAsar: installed.asarPath,
      expectedAsar: expected ? expected.hash : '',
      verdict,
      layout: { ok: layout.ok, missing: layout.missing },
      elapsedMs: Date.now() - startedAt,
    }));
    return 0;
  }

  console.log('将停止 ' + victims.length + ' 个进程');
  const stopResult = stopProcesses(victims.map((item) => item.pid), options.timeoutMs);
  if (stopResult.stderr) console.error(stopResult.stderr);
  // 停止命令报错也要看结果：进程可能已经在自己退出，重新枚举一次才算数。
  const afterStop = listProcesses(options.timeoutMs);
  const remaining = afterStop.ok ? afterStop.items.filter((item) => matchesTarget(item.path)).map((item) => item.pid) : [];
  const stopState = stopOutcome({ victims: victims.map((item) => item.pid), stopped: stopResult.stopped, failures: stopResult.failures, remaining });
  if (stopState.stillRunning.length) console.error('错误：进程仍在运行（' + stopState.stillRunning.join(', ') + '）');
  for (const failure of stopResult.failures) console.error('停止失败：' + failure);
  console.log('已停止 ' + stopState.stopped.length + ' 个进程' + (stopState.toleratedFailures ? '（另有 ' + stopState.toleratedFailures + ' 个已在退出中）' : ''));
  console.log('执行安装命令：' + commandLine);
  const install = runInstaller(commandLine, options.timeoutMs);
  if (install.stdout) console.log(install.stdout);
  if (install.stderr) console.error(install.stderr);
  if (!install.ok) console.error('错误：安装进程未正常结束（' + install.reason + '）');
  installed = inspectInstalled(options.target);
  verdict = judge(expected, installed);
  layout = inspectLayout(options.target);
  verdict = foldLayout(verdict, layout);
  if (!layout.ok) {
    console.error('错误：安装目录不完整（缺 ' + layout.missing.join(', ') + '），asar 对上了也不算装好');
  }
  const ok = stopState.ok && install.ok && layout.ok && verdict === 'match';
  console.log(JSON.stringify({
    ok,
    applied: true,
    stopped: stopResult.stopped,
    installedAsar: installed.asarPath,
    expectedAsar: expected ? expected.hash : '',
    verdict,
    layout: { ok: layout.ok, missing: layout.missing, entries: layout.entries },
    elapsedMs: Date.now() - startedAt,
  }));
  return ok ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
