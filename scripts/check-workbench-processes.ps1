# Pure gate helpers; never stop a process or inspect its windows/arguments.
function Get-GateNodeTestArguments {
  param([ValidateRange(0,32)][int]$Concurrency = 0)
  if ($Concurrency -eq 0) { return @('test') }
  return @('test', '--', ('--test-concurrency=' + $Concurrency))
}

function Get-WorkbenchGateProcessState {
  param([Parameter(Mandatory = $true)][string]$RepoRoot, [object[]]$Processes = @())
  $rootPath = [System.IO.Path]::GetFullPath($RepoRoot).TrimEnd('\', '/') + '\'
  $workbenchCount = 0
  $unrelatedCount = 0
  $unknownCount = 0
  foreach ($candidate in $Processes) {
    try {
      $executable = [string]$candidate.Path
      if (-not $executable -or -not [System.IO.Path]::IsPathRooted($executable)) { $unknownCount++; continue }
      $fullExecutable = [System.IO.Path]::GetFullPath($executable)
      if ($fullExecutable.StartsWith($rootPath, [System.StringComparison]::OrdinalIgnoreCase)) { $workbenchCount++ }
      else { $unrelatedCount++ }
    } catch { $unknownCount++ }
  }
  return [pscustomobject]@{ Busy = ($workbenchCount -gt 0 -or $unknownCount -gt 0)
    WorkbenchCount = $workbenchCount; UnrelatedCount = $unrelatedCount; UnknownCount = $unknownCount }
}
