<#
Read-only field inspection for the host's search/draft classification.

The host only treats an edit control as a search box when real UIA evidence says so:
HelpText/LabeledBy matching a search word, or a SearchBox-like AutomationId/ClassName
together with the matching Name, plus LocalizedControlType "搜索框". WeChat's box has
been classified as unknown in real runs, so this script prints exactly the properties
that decision reads. It sends no input, clicks nothing, focuses nothing and writes no file.

Reading the focused element only works if the target app keeps focus, which a terminal
run takes away. So the default mode walks the target window's own tree instead and lists
every edit control inside it:

  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/inspect-focused-field.ps1 -WindowTitle 微信

With no -WindowTitle it falls back to the focused element, waiting -DelaySeconds first so
the window can be focused after the command starts.
#>
param([string]$WindowTitle = '', [int]$ProcessId = 0, [int]$DelaySeconds = 0, [int]$MaxNodes = 600)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Prop($element, $property) {
  try {
    $value = $element.GetCurrentPropertyValue($property)
    if ($null -eq $value -or $value -eq [System.Windows.Automation.AutomationElement]::NotSupported) { return '' }
    if ($value -is [System.Windows.Automation.ControlType]) { return $value.ProgrammaticName }
    return [string]$value
  } catch { return '' }
}
function Shallow($element) {
  if (-not $element) { return $null }
  return [ordered]@{
    controlType = Prop $element ([System.Windows.Automation.AutomationElement]::ControlTypeProperty)
    name = Prop $element ([System.Windows.Automation.AutomationElement]::NameProperty)
  }
}
function Describe($element, [int]$depth) {
  $rect = $element.Current.BoundingRectangle
  $labeledBy = $null
  try { if ($element.Current.LabeledBy) { $labeledBy = Shallow $element.Current.LabeledBy } } catch { $labeledBy = $null }
  return [ordered]@{
    depth = $depth
    controlType = Prop $element ([System.Windows.Automation.AutomationElement]::ControlTypeProperty)
    localizedControlType = Prop $element ([System.Windows.Automation.AutomationElement]::LocalizedControlTypeProperty)
    name = Prop $element ([System.Windows.Automation.AutomationElement]::NameProperty)
    className = Prop $element ([System.Windows.Automation.AutomationElement]::ClassNameProperty)
    automationId = Prop $element ([System.Windows.Automation.AutomationElement]::AutomationIdProperty)
    helpText = Prop $element ([System.Windows.Automation.AutomationElement]::HelpTextProperty)
    isPassword = (Prop $element ([System.Windows.Automation.AutomationElement]::IsPasswordProperty)) -eq 'True'
    isEnabled = (Prop $element ([System.Windows.Automation.AutomationElement]::IsEnabledProperty)) -eq 'True'
    labeledBy = $labeledBy
    rect = @{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
  }
}

if ($WindowTitle -or $ProcessId) {
  $candidates = @()
  foreach ($window in ([System.Windows.Automation.AutomationElement]::RootElement).FindAll(
      [System.Windows.Automation.TreeScope]::Children,
      [System.Windows.Automation.Condition]::TrueCondition)) {
    try { $name = [string]$window.Current.Name; $windowProcess = [int]$window.Current.ProcessId } catch { continue }
    if ($ProcessId -and $windowProcess -ne $ProcessId) { continue }
    if ($WindowTitle -and $name -notlike "*$WindowTitle*") { continue }
    $candidates += $window
  }
  if (-not $candidates.Count) { Write-Output ('{"available":false,"reason":"window_not_found","title":"' + $WindowTitle + '","processId":' + $ProcessId + '}'); exit 1 }

  $edits = @()
  $visited = 0
  foreach ($window in $candidates) {
    $stack = New-Object System.Collections.Stack
    $stack.Push(@($window, 0))
    while ($stack.Count -gt 0 -and $visited -lt $MaxNodes) {
      $entry = $stack.Pop()
      $element = $entry[0]; $depth = [int]$entry[1]
      $visited++
      try { $controlType = [string]$element.Current.ControlType.ProgrammaticName } catch { continue }
      if ($controlType -eq 'ControlType.Edit') { $edits += Describe $element $depth }
      if ($depth -ge 12) { continue }
      try { $child = $walker.GetFirstChild($element) } catch { continue }
      while ($child) {
        $stack.Push(@($child, $depth + 1))
        try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
      }
    }
  }
  [ordered]@{
    available = $true
    window = (Shallow $candidates[0])
    windowsMatched = $candidates.Count
    nodesVisited = $visited
    editCount = $edits.Count
    edits = $edits
  } | ConvertTo-Json -Depth 6
  exit 0
}

if ($DelaySeconds -gt 0) {
  Write-Output ("focus the field now; capturing in {0}s" -f $DelaySeconds)
  Start-Sleep -Seconds $DelaySeconds
}
$focus = [System.Windows.Automation.AutomationElement]::FocusedElement
if (-not $focus) { Write-Output '{"available":false,"reason":"focused_element_unavailable"}'; exit 1 }
[ordered]@{ available = $true; mode = 'focus'; field = (Describe $focus 0) } | ConvertTo-Json -Depth 6
