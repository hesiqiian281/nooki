<#
.SYNOPSIS
  为「日用 DSH」封签候选清场：把旧 run 记录与合成资料**移入归档**，不删除任何证据。
.DESCRIPTION
  封签候选的 Start-R47-Daily.ps1、integration 与 overlay 共 35 个源文件被 launch-pins.json
  哈希钉死，直接修改会让候选在启动时报「制品校验失败」。所以清场只能放在候选外面。
  本脚本只做两件事：移动 runs\<slot> 与（可选）synthetic-data 到带时间戳的归档目录。
.PARAMETER Slot
  create | reopen | failure | tool | tool-reopen | all。清 create 会连同 synthetic-data 一起归档，
  因为 verify.cjs:40 要求 synthetic-data 是干净的；其余槽位依赖 create 的产物，不能清数据。
.EXAMPLE
  pwsh -NoProfile -File scripts\reset-daily-verify.ps1 -Candidate <候选目录> -Slot create
#>
param(
    [Parameter(Mandatory = $true)][string]$Candidate,
    [ValidateSet('create', 'reopen', 'failure', 'tool', 'tool-reopen', 'all')][string]$Slot = 'all',
    [switch]$CheckOnly,
    [switch]$WhatIf
)
$ErrorActionPreference = 'Stop'

$root = $Candidate
if (!(Test-Path -LiteralPath $root)) { throw "候选目录不存在：$root" }
$root = (Get-Item -LiteralPath $root).FullName
$startScript = Join-Path $root 'Start-R47-Daily.ps1'
$pins = Join-Path $root 'launch-pins.json'
$runs = Join-Path $root 'runs'
$archive = Join-Path $root 'runs-archive'

foreach ($required in $startScript, $pins) {
    if (!(Test-Path -LiteralPath $required)) { throw "候选不完整，缺少 $required" }
}
# 新建的候选还没有 runs/：直接建出来（封签脚本自己也会建，但清场要先生效）。
if (!(Test-Path -LiteralPath $runs)) {
    if ($WhatIf) { Write-Output ("[whatif] 会创建 " + $runs) } else { $null = New-Item -ItemType Directory -Path $runs }
}

$slots = if ($Slot -eq 'all') { @('create', 'reopen', 'failure', 'tool', 'tool-reopen') } else { @($Slot) }
$resetData = ($Slot -eq 'create' -or $Slot -eq 'all')

if ($CheckOnly) {
    Write-Output ("RESET_CHECK_OK candidate=" + $root + " slots=" + ($slots -join ',') + " resetSyntheticData=" + $resetData)
    exit 0
}

if (!(Test-Path -LiteralPath $archive)) {
    if ($WhatIf) { Write-Output ("[whatif] 会创建 " + $archive) } else { $null = New-Item -ItemType Directory -Path $archive }
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$moved = @()
function Move-ToArchive([string]$source, [string]$label) {
    if (!(Test-Path -LiteralPath $source)) { return }
    $target = Join-Path $archive ($label + '-' + $stamp)
    $n = 1
    while (Test-Path -LiteralPath $target) { $n++; $target = Join-Path $archive ($label + '-' + $stamp + '-' + $n) }
    if ($WhatIf) {
        Write-Output ("[whatif] " + $source + " -> " + $target)
        return
    }
    # 只移动不删除：Move-Item 在同卷内是重命名，不复制不丢内容。
    Move-Item -LiteralPath $source -Destination $target
    Write-Output ("archived " + (Split-Path -Leaf $source) + " -> " + (Split-Path -Leaf $target))
    $script:moved += $target
}

# 封签脚本把 run 目录命名为 verify-<slot>（Start-R47-Daily.ps1: $fixture = "verify-$Verify"）。
foreach ($one in $slots) { Move-ToArchive (Join-Path $runs ('verify-' + $one)) ('verify-' + $one) }
if ($resetData) { Move-ToArchive (Join-Path $root 'synthetic-data') 'synthetic-data' }

if ($WhatIf) { exit 0 }
if ($moved.Count -eq 0) {
    Write-Output 'RESET_NOTHING_TO_ARCHIVE 槽位与合成资料都已是干净的。'
} else {
    Write-Output ("RESET_OK archived=" + $moved.Count)
}
if ($resetData) {
    Write-Output '下一步：pwsh -NoProfile -File scripts\run-daily-verify.ps1 -Candidate <候选目录> -Scenario create'
} else {
    Write-Output '合成资料保持不变（依赖 create 的产物）。'
}
