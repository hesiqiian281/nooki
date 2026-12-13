[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string] $Path
)
# Reports the Authenticode state of a built executable. Exit 0 only for Valid;
# a self-signed signer normally reports UnknownError because the root is untrusted,
# which still proves the signature is present and parseable.
# Pure ASCII on purpose: Windows PowerShell 5.1 reads a BOM-less file as ANSI.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
  Write-Output 'STATUS=MissingFile'
  Write-Output 'SUBJECT='
  Write-Output 'THUMBPRINT='
  Write-Output 'TIMESTAMPED=False'
  exit 1
}
$signature = Get-AuthenticodeSignature -LiteralPath $Path
$subject = ''
$thumbprint = ''
if ($null -ne $signature.SignerCertificate) {
  $subject = $signature.SignerCertificate.Subject
  $thumbprint = $signature.SignerCertificate.Thumbprint
}
$timestamped = 'False'
if ($null -ne $signature.TimeStamperCertificate) {
  $timestamped = 'True'
}
Write-Output ('STATUS=' + $signature.Status)
Write-Output ('SUBJECT=' + $subject)
Write-Output ('THUMBPRINT=' + $thumbprint)
Write-Output ('TIMESTAMPED=' + $timestamped)
if ($signature.Status -eq 'Valid') {
  exit 0
}
exit 1
