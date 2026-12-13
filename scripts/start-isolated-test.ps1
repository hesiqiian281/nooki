param(
  [ValidateSet('baseline', 'gpu-sandbox-diagnostic', 'personal-web', 'personal-web-synthetic')]
  [string]$Mode = 'baseline',
  [ValidateSet('chromium', 'edge')]
  [string]$Browser = 'chromium',
  [ValidateSet('visible', 'background')]
  [string]$BrowserVisibility = 'visible'
)

$ErrorActionPreference = 'Stop'
if ($Browser -eq 'edge' -and $Mode -notlike 'personal-web*') {
  throw 'Installed Edge is available only in the explicitly isolated personal-web source test.'
}
if ($BrowserVisibility -eq 'background' -and $Mode -notlike 'personal-web*') {
  throw 'Background browser mode requires the explicitly isolated personal-web source test.'
}

function New-IsolatedElectronStartInfo {
  param([string]$Executable, [string[]]$Arguments, [string]$WorkingDirectory)
  $launchInfo = New-Object System.Diagnostics.ProcessStartInfo
  $launchInfo.FileName = $Executable
  # Only the fixed arguments assembled below are used; no caller command or URL.
  $launchInfo.Arguments = $Arguments -join ' '
  $launchInfo.WorkingDirectory = $WorkingDirectory
  $launchInfo.UseShellExecute = $false
  $launchInfo.CreateNoWindow = $true
  $launchInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
  $launchInfo.RedirectStandardError = $true
  # Explicit child environment: Start-Process can preserve removed parent entries
  # on Windows. Strip Node mode/injection/path overrides without mutating the caller.
  foreach ($launchKey in @($launchInfo.EnvironmentVariables.Keys)) {
    if ($launchKey -match '^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|NODE_PATH|ELECTRON_OVERRIDE_DIST_PATH)$') {
      $launchInfo.EnvironmentVariables.Remove($launchKey)
    }
  }
  return $launchInfo
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$electronExe = Join-Path $repoRoot 'node_modules\electron\dist\electron.exe'
$profileSuffix = if ($Mode -eq 'personal-web-synthetic') { 'PersonalWebSynthetic' } elseif ($Mode -eq 'personal-web') { 'PersonalWeb' } elseif ($Mode -eq 'gpu-sandbox-diagnostic') { 'GpuSandbox' } else { 'Baseline' }
$testProfile = Join-Path (Split-Path -Parent $repoRoot) "WhaleBuddy-Isolated-Test-Profile-$profileSuffix"
$diagnosticsDir = Join-Path $testProfile 'diagnostics'

if (-not (Test-Path -LiteralPath $electronExe -PathType Leaf)) {
  throw "Project Electron not found: $electronExe`nInstall dependencies in the project first; do not use an old desktop launcher."
}

if ($Mode -like 'personal-web*') {
  $nodeCommand = Get-Command node.exe -ErrorAction Stop
  $preflightProcess = New-Object System.Diagnostics.Process
  $preflightArgs = @('scripts/check-personal-web-runtime.cjs')
  if ($Browser -eq 'edge') { $preflightArgs += '--edge' }
  $preflightProcess.StartInfo = New-IsolatedElectronStartInfo -Executable $nodeCommand.Source `
    -Arguments $preflightArgs -WorkingDirectory $repoRoot
  $preflightProcess.StartInfo.RedirectStandardError = $false
  try {
    if (-not $preflightProcess.Start()) { throw 'Personal browser runtime preflight did not start.' }
    $preflightProcess.WaitForExit()
    if ($preflightProcess.ExitCode -ne 0) { throw 'Selected personal browser runtime preflight failed. No app was started; no automatic browser fallback is allowed.' }
  }
  finally { $preflightProcess.Dispose() }
  if ($Browser -eq 'edge') {
    Write-Host 'Personal source test: installed Edge, independent temporary browser session; no existing Edge profile or automatic fallback.' -ForegroundColor Yellow
  } else {
    Write-Host 'Personal source test only: Chrome for Testing is NOT bundled or redistribution-approved.' -ForegroundColor Yellow
  }
  Write-Host 'This mode uses its own profile. Web/model tasks still require the existing explicit consent.' -ForegroundColor Yellow
  Write-Host "Browser visibility: $BrowserVisibility. Background mode has no browser window; progress and stop remain in the workbench." -ForegroundColor Yellow
}

if (-not (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue)) {
  throw 'Cannot safely inspect port 18181 in this PowerShell session. Startup stopped to avoid connecting to the installed app.'
}

$listeners = @(Get-NetTCPConnection -LocalPort 18181 -State Listen -ErrorAction SilentlyContinue)
if ($listeners.Count -gt 0) {
  $processIds = ($listeners | Select-Object -ExpandProperty OwningProcess -Unique) -join ', '
  throw "Port 18181 is used by process $processIds. Close the Workbench app completely, then run this test launcher again."
}

Write-Host 'Starting the isolated source test.' -ForegroundColor Cyan
Write-Host "Mode: $Mode"
Write-Host "Separate test profile: $testProfile"
Write-Host 'The diagnostic mode adds --disable-gpu-sandbox only for this run; it is not a production setting.'
Write-Host 'Installed-app data and credentials are not copied or changed. The test profile starts separately.'
Write-Host 'No Live2D build step will run; the pet uses the existing repository assets.'

# G3 owned synthetic business fixture: start the loopback server first, read the manifest line it
# prints (port + public certificate), then hand the app a temp manifest file. No URL is passed here;
# the contract and the DNS pin are fixed constants inside the app.
$fixtureProcess = $null
$fixtureManifestPath = $null
$hadIsolatedProfile = Test-Path Env:WHALE_ISOLATED_TEST_PROFILE
$oldIsolatedProfile = $env:WHALE_ISOLATED_TEST_PROFILE
$hadIsolatedVariant = Test-Path Env:WHALE_ISOLATED_TEST_VARIANT
$oldIsolatedVariant = $env:WHALE_ISOLATED_TEST_VARIANT
$hadSynthetic = Test-Path Env:WHALE_ISOLATED_TEST_SYNTHETIC
$oldSynthetic = $env:WHALE_ISOLATED_TEST_SYNTHETIC
Push-Location $repoRoot
try {
if ($Mode -eq 'personal-web-synthetic') {
  $fixtureNode = Get-Command node.exe -ErrorAction Stop
  $fixtureArgs = @('scripts/synthetic-business-fixture-server.cjs', '--authorized-offline-fixture')
  $fixtureProcess = New-Object System.Diagnostics.Process
  $fixtureProcess.StartInfo = New-IsolatedElectronStartInfo -Executable $fixtureNode.Source -Arguments $fixtureArgs -WorkingDirectory $repoRoot
  $fixtureProcess.StartInfo.RedirectStandardOutput = $true
  $fixtureProcess.StartInfo.RedirectStandardInput = $true
  New-Item -ItemType Directory -Path $diagnosticsDir -Force | Out-Null
  if (-not $fixtureProcess.Start()) { throw 'Owned synthetic business fixture did not start.' }
  # Drain stderr without retaining unbounded text, and bound the first manifest.
  $fixtureProcess.BeginErrorReadLine()
  $fixtureRead = $fixtureProcess.StandardOutput.ReadLineAsync()
  if (-not $fixtureRead.Wait(20000)) { throw 'Owned synthetic business fixture startup timed out.' }
  $fixtureLine = $fixtureRead.Result
  if (-not $fixtureLine -or $fixtureLine -notmatch 'fixturePort' -or $fixtureLine -notmatch 'BEGIN CERTIFICATE') {
    try { $fixtureProcess.Kill() } catch { }
    throw 'Owned synthetic business fixture did not report a usable manifest. No app was started.'
  }
  $fixtureManifestPath = Join-Path $diagnosticsDir 'synthetic-business-fixture.json'
  # ASCII keeps the manifest free of a BOM (Windows PowerShell 5.1 adds one to UTF8 by default,
  # which would make the app's JSON.parse fail and silently disable the fixture).
  Set-Content -LiteralPath $fixtureManifestPath -Value $fixtureLine -Encoding ASCII
  Write-Host 'Synthetic business fixture listening on loopback; contract and pin are fixed constants in the app.' -ForegroundColor Yellow
}

New-Item -ItemType Directory -Path $diagnosticsDir -Force | Out-Null
$runStamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$stderrLog = Join-Path $diagnosticsDir "$runStamp-$Mode-stderr.log"
$metadataLog = Join-Path $diagnosticsDir "$runStamp-$Mode-run.txt"
$electronPackage = Get-Content -LiteralPath (Join-Path $repoRoot 'node_modules\electron\package.json') -Raw | ConvertFrom-Json
$metadata = @(
  "Started: $((Get-Date).ToString('o'))"
  "Mode: $Mode"
  "Browser: $Browser"
  "Browser visibility: $BrowserVisibility"
  "Electron package version: $($electronPackage.version)"
  "Electron executable: $electronExe"
  "OS version: $([System.Environment]::OSVersion.Version)"
  "Test profile: $testProfile"
  'Child environment: Node mode/injection and Electron path overrides removed; caller values preserved.'
  "Arguments: --enable-logging=stderr --v=1$(if ($Mode -eq 'gpu-sandbox-diagnostic') { ' --disable-gpu-sandbox' }) .$(if ($Mode -like 'personal-web*') { ' --personal-web-runtime-test' })$(if ($Mode -like 'personal-web*' -and $Browser -eq 'edge') { ' --personal-web-edge-test' })$(if ($Mode -like 'personal-web*' -and $BrowserVisibility -eq 'background') { ' --personal-web-background-test' })$(if ($Mode -eq 'personal-web-synthetic') { ' --synthetic-business-fixture (owned manifest)' })"
  "Stderr log: $stderrLog"
)
Set-Content -LiteralPath $metadataLog -Value $metadata -Encoding UTF8

  $env:WHALE_ISOLATED_TEST_PROFILE = '1'
  # The runtime configuration only recognises the exact 'personal-web' variant, so the synthetic mode
  # reports that variant and marks itself separately to get its own profile.
  $env:WHALE_ISOLATED_TEST_VARIANT = if ($Mode -eq 'personal-web-synthetic') { 'personal-web' } else { $Mode }
  if ($Mode -eq 'personal-web-synthetic') { $env:WHALE_ISOLATED_TEST_SYNTHETIC = '1' }
  else { Remove-Item Env:WHALE_ISOLATED_TEST_SYNTHETIC -ErrorAction SilentlyContinue }
  $electronArgs = @('--enable-logging=stderr', '--v=1')
  if ($Mode -eq 'gpu-sandbox-diagnostic') { $electronArgs += '--disable-gpu-sandbox' }
  $electronArgs += '.'
  if ($Mode -like 'personal-web*') { $electronArgs += '--personal-web-runtime-test' }
  if ($Mode -eq 'personal-web-synthetic' -and $fixtureManifestPath) { $electronArgs += @('--synthetic-business-fixture', ('"' + $fixtureManifestPath + '"')) }
  if ($Mode -like 'personal-web*' -and $Browser -eq 'edge') { $electronArgs += '--personal-web-edge-test' }
  if ($Mode -like 'personal-web*' -and $BrowserVisibility -eq 'background') { $electronArgs += '--personal-web-background-test' }
  $launchInfo = New-IsolatedElectronStartInfo -Executable $electronExe -Arguments $electronArgs -WorkingDirectory $repoRoot
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $launchInfo
  $stderrStream = $null
  try {
    $stderrStream = [System.IO.File]::Open($stderrLog, [System.IO.FileMode]::CreateNew,
      [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
    if (-not $process.Start()) { throw 'Isolated Electron process did not start.' }
    # Stream directly to the log; do not retain an unbounded ReadToEnd() string.
    $process.StandardError.BaseStream.CopyTo($stderrStream)
    $process.WaitForExit()
    $exitCode = $process.ExitCode
  }
  finally {
    if ($stderrStream) { $stderrStream.Dispose() }
    $process.Dispose()
  }
  Add-Content -LiteralPath $metadataLog -Value "Exit code: $exitCode" -Encoding UTF8
  Write-Host "Process exit code: $exitCode"
  Write-Host "Diagnostic logs: $diagnosticsDir" -ForegroundColor Green
  if ($exitCode -ne 0) { throw "Isolated Electron exited with code $exitCode. See the diagnostic logs; do not retry with another profile." }
}
finally {
  if ($hadIsolatedProfile) { $env:WHALE_ISOLATED_TEST_PROFILE = $oldIsolatedProfile }
  else { Remove-Item Env:WHALE_ISOLATED_TEST_PROFILE -ErrorAction SilentlyContinue }
  if ($hadIsolatedVariant) { $env:WHALE_ISOLATED_TEST_VARIANT = $oldIsolatedVariant }
  else { Remove-Item Env:WHALE_ISOLATED_TEST_VARIANT -ErrorAction SilentlyContinue }
  if ($hadSynthetic) { $env:WHALE_ISOLATED_TEST_SYNTHETIC = $oldSynthetic }
  else { Remove-Item Env:WHALE_ISOLATED_TEST_SYNTHETIC -ErrorAction SilentlyContinue }
  # G3: always drop the owned fixture server and its temp manifest, on success or failure.
  if ($fixtureProcess) {
    try { if (-not $fixtureProcess.HasExited) { $fixtureProcess.Kill() } } catch { }
    $fixtureProcess.Dispose()
  }
  if ($fixtureManifestPath -and (Test-Path -LiteralPath $fixtureManifestPath)) {
    Remove-Item -LiteralPath $fixtureManifestPath -Force -ErrorAction SilentlyContinue
  }
  Pop-Location
}
