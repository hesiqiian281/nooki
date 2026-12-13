# Tracked recovery helpers. ASCII for Windows PowerShell 5.1. Importing defines functions only.
function Get-ReplaySha256 {
  param([string]$Path)
  if (-not [System.IO.File]::Exists($Path)) { return '' }
  $stream = [System.IO.File]::OpenRead($Path)
  $hash = [System.Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($hash.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
  finally { $hash.Dispose(); $stream.Dispose() }
}
function Get-ReplayProcessStamp {
  param($Row)
  if (-not $Row -or -not $Row.CreationDate) { return '' }
  return ([datetime]$Row.CreationDate).ToUniversalTime().ToString('o')
}
function Get-ReplayProcessReceipt {
  param([int]$ProcessId)
  $row = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $ProcessId) -ErrorAction Stop
  if (-not $row) { throw 'Process identity unavailable.' }
  return [pscustomobject]@{ Id = [int]$row.ProcessId; ParentId = [int]$row.ParentProcessId
    Started = (Get-ReplayProcessStamp $row); Exe = [string]$row.ExecutablePath }
}
function Get-ReplayOwnedProcessPlan {
  param($State, [object[]]$Rows)
  $receipts = @($State.ownedProcesses)
  if (-not $receipts.Count) {
    if ([int]$State.appPid -eq 0) { return [pscustomobject]@{ ok = $true; targets = @() } }
    return [pscustomobject]@{ ok = $false; code = 'owner_receipt_missing'; targets = @() }
  }
  $rootReceipt = @($receipts | Where-Object { [int]$_.Id -eq [int]$State.appPid })
  if ($rootReceipt.Count -ne 1) { return [pscustomobject]@{ ok=$false; code='owner_receipt_missing'; targets=@() } }
  $rootExe = $rootReceipt[0].Exe
  $targets = @()
  foreach ($receipt in $receipts) {
    if (-not $receipt.Started -or -not $receipt.Exe -or [int]$receipt.Id -le 0) { return [pscustomobject]@{ ok = $false; code = 'owner_receipt_invalid'; targets = @() } }
    if ($receipt.Exe -ine $rootExe -and $receipt.IsEngine -ne $true) { return [pscustomobject]@{ ok=$false; code='owner_scope_invalid'; targets=@() } }
    $live = @($Rows | Where-Object { [int]$_.Id -eq [int]$receipt.Id })
    if ($live.Count -gt 1 -or ($live.Count -eq 1 -and ($live[0].Started -cne $receipt.Started -or $live[0].Exe -ine $receipt.Exe))) {
      return [pscustomobject]@{ ok = $false; code = 'owner_identity_changed'; targets = @() }
    }
    if ($live.Count -eq 1) { $targets += $live[0] }
  }
  # Only descendants of a currently verified parent may be added. If the root is gone, only
  # explicitly recorded child receipts remain eligible; a reused PID must never anchor a tree.
  for ($round = 0; $round -lt $Rows.Count; $round++) {
    $added = $false
    foreach ($row in $Rows) {
      if ($targets | Where-Object { [int]$_.Id -eq [int]$row.Id }) { continue }
      # An app launched during a task is not a cleanup resource. Limit descendants to this
      # checkout's Electron and its bot.py Python backend, never generic child applications.
      if ($row.Exe -ine $rootExe -and $row.IsEngine -ne $true) { continue }
      $parent = @($targets | Where-Object { [int]$_.Id -eq [int]$row.ParentId -and $row.Started -and $_.Started -and $row.Started -ge $_.Started })
      if ($parent.Count -eq 1) { $targets += $row; $added = $true }
    }
    if (-not $added) { break }
  }
  return [pscustomobject]@{ ok = $true; targets = @($targets) }
}
function Get-ReplayProcessRows {
  # Returns identity metadata only, never command lines or window contents.
  return @(Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object {
    $engineScript = Join-Path $RepoRoot 'engine\bot.py'
    [pscustomobject]@{ Id = [int]$_.ProcessId; ParentId = [int]$_.ParentProcessId
      Started = (Get-ReplayProcessStamp $_); Exe = [string]$_.ExecutablePath
      IsEngine = [bool]($_.Name -ieq 'python.exe' -and $_.CommandLine -and ([string]$_.CommandLine).IndexOf($engineScript, [StringComparison]::OrdinalIgnoreCase) -ge 0) }
  })
}
function Assert-ReplayRecoveryState {
  param($State, [string]$Root, [string]$Run, [string]$ProfileKind, [string]$ExpectedEnv)
  if (-not $State -or $State.recoveryVersion -ne 1 -or $State.runId -cne $Run -or $State.profile -cne $ProfileKind -or
    $State.repoRoot -ine $Root -or $State.envFile -ine $ExpectedEnv) { throw 'recovery_state_mismatch' }
  if ([int]$State.appPid -gt 0) {
    $rootReceipt = @($State.ownedProcesses | Where-Object { [int]$_.Id -eq [int]$State.appPid })
    if ($rootReceipt.Count -ne 1 -or -not $rootReceipt[0].Started -or
      $rootReceipt[0].Exe -ine (Join-Path $Root 'node_modules\electron\dist\electron.exe')) { throw 'recovery_root_receipt_mismatch' }
  } elseif (@($State.ownedProcesses).Count -gt 0) { throw 'recovery_root_receipt_mismatch' }
  if ($State.envRewrite -and $State.envRewrite.rewritten) {
    $backup = Join-Path (Join-Path (Join-Path $Root '.runtime-cache') ('replay-env-backup-' + $Run)) '.env'
    if ($State.envRewrite.path -ine $ExpectedEnv -or $State.envRewrite.backup -ine $backup -or
      $State.envRewrite.shaBefore -cnotmatch '^[a-f0-9]{64}$' -or $State.envRewrite.shaAfter -cnotmatch '^[a-f0-9]{64}$') { throw 'recovery_env_scope_mismatch' }
  }
}
function Stop-ReplayOwnedProcesses {
  param($State)
  $plan = Get-ReplayOwnedProcessPlan -State $State -Rows @(Get-ReplayProcessRows)
  if (-not $plan.ok) { throw $plan.code }
  foreach ($row in @($plan.targets | Sort-Object -Property Started -Descending)) {
    # Re-read just before stopping: PID reuse between enumeration and this step grants nothing.
    $current = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $row.Id) -ErrorAction Stop
    if (-not $current) { continue }
    if ((Get-ReplayProcessStamp $current) -cne $row.Started -or $current.ExecutablePath -ine $row.Exe) { throw 'owner_identity_changed' }
    Stop-Process -Id $row.Id -Force -ErrorAction Stop
  }
  $watch = @{}
  foreach ($receipt in @($State.ownedProcesses) + @($plan.targets)) { $watch[[string]$receipt.Id] = $receipt }
  $deadline = (Get-Date).AddSeconds(20)
  do {
    $remaining = if ($plan.targets.Count -eq 0) { [pscustomobject]@{ok=$true;targets=@()} }
      else { Get-ReplayOwnedProcessPlan -State ([pscustomobject]@{ appPid=$State.appPid; ownedProcesses=@($watch.Values) }) -Rows @(Get-ReplayProcessRows) }
    if (-not $remaining.ok) { throw $remaining.code }
    if (@($remaining.targets).Count -eq 0) { break }
    Start-Sleep -Milliseconds 200
  } while ((Get-Date) -lt $deadline)
  if (@($remaining.targets).Count -gt 0) { throw 'owned_process_cleanup_pending' }
  return @($plan.targets | ForEach-Object { 'owned:' + $_.Id })
}
function Restore-ReplayEnvironment {
  param($State)
  $rewrite = $State.envRewrite
  if (-not $rewrite -or -not $rewrite.rewritten) { return [pscustomobject]@{ envRestored = $true; envRestoreRequired = $false } }
  if ((Get-Sha256 $rewrite.backup) -cne $rewrite.shaBefore) { throw 'env_backup_missing_or_changed' }
  $current = Get-Sha256 $rewrite.path
  if ($current -ceq $rewrite.shaBefore) { return [pscustomobject]@{ envRestored = $true; envRestoreRequired = $true; alreadyRestored = $true } }
  if ($current -cne $rewrite.shaAfter) { throw 'env_changed_after_replay' }
  Copy-Item -LiteralPath $rewrite.backup -Destination $rewrite.path -Force
  if ((Get-Sha256 $rewrite.path) -cne $rewrite.shaBefore) { throw 'env_restore_mismatch' }
  return [pscustomobject]@{ envRestored = $true; envRestoreRequired = $true; alreadyRestored = $false }
}
function New-ReplayNormalStartInfo {
  param([string]$Root, [string]$ProfileKind)
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = Join-Path $Root 'node_modules\electron\dist\electron.exe'
  $info.Arguments = '.'; $info.WorkingDirectory = $Root; $info.UseShellExecute = $false
  $info.CreateNoWindow = $true; $info.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
  foreach ($key in @('ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','ELECTRON_OVERRIDE_DIST_PATH')) { $info.EnvironmentVariables.Remove($key) | Out-Null }
  # Preserve legitimate provider environment. Strip the injected stub bundle only when its
  # known test marker is present; the WMI worker normally inherits a clean user environment.
  if ($info.EnvironmentVariables['DEEPSEEK_API_KEY'] -eq 'replay-stub-key') {
    foreach ($key in @('DEEPSEEK_API_KEY','DEEPSEEK_BASE_URL','LLM_BASE_URL','LLM_PROVIDER','DEEPSEEK_MODEL','DEEPSEEK_VISION_MODEL','WHALE_IDENTITY_WORKER')) { $info.EnvironmentVariables.Remove($key) | Out-Null }
  }
  foreach ($key in @('WHALE_ISOLATED_TEST_PROFILE','WHALE_ISOLATED_TEST_VARIANT','WHALE_ISOLATED_TEST_SYNTHETIC','WHALE_PERSONAL_WEB_RUNTIME')) { $info.EnvironmentVariables.Remove($key) | Out-Null }
  if ($ProfileKind -eq 'isolated') { $info.EnvironmentVariables['WHALE_ISOLATED_TEST_PROFILE']='1'; $info.EnvironmentVariables['WHALE_ISOLATED_TEST_VARIANT']='baseline' }
  $info.EnvironmentVariables['WHALE_ENGINE_PORT']='18181'
  return $info
}
function Test-ReplayNormalLaunchPermit {
  param($State, [string]$Run, [string]$ProfileKind, [string]$Root, [string]$Token, [long]$NowMs)
  return [bool]($State -and $State.recoveryVersion -eq 1 -and $State.runId -ceq $Run -and
    $State.profile -ceq $ProfileKind -and $State.repoRoot -ieq $Root -and $State.normalToken -ceq $Token -and
    $State.normalStartRequested -eq $true -and $State.recoveryEnvRestored -eq $true -and
    $State.normalLaunchCancelled -ne $true -and [long]$State.normalExpiresAtMs -gt $NowMs)
}
function Get-ReplayNormalStatus {
  param($State, [string]$ReceiptPath)
  $result = [ordered]@{ normalReady = $false; normalIdentityVerified = $false; normalAppPid = 0; listenerPid = 0; code = 'normal_receipt_missing' }
  try { $receipt = Read-State $ReceiptPath }
  catch { $result.code='normal_receipt_unreadable'; return [pscustomobject]$result }
  if (-not $receipt -or $receipt.runId -cne $State.runId -or $receipt.profile -cne $State.profile -or $receipt.token -cne $State.normalToken) { return [pscustomobject]$result }
  $expectedExe = Join-Path $State.repoRoot 'node_modules\electron\dist\electron.exe'
  if ([int]$receipt.identity.Id -ne [int]$receipt.appPid -or $receipt.identity.Exe -ine $expectedExe) { $result.code='normal_identity_changed'; return [pscustomobject]$result }
  $owner = [pscustomobject]@{ appPid = $receipt.appPid; ownedProcesses = @($receipt.identity) }
  $plan = Get-ReplayOwnedProcessPlan -State $owner -Rows @(Get-ReplayProcessRows)
  $result.normalAppPid = [int]$receipt.appPid
  if (-not $plan.ok -or -not ($plan.targets | Where-Object { [int]$_.Id -eq [int]$receipt.appPid })) { $result.code='normal_identity_changed'; return [pscustomobject]$result }
  $listener = Get-EngineListenerPid
  $result.listenerPid = $listener
  $result.normalIdentityVerified = [bool]($listener -gt 0 -and ($plan.targets | Where-Object { [int]$_.Id -eq $listener }))
  $result.normalReady = $result.normalIdentityVerified
  $result.code = if ($result.normalReady) { 'ready' } else { 'normal_backend_not_owned' }
  return [pscustomobject]$result
}
function Start-ReplayNormal {
  param($State, [string]$JournalPath, [string]$Root, [int]$ReadySeconds)
  $receiptPath = Join-Path (Join-Path $Root '.runtime-cache') ('replay-normal-' + $State.runId + '.json')
  if (-not $State.normalStartRequested) {
    if (Test-EngineListening) { throw 'normal_port_busy' }
    # Persist BEFORE requesting a worker. Timeout/unknown WMI result must never spawn a second app.
    $State | Add-Member -NotePropertyName normalStartRequested -NotePropertyValue $true -Force
    $State | Add-Member -NotePropertyName normalToken -NotePropertyValue ([guid]::NewGuid().ToString('N')) -Force
    $State | Add-Member -NotePropertyName normalLaunchCancelled -NotePropertyValue $false -Force
    $State | Add-Member -NotePropertyName normalExpiresAtMs -NotePropertyValue ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + ([long]$ReadySeconds * 1000)) -Force
    Write-Utf8NoBom -Path $JournalPath -Text ($State | ConvertTo-Json -Depth 12)
    $worker = Join-Path $Root 'scripts\replay-normal-start.ps1'
    $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $command = '"' + $psExe + '" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $worker +
      '" -RepoRoot "' + $Root + '" -RunId "' + $State.runId + '" -Profile "' + $State.profile + '" -Token "' + $State.normalToken + '"'
    $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine=$command; CurrentDirectory=$Root } -ErrorAction Stop
    if ($created.ReturnValue -ne 0 -or $created.ProcessId -le 0) { throw 'normal_worker_launch_failed' }
  }
  $deadline = (Get-Date).AddSeconds($ReadySeconds)
  do {
    $status = Get-ReplayNormalStatus -State $State -ReceiptPath $receiptPath
    if ($status.normalReady) { return $status }
    if ($State.normalLaunchCancelled -eq $true) { throw 'normal_start_cancelled' }
    if ([long]$State.normalExpiresAtMs -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { throw 'normal_start_expired' }
    if ($status.code -eq 'normal_identity_changed') { throw $status.code }
    Start-Sleep -Milliseconds 400
  } while ((Get-Date) -lt $deadline)
  throw ('normal_start_unconfirmed:' + $status.code)
}
