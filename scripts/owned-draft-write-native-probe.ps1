$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$cache = Join-Path $repo '.runtime-cache'
$root = Join-Path $cache ('owned-write-native-' + [guid]::NewGuid().ToString('N'))
# Newly created private fixture only. No supplied destination, recursive delete,
# real user content, input, model, UI or application window is used.
[IO.Directory]::CreateDirectory($root) | Out-Null
$base = [IO.File]::ReadAllText((Join-Path $repo 'desktop/windows-text-destination.ps1'))
$source = [regex]::Match($base,"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@").Groups[1].Value
$source = $source.Replace('public static class WhaleTextDestination','public static partial class WhaleTextDestination')
$extension = [IO.File]::ReadAllText((Join-Path $repo 'desktop/windows-owned-text-write.cs'))
# Test-only deterministic fault injection into the actual executor source.
# Production has none of these switches. Exercise the tiny native rename race
# AFTER its final AssertAbsent, corrupt same-handle readback, and fail after
# publication without deleting the completed destination.
$extension = $extension.Replace('public static partial class WhaleTextDestination {',
  'public static partial class WhaleTextDestination { public static string ProbeFault = "";')
$extension = $extension.Replace('stream.Write(body,0,body.Length); stream.Flush(true); ReadBack(stream,body);',
  'stream.Write(body,0,body.Length); stream.Flush(true); if(ProbeFault=="readback-failure") { stream.Position=0; stream.WriteByte(0); stream.Flush(true); } ReadBack(stream,body);')
$extension = $extension.Replace('PublishName(handle,file); published=true;',
  'if(ProbeFault=="rename-race") System.IO.File.WriteAllText(file,"keep-rename-race"); PublishName(handle,file); published=true; if(ProbeFault=="postpublish-failure") throw new System.Exception("fixture_postpublish");')
Add-Type -TypeDefinition ($source + "`n" + $extension)
$results = [Collections.Generic.List[object]]::new()
function Assert-Probe([bool]$condition,[string]$reason) { if (-not $condition) { throw $reason } }
function Digest([string]$text) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
foreach ($mode in @('unicode','empty','maximum','existing','raced-target','pinned-parent','parent-replaced','bad-digest','deny-commit','expired-commit','junction','rename-race','readback-failure','postpublish-failure')) {
  $directory = Join-Path $root $mode
  [IO.Directory]::CreateDirectory($directory) | Out-Null
  $file = Join-Path $directory 'new.txt'
  $text = 'inert <b> & ' + [char]0x9cb8 + [char]0x9c7c + [char]0x5a18 + [char]0xD83D + [char]0xDE00 + "`r`n"
  if ($mode -eq 'empty') { $text = '' }
  if ($mode -eq 'maximum') { $text = 'x' * 65536 }
  $hash = Digest $text
  $deadline = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 8000
  $parent = [WhaleTextDestination]::Inspect($file,$deadline)
  $shouldSave = $mode -in @('unicode','empty','maximum','pinned-parent')
  $script:blockedRename = $false
  [WhaleTextDestination]::ProbeFault = $mode
  if ($mode -eq 'existing') { [IO.File]::WriteAllText($file,'keep-existing') }
  if ($mode -eq 'parent-replaced') {
    [IO.Directory]::Move($directory,($directory + '-old'))
    [IO.Directory]::CreateDirectory($directory) | Out-Null
  }
  if ($mode -eq 'junction') {
    [IO.Directory]::Move($directory,($directory + '-old'))
    New-Item -ItemType Junction -Path $directory -Target ($directory + '-old') | Out-Null
  }
  $ready = [Action]{
    if ($mode -eq 'raced-target') { [IO.File]::WriteAllText($file,'keep-raced') }
    if ($mode -eq 'pinned-parent') {
      try { [IO.Directory]::Move($directory,($directory + '-moved')) }
      catch { $script:blockedRename = $true }
      Assert-Probe $script:blockedRename 'parent_not_pinned'
    }
  }
  $commit = [Func[bool]]{
    if ($mode -eq 'expired-commit') { [Threading.Thread]::Sleep(3100) }
    return $mode -ne 'deny-commit'
  }
  if ($mode -eq 'expired-commit') { $deadline = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 3000 }
  $inputHash = $hash
  if ($mode -eq 'bad-digest') { $inputHash = '0' * 64 }
  $saved = $false
  try {
    $outcome = [WhaleTextDestination]::WriteOwned($file,$parent,$inputHash,[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)),$deadline,$ready,$commit)
    Assert-Probe ($outcome -ceq $hash) 'receipt_hash'
    $saved = $true
  } catch { if ($shouldSave) { throw } }
  Assert-Probe ($saved -eq $shouldSave) ('unexpected_result_' + $mode)
  if ($saved) {
    $bytes = [IO.File]::ReadAllBytes($file)
    Assert-Probe ([Convert]::ToBase64String($bytes) -ceq [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))) 'readback_bytes'
  } elseif ($mode -eq 'postpublish-failure') {
    Assert-Probe ([IO.File]::ReadAllText($file) -ceq $text) 'published_file_deleted_or_changed'
  } elseif ($mode -in @('existing','raced-target','rename-race')) {
    $kept = if ($mode -eq 'existing') { 'keep-existing' } elseif ($mode -eq 'raced-target') { 'keep-raced' } else { 'keep-rename-race' }
    Assert-Probe ([IO.File]::ReadAllText($file) -ceq $kept) 'overwritten'
  } else { Assert-Probe (-not [IO.File]::Exists($file)) 'unexpected_final_file' }
  Assert-Probe ([IO.Directory]::GetFiles($directory,'.whale-owned-*.tmp').Length -eq 0) 'stage_not_released'
  $results.Add(@{mode=$mode;ok=$true;saved=$saved})
}
$result = @{ok=$true;root=$root;cases=$results.ToArray()}
$json = $result | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText((Join-Path $root 'result.json'),$json,[Text.UTF8Encoding]::new($false))
[Console]::Out.WriteLine($json)
