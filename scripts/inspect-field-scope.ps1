<#
Read-only field-scope diff for the search box.

The host binds a task to a field by hashing the field's UIA surroundings
(anchorHash / businessHash / contextHash / parentRuntimeId). When the field is
later found by the very same runtime id, focus restore still re-tests those
hashes and refuses with field_scope_changed when any of them moved. This script
reproduces that comparison on the live app: it prints the field context, then
optionally focuses the field with UIA SetFocus, waits, finds the same runtime id
again and prints the second context plus which component changed.

It types nothing, clicks nothing and writes no file. SetFocus only moves keyboard
focus to the field you point it at (the same thing the host does).

  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/inspect-field-scope.ps1 -WindowTitle 微信 -Focus
#>
param([string]$WindowTitle = '微信', [int]$ProcessId = 0, [string]$ClassName = 'mmui::XValidatorTextEdit',
  [switch]$Focus, [int]$DelaySeconds = 0, [int]$MaxNodes = 800)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$source = Get-Content -Raw (Join-Path $PSScriptRoot '..\desktop\windows-input.ps1')
$contextStart = $source.IndexOf('function Rect-Object')
$contextEnd = $source.IndexOf('function Get-UiaPointInfo')
$logicalStart = $source.IndexOf('function Test-LogicalFieldContext')
$logicalEnd = $source.IndexOf('function Assert-FocusRestoreDeadline')
if ($contextStart -lt 0 -or $contextEnd -le $contextStart -or $logicalStart -lt 0 -or $logicalEnd -le $logicalStart) {
  Write-Output '{"available":false,"reason":"source_slice_failed"}'; exit 1
}
$code = $source.Substring($contextStart, $contextEnd - $contextStart) + [Environment]::NewLine +
  $source.Substring($logicalStart, $logicalEnd - $logicalStart)
. ([scriptblock]::Create($code))

$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Find-Window {
  foreach ($window in ([System.Windows.Automation.AutomationElement]::RootElement).FindAll(
      [System.Windows.Automation.TreeScope]::Children,
      [System.Windows.Automation.Condition]::TrueCondition)) {
    try { $name = [string]$window.Current.Name; $windowProcess = [int]$window.Current.ProcessId } catch { continue }
    if ($ProcessId -and $windowProcess -ne $ProcessId) { continue }
    if ($WindowTitle -and $name -notlike "*$WindowTitle*") { continue }
    return $window
  }
  return $null
}

function Find-Edits($root) {
  $found = @()
  $visited = 0
  $stack = New-Object System.Collections.Stack
  $stack.Push(@($root, 0))
  while ($stack.Count -gt 0 -and $visited -lt $MaxNodes) {
    $entry = $stack.Pop()
    $element = $entry[0]; $depth = [int]$entry[1]
    $visited++
    try { $controlType = [string]$element.Current.ControlType.ProgrammaticName } catch { continue }
    if ($controlType -eq 'ControlType.Edit') {
      try {
        if (-not $ClassName -or [string]$element.Current.ClassName -cmatch $ClassName) {
          $found += @{ element = $element; depth = $depth }
        }
      } catch { }
    }
    if ($depth -ge 12) { continue }
    try { $child = $walker.GetFirstChild($element) } catch { continue }
    while ($child) {
      $stack.Push(@($child, $depth + 1))
      try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
    }
  }
  return @{ edits = $found; visited = $visited }
}

function Find-ByRuntimeId($root, $runtimeId) {
  $visited = 0
  $stack = New-Object System.Collections.Stack
  $stack.Push($root)
  while ($stack.Count -gt 0 -and $visited -lt $MaxNodes) {
    $element = $stack.Pop()
    $visited++
    try {
      if (($element.GetRuntimeId() -join ',') -ceq ($runtimeId -join ',')) { return $element }
      $child = $walker.GetFirstChild($element)
    } catch { continue }
    while ($child) {
      $stack.Push($child)
      try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
    }
  }
  return $null
}

function Summarize($element) {
  $info = Get-UiaElementInfo $element
  $context = Get-UiaFieldContext $element
  if (-not $context) { return @{ available = $false; error = 'field_context_unavailable' } }
  $rect = $element.Current.BoundingRectangle
  return @{
    available = $true
    runtimeId = @($element.GetRuntimeId())
    name = [string]$element.Current.Name
    className = [string]$element.Current.ClassName
    rect = @{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
    role = $context.role
    sensitive = $context.sensitive
    uniqueEdit = $context.uniqueEdit
    parentRuntimeId = @($context.parentRuntimeId)
    contextHash = $context.contextHash
    anchorHash = $context.anchorHash
    ancestorsHash = $context.ancestorsHash
    peersHash = $context.peersHash
    businessHash = $context.businessHash
    businessProfile = $context.businessProfile
    transientPeersPresent = $context.transientPeersPresent
  }
}

function Diff($before, $after) {
  if (-not $before.available -or -not $after.available) { return @{ comparable = $false } }
  return @{
    comparable = $true
    parentRuntimeIdSame = (($before.parentRuntimeId -join ',') -ceq ($after.parentRuntimeId -join ','))
    anchorHashSame = ($before.anchorHash -ceq $after.anchorHash)
    ancestorsHashSame = ($before.ancestorsHash -ceq $after.ancestorsHash)
    peersHashSame = ($before.peersHash -ceq $after.peersHash)
    businessHashSame = ($before.businessHash -ceq $after.businessHash)
    contextHashSame = ($before.contextHash -ceq $after.contextHash)
    roleSame = ($before.role -ceq $after.role)
    uniqueEditSame = ($before.uniqueEdit -eq $after.uniqueEdit)
    sensitiveSame = ($before.sensitive -eq $after.sensitive)
  }
}

$window = Find-Window
if (-not $window) { Write-Output '{"available":false,"reason":"window_not_found"}'; exit 1 }
$scan = Find-Edits $window
if (-not $scan.edits.Count) { Write-Output ('{"available":false,"reason":"edit_not_found","nodesVisited":' + $scan.visited + '}'); exit 1 }
$target = $scan.edits[0].element
$before = Summarize $target
$result = [ordered]@{ available = $true; nodesVisited = $scan.visited; editMatches = $scan.edits.Count; before = $before }

if ($Focus) {
  if ($DelaySeconds -gt 0) { Start-Sleep -Seconds $DelaySeconds }
  $target.SetFocus()
  $samples = @()
  for ($i = 0; $i -lt 10; $i++) {
    try { $samples += ([string]([System.Windows.Automation.AutomationElement]::FocusedElement.Current.ClassName)) } catch { $samples += 'unavailable' }
    Start-Sleep -Milliseconds 100
  }
  $result.focusSamples = $samples
  Start-Sleep -Milliseconds 400
  $again = Find-ByRuntimeId $window $before.runtimeId
  if (-not $again) { $result.after = @{ available = $false; error = 'runtime_id_gone' } }
  else {
    $after = Summarize $again
    $result.after = $after
    $result.diff = Diff $before $after
    $info = Get-UiaElementInfo $again
    $result.logicalContextStillMatches = (Test-LogicalFieldContext $info $before)
    try { $result.focusedClassName = [string]([System.Windows.Automation.AutomationElement]::FocusedElement.Current.ClassName) } catch { $result.focusedClassName = '' }
  }
}

$result | ConvertTo-Json -Depth 8
