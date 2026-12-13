<#
Clean-account rehearsal for the installer: install -> verify -> (launch) -> uninstall -> verify -> reinstall.
Deliberately pure ASCII: a BOM-less .ps1 containing non-ASCII text is decoded as ANSI by PowerShell 5.1 and
can swallow the following line entirely (2026-10-21 incident in check-all.ps1). The product name is derived
from the setup file name instead of being written here.

Usage:
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rehearse-clean-account.ps1 -Setup 'C:\Users\Public\setup.exe' -Dir 'C:\Users\whaletest\Apps\whale' -Json "$env:TEMP\roundtrip.json"

Exit codes: 0 every check passed, 1 at least one check failed, 2 usage error or precondition refused.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$Dir,
  [string]$DataDir = (Join-Path $env:APPDATA 'qq-deepseek-desktop'),
  [string]$Json = '',
  [string]$ExpectAsar = '',
  [switch]$SkipLaunch,
  [switch]$SelfTest,
  [int]$InstallTimeoutSec = 420,
  [int]$UninstallTimeoutSec = 180,
  [int]$LaunchTimeoutSec = 90
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$script:Checks = New-Object System.Collections.ArrayList
$script:Phases = New-Object System.Collections.ArrayList

function Add-Check {
  param([string]$Id, [bool]$Ok, [string]$Detail)
  $script:Checks.Add([pscustomobject]@{ id = $Id; ok = $Ok; detail = $Detail }) | Out-Null
  $mark = if ($Ok) { 'ok  ' } else { 'FAIL' }
  Write-Host ('  [' + $mark + '] ' + $Id + '  ' + $Detail)
}

function Add-Phase {
  param([string]$Name, [bool]$Ok, [int]$ElapsedMs, [string]$Detail)
  $script:Phases.Add([pscustomobject]@{ name = $Name; ok = $Ok; elapsedMs = $ElapsedMs; detail = $Detail }) | Out-Null
  Write-Host ('-- phase ' + $Name + ' ok=' + $Ok + ' elapsedMs=' + $ElapsedMs + ' ' + $Detail)
}

function Fail-Usage {
  param([string]$Message)
  Write-Host ('usage error: ' + $Message)
  exit 2
}

function Get-ProductName {
  param([string]$SetupPath)
  $leaf = [IO.Path]::GetFileNameWithoutExtension($SetupPath)
  $m = [regex]::Match($leaf, '^(.*?)\s+Setup\s+\d+(?:\.\d+)+$')
  if ($m.Success) { return $m.Groups[1].Value }
  return $leaf
}

function Get-ChildNames {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return @() }
  return @(Get-ChildItem -LiteralPath $Path -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
}

function Find-Uninstaller {
  param([string]$Path)
  $names = Get-ChildNames -Path $Path
  foreach ($name in $names) {
    if ($name -like 'Uninstall *.exe') { return (Join-Path $Path $name) }
  }
  return ''
}

function Find-MainExe {
  param([string]$Path)
  $names = Get-ChildNames -Path $Path
  foreach ($name in $names) {
    if ($name -like '*.exe' -and $name -notlike 'Uninstall *') { return (Join-Path $Path $name) }
  }
  return ''
}

function Get-FileCount {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return 0 }
  return @(Get-ChildItem -LiteralPath $Path -Recurse -Force -File -ErrorAction SilentlyContinue).Count
}

function Get-FileSha256 {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return "" }
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Get-RegistryEntry {
  param([string]$InstallDir)
  $root = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
  if (-not (Test-Path $root)) { return $null }
  $needle = $InstallDir.TrimEnd('\')
  foreach ($key in Get-ChildItem $root -ErrorAction SilentlyContinue) {
    $item = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
    if (-not $item) { continue }
    $value = [string]$item.UninstallString
    if ($value -and $value.IndexOf($needle, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      return [pscustomobject]@{
        key = $key.PSChildName
        displayName = [string]$item.DisplayName
        displayVersion = [string]$item.DisplayVersion
        uninstallString = $value
      }
    }
  }
  return $null
}

function Get-ShortcutState {
  param([string]$Product)
  $desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) ($Product + '.lnk')
  $programs = Join-Path ([Environment]::GetFolderPath('Programs')) ($Product + '.lnk')
  return [pscustomobject]@{
    desktop = (Test-Path -LiteralPath $desktop -PathType Leaf)
    startMenu = (Test-Path -LiteralPath $programs -PathType Leaf)
    desktopPath = $desktop
    startMenuPath = $programs
  }
}

function Get-DataFingerprint {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
    return [pscustomobject]@{ exists = $false; files = 0; bytes = 0; sha256 = '' }
  }
  $files = @(Get-ChildItem -LiteralPath $Path -Recurse -Force -File -ErrorAction SilentlyContinue | Sort-Object FullName)
  $lines = New-Object System.Collections.ArrayList
  $bytes = 0
  foreach ($file in $files) {
    $relative = $file.FullName.Substring($Path.Length).TrimStart('\')
    $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $bytes += $file.Length
    $lines.Add($relative + '|' + $file.Length + '|' + $hash) | Out-Null
  }
  $joined = [string]::Join([string][char]10, $lines.ToArray())
  $digest = ''
  if ($joined.Length -gt 0) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
      $digest = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($joined)))).Replace('-', '').ToLowerInvariant()
    } finally {
      $sha.Dispose()
    }
  }
  return [pscustomobject]@{ exists = $true; files = $files.Count; bytes = $bytes; sha256 = $digest }
}

function Compare-DataFingerprint {
  param($Before, $After)
  if ($Before.sha256 -eq '' -and $After.sha256 -eq '') {
    return [pscustomobject]@{ ok = $true; detail = 'no_data_to_compare (the data folder had no files before or after; run without -SkipLaunch on a clean account to exercise this)' }
  }
  if ($Before.sha256 -eq '') {
    return [pscustomobject]@{ ok = $false; detail = 'baseline_missing before=' + $Before.files + '/' + $Before.bytes + ' after=' + $After.files + '/' + $After.bytes + '/' + $After.sha256 }
  }
  $same = ($Before.sha256 -eq $After.sha256) -and ($Before.files -eq $After.files) -and ($Before.bytes -eq $After.bytes)
  return [pscustomobject]@{ ok = $same; detail = 'before=' + $Before.files + '/' + $Before.bytes + '/' + $Before.sha256 + ' after=' + $After.files + '/' + $After.bytes + '/' + $After.sha256 }
}

function Get-LayoutSnapshot {
  param([string]$Path, [string]$Product)
  $uninstaller = Find-Uninstaller -Path $Path
  $mainExe = Find-MainExe -Path $Path
  $runtimePython = Join-Path $Path 'resources\runtime\python.exe'
  $runtimeBytes = 0
  if (Test-Path -LiteralPath $runtimePython -PathType Leaf) { $runtimeBytes = (Get-Item -LiteralPath $runtimePython).Length }
  return [pscustomobject]@{
    installDir = $Path
    exists = (Test-Path -LiteralPath $Path -PathType Container)
    fileCount = (Get-FileCount -Path $Path)
    uninstaller = $uninstaller
    mainExe = $mainExe
    runtimePython = $runtimePython
    runtimeBytes = $runtimeBytes
    asarSha256 = (Get-FileSha256 -Path (Join-Path $Path 'resources\app.asar'))
    registry = (Get-RegistryEntry -InstallDir $Path)
    shortcuts = (Get-ShortcutState -Product $Product)
  }
}

function Test-PortListening {
  param([int]$Port)
  try {
    $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop
    return ($null -ne $listener)
  } catch {
    return $false
  }
}

function Wait-Until {
  param([scriptblock]$Condition, [int]$TimeoutSec, [int]$IntervalMs = 1000)
  $start = Get-Date
  $deadline = $start.AddSeconds($TimeoutSec)
  $polls = 0
  while ((Get-Date) -lt $deadline) {
    $polls++
    if (& $Condition) {
      return [pscustomobject]@{ ok = $true; elapsedMs = [int]((Get-Date) - $start).TotalMilliseconds; polls = $polls }
    }
    Start-Sleep -Milliseconds $IntervalMs
  }
  return [pscustomobject]@{ ok = $false; elapsedMs = [int]((Get-Date) - $start).TotalMilliseconds; polls = $polls }
}

function Start-Detached {
  param([string]$ArgumentList)
  # NSIS copies itself into %TEMP% and the launcher returns at once, so waiting on it proves nothing.
  # Poll the filesystem instead (2026-10-21: a foreground wait on this installer hung a 300s tool call).
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', $ArgumentList -WindowStyle Hidden | Out-Null
}

function Invoke-Install {
  param([string]$SetupPath, [string]$Target, [int]$TimeoutSec)
  $windowsTarget = $Target.TrimEnd('\')
  $quoted = if ($SetupPath -match '\s') { '"' + $SetupPath + '"' } else { $SetupPath }
  $commandLine = $quoted + ' /S /D=' + $windowsTarget
  $start = Get-Date
  Start-Detached -ArgumentList $commandLine
  $wait = Wait-Until -TimeoutSec $TimeoutSec -Condition {
    (Find-Uninstaller -Path $Target) -ne ""
  }
  if (-not $wait.ok) {
    return [pscustomobject]@{ ok = $false; elapsedMs = $wait.elapsedMs; polls = $wait.polls; commandLine = $commandLine }
  }
  # The uninstaller lands before the last files do, so wait until the file count stops moving.
  $previous = -1
  $stable = 0
  while (((Get-Date) - $start).TotalSeconds -lt $TimeoutSec) {
    $current = Get-FileCount -Path $Target
    if ($current -eq $previous -and $current -gt 0) { $stable++ } else { $stable = 0 }
    if ($stable -ge 2) { break }
    $previous = $current
    Start-Sleep -Milliseconds 1500
  }
  return [pscustomobject]@{
    ok = $true
    elapsedMs = [int]((Get-Date) - $start).TotalMilliseconds
    polls = $wait.polls
    commandLine = $commandLine
  }
}

function Invoke-Uninstall {
  param([string]$UninstallerPath, [int]$TimeoutSec)
  $quoted = '"' + $UninstallerPath + '"'
  $start = Get-Date
  Start-Detached -ArgumentList ($quoted + ' /currentuser /S')
  $wait = Wait-Until -TimeoutSec $TimeoutSec -IntervalMs 1500 -Condition {
    -not (Test-Path -LiteralPath $Dir -PathType Container)
  }
  return [pscustomobject]@{ ok = $wait.ok; elapsedMs = [int]((Get-Date) - $start).TotalMilliseconds; polls = $wait.polls }
}

function Invoke-LaunchProbe {
  param([string]$MainExePath, [int]$TimeoutSec)
  $start = Get-Date
  Start-Process -FilePath $MainExePath -WindowStyle Minimized | Out-Null
  $wait = Wait-Until -TimeoutSec $TimeoutSec -IntervalMs 1000 -Condition { Test-PortListening -Port 18181 }
  $root = [IO.Path]::GetDirectoryName($MainExePath)
  $processes = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -and $_.Path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) } catch { $false }
  })
  return [pscustomobject]@{
    ok = $wait.ok
    elapsedMs = [int]((Get-Date) - $start).TotalMilliseconds
    listens = $wait.ok
    processes = $processes.Count
    dataDirExists = (Test-Path -LiteralPath $DataDir -PathType Container)
  }
}

function Stop-LaunchProbe {
  param([string]$InstallDir)
  foreach ($process in @(Get-Process -ErrorAction SilentlyContinue)) {
    try {
      if ($process.Path -and $process.Path.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase)) {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
      }
    } catch {
    }
  }
  $stopped = Wait-Until -TimeoutSec 30 -IntervalMs 500 -Condition { -not (Test-PortListening -Port 18181) }
  return [pscustomobject]@{ ok = $stopped.ok; elapsedMs = $stopped.elapsedMs }
}

function Test-InstallChecks {
  param($Snapshot, [string]$ExpectedAsar, [string]$Label)
  $prefix = $Label + '.'
  Add-Check ($prefix + 'files') ($Snapshot.fileCount -ge 1000) ('fileCount=' + $Snapshot.fileCount)
  Add-Check ($prefix + 'uninstaller') ($Snapshot.uninstaller -ne '') ('uninstaller=' + $Snapshot.uninstaller)
  Add-Check ($prefix + 'main_exe') ($Snapshot.mainExe -ne '') ('mainExe=' + $Snapshot.mainExe)
  Add-Check ($prefix + 'runtime_python') ($Snapshot.runtimeBytes -gt 0) ('runtimeBytes=' + $Snapshot.runtimeBytes)
  if ($ExpectedAsar -ne '') {
    Add-Check ($prefix + 'asar') ($Snapshot.asarSha256 -eq $ExpectedAsar.ToLowerInvariant()) ('asar=' + $Snapshot.asarSha256 + ' expected=' + $ExpectedAsar.ToLowerInvariant())
  } else {
    Add-Check ($prefix + 'asar') ($Snapshot.asarSha256.Length -eq 64) ('asar=' + $Snapshot.asarSha256 + ' (no expected hash supplied)')
  }
  $registryOk = $null -ne $Snapshot.registry
  $registryDetail = 'none'
  if ($registryOk) { $registryDetail = $Snapshot.registry.key + ' version=' + $Snapshot.registry.displayVersion }
  Add-Check ($prefix + 'registry') $registryOk $registryDetail
  $shortcutOk = $Snapshot.shortcuts.desktop -and $Snapshot.shortcuts.startMenu
  Add-Check ($prefix + 'shortcuts') $shortcutOk ('desktop=' + $Snapshot.shortcuts.desktop + ' startMenu=' + $Snapshot.shortcuts.startMenu)
}

function Test-UninstallChecks {
  param($Snapshot, $Before, $After)
  Add-Check 'uninstall.install_dir_gone' (-not $Snapshot.exists) ('exists=' + $Snapshot.exists)
  Add-Check 'uninstall.registry_gone' ($null -eq $Snapshot.registry) ('registry=' + $(if ($Snapshot.registry) { $Snapshot.registry.key } else { 'none' }))
  Add-Check 'uninstall.shortcuts_gone' ((-not $Snapshot.shortcuts.desktop) -and (-not $Snapshot.shortcuts.startMenu)) ('desktop=' + $Snapshot.shortcuts.desktop + ' startMenu=' + $Snapshot.shortcuts.startMenu)
  $data = Compare-DataFingerprint -Before $Before -After $After
  Add-Check 'uninstall.data_preserved' $data.ok $data.detail
}

# ---------------------------------------------------------------- main

if (-not (Test-Path -LiteralPath $Setup -PathType Leaf)) { Fail-Usage ('setup not found: ' + $Setup) }
if ($SelfTest) {
  # Read-only smoke of every probe used by the phases: run it on a machine that already has an install
  # to prove the checks bind to the right files, registry key and shortcuts without touching anything.
  $probeProduct = Get-ProductName -SetupPath $Setup
  $probeSnapshot = Get-LayoutSnapshot -Path $Dir -Product $probeProduct
  Test-InstallChecks -Snapshot $probeSnapshot -ExpectedAsar $ExpectAsar -Label 'selftest'
  $probeData = Get-DataFingerprint -Path $DataDir
  Write-Host ('  data: files=' + $probeData.files + ' bytes=' + $probeData.bytes + ' sha256=' + $probeData.sha256)
  Write-Host ('  port 18181 listening=' + (Test-PortListening -Port 18181))
  $failedProbe = @($script:Checks | Where-Object { -not $_.ok })
  if ($failedProbe.Count -gt 0) { exit 1 }
  exit 0
}
$Setup = (Resolve-Path -LiteralPath $Setup).Path
if (-not [IO.Path]::IsPathRooted($Dir)) { Fail-Usage ('-Dir must be an absolute path: ' + $Dir) }
$Dir = [IO.Path]::GetFullPath($Dir).TrimEnd('\')
if (Test-Path -LiteralPath $Dir) { Fail-Usage ('install dir already exists, this run needs a clean start: ' + $Dir + '. Delete that folder, or pass a different -Dir (rehearse-3-expectasar.cmd picks a free whaleN automatically).') }

$product = Get-ProductName -SetupPath $Setup
Write-Host ('=== rehearsal ' + $product + ' ===')
Write-Host ('  setup     : ' + $Setup)
Write-Host ('  installDir: ' + $Dir)
Write-Host ('  dataDir   : ' + $DataDir)
Write-Host ('  launch    : ' + (-not $SkipLaunch))

$expectedAsar = $ExpectAsar
if ($expectedAsar -eq '') {
  $sibling = Join-Path (Split-Path -Parent $Setup) 'win-unpacked\resources\app.asar'
  if (Test-Path -LiteralPath $sibling -PathType Leaf) {
    $expectedAsar = (Get-FileHash -LiteralPath $sibling -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Host ('  asar from win-unpacked sibling: ' + $expectedAsar)
  }
}

$dataBefore = Get-DataFingerprint -Path $DataDir
Write-Host ('  data before: files=' + $dataBefore.files + ' bytes=' + $dataBefore.bytes)

Write-Host '--- install ---'
$install = Invoke-Install -SetupPath $Setup -Target $Dir -TimeoutSec $InstallTimeoutSec
Add-Phase 'install' $install.ok $install.elapsedMs $install.commandLine
if (-not $install.ok) {
  Add-Check 'install.completed' $false 'installer never produced an uninstaller within the timeout'
  Write-Host 'install did not finish; stopping here so the directory can be inspected.'
} else {
  Add-Check 'install.completed' $true ('polls=' + $install.polls)
  $afterInstall = Get-LayoutSnapshot -Path $Dir -Product $product
  Test-InstallChecks -Snapshot $afterInstall -ExpectedAsar $expectedAsar -Label 'install'
}

if ($install.ok -and -not $SkipLaunch) {
  Write-Host '--- launch ---'
  $launch = Invoke-LaunchProbe -MainExePath (Find-MainExe -Path $Dir) -TimeoutSec $LaunchTimeoutSec
  Add-Phase 'launch' $launch.ok $launch.elapsedMs ('processes=' + $launch.processes)
  Add-Check 'launch.engine_listening' $launch.listens 'port 18181'
  Add-Check 'launch.data_dir_created' $launch.dataDirExists $DataDir
  $stop = Stop-LaunchProbe -InstallDir $Dir
  Add-Phase 'launch.stop' $stop.ok $stop.elapsedMs 'port released'
  $dataInUse = Get-DataFingerprint -Path $DataDir
  Write-Host ('  data after launch: files=' + $dataInUse.files + ' bytes=' + $dataInUse.bytes)
}

if ($install.ok) {
  Write-Host '--- uninstall ---'
  $dataBeforeUninstall = Get-DataFingerprint -Path $DataDir
  $uninstaller = Find-Uninstaller -Path $Dir
  if ($uninstaller -eq '') {
    Add-Check 'uninstall.started' $false 'no uninstaller found in the install dir'
    Add-Phase 'uninstall' $false 0 'uninstaller missing'
  } else {
    $uninstall = Invoke-Uninstall -UninstallerPath $uninstaller -TimeoutSec $UninstallTimeoutSec
    Add-Phase 'uninstall' $uninstall.ok $uninstall.elapsedMs $uninstaller
    $snapshot = Get-LayoutSnapshot -Path $Dir -Product $product
    $dataAfter = Get-DataFingerprint -Path $DataDir
    Test-UninstallChecks -Snapshot $snapshot -Before $dataBeforeUninstall -After $dataAfter
  }
}

if ($install.ok) {
  Write-Host '--- reinstall ---'
  $again = Invoke-Install -SetupPath $Setup -Target $Dir -TimeoutSec $InstallTimeoutSec
  Add-Phase 'reinstall' $again.ok $again.elapsedMs $again.commandLine
  Add-Check 'reinstall.completed' $again.ok ('polls=' + $again.polls)
  if ($again.ok) {
    $afterReinstall = Get-LayoutSnapshot -Path $Dir -Product $product
    Test-InstallChecks -Snapshot $afterReinstall -ExpectedAsar $expectedAsar -Label 'reinstall'
    $dataAfterReinstall = Get-DataFingerprint -Path $DataDir
    $dataKept = Compare-DataFingerprint -Before $dataBeforeUninstall -After $dataAfterReinstall
    Add-Check 'reinstall.data_kept' $dataKept.ok $dataKept.detail
  }
}

$failed = @($script:Checks | Where-Object { -not $_.ok })
$verdict = [pscustomobject]@{
  ok = ($failed.Count -eq 0)
  product = $product
  setup = $Setup
  setupSha256 = (Get-FileSha256 -Path $Setup)
  installDir = $Dir
  dataDir = $DataDir
  expectedAsar = $expectedAsar
  checkedAt = (Get-Date).ToString('o')
  phases = $script:Phases.ToArray()
  checks = $script:Checks.ToArray()
  failed = @($failed | ForEach-Object { $_.id })
}

Write-Host '--- verdict ---'
Write-Host ('  checks: ' + $script:Checks.Count + ' total, ' + $failed.Count + ' failed')
foreach ($item in $failed) { Write-Host ('  FAILED ' + $item.id + '  ' + $item.detail) }

$jsonText = $verdict | ConvertTo-Json -Depth 8
if ($Json -ne '') {
  $parent = Split-Path -Parent $Json
  if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  [IO.File]::WriteAllText($Json, $jsonText, (New-Object Text.UTF8Encoding($false)))
  Write-Host ('  json: ' + $Json)
}
Write-Host $jsonText

if ($failed.Count -gt 0) { exit 1 }
exit 0
