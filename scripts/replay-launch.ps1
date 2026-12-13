# Replay harness launcher. ASCII-only source on purpose: PowerShell 5.1 reads BOM-less
# files as ANSI, so every non-ASCII value (product folder, dialog titles) is passed in
# from the Node orchestrator or derived from package.json at runtime.
param(
  [string]$Action = 'start',
  [string]$RepoRoot = '',
  [int]$DebugPort = 0,
  [int]$MainInspectPort = 0,
  [int]$StubPort = 0,
  [string]$Profile = 'isolated',
  [string]$RunId = '',
  [string]$StatePath = '',
  [int]$ReadyTimeoutSeconds = 180,
  [switch]$StopExisting,
  [switch]$RelaunchNormal,
  [switch]$KeepApp
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'replay-launch-preflight.ps1')
. (Join-Path $PSScriptRoot 'replay-recovery.ps1')
$parameterCheck = Test-ReplayLaunchParameters -Action $Action -DebugPort $DebugPort -StubPort $StubPort `
  -MainInspectPort $MainInspectPort -Profile $Profile -RunId $RunId -ReadyTimeoutSeconds $ReadyTimeoutSeconds `
  -EnginePortOverride $env:WHALE_ENGINE_PORT
if (-not $parameterCheck.ok) { Write-Output ($parameterCheck | ConvertTo-Json -Compress); exit 2 }
$enginePort = 18181   # desktop/main.js:230 PORT -- the managed Python backend always binds here.
if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
$RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
$runtimeCache = Join-Path $RepoRoot '.runtime-cache'
if (-not (Test-Path -LiteralPath $runtimeCache)) { New-Item -ItemType Directory -Path $runtimeCache | Out-Null }

function Get-ProductName {
  $manifest = Get-Content -LiteralPath (Join-Path $RepoRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  return [string]$manifest.build.productName
}
function Get-UserDataRoot {
  param([string]$ProfileKind)
  if ($ProfileKind -eq 'isolated') {
    return (Join-Path (Split-Path -Parent $RepoRoot) 'WhaleBuddy-Isolated-Test-Profile-Baseline')
  }
  return (Join-Path $env:APPDATA 'qq-deepseek-desktop')
}
function Get-AppDataDir {
  param([string]$UserDataRoot)
  return (Join-Path $UserDataRoot (Get-ProductName))
}
function Get-RepoProcesses {
  # Exact-path match: only this checkout's Electron and the engine it spawned.
  $electronPath = (Join-Path $RepoRoot 'node_modules\electron\dist\electron.exe').ToLowerInvariant()
  $engineScript = (Join-Path $RepoRoot 'engine\bot.py').ToLowerInvariant()
  $rows = @()
  foreach ($row in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
    $path = ''
    if ($row.ExecutablePath) { $path = ([string]$row.ExecutablePath).ToLowerInvariant() }
    $cmd = ''
    if ($row.CommandLine) { $cmd = ([string]$row.CommandLine).ToLowerInvariant() }
    if ($path -eq $electronPath) { $rows += [pscustomobject]@{ Id = [int]$row.ProcessId; Kind = 'electron' } }
    elseif ($row.Name -eq 'python.exe' -and $cmd.Contains($engineScript)) { $rows += [pscustomobject]@{ Id = [int]$row.ProcessId; Kind = 'engine' } }
  }
  return @($rows)
}
function Test-EngineListening {
  $conn = @(Get-NetTCPConnection -LocalPort $enginePort -State Listen -ErrorAction SilentlyContinue)
  return ($conn.Count -gt 0)
}
function Get-EngineListenerPid {
  $conn = @(Get-NetTCPConnection -LocalPort $enginePort -State Listen -ErrorAction SilentlyContinue)
  if ($conn.Count -eq 0) { return 0 }
  return [int]($conn[0].OwningProcess)
}
function Stop-RepoProcesses {
  $targets = @(Get-RepoProcesses)
  $listenerPid = Get-EngineListenerPid
  if ($listenerPid -ne 0 -and -not ($targets | Where-Object { $_.Id -eq $listenerPid })) {
    throw 'foreign_engine_listener: refusing to stop a process based only on port 18181.'
  }
  $stopped = @()
  foreach ($target in $targets) {
    try { Stop-Process -Id $target.Id -Force -ErrorAction Stop; $stopped += ($target.Kind + ':' + $target.Id) } catch { }
  }
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline) {
    if (-not (Test-EngineListening) -and @(Get-RepoProcesses).Count -eq 0) { break }
    Start-Sleep -Milliseconds 250
  }
  return @($stopped)
}
function New-FreePort {
  $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = $listener.LocalEndpoint.Port
  $listener.Stop()
  return $port
}
function Get-ReplayDebugPort {
  # A free ephemeral port can equal a supplied stub/inspector port which is not listening yet.
  # Allocate before Stop-RepoProcesses or .env writes, with a bounded collision retry.
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    $candidate = New-FreePort
    if ($candidate -notin @($enginePort, $StubPort, $MainInspectPort)) { return $candidate }
  }
  throw 'Cannot allocate a distinct CDP port; no app has been stopped.'
}
function Test-ReplayDebugPortAvailable {
  param([int]$Port)
  $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
  try { $listener.Start(); return $true }
  catch { return $false }
  finally { $listener.Stop() }
}
function Get-Sha256 {
  param([string]$Path)
  return Get-ReplaySha256 -Path $Path
}
function Update-EnvFileForStub {
  # The engine reloads its .env with override=True (engine/core/config.py:14-27), so any
  # provider key already on disk defeats environment injection. Rewrite only those keys and
  # keep a byte-exact backup for restoration.
  param([string]$EnvFile, [string]$StubBaseUrl, [string]$BackupDir, [int]$Port)
  $evidence = [ordered]@{ path = $EnvFile; exists = (Test-Path -LiteralPath $EnvFile -PathType Leaf)
    conflictedKeys = @(); backup = ''; shaBefore = ''; shaAfter = ''; rewritten = $false }
  if (-not $evidence.exists) { return $evidence }
  $evidence.shaBefore = Get-Sha256 $EnvFile
  $lines = @(Get-Content -LiteralPath $EnvFile -Encoding UTF8)
  $conflicted = @()
  foreach ($line in $lines) {
    if ($line -match '^\s*(DEEPSEEK_BASE_URL|LLM_BASE_URL|LLM_PROVIDER)\s*=') { $conflicted += $Matches[1] }
  }
  if ($conflicted.Count -eq 0) { return $evidence }
  $evidence.conflictedKeys = $conflicted
  New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
  $backup = Join-Path $BackupDir '.env'
  Copy-Item -LiteralPath $EnvFile -Destination $backup -Force
  $evidence.backup = $backup
  $replaced = @()
  foreach ($line in $lines) {
    if ($line -match '^\s*LLM_PROVIDER\s*=') { $replaced += 'LLM_PROVIDER=' ; continue }
    if ($line -match '^\s*(DEEPSEEK_BASE_URL|LLM_BASE_URL)\s*=') { $replaced += ('DEEPSEEK_BASE_URL=' + $StubBaseUrl); continue }
    $replaced += $line
  }
  $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes(($replaced -join [Environment]::NewLine) + [Environment]::NewLine)
  $hash = [System.Security.Cryptography.SHA256]::Create()
  try { $evidence.shaAfter = ([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant() } finally { $hash.Dispose() }
  $evidence.rewritten = $true
  # Journal and backup must exist before the first configuration byte changes.
  $script:replayState.envRewrite = $evidence
  Write-ReplayJournal
  [System.IO.File]::WriteAllBytes($EnvFile, $bytes)
  return $evidence
}
function Write-Utf8NoBom {
  param([string]$Path, [string]$Text)
  [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}
function Read-State {
  param([string]$Path)
  if ($Path -and (Test-Path -LiteralPath $Path -PathType Leaf)) {
    return (Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json)
  }
  return $null
}
function Write-ReplayJournal {
  Write-Utf8NoBom -Path $StatePath -Text ($script:replayState | ConvertTo-Json -Depth 12)
}

$userDataRoot = Get-UserDataRoot -ProfileKind $Profile
$appDataDir = Get-AppDataDir -UserDataRoot $userDataRoot
$envFile = Join-Path $appDataDir 'settings\.env'
$logPath = Join-Path $appDataDir 'desktop.log'
if (-not $StatePath) { if ($RunId) { $StatePath = Join-Path $runtimeCache ('replay-' + $RunId + '.json') } }
if ($RunId -and [System.IO.Path]::GetFullPath($StatePath) -ine (Join-Path $runtimeCache ('replay-' + $RunId + '.json'))) {
  Write-Output '{"ok":false,"code":"recovery_state_path_mismatch"}'; exit 2
}
$state = Read-State $StatePath

if ($Action -eq 'status') {
  $report = [ordered]@{
    statusReadable = $true; runId = $RunId; profile = $Profile
    engineListening = (Test-EngineListening); engineListenerPid = (Get-EngineListenerPid)
    repoProcesses = @(Get-RepoProcesses | ForEach-Object { $_.Kind + ':' + $_.Id })
    userDataRoot = $userDataRoot; appDataDir = $appDataDir; envFile = $envFile; logPath = $logPath
    statePath = $StatePath
  }
  if ($RunId -and $state) {
    try {
      Assert-ReplayRecoveryState -State $state -Root $RepoRoot -Run $RunId -ProfileKind $Profile -ExpectedEnv $envFile
      $normal = Get-ReplayNormalStatus -State $state -ReceiptPath (Join-Path $runtimeCache ('replay-normal-' + $RunId + '.json'))
      $report.normalReady = $normal.normalReady; $report.normalIdentityVerified = $normal.normalIdentityVerified
      $report.normalAppPid = $normal.normalAppPid; $report.listenerPid = $normal.listenerPid
      $report.normalCode = $normal.code
    } catch { $report.normalReady=$false; $report.normalIdentityVerified=$false; $report.normalCode='recovery_state_unreadable' }
  }
  Write-Output ($report | ConvertTo-Json -Compress -Depth 5)
  exit 0
}

if ($Action -eq 'stop') {
  $stopped = @(Stop-RepoProcesses)
  Write-Output (([ordered]@{ stopped = $stopped; engineListening = (Test-EngineListening) }) | ConvertTo-Json -Compress -Depth 5)
  exit 0
}

if ($Action -eq 'restore') {
  $restore = [ordered]@{ ok=$false; code='restore_unconfirmed'; stopped=@(); envRestored=$false; relaunchedPid=0; normalStartRequested=$false }
  $stateValidated = $false
  try {
    $expectedState = Join-Path $runtimeCache ('replay-' + $RunId + '.json')
    if ([System.IO.Path]::GetFullPath($StatePath) -ine $expectedState) { throw 'recovery_state_path_mismatch' }
    Assert-ReplayRecoveryState -State $state -Root $RepoRoot -Run $RunId -ProfileKind $Profile -ExpectedEnv $envFile
    $stateValidated = $true
    if (-not $KeepApp) { $restore.stopped = @(Stop-ReplayOwnedProcesses -State $state) }
    $environment = Restore-ReplayEnvironment -State $state
    $restore.envRestored = $environment.envRestored
    $state | Add-Member -NotePropertyName recoveryEnvRestored -NotePropertyValue $true -Force
    $script:replayState = $state; Write-ReplayJournal
    $restore.normalStartRequired = [bool]([int]$state.appPid -gt 0 -or $state.workbenchMayHaveBeenStopped)
    if (-not $KeepApp -and $RelaunchNormal -and $restore.normalStartRequired) {
      $normal = Start-ReplayNormal -State $state -JournalPath $StatePath -Root $RepoRoot -ReadySeconds $ReadyTimeoutSeconds
      $restore.relaunchedPid = $normal.normalAppPid
    }
    $restore.normalStartRequested = [bool]$state.normalStartRequested
    $restore.ok = $true; $restore.code='restored'
  } catch {
    $restore.code = [string]$_.Exception.Message; $restore.error = $restore.code
    if ($stateValidated -and $state.normalStartRequested) {
      # Revoke a still-pending worker before returning failure. The original absolute expiry
      # remains unchanged if the journal cannot be rewritten; no second launch is requested.
      $state | Add-Member -NotePropertyName normalLaunchCancelled -NotePropertyValue $true -Force
      $script:replayState = $state
      try { Write-ReplayJournal } catch { $restore.journalCancelFailed=$true }
    }
  }
  Write-Output ($restore | ConvertTo-Json -Compress -Depth 6)
  if (-not $restore.ok) { exit 5 }
  exit 0
}

# ---- start ----
$electron = Join-Path $RepoRoot 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $electron -PathType Leaf)) { Write-Output ((@{ ok = $false; code = 'electron_missing'; error = $electron }) | ConvertTo-Json -Compress); exit 6 }
if ($DebugPort -eq 0) { $DebugPort = Get-ReplayDebugPort }
foreach ($entry in @(@('DebugPort', $DebugPort), @('MainInspectPort', $MainInspectPort))) {
  if ([int]$entry[1] -gt 0 -and -not (Test-ReplayDebugPortAvailable -Port ([int]$entry[1]))) {
    Write-Output ((@{ ok = $false; code = 'port_in_use'; field = $entry[0]; error = 'CDP or inspector port is unavailable; no app was stopped.' }) | ConvertTo-Json -Compress)
    exit 2
  }
}
$previousPids = @(Get-RepoProcesses)
$previousAppRunning = ($previousPids.Count -gt 0) -or (Test-EngineListening)
$stopped = @()
if ($state) { Write-Output '{"ok":false,"code":"run_artifact_exists"}'; exit 2 }
$script:replayState = [ordered]@{ recoveryVersion=1; runId=$RunId; profile=$Profile; repoRoot=$RepoRoot; envFile=$envFile
  appPid=0; ownedProcesses=@(); envRewrite=$null; normalStartRequested=$false; recoveryEnvRestored=$false
  workbenchMayHaveBeenStopped=[bool]($StopExisting -and $previousPids.Count -gt 0) }
Write-ReplayJournal
if ($StopExisting) { $stopped = @(Stop-RepoProcesses) }
if (Test-EngineListening) { Write-Output ((@{ ok = $false; code = 'port_busy'; error = 'engine port still listening'; port = $enginePort }) | ConvertTo-Json -Compress); exit 5 }

$stubBaseUrl = 'http://127.0.0.1:' + $StubPort
$backupDir = Join-Path $runtimeCache ('replay-env-backup-' + $RunId)
$envRewrite = Update-EnvFileForStub -EnvFile $envFile -StubBaseUrl $stubBaseUrl -BackupDir $backupDir -Port $StubPort

$launchInfo = New-Object System.Diagnostics.ProcessStartInfo
$launchInfo.FileName = $electron
# The debug switch lives only here: desktop/ and package.json must never carry it.
# The main-process inspector is opt-in diagnostics (--main-inspect-port); 0 = off.
$inspectArg = if ($MainInspectPort -gt 0) { '--inspect=' + $MainInspectPort + ' ' } else { '' }
$launchInfo.Arguments = $inspectArg + '--remote-debugging-port=' + $DebugPort + ' .'
$launchInfo.WorkingDirectory = $RepoRoot
$launchInfo.UseShellExecute = $false
# Both streams are redirected: if the app inherited our stdout, a caller that waits for
# EOF on the PowerShell pipe would block until the app exits (observed: 300s spawnSync stall).
$launchInfo.RedirectStandardError = $true
$launchInfo.RedirectStandardOutput = $true
foreach ($key in @('ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_OVERRIDE_DIST_PATH')) {
  $launchInfo.EnvironmentVariables.Remove($key) | Out-Null
}
if ($Profile -eq 'isolated') {
  $launchInfo.EnvironmentVariables['WHALE_ISOLATED_TEST_PROFILE'] = '1'
  $launchInfo.EnvironmentVariables['WHALE_ISOLATED_TEST_VARIANT'] = 'baseline'
}
else {
  $launchInfo.EnvironmentVariables.Remove('WHALE_ISOLATED_TEST_PROFILE') | Out-Null
  $launchInfo.EnvironmentVariables.Remove('WHALE_ISOLATED_TEST_VARIANT') | Out-Null
}
# Engine injection: llm.py:106 posts to config.BASE_URL + '/chat/completions' and
# computer_model_config.revision() pins (BASE_URL, VISION_MODEL, API_KEY).
$launchInfo.EnvironmentVariables['DEEPSEEK_BASE_URL'] = $stubBaseUrl
$launchInfo.EnvironmentVariables['LLM_BASE_URL'] = $stubBaseUrl
$launchInfo.EnvironmentVariables['LLM_PROVIDER'] = ''
$launchInfo.EnvironmentVariables['DEEPSEEK_API_KEY'] = 'replay-stub-key'
$launchInfo.EnvironmentVariables['DEEPSEEK_MODEL'] = 'replay-stub-chat'
$launchInfo.EnvironmentVariables['DEEPSEEK_VISION_MODEL'] = 'replay-stub-vision'
# desktop/windows-app-identity.js:10 RESIDENT_ENABLED reads this knob. 2026-10-24 只读复核
# (.runtime-cache/identity-hang/REPORT.md) 推翻了原来那句「常驻在复跑里会挂住」：357 次测量最大 607ms，
# 没有一次接近 8s 超时；早先的 configuration_expired 是 renderer 里的 HTML 授权卡没人点、45s 预算到点，
# 与 identity 无关。常驻在复跑档反而略慢（452~521ms vs 一次性 spawn 361~430ms；生产档暖态 11~28ms，
# 因为 ps1 每个请求都重算 exe 的 SHA256），所以这里保持关闭只是让复跑计时贴近一次性 spawn。
$launchInfo.EnvironmentVariables['WHALE_IDENTITY_WORKER'] = '0'

$proc = [System.Diagnostics.Process]::Start($launchInfo)
$script:replayState.appPid = $proc.Id
Write-ReplayJournal
$script:replayState.ownedProcesses = @((Get-ReplayProcessReceipt -ProcessId $proc.Id))
Write-ReplayJournal
# Drain continuously so the app can never block on a full pipe, and PowerShell can exit.
$stdoutTask = $proc.StandardOutput.ReadToEndAsync()
$stderrTask = $proc.StandardError.ReadToEndAsync()
$deadline = (Get-Date).AddSeconds($ReadyTimeoutSeconds)
$engineReady = $false
$debugReady = $false
while ((Get-Date) -lt $deadline) {
  if (-not $engineReady) { $engineReady = Test-EngineListening }
  if (-not $debugReady) {
    try {
      $probe = Invoke-WebRequest -UseBasicParsing -Uri ('http://127.0.0.1:' + $DebugPort + '/json/version') -TimeoutSec 2
      if ($probe.StatusCode -eq 200) { $debugReady = $true }
    } catch { }
  }
  if ($engineReady -and $debugReady) { break }
  if ($proc.HasExited) { break }
  Start-Sleep -Milliseconds 400
}
$stderrText = ''
try { if ($proc.HasExited -and $stderrTask.IsCompleted) { $stderrText = [string]$stderrTask.Result } } catch { }
$ownerPlan = Get-ReplayOwnedProcessPlan -State $script:replayState -Rows @(Get-ReplayProcessRows)
$engineOwned = [bool]($ownerPlan.ok -and ($ownerPlan.targets | Where-Object { [int]$_.Id -eq (Get-EngineListenerPid) }))
if ($engineOwned) { $script:replayState.ownedProcesses = @($ownerPlan.targets); Write-ReplayJournal }
$result = [ordered]@{
  ok = ($engineReady -and $debugReady -and $engineOwned)
  code = if ($engineReady -and $debugReady) { 'ready' } elseif (-not $engineReady) { 'engine_not_ready' } else { 'debug_not_ready' }
  runId = $RunId; profile = $Profile; appPid = $proc.Id; enginePid = (Get-EngineListenerPid)
  enginePort = $enginePort; debugPort = $DebugPort; stubPort = $StubPort; stubBaseUrl = $stubBaseUrl
  mainInspectPort = $MainInspectPort
  userDataRoot = $userDataRoot; appDataDir = $appDataDir; envFile = $envFile; logPath = $logPath
  statePath = $StatePath; envRewrite = $envRewrite; stoppedBeforeLaunch = $stopped
  previousAppRunning = $previousAppRunning; launchedAtMs = [int64]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
  launchArgs = @($inspectArg.Trim(), ('--remote-debugging-port=' + $DebugPort), '.')
  stderr = $stderrText.Substring(0, [Math]::Min(4000, $stderrText.Length))
}
foreach ($key in $script:replayState.Keys) { $result[$key]=$script:replayState[$key] }
if (-not $engineOwned) { $result.code='engine_owner_unconfirmed' }
Write-Utf8NoBom -Path $StatePath -Text ($result | ConvertTo-Json -Depth 8)
Write-Output (([ordered]@{ ok = $result.ok; code = $result.code; appPid = $result.appPid; enginePid = $result.enginePid
    debugPort = $result.debugPort; stubPort = $result.stubPort; statePath = $StatePath
    envConflicts = @($envRewrite.conflictedKeys); logPath = $logPath }) | ConvertTo-Json -Compress -Depth 5)
if (-not $result.ok) { exit 8 }
exit 0
