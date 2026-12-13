'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), { execFileSync } = require('node:child_process');

test('gate concurrency changes only the bounded runner option and cannot filter or skip the test set', () => {
  const helper = path.resolve(__dirname, '../scripts/check-workbench-processes.ps1').replace(/'/g, "''");
  const script = `. '${helper}'
$result = @{ default=@(Get-GateNodeTestArguments); serial=@(Get-GateNodeTestArguments -Concurrency 1); maximum=@(Get-GateNodeTestArguments -Concurrency 32) }
$result.rejected = @(foreach ($value in @(-1,33,'bad','1;Write-Host injected')) {
  try { $null=Get-GateNodeTestArguments -Concurrency $value; $false } catch { $true }
})
ConvertTo-Json -InputObject $result -Compress
`;
  const result = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }));
  assert.deepEqual(result.default, ['test']);
  assert.deepEqual(result.serial, ['test', '--', '--test-concurrency=1']);
  assert.deepEqual(result.maximum, ['test', '--', '--test-concurrency=32']);
  assert.deepEqual(result.rejected, [true, true, true, true]);
});

test('gate process classification blocks this checkout or unknown identities, not unrelated Electron applications', () => {
  const helper = path.resolve(__dirname, '../scripts/check-workbench-processes.ps1').replace(/'/g, "''");
  const script = `. '${helper}'
$root = 'D:\\project\\workbench'
$cases = @(
  @(),
  @([pscustomobject]@{ Path = 'D:\\project\\workbench\\node_modules\\electron\\dist\\electron.exe' }),
  @([pscustomobject]@{ Path = 'd:\\PROJECT\\WORKBENCH\\release\\electron.exe' }),
  @([pscustomobject]@{ Path = 'C:\\user\\widget\\electron.exe' }),
  @([pscustomobject]@{ Path = 'D:\\project\\workbench-other\\electron.exe' }),
  @([pscustomobject]@{ Path = $null }),
  @([pscustomobject]@{ Path = 'relative\\electron.exe' }),
  @([pscustomobject]@{ Path = 'C:\\user\\widget\\electron.exe' }, [pscustomobject]@{ Path = $null }),
  @([pscustomobject]@{ Path = 'D:\\project\\workbench\\node_modules\\..\\..\\electron.exe' }),
  @([pscustomobject]@{ Path = 'D:\\project\\workbench\\node_modules\\electron\\dist\\..\\electron.exe' })
)
$rows = foreach ($case in $cases) { Get-WorkbenchGateProcessState -RepoRoot $root -Processes $case }
ConvertTo-Json -InputObject @($rows) -Compress
`;
  const rows = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }));
  assert.deepEqual(rows.map(row => row.Busy), [false, true, true, false, false, true, true, true, false, true]);
  assert.deepEqual(rows[3], { Busy: false, WorkbenchCount: 0, UnrelatedCount: 1, UnknownCount: 0 });
  assert.deepEqual(rows[7], { Busy: true, WorkbenchCount: 0, UnrelatedCount: 1, UnknownCount: 1 });
});
