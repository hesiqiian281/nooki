[CmdletBinding()]
param(
  [string] $OutDir = '',
  [switch] $Remove
)
# Creates (or reuses) a self-signed CODE SIGNING certificate for local installer
# signing. ONLY CurrentUser\My is touched: never a LocalMachine store and never a
# Root store, so nothing becomes a trusted root.
# Pure ASCII on purpose: Windows PowerShell 5.1 reads a BOM-less file as ANSI.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$subject = 'CN=WhaleBuddy Self-Signed'
$store = 'Cert:\CurrentUser\My'

function Get-WhaleCert {
  @(Get-ChildItem -Path $store |
    Where-Object { $_.Subject -eq $subject -and $_.HasPrivateKey } |
    Sort-Object -Property NotAfter -Descending)
}

if ($Remove) {
  $existing = Get-WhaleCert
  if ($existing.Count -eq 0) {
    Write-Output 'REMOVED=none'
    exit 0
  }
  foreach ($item in $existing) {
    $thumb = $item.Thumbprint
    Remove-Item -LiteralPath ($store + '\' + $thumb) -Force
    Write-Output ('REMOVED=' + $thumb)
  }
  exit 0
}

if ([string]::IsNullOrEmpty($OutDir)) {
  $repo = Split-Path -Parent $PSScriptRoot
  $OutDir = Join-Path (Join-Path $repo '.runtime-cache') 'signing'
}
if (-not (Test-Path -LiteralPath $OutDir)) {
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}
$resolvedOutDir = (Resolve-Path -LiteralPath $OutDir).Path
$pfxPath = Join-Path $resolvedOutDir 'whalebuddy-selfsigned.pfx'

$reused = 0
$cert = $null
$existing = Get-WhaleCert
if ($existing.Count -gt 0) {
  $cert = $existing[0]
  $reused = 1
  Write-Output 'REUSE_CHECK=found existing code signing certificate in CurrentUser\My, reusing it (-Remove to replace)'
}
if ($null -eq $cert) {
  Write-Output 'REUSE_CHECK=none found, creating a new self-signed code signing certificate'
  $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject $subject -KeyUsage DigitalSignature -KeyExportPolicy Exportable -NotAfter (Get-Date).AddYears(2) -CertStoreLocation $store
  $reused = 0
}

$passwordSource = 'env'
$password = $env:WHALE_SIGN_PASSWORD
if ([string]::IsNullOrEmpty($password)) {
  $passwordSource = 'generated'
  $buffer = New-Object byte[] 18
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($buffer)
  $rng.Dispose()
  $hex = ($buffer | ForEach-Object { $_.ToString('x2') }) -join ''
  $password = 'Wb1!' + $hex
}

$secure = ConvertTo-SecureString -String $password -AsPlainText -Force
try {
  Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $secure -Force | Out-Null
} catch {
  Write-Output ('ERROR=' + $_.Exception.Message)
  Write-Output 'HINT=the reused private key may not be exportable; run with -Remove then run again'
  exit 1
}
if (-not (Test-Path -LiteralPath $pfxPath)) {
  Write-Output 'ERROR=pfx export reported success but no file exists'
  exit 1
}
$pfxSize = (Get-Item -LiteralPath $pfxPath).Length
if ($pfxSize -le 0) {
  Write-Output 'ERROR=pfx file is empty'
  exit 1
}

Write-Output ('SUBJECT=' + $cert.Subject)
Write-Output ('STORE=' + $store)
Write-Output ('NOT_AFTER=' + $cert.NotAfter.ToString('yyyy-MM-dd'))
Write-Output ('REUSED=' + $reused)
Write-Output ('PFX_SIZE=' + $pfxSize)
if ($passwordSource -eq 'generated') {
  Write-Output ('GENERATED_PASSWORD=' + $password)
  Write-Output 'SAVE_THIS_PASSWORD=1 (printed once, it is the PFX password; export WHALE_SIGN_PASSWORD to reuse it)'
}
Write-Output ('THUMBPRINT=' + $cert.Thumbprint)
Write-Output ('PFX=' + $pfxPath)
Write-Output ('PASSWORD_SOURCE=' + $passwordSource)
exit 0
