# Internal normal-mode worker. Launched by tracked recovery through WMI, outside the replay job.
param([string]$RepoRoot, [string]$RunId, [string]$Profile, [string]$Token)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'replay-launch-preflight.ps1')
. (Join-Path $PSScriptRoot 'replay-recovery.ps1')
$check = Test-ReplayLaunchParameters -Action restore -Profile $Profile -RunId $RunId -ReadyTimeoutSeconds 180
if (-not $check.ok -or -not $RunId -or $Token -cnotmatch '^[a-f0-9]{32}$') { exit 2 }
$RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
$cache = Join-Path $RepoRoot '.runtime-cache'
$journal = Join-Path $cache ('replay-' + $RunId + '.json')
$state = Get-Content -LiteralPath $journal -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not (Test-ReplayNormalLaunchPermit $state $RunId $Profile $RepoRoot $Token ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()))) { exit 3 }
$product = (Get-Content -LiteralPath (Join-Path $RepoRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).build.productName
$dataRoot = if ($Profile -eq 'isolated') { Join-Path (Split-Path -Parent $RepoRoot) 'WhaleBuddy-Isolated-Test-Profile-Baseline' } else { Join-Path $env:APPDATA 'qq-deepseek-desktop' }
$expectedEnv = Join-Path (Join-Path $dataRoot $product) 'settings\.env'
Assert-ReplayRecoveryState -State $state -Root $RepoRoot -Run $RunId -ProfileKind $Profile -ExpectedEnv $expectedEnv
if ($state.envRewrite -and $state.envRewrite.rewritten -and
  ((Get-ReplaySha256 $state.envRewrite.path) -cne $state.envRewrite.shaBefore -or (Get-ReplaySha256 $state.envRewrite.backup) -cne $state.envRewrite.shaBefore)) { exit 4 }
# Exactly one worker may start Electron. A failed/unknown launch is diagnosed, never blindly replayed.
$claim = [System.IO.File]::Open((Join-Path $cache ('replay-normal-' + $RunId + '.claim')), [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
$claim.Dispose()
$info = New-ReplayNormalStartInfo -Root $RepoRoot -ProfileKind $Profile
$latest = Get-Content -LiteralPath $journal -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not (Test-ReplayNormalLaunchPermit $latest $RunId $Profile $RepoRoot $Token ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()))) { exit 3 }
$proc = [System.Diagnostics.Process]::Start($info)
$identity = Get-ReplayProcessReceipt -ProcessId $proc.Id
$receipt = [ordered]@{ runId=$RunId; profile=$Profile; token=$Token; appPid=$proc.Id; identity=$identity }
[System.IO.File]::WriteAllText((Join-Path $cache ('replay-normal-' + $RunId + '.json')), ($receipt | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
