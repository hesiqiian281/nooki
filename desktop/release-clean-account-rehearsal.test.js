'use strict';

// 干净机往返演练脚本的静态守卫：这段 PowerShell 只在「另一个 Windows 账户」里跑得到，
// 回归链只能钉住它的形状（阶段顺序、判据 id、静默参数、纯 ASCII），跑不跑得通留给真机。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'rehearse-clean-account.ps1');
const source = fs.readFileSync(SCRIPT, 'utf8');
const bytes = fs.readFileSync(SCRIPT);

test('脚本是纯 ASCII 且没有 BOM：无 BOM 的 ps1 里塞中文会被 ANSI 解码吞掉下一行', () => {
  const nonAscii = [];
  for (let i = 0; i < bytes.length; i += 1) if (bytes[i] > 0x7f) nonAscii.push(i);
  assert.deepEqual(nonAscii.slice(0, 5), [], '发现非 ASCII 字节：' + nonAscii.length + ' 个');
  assert.notEqual(bytes[0], 0xef, '不要写 BOM：脚本靠纯 ASCII 保证任何代码页下都能解码');
});

test('脚本能被 PowerShell 解析（语法错误不会只在真机上才发现）', { skip: process.platform !== 'win32' }, () => {
  const probe = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    "[void][System.Management.Automation.Language.Parser]::ParseFile('" + SCRIPT.replace(/'/g, "''") + "', [ref]$null, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { $_.Message }; exit 1 } else { 'parsed' }",
  ], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(probe.status, 0, probe.stdout + probe.stderr);
});

test('七个安装判据一条不少', () => {
  for (const id of ['files', 'uninstaller', 'main_exe', 'runtime_python', 'asar', 'registry', 'shortcuts']) {
    assert.ok(source.includes("$prefix + '" + id + "'"), '缺少判据 ' + id);
  }
});

test('卸载后四个判据：目录没了、注册表项没了、快捷方式没了、用户数据一字节没动', () => {
  for (const id of ['install_dir_gone', 'registry_gone', 'shortcuts_gone', 'data_preserved']) {
    assert.ok(source.includes("'uninstall." + id + "'"), '缺少判据 ' + id);
  }
  assert.ok(source.includes('Compare-DataFingerprint -Before $Before -After $After'), '数据判据要走同一个比较函数');
});

test('数据指纹比较分三种情形：空目录不许默默算通过，基线缺失要算失败', () => {
  assert.match(source, /function Compare-DataFingerprint/);
  assert.ok(source.includes("detail = 'no_data_to_compare"), '两侧都没有内容要说清楚，不能靠空串相等混过去');
  assert.ok(source.includes("detail = 'baseline_missing"), 'before 为空而 after 有东西必须判失败');
  assert.ok(source.includes("Add-Check 'uninstall.data_preserved' $data.ok $data.detail"), '卸载判据要吃掉比较函数的三值结果');
  assert.ok(source.includes("Add-Check 'reinstall.data_kept' $dataKept.ok $dataKept.detail"), '重装判据同理');
});

test('重装后的数据基线取「卸载前那一刻」，不是安装前那个空指纹', () => {
  assert.ok(source.includes("Add-Check 'reinstall.data_kept'"), '缺少 reinstall.data_kept');
  assert.ok(source.includes('Compare-DataFingerprint -Before $dataBeforeUninstall -After $dataAfterReinstall'),
    'data_kept 必须与卸载前的指纹比：安装前数据目录还不存在（2026-10-23 真机报告 before= 为空就是栽在这）');
  assert.ok(!source.includes('($dataAfterReinstall.sha256 -eq $dataBefore.sha256)'), '别退回与 $dataBefore 直接比');
  const mainMark = '# ---------------------------------------------------------------- main';
  const mainAt = source.indexOf(mainMark);
  const baselineAt = source.indexOf('$dataBeforeUninstall = Get-DataFingerprint -Path $DataDir');
  assert.ok(mainAt > 0 && baselineAt > mainAt, '基线赋值要在 main 段里：进函数就成局部变量，出了作用域是空的');
  assert.ok(baselineAt < source.indexOf('$uninstall = Invoke-Uninstall'), '基线必须在卸载之前取（之后取就不是「卸载前的样子」了）');
});

test('安装走 NSIS 静默参数，且 /D= 是最后一个参数、不加引号', () => {
  assert.ok(source.includes("' /S /D='"), '安装命令必须带 /S /D=');
  assert.ok(source.includes('$windowsTarget = $Target.TrimEnd('));
  assert.ok(source.includes(String.raw`$quoted = if ($SetupPath -match '\s') { '"' + $SetupPath + '"' }`), '只有安装包路径按需加引号');
});

test('卸载走 /currentuser /S，卸载器从安装目录里找', () => {
  assert.ok(source.includes("' /currentuser /S'"));
  assert.ok(source.includes("if ($name -like 'Uninstall *.exe')"));
});

test('产品名从安装包文件名推出来，脚本里不写死中文', () => {
  assert.match(source, /\$m = \[regex\]::Match\(\$leaf, '\^\(\.\*\?\)\\s\+Setup\\s\+\\d\+\(\?:\\\.\\d\+\)\+\$'\)/);
  assert.ok(!source.includes('鲸鱼娘'));
});

test('安装/卸载都脱离进程 + 轮询，不在前台一直等', () => {
  assert.ok(source.includes('Start-Process -FilePath \'cmd.exe\''));
  assert.match(source, /function Wait-Until/);
  assert.match(source, /function Invoke-Install[\s\S]{0,400}?Wait-Until/);
  assert.match(source, /function Invoke-Uninstall[\s\S]{0,400}?Wait-Until/);
});

test('装完不是看到卸载器就收工：要等文件数连续两次不动', () => {
  assert.match(source, /if \(\$current -eq \$previous -and \$current -gt 0\) \{ \$stable\+\+ \}/);
  assert.match(source, /if \(\$stable -ge 2\) \{ break \}/);
});

test('安装目录已存在就直接拒绝（干净起点是前提），退出码 2', () => {
  const guard = source.indexOf("install dir already exists, this run needs a clean start");
  assert.ok(source.includes('Delete that folder, or pass a different -Dir'), '最常见的前置拒绝要直接给出两条出路');
  assert.ok(guard > 0, '缺少「目录已存在」的拒绝');
  assert.match(source, /function Fail-Usage[\s\S]{0,120}?exit 2/);
  assert.ok(source.indexOf('$Dir = [IO.Path]::GetFullPath($Dir)') < guard);
});

test('SelfTest 只读：它在动手之前退出，且不安装任何东西', () => {
  const selfTest = source.indexOf('if ($SelfTest) {');
  const installCall = source.indexOf('$install = Invoke-Install');
  assert.ok(selfTest > 0 && installCall > 0);
  assert.ok(selfTest < installCall, 'SelfTest 必须在第一次安装调用之前');
  const block = source.slice(selfTest, source.indexOf('\n}\n', selfTest));
  assert.ok(!block.includes('Invoke-Install'));
  assert.ok(!block.includes('Invoke-Uninstall'));
  assert.ok(block.includes('Test-InstallChecks'));
});

test('四阶段齐全且顺序固定：install -> launch -> uninstall -> reinstall', () => {
  const order = ['$install = Invoke-Install', '$launch = Invoke-LaunchProbe', '$uninstall = Invoke-Uninstall', '$again = Invoke-Install'];
  let cursor = -1;
  for (const needle of order) {
    const at = source.indexOf(needle);
    assert.ok(at > cursor, '阶段顺序被打乱：' + needle);
    cursor = at;
  }
});

test('JSON 证据写到文件且不带 BOM，字段够复盘', () => {
  assert.ok(source.includes('New-Object Text.UTF8Encoding($false)'), 'JSON 不带 BOM');
  for (const field of ['phases = ', 'checks = ', 'failed = ', 'setupSha256 = ', 'expectedAsar = ']) {
    assert.ok(source.includes(field), '缺少字段 ' + field);
  }
  assert.ok(source.includes('ConvertTo-Json -Depth 8'));
});

test('退出码语义：全过 0，有失败 1，用法错 2', () => {
  assert.ok(source.includes('if ($failed.Count -gt 0) { exit 1 }'));
  assert.match(source, /exit 1 \}\s*\nexit 0/);
});
