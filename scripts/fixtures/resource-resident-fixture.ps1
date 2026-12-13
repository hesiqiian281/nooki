param([switch]$Server)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if (-not $Server) { throw 'fixture_server_required' }
while ($null -ne ($line=[Console]::In.ReadLine())) {
    $request=$line | ConvertFrom-Json
    if ($request.mode -eq 'hang') { Start-Sleep -Seconds 60 }
    elseif ($request.mode -eq 'invalid') { [Console]::Out.WriteLine('invalid-owned-fixture'); [Console]::Out.Flush() }
    elseif ($request.mode -eq 'ok') {
        Start-Sleep -Milliseconds 1200
        [Console]::Out.WriteLine((@{id=$request.id;result=@{ok=$true}} | ConvertTo-Json -Compress))
        [Console]::Out.Flush()
    } else { throw 'fixture_mode_denied' }
}
