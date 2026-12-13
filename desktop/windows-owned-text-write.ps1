$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$operationId = ''
try {
  # Fixed sibling source ONLY. The original helper remains read-only; its
  # script body is never invoked or dot-sourced by the writer.
  $base = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-text-destination.ps1'))
  $matches = [regex]::Matches($base,"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
  if ($matches.Count -ne 1) { throw 'source_invalid' }
  $source = $matches[0].Groups[1].Value
  if ([regex]::Matches($source,'public static class WhaleTextDestination').Count -ne 1) { throw 'source_invalid' }
  $source = $source.Replace('public static class WhaleTextDestination','public static partial class WhaleTextDestination')
  $extension = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-owned-text-write.cs'))
  Add-Type -TypeDefinition ($source + "`n" + $extension)
  $initialDeadline = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 8000
  $request = [WhaleTextDestination]::ReadWriteLine($initialDeadline) | ConvertFrom-Json
  $keys = @($request.PSObject.Properties.Name)
  $expected = @('operationId','filePath','parentIdentity','textSha256','textBase64','expiresAtMs')
  if ($request -is [Array] -or $keys.Count -ne 6 -or @($keys | Where-Object { $_ -notin $expected }).Count -ne 0 -or
    $request.operationId -isnot [string] -or $request.operationId -cnotmatch '\A[a-f0-9]{48}\z' -or
    $request.filePath -isnot [string] -or $request.parentIdentity -isnot [string] -or
    $request.textSha256 -isnot [string] -or $request.textBase64 -isnot [string] -or
    ($request.expiresAtMs -isnot [long] -and $request.expiresAtMs -isnot [int])) { throw 'payload_invalid' }
  $operationId = $request.operationId
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($request.expiresAtMs -le $nowMs -or $request.expiresAtMs -gt $nowMs + 8000) { throw 'deadline' }
  $ready = [Action]{
    @{operationId=$operationId;status='ready'} | ConvertTo-Json -Compress | ForEach-Object { [Console]::Out.WriteLine($_) }
    [Console]::Out.Flush()
  }
  $commit = [Func[bool]]{
    $row = [WhaleTextDestination]::ReadWriteLine($request.expiresAtMs) | ConvertFrom-Json
    $names = @($row.PSObject.Properties.Name)
    return ($row -isnot [Array] -and $names.Count -eq 2 -and
      @($names | Where-Object { $_ -notin @('operationId','commit') }).Count -eq 0 -and
      $row.operationId -is [string] -and $row.operationId -ceq $operationId -and $row.commit -is [bool] -and $row.commit)
  }
  $digest = [WhaleTextDestination]::WriteOwned($request.filePath,$request.parentIdentity,$request.textSha256,$request.textBase64,$request.expiresAtMs,$ready,$commit)
  @{operationId=$operationId;status='saved';textSha256=$digest} | ConvertTo-Json -Compress
} catch {
  # The write may have happened. Never claim no-write or log path/body/errors.
  @{operationId=$operationId;status='uncertain'} | ConvertTo-Json -Compress
  exit 1
}
