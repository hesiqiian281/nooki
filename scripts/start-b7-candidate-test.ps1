# ASCII source for Windows PowerShell 5.1; do not read/copy installed credentials.
param()
$ErrorActionPreference = 'Stop'
# Points at the newest candidate (includes the WeChat discovery fix). Change only this line per build.
$candidateRoot = Join-Path (Split-Path -Parent $PSScriptRoot) 'archive\legacy-tests-20261011\release-b7-candidate-4\win-unpacked'
# Resolve the filename from the package manifest without embedding Chinese in
# a BOM-less PowerShell script. Exactly one expected product executable.
$manifest = Get-Content -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$candidateExe = Join-Path $candidateRoot ($manifest.build.productName + '.exe')
if (-not (Test-Path -LiteralPath $candidateExe -PathType Leaf)) { throw "B7 candidate executable missing: $candidateExe" }
if (-not (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue)) { throw 'Cannot verify local port; test launch stopped.' }
$listeners = @(Get-NetTCPConnection -LocalPort 18181 -State Listen -ErrorAction SilentlyContinue)
if ($listeners.Count -gt 0) { throw 'Port 18181 is occupied. Exit Workbench from its tray before starting the isolated candidate; do not stop Clash.' }
$oldProfile = $env:WHALE_ISOLATED_TEST_PROFILE
$oldVariant = $env:WHALE_ISOLATED_TEST_VARIANT
try {
  $env:WHALE_ISOLATED_TEST_PROFILE = '1'
  $env:WHALE_ISOLATED_TEST_VARIANT = 'baseline'
  Write-Host 'Starting B7 candidate in its separate test profile.'
  Write-Host 'Desktop direct chat is enabled; NapCat and QQ login are not required.'
  Write-Host 'No installed data, API credentials or QQ configuration are copied.'
  Write-Host 'Model/TTS testing requires configuration in this separate profile.'
  Write-Host 'This is an unsigned directory candidate, not an installed release.'
  Write-Host "Candidate: $candidateRoot"
  Write-Host "Test profile: $(Join-Path $candidateRoot 'resources\WhaleBuddy-Isolated-Test-Profile-Baseline')"
  # Visible only when the user explicitly runs this interactive test launcher.
  $candidateProcess = Start-Process -FilePath $candidateExe -WorkingDirectory $candidateRoot -PassThru -Wait
  Write-Host "Candidate exit code: $($candidateProcess.ExitCode)"
}
finally {
  $env:WHALE_ISOLATED_TEST_PROFILE = $oldProfile
  $env:WHALE_ISOLATED_TEST_VARIANT = $oldVariant
}
