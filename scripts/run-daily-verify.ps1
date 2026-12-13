<#
.SYNOPSIS
  一条命令跑完「日用 DSH」封签候选的离线验收：清场 -> 调封签脚本 -> 读证据给结论。
.DESCRIPTION
  只调用候选自己的 Start-R47-Daily.ps1 -Verify，不修改候选任何文件（那 35 个源文件被 launch-pins.json 钉死）。
  每次运行都会先把目标槽位归档，所以同一条命令可以反复跑，这正是 2026-11-20 之前做不到的事。
.PARAMETER Scenario
  create | reopen | create+reopen。create 会同时归档 synthetic-data；reopen 保留它（依赖 create 的会话）。
.EXAMPLE
  pwsh -NoProfile -File scripts\run-daily-verify.ps1 -Candidate D:\...\.runtime-cache\r47-dsh-daily-turns-plugin-status-20261120 -Scenario create
#>
param(
    [Parameter(Mandatory = $true)][string]$Candidate,
    [ValidateSet('create', 'reopen', 'create+reopen')][string]$Scenario = 'create',
    [switch]$NoReset,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'

if ($PSVersionTable.PSVersion.Major -lt 7) { throw '请使用普通非管理员 PowerShell 7。' }
$root = (Resolve-Path -LiteralPath $Candidate).Path
$startScript = Join-Path $root 'Start-R47-Daily.ps1'
$resetScript = Join-Path $PSScriptRoot 'reset-daily-verify.ps1'
foreach ($required in $startScript, $resetScript) {
    if (!(Test-Path -LiteralPath $required)) { throw "缺少 $required" }
}

$plan = if ($Scenario -eq 'create+reopen') { @('create', 'reopen') } else { @($Scenario) }

if ($CheckOnly) {
    & $resetScript -Candidate $root -Slot 'all' -CheckOnly
    Write-Output ("RUN_CHECK_OK candidate=" + $root + " plan=" + ($plan -join '+'))
    exit 0
}

function Show-Result([string]$slot) {
    # 封签脚本的 run 目录是 runs\verify-<slot>。
    $file = Join-Path $root ('runs\verify-' + $slot + '\app-result.json')
    if (!(Test-Path -LiteralPath $file)) { Write-Host ("RESULT_MISSING " + $slot); return $false }
    $r = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    $v = $r.verification
    $pluginRows = if ($null -ne $v.nativeHostPluginRows) { $v.nativeHostPluginRows } else { 'n/a' }
    # Write-Host：函数返回值要留给调用方的 [bool]，结论行不能被一起捕获。
    Write-Host ("RESULT " + $slot + " passed=" + $r.passed + " cleanupConfirmed=" + $r.cleanupConfirmed +
        " ownedStarts=" + $r.ownedStarts + " visible=" + $r.visible + " focus=" + $r.focus +
        " nativeHostPluginRows=" + $pluginRows)
    if ($r.firstFailure) { Write-Host ("FIRST_FAILURE " + ($r.firstFailure | ConvertTo-Json -Compress -Depth 6)) }
    return [bool]$r.passed
}

foreach ($slot in $plan) {
    if (!$NoReset) {
        $resetSlot = $slot
        & $resetScript -Candidate $root -Slot $resetSlot
    }
    $code = $null
    & $startScript -Verify $slot
    $code = $LASTEXITCODE
    $passed = Show-Result $slot
    if ($code -ne 0 -or !$passed) {
        Write-Output ("DAILY_VERIFY_FAILED slot=" + $slot + " exit=" + $code)
        exit 1
    }
}
Write-Output ("DAILY_VERIFY_OK " + ($plan -join '+'))
