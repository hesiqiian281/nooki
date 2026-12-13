
param([string]$Needle = '文件传输助手')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$procs = Get-Process | Where-Object { $_.ProcessName -match 'Weixin|WeChat' }
foreach ($p in $procs) {
  "PROC $($p.ProcessName) pid=$($p.Id) title=$($p.MainWindowTitle)"
  $windows = @($root.FindAll([System.Windows.Automation.TreeScope]::Children,
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $p.Id))))
  "  windows=$($windows.Count)"
  foreach ($w in $windows) {
    "  WIN name=$($w.Current.Name) class=$($w.Current.ClassName) rect=$($w.Current.BoundingRectangle)"
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $queue = New-Object System.Collections.Queue
    $queue.Enqueue($w)
    $scanned = 0; $rows = 0; $matches = @()
    while ($queue.Count -gt 0 -and $scanned -lt 6000) {
      $cur = $queue.Dequeue(); $scanned++
      try {
        $ct = [string]$cur.Current.ControlType.ProgrammaticName
        if ($ct -eq 'ControlType.ListItem' -or $ct -eq 'ControlType.TreeItem') { $rows++ }
        $name = [string]$cur.Current.Name
        if ($name -and $name.IndexOf($Needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
          $matches += ("    HIT name='$name' ct=$ct offscreen=$($cur.Current.IsOffscreen) enabled=$($cur.Current.IsEnabled) rect=$($cur.Current.BoundingRectangle)")
        }
        $child = $walker.GetFirstChild($cur)
        while ($child) { $queue.Enqueue($child); $child = $walker.GetNextSibling($child) }
      } catch { }
    }
    "  scanned=$scanned rows=$rows matches=$($matches.Count)"
    $matches | Select-Object -First 12
  }
}
