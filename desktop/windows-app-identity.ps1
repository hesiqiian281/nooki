param([string]$WindowHandle, [switch]$Server)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WhaleAppIdentity {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr handle);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
  public static uint ProcessId(IntPtr handle) { uint id; GetWindowThreadProcessId(handle, out id); return id; }
}
'@
function Write-IdentityResult([hashtable]$payload) {
  [Console]::Out.WriteLine((($payload | ConvertTo-Json -Depth 4 -Compress)))
  [Console]::Out.Flush()
}
function Get-WhaleAppIdentity([string]$handleText) {
  try {
    if ($handleText -notmatch '^\d{1,20}$') { throw 'invalid_handle' }
    $handle = [IntPtr]([Int64]([UInt64]$handleText))
    if (-not [WhaleAppIdentity]::IsWindow($handle)) { throw 'window_closed' }
    $targetProcessId = [WhaleAppIdentity]::ProcessId($handle)
    $targetProcess = Get-Process -Id $targetProcessId -ErrorAction Stop
    $started = $targetProcess.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()
    $imagePath = $targetProcess.Path
    if (-not $imagePath -or -not [IO.Path]::IsPathRooted($imagePath)) { throw 'identity_unavailable' }
    $before = Get-Item -LiteralPath $imagePath
    if ($before.PSIsContainer -or $before.LinkType) { throw 'invalid_image' }
    # No PowerShell module autoload dependency; stream rather than loading a large exe in memory.
    $imageStream = [IO.File]::OpenRead($imagePath)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = [BitConverter]::ToString($sha.ComputeHash($imageStream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose(); $imageStream.Dispose() }
    $after = Get-Item -LiteralPath $imagePath
    if ($before.Length -ne $after.Length -or $before.LastWriteTimeUtc.Ticks -ne $after.LastWriteTimeUtc.Ticks) { throw 'image_changed' }
    $again = Get-Process -Id $targetProcessId -ErrorAction Stop
    if (-not [WhaleAppIdentity]::IsWindow($handle) -or [WhaleAppIdentity]::ProcessId($handle) -ne $targetProcessId -or
        $again.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $started -or $again.Path -cne $imagePath) { throw 'identity_changed' }
    return @{ ok=$true; processId=[int]$targetProcessId; processStarted=$started;
       imagePathBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($imagePath));
       imageSha256=$hash }
  } catch {
    # Do not leak exception paths or process details into model/tool errors.
    return @{ ok=$false; error='Application identity unavailable'; status='identity_unavailable' }
  }
}

# Resident server mode: one process serves many identity reads over stdin/stdout line JSON,
# removing the per-read PowerShell cold start (measured ~0.97s: spawn + Add-Type + exe hash).
# The security contract is unchanged: every request re-reads handle/pid/image and re-hashes
# the executable, and the host still validates and compares the identity itself.
if ($Server) {
  [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
  $served = 0
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if (-not $line) { continue }
    if ($line -ceq 'exit') { break }
    $requestId = $null
    $result = $null
    try {
      $req = $line | ConvertFrom-Json
      $requestId = [int]$req.id
      $result = Get-WhaleAppIdentity ([string]$req.windowHandle)
    } catch {
      $result = @{ ok=$false; error='Application identity unavailable'; status='identity_unavailable' }
    }
    Write-IdentityResult @{ id = $requestId; result = $result }
    $served += 1
    # Bound accumulation in a long-lived session; the host restarts on the next read.
    if ($served -ge 200) { break }
  }
  exit 0
}

Write-IdentityResult (Get-WhaleAppIdentity $WindowHandle)
