# Pure validation only. ASCII source for Windows PowerShell 5.1; no file/process/network calls.
function Test-ReplayLaunchParameters {
  param([string]$Action, [int]$DebugPort, [int]$StubPort, [int]$MainInspectPort,
    [string]$Profile, [string]$RunId, [int]$ReadyTimeoutSeconds, [string]$EnginePortOverride)
  $problem = $null
  if ($Action -notin @('start', 'stop', 'restore', 'status')) { $problem = @('invalid_action', 'Action', 'Action must be start, stop, restore or status.') }
  elseif ($Profile -notin @('isolated', 'real')) { $problem = @('invalid_profile', 'Profile', 'Profile must be isolated or real.') }
  elseif ($ReadyTimeoutSeconds -lt 1 -or $ReadyTimeoutSeconds -gt 3600) { $problem = @('number_out_of_range', 'ReadyTimeoutSeconds', 'ReadyTimeoutSeconds must be 1..3600.') }
  elseif ($RunId -and $RunId -cnotmatch '^[A-Za-z0-9_-]{1,64}$') { $problem = @('invalid_run_id', 'RunId', 'RunId must be 1..64 letters, digits, underscore or hyphen; paths are forbidden.') }
  elseif ($Action -in @('start', 'restore') -and -not $RunId) { $problem = @('run_id_required', 'RunId', 'Start/restore requires a RunId for owned artifacts and cleanup.') }
  elseif ($Action -eq 'start' -and $StubPort -eq 0) { $problem = @('stub_port_required', 'StubPort', 'Start requires an explicit local stub port.') }
  elseif ($Action -eq 'start' -and $EnginePortOverride -and $EnginePortOverride.Trim() -ne '18181') { $problem = @('engine_port_mismatch', 'WHALE_ENGINE_PORT', 'Replay requires engine port 18181; remove the override in this terminal.') }
  if (-not $problem -and $Action -eq 'start') {
    $used = @()
    foreach ($entry in @(@('DebugPort', $DebugPort), @('StubPort', $StubPort), @('MainInspectPort', $MainInspectPort))) {
      $value = [int]$entry[1]
      if ($value -lt 0 -or $value -gt 65535) { $problem = @('port_out_of_range', $entry[0], 'Port must be 0 or 1..65535.'); break }
      if ($value -eq 18181) { $problem = @('engine_port_reserved', $entry[0], '18181 is reserved for the replay engine.'); break }
      if ($value -ne 0 -and $used -contains $value) { $problem = @('port_collision', $entry[0], 'Stub, CDP and main inspector ports must be distinct.'); break }
      if ($value -ne 0) { $used += $value }
    }
  }
  if ($problem) { return [pscustomobject]@{ ok = $false; code = $problem[0]; field = $problem[1]; error = $problem[2]; exitCode = 2; startedNothing = $true } }
  return [pscustomobject]@{ ok = $true }
}
