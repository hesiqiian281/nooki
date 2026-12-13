# Replay harness native helper (UIA only; no mouse/keyboard injection).
# ASCII-only source: every non-ASCII value arrives base64-encoded UTF-8 from Node.
#   -Action approve      : click the allow-button of an explicit allowlist of native dialogs
#                          owned by the app we launched. Anything else is logged and left
#                          unanswered, so a send-class confirmation can never be approved.
#   -Action wechat-check : prove the target window and the target conversation exist.
#   -Action move-window  : move that same window handle onto another physical display. It takes only
#                          a handle and a display index; every coordinate is derived from the monitor
#                          layout at run time, so no scenario carries a hardcoded point.
#   -Action display-preflight : read-only. Enumerate the displays and report, per display, bounds,
#                          working area and effective DPI. It does NOT decide whether the
#                          cross_display scenario can run (that judgement is evalDisplayPreflight in
#                          scripts/replay-verdict.cjs, so --selfcheck can prove it); ok/enumerated
#                          mean only that the enumeration worked.
param(
  [ValidateSet('approve', 'wechat-check', 'move-window', 'display-preflight')]
  [string]$Action = 'approve',
  [int]$OwnerPid = 0,
  [string]$AllowBase64 = '',
  [string]$ProcessNamesBase64 = '',
  [string]$TitleBase64 = '',
  [string]$NeedleBase64 = '',
  [string]$LogPath = '',
[string]$GateLog = '',
  [long]$TargetHandle = 0,
  [int]$DisplayIndex = 0,
  [int]$TimeoutSeconds = 60,
  [int]$PollMs = 250,
  # Approval proof is opt-in: without it this script behaves exactly as before (one click attempt, one
  # focus attempt, unchanged log). With it, a click is only called an approval after the dialog it
  # clicked is gone, and the raise-the-target step is retried before it is reported as refused.
  [switch]$ApprovalProof,
  [int]$ConfirmMs = 3000
)
$ErrorActionPreference = 'Stop'
# Answering the box hands the foreground to the box owner; the host then refuses its next guarded frame
# unless the allowlisted target is foreground. A second and third SetForegroundWindow are cheap next to a
# run that pauses for the rest of its budget, so the retry count follows the proof switch.
$focusTries = 1
if ($ApprovalProof) { $focusTries = 3 }
# Per-monitor DPI has to be claimed before the automation assemblies load: loading UIA locks the
# process into system awareness, and a system-aware caller is handed the SYSTEM dpi for every
# display (a 100% display then reads the same 144 as a 150% one). The granted mode travels out in
# the display-preflight JSON so the verdict can refuse a reading that was taken the wrong way.
$script:processDpiMode = 'none'
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class ReplayDpiBoot {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@ -ErrorAction Stop
  if ([ReplayDpiBoot]::SetProcessDpiAwarenessContext([IntPtr](-4))) { $script:processDpiMode = 'pmv2' }
  elseif ([ReplayDpiBoot]::SetProcessDpiAwareness(2) -eq 0) { $script:processDpiMode = 'pm' }
  elseif ([ReplayDpiBoot]::SetProcessDPIAware()) { $script:processDpiMode = 'system' }
} catch { $script:processDpiMode = 'none' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$auto = [System.Windows.Automation.AutomationElement]
$scopeChildren = [System.Windows.Automation.TreeScope]::Children
$scopeDesc = [System.Windows.Automation.TreeScope]::Descendants
$anyCondition = [System.Windows.Automation.Condition]::TrueCondition
$buttonCondition = New-Object System.Windows.Automation.PropertyCondition($auto::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$utf8 = New-Object System.Text.UTF8Encoding($false)
$newline = [Environment]::NewLine
$interopSource = @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class ReplayWindows {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  static List<IntPtr> collect = new List<IntPtr>();
  // Every HWND of one process, top-level and nested: a modal task dialog may be created as a
  // child of the app window, which the UIA top-level view never reports.
  public static List<IntPtr> AppWindows(uint pid) {
    collect = new List<IntPtr>();
    EnumProc visit = delegate(IntPtr h, IntPtr p) {
      uint owner; GetWindowThreadProcessId(h, out owner);
      if (owner == pid) collect.Add(h);
      if (owner == pid) EnumChildWindows(h, delegate(IntPtr c, IntPtr cp) {
        uint childOwner; GetWindowThreadProcessId(c, out childOwner);
        if (childOwner == pid) collect.Add(c);
        return true;
      }, IntPtr.Zero);
      return true;
    };
    EnumWindows(visit, IntPtr.Zero);
    return collect;
  }
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
  public static IntPtr FindButton(IntPtr dialog, string text) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(dialog, delegate(IntPtr c, IntPtr cp) {
      if (found != IntPtr.Zero) return true;
      StringBuilder cls = new StringBuilder(64); GetClassName(c, cls, 64);
      if (cls.ToString() != "Button") return true;
      StringBuilder title = new StringBuilder(256); GetWindowText(c, title, 256);
      if (title.ToString() == text) found = c;
      return true;
    }, IntPtr.Zero);
    return found;
  }
  // A task dialog button answers WM_COMMAND from its dialog; BM_CLICK is the fallback.
  public static bool ClickButton(IntPtr dialog, IntPtr button) {
    int id = GetDlgCtrlID(button);
    if (id != 0) SendMessage(dialog, 0x0111, (IntPtr)id, button);
    SendMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero);
    return true;
  }
  public static string Describe(IntPtr h) {
    StringBuilder cls = new StringBuilder(96); GetClassName(h, cls, 96);
    StringBuilder title = new StringBuilder(512); GetWindowText(h, title, 512);
    return cls.ToString() + "" + title.ToString() + "" + (IsWindowVisible(h) ? "1" : "0");
  }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  public static uint PidOf(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }
  public static string TitleOf(IntPtr h) { StringBuilder t = new StringBuilder(512); GetWindowText(h, t, 512); return t.ToString(); }
  // ---- display geometry (move-window) ----
  // The move action must not accept a coordinate: another machine or another scaling factor would
  // put a hardcoded point on the wrong display. The layout is resolved once, here, and leaves as
  // text, because passing value types by [ref] is the fragile part of this interop.
  [StructLayout(LayoutKind.Sequential)]
  public struct ReplayRect { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)]
  public struct ReplayMonitorInfo { public int cbSize; public ReplayRect rcMonitor; public ReplayRect rcWork; public uint dwFlags; }
  public delegate bool MonitorProc(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data);
  [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc cb, IntPtr data);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr monitor, ref ReplayMonitorInfo info);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out ReplayRect rect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr monitor, int dpiType, out uint dpiX, out uint dpiY);
  static List<IntPtr> monitorList = new List<IntPtr>();
  public static List<IntPtr> Monitors() {
    monitorList = new List<IntPtr>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr m, IntPtr dc, IntPtr r, IntPtr d) { monitorList.Add(m); return true; }, IntPtr.Zero);
    return monitorList;
  }
  // Effective DPI per physical display (96 = 100%). When the shcore call is unavailable the answer
  // degrades to 96: the move still happens, only the DIP-preserving resize is skipped.
  public static uint DpiOf(IntPtr monitor) {
    uint dx; uint dy;
    if (monitor == IntPtr.Zero) return 96;
    try { if (GetDpiForMonitor(monitor, 0, out dx, out dy) != 0) return 96; } catch { return 96; }
    return dx == 0 ? (uint)96 : dx;
  }
  // handle|x|y|w|h|workX|workY|workW|workH|dpi -- one line per display, in virtual-desktop order.
  public static string[] MonitorRows() {
    List<string> rows = new List<string>();
    foreach (IntPtr m in Monitors()) {
      ReplayMonitorInfo info = new ReplayMonitorInfo();
      info.cbSize = Marshal.SizeOf(typeof(ReplayMonitorInfo));
      if (!GetMonitorInfo(m, ref info)) continue;
      rows.Add(m.ToInt64() + "|" + info.rcMonitor.Left + "|" + info.rcMonitor.Top + "|"
        + (info.rcMonitor.Right - info.rcMonitor.Left) + "|" + (info.rcMonitor.Bottom - info.rcMonitor.Top) + "|"
        + info.rcWork.Left + "|" + info.rcWork.Top + "|" + (info.rcWork.Right - info.rcWork.Left) + "|"
        + (info.rcWork.Bottom - info.rcWork.Top) + "|" + DpiOf(m));
    }
    return rows.ToArray();
  }
  // "x|y|w|h" of the outer rect in physical pixels; empty means the handle is gone or not a window.
  public static string WindowRectText(IntPtr h) {
    ReplayRect r;
    if (!GetWindowRect(h, out r)) return "";
    return r.Left + "|" + r.Top + "|" + (r.Right - r.Left) + "|" + (r.Bottom - r.Top);
  }
  public static uint CurrentDpi(IntPtr h) { return DpiOf(MonitorFromWindow(h, 2)); }
  // "dpi|ok" | "|dpi_unavailable" | "|monitor_missing" for the display under (x, y).
  // DpiOf's 96 fallback is deliberately NOT reused: for the cross-display preflight "cannot read
  // the scaling" and "100% scaling" are different facts, and collapsing them would turn an
  // unreadable second display into a false "same scale ratio" verdict.
  [StructLayout(LayoutKind.Sequential)]
  public struct ReplayPoint { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(ReplayPoint pt, uint flags);
  public static string DpiAt(int x, int y) {
    ReplayPoint pt = new ReplayPoint();
    pt.X = x;
    pt.Y = y;
    IntPtr monitor = MonitorFromPoint(pt, 2);
    if (monitor == IntPtr.Zero) return "|monitor_missing";
    uint dx; uint dy;
    try { if (GetDpiForMonitor(monitor, 0, out dx, out dy) != 0) return "|dpi_unavailable"; }
    catch { return "|dpi_unavailable"; }
    if (dx == 0) return "|dpi_unavailable";
    return dx + "|ok";
  }
  // SWP_NOZORDER|SWP_NOACTIVATE|SWP_NOOWNERZORDER: the move must never steal focus, otherwise the
  // harness itself becomes the reason the task stopped.
  public static bool Move(IntPtr h, int x, int y, int cx, int cy) { return SetWindowPos(h, IntPtr.Zero, x, y, cx, cy, 0x0214); }
}
'@
Add-Type -TypeDefinition $interopSource -Language CSharp


function Decode-Text([string]$encoded) {
  if (-not $encoded) { return '' }
  return $utf8.GetString([System.Convert]::FromBase64String($encoded))
}
function Write-Line([string]$text) {
  if ($LogPath) { [System.IO.File]::AppendAllText($LogPath, $text + $newline, $utf8) }
  # UTF-8 bytes straight to the pipe: Write-Output would encode with the console code page
  # (GBK here) and mangle every Chinese name the caller parses back.
  $bytes = $utf8.GetBytes($text + $newline)
  $stream = [System.Console]::OpenStandardOutput()
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Flush()
}
function Get-OwnerProcessName([int]$processId) {
  try { return (Get-Process -Id $processId -ErrorAction Stop).ProcessName } catch { return '' }
}
function Get-ButtonNames($window) {
  $names = @()
  foreach ($button in $window.FindAll($scopeDesc, $buttonCondition)) {
    try { $name = [string]$button.Current.Name; if ($name) { $names += $name } } catch { }
  }
  return @($names)
}
function Get-Stamp { return (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') }
# ConvertFrom-Json hands back a JSON array as ONE pipeline item in Windows PowerShell 5.1, so
# @(... | ConvertFrom-Json) yields a 1-element array whose element is the array. Unroll it
# explicitly, otherwise every title comparison silently compares against 'System.Object[]'.
function ConvertFrom-JsonArray([string]$encoded) {
  $parsed = Decode-Text $encoded | ConvertFrom-Json
  $rows = @()
  foreach ($entry in @($parsed)) { $rows += ,$entry }
  return @($rows)
}

function Save-ScreenShot([string]$path) {
  if (-not $path) { return $false }
  $bounds = $null
  try {
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Windows.Forms
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  } catch { return $false }
  if (-not $bounds) { return $false }
  try {
    $bitmap = New-Object System.Drawing.Bitmap([int]$bounds.Width, [int]$bounds.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen([int]$bounds.X, [int]$bounds.Y, 0, 0, $bitmap.Size)
    $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose(); $bitmap.Dispose()
    return $true
  } catch { return $false }
}
function Get-OwnerTree($root, [int]$pid) {
  $rows = @()
  $classCondition = New-Object System.Windows.Automation.PropertyCondition($auto::ClassNameProperty, '#32770')
  try {
    foreach ($node in $root.FindAll($scopeDesc, $classCondition)) {
      $rows += ([ordered]@{ controlType = 'msgbox'; className = '#32770'; name = '' })
    }
  } catch { }
  try {
    foreach ($node in $root.FindAll($scopeChildren, $anyCondition)) {
      $nodePid = 0
      try { $nodePid = [int]$node.Current.ProcessId } catch { continue }
      if ($nodePid -ne $pid) { continue }
      $controlType = ''
      try { $controlType = [string]$node.Current.ControlType.ProgrammaticName } catch { }
      $className = ''
      try { $className = [string]$node.Current.ClassName } catch { }
      if ($controlType -ne 'ControlType.Window' -and $className -ne '#32770') { continue }
      $name = ''
      try { $name = [string]$node.Current.Name } catch { }
      $rows += ([ordered]@{ controlType = $controlType; className = $className; name = $name.Substring(0, [Math]::Min(60, $name.Length)) })
    }
  } catch { }
  return @($rows)
}

# A gate decides whether an allowlisted dialog may be answered FOR THE STEP THAT IS PENDING.
# The app writes one machine-readable row per step, so the check is evidence-based, not a heuristic:
# the newest 'Computer step audit tool=' must be computer_type_text and the newest field_policy row
# must be field_draft. Anything else leaves the box unanswered.
function Test-TypeStepGate([string]$path) {
  if (-not $path) { return $false }
  $tail = @()
  try { $tail = @(Get-Content -LiteralPath $path -Tail 80 -Encoding UTF8 -ErrorAction Stop) } catch { return $false }
  $tool = ''
  $fieldReason = ''
  foreach ($line in $tail) {
    $m = [regex]::Match($line, 'Computer step audit tool=([A-Za-z0-9_]+)')
    if ($m.Success) { $tool = $m.Groups[1].Value }
    $f = [regex]::Match($line, '"event":"field_policy".*?"reason":"([a-z_]+)"')
    if ($f.Success) { $fieldReason = $f.Groups[1].Value }
  }
  return (($tool -eq 'computer_type_text') -and ($fieldReason -eq 'field_draft'))
}

function Test-EntryGate($entry) {
  $gate = ''
  if ($entry.PSObject.Properties['gate']) { $gate = [string]$entry.gate }
  if (-not $gate) { return $true }
  if ($gate -ne 'type_draft') { return $false }
  return (Test-TypeStepGate $GateLog)
}

# Answering the box hands activation back to the box owner (the app). The host then restores the
# target field and takes a fresh guarded frame that requires the target to be foreground
# (desktop/computer-confirm-action.js:66-74); when the app is the one raised, that frame can be
# refused (run bb10e6d55192 stopped with focus_restore_failed). Re-activate the allowlisted target
# window once after each approval so the host sees the foreground it is about to prove.
function Get-ForegroundInfo {
  $handle = [ReplayWindows]::GetForegroundWindow()
  return [ordered]@{ pid = [int][ReplayWindows]::PidOf($handle); title = [ReplayWindows]::TitleOf($handle) }
}

function Show-TargetForeground {
  param([string[]]$names, [string]$tag, [int]$tries = 1)
  $target = $null
  foreach ($name in @($names)) {
    if (-not $name) { continue }
    $candidate = Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($candidate) { $target = $candidate; break }
  }
  if (-not $target) {
    Write-Line ((@{ ts = (Get-Stamp); action = 'post_focus'; tag = $tag; skipped = 'target process has no window' } | ConvertTo-Json -Compress))
    return
  }
  $attempt = 0
  $budget = [Math]::Max(1, $tries)
  $set = $false
  $restored = $false
  $foreground = Get-ForegroundInfo
  while ($attempt -lt $budget) {
    $attempt = $attempt + 1
    [ReplayWindows]::ShowWindow($target.MainWindowHandle, 9) | Out-Null
    $set = [ReplayWindows]::SetForegroundWindow($target.MainWindowHandle)
    Start-Sleep -Milliseconds 250
    $foreground = Get-ForegroundInfo
    if ($foreground.pid -eq $target.Id) { $restored = $true; break }
  }
  $title = [string]$foreground.title
  # set is the API's own return value and it is routinely false while the window really did come
  # forward (run d4b1694994c4 logged set=false with foregroundPid == targetPid), so the pid comparison
  # is reported next to it and is what the proof judge reads.
  Write-Line ((@{ ts = (Get-Stamp); action = 'post_focus'; tag = $tag; set = [bool]$set; restored = $restored
      tries = $attempt; targetPid = $target.Id; foregroundPid = $foreground.pid
      foregroundTitle = $title.Substring(0, [Math]::Min(40, $title.Length)) } | ConvertTo-Json -Compress))
}

# A delivered click is not an approval. ClickButton posts WM_COMMAND/BM_CLICK and returns success even
# when the dialog ignores it, and an InvokePattern on a TaskDialog button can be swallowed the same way.
# The one fact that proves the promise behind desktop/main.js:896-916 settled is that the box we clicked
# no longer exists, so poll the process's own HWNDs for that exact title and log the outcome.
function Confirm-ApprovalConsumed {
  param([string]$title, [string]$kind, [string]$button, [string]$source, [int]$budgetMs)
  if (-not $title) { return $false }
  if ($budgetMs -le 0) { return $false }
  $started = Get-Date
  while (((Get-Date) - $started).TotalMilliseconds -lt $budgetMs) {
    $stillOpen = $false
    try {
      foreach ($handle in @([ReplayWindows]::AppWindows([uint32]$OwnerPid))) {
        $parts = @()
        try { $parts = ([ReplayWindows]::Describe($handle)) -split ([char]1) } catch { continue }
        if ($parts.Count -lt 3) { continue }
        if ([string]$parts[1] -eq $title) { $stillOpen = $true; break }
      }
    } catch { }
    if (-not $stillOpen) {
      Write-Line ((@{ ts = (Get-Stamp); action = 'approval_confirmed'; kind = $kind; title = $title
          button = $button; source = $source; waitedMs = [int](((Get-Date) - $started).TotalMilliseconds) } | ConvertTo-Json -Compress))
      return $true
    }
    Start-Sleep -Milliseconds 100
  }
  Write-Line ((@{ ts = (Get-Stamp); action = 'approval_unconsumed'; kind = $kind; title = $title
      button = $button; source = $source; waitedMs = [int](((Get-Date) - $started).TotalMilliseconds)
      reason = 'dialog still present after the click' } | ConvertTo-Json -Compress))
  return $false
}

if ($Action -eq 'approve') {
  $allow = @()
  if ($AllowBase64) { $allow = @(ConvertFrom-JsonArray $AllowBase64) }
  $handled = @{}
  $processNames = @()
  if ($ProcessNamesBase64) { foreach ($entry in @(ConvertFrom-JsonArray $ProcessNamesBase64)) { $processNames += [string]$entry } }
  if (-not $OwnerPid) { Write-Line ((@{ ts = (Get-Stamp); action = 'error'; reason = 'owner pid required' } | ConvertTo-Json -Compress)); exit 2 }
  $startedRow = @{ ts = (Get-Stamp); action = 'approver_started'; ownerPid = $OwnerPid; allowCount = $allow.Count
    timeoutSeconds = $TimeoutSeconds }
  if ($ApprovalProof) { $startedRow['approvalProof'] = $true; $startedRow['confirmMs'] = $ConfirmMs }
  Write-Line ($startedRow | ConvertTo-Json -Compress)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $ownerTreeSlow = $false
  $tick = 0
  $lastSignature = ''
  $lastHwndSignature = ''
  while ((Get-Date) -lt $deadline) {
    $tick = $tick + 1
    $windows = $null
    try { $windows = $auto::RootElement.FindAll($scopeChildren, $anyCondition) } catch {
      Write-Line ((@{ ts = (Get-Stamp); action = 'error'; phase = 'enumerate'; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress))
    }
    $dialogs = @()
    if ($windows) {
      foreach ($window in $windows) {
        $windowPid = 0; $title = ''; $className = ''
        try { $windowPid = [int]$window.Current.ProcessId } catch { continue }
        try { $title = [string]$window.Current.Name } catch { }
        try { $className = [string]$window.Current.ClassName } catch { }
        $dialogs += ([ordered]@{ pid = $windowPid; owner = ($windowPid -eq $OwnerPid); className = $className
            title = $title.Substring(0, [Math]::Min(60, $title.Length)) })
        if ($windowPid -ne $OwnerPid) { continue }
        $entry = $null
        foreach ($candidate in $allow) { if ($title -eq [string]$candidate.title) { $entry = $candidate } }
        if ($entry) {
          if (-not (Test-EntryGate $entry)) {
            $gateKey = 'gate|' + $title
            if (-not $handled.ContainsKey($gateKey)) {
              $handled[$gateKey] = Get-Date
              Write-Line ((@{ ts = (Get-Stamp); action = 'blocked'; title = $title; source = 'uia'
                  reason = 'gate not satisfied for the pending step; left unanswered' } | ConvertTo-Json -Compress))
            }
            continue
          }
          $key = $title + '|' + [string]$entry.button
          $now = Get-Date
          if ($handled.ContainsKey($key) -and ($now - $handled[$key]).TotalSeconds -lt 5) { continue }
          foreach ($button in $window.FindAll($scopeDesc, $buttonCondition)) {
            $buttonName = ''
            try { $buttonName = [string]$button.Current.Name } catch { }
            if ($buttonName -ne [string]$entry.button) { continue }
            $pattern = $null
            if ($button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
              $pattern.Invoke()
              $handled[$key] = $now
              Write-Line ((@{ ts = (Get-Stamp); action = 'approved'; kind = [string]$entry.kind; title = $title
                  button = $buttonName } | ConvertTo-Json -Compress))
              if ($ApprovalProof) {
                Confirm-ApprovalConsumed -title $title -kind ([string]$entry.kind) -button $buttonName -source 'uia-top' -budgetMs $ConfirmMs | Out-Null
              }
            }
          }
          continue
        }
        # A native message box outside the allowlist stays unanswered on purpose.
        if ($className -eq '#32770') {
          $key = 'blocked|' + $title
          if (-not $handled.ContainsKey($key)) {
            $handled[$key] = Get-Date
            Write-Line ((@{ ts = (Get-Stamp); action = 'blocked'; title = $title; buttons = @(Get-ButtonNames $window)
                reason = 'dialog not in allowlist; left unanswered' } | ConvertTo-Json -Compress))
          }
        }
      }
    }
    # ---- native consent box, found by HWND ----
    # The box is drawn inside the app window: UIA's top-level view never lists it, and the
    # screenshot captured during a stuck configure shows it on screen while the confirm await
    # keeps waiting. Enumerate the process's HWNDs instead, match the allowlist by window
    # title, then invoke the button through UIA. Nothing outside the allowlist is ever clicked.
    $hwndRows = @()
    $allHandles = @()
    try { $allHandles = @([ReplayWindows]::AppWindows([uint32]$OwnerPid)) } catch { }
    foreach ($handle in $allHandles) {
      $parts = @()
      try { $parts = ([ReplayWindows]::Describe($handle)) -split ([char]1) } catch { continue }
      if ($parts.Count -lt 3) { continue }
      $hwndClass = [string]$parts[0]
      $hwndTitle = [string]$parts[1]
      $hwndVisible = ([string]$parts[2] -eq '1')
      if ($hwndClass -eq '#32770' -or ($hwndVisible -and $hwndTitle.Length -gt 0 -and $hwndRows.Count -lt 6)) {
        $hwndRows += ([ordered]@{ className = $hwndClass; title = $hwndTitle.Substring(0, [Math]::Min(60, $hwndTitle.Length)); visible = $hwndVisible })
      }
      if (-not $hwndTitle) { continue }
      $entry = $null
      foreach ($candidate in $allow) { if ($hwndTitle -eq [string]$candidate.title) { $entry = $candidate } }
      if (-not $entry) {
        if ($hwndClass -eq '#32770') {
          $blockKey = 'hwnd-blocked|' + $hwndTitle
          if (-not $handled.ContainsKey($blockKey)) {
            $handled[$blockKey] = Get-Date
            Write-Line ((@{ ts = (Get-Stamp); action = 'blocked'; source = 'hwnd'; title = $hwndTitle
                reason = 'dialog not in allowlist; left unanswered' } | ConvertTo-Json -Compress))
          }
        }
        continue
      }
      if (-not (Test-EntryGate $entry)) {
        $gateKey = 'hwnd-gate|' + $hwndTitle
        if (-not $handled.ContainsKey($gateKey)) {
          $handled[$gateKey] = Get-Date
          Write-Line ((@{ ts = (Get-Stamp); action = 'blocked'; title = $hwndTitle; source = 'hwnd'
              reason = 'gate not satisfied for the pending step; left unanswered' } | ConvertTo-Json -Compress))
        }
        continue
      }
      $clickKey = 'hwnd|' + $hwndTitle + '|' + [string]$entry.button
      $clickNow = Get-Date
      if ($handled.ContainsKey($clickKey) -and ($clickNow - $handled[$clickKey]).TotalSeconds -lt 5) { continue }
      $boxElement = $null
      $uiaNames = @()
      $invoked = $false
      # A UIA failure on a TaskDialog is ordinary (its buttons live in a DirectUI host). This used to
      # 'continue', which skipped the button-HWND fallback below and left the box unanswered while the
      # log stayed silent; now the failure is recorded once and the win32 path still runs.
      try {
        $boxElement = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
      } catch {
        $boxElement = $null
        $uiaKey = 'hwnd-uia|' + $hwndTitle
        if (-not $handled.ContainsKey($uiaKey)) {
          $handled[$uiaKey] = $clickNow
          Write-Line ((@{ ts = (Get-Stamp); action = 'uia_unavailable'; source = 'hwnd'; title = $hwndTitle
              reason = 'FromHandle failed; falling back to the button HWND' } | ConvertTo-Json -Compress))
        }
      }
      if ($boxElement) {
        foreach ($button in $boxElement.FindAll($scopeDesc, $buttonCondition)) {
          $buttonName = ''
          try { $buttonName = [string]$button.Current.Name } catch { }
          $uiaNames += $buttonName
          if ($invoked -or $buttonName -ne [string]$entry.button) { continue }
          $clickPattern = $null
          if ($button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$clickPattern)) {
            $clickPattern.Invoke()
            $invoked = $true
            $handled[$clickKey] = $clickNow
            Write-Line ((@{ ts = (Get-Stamp); action = 'approved'; kind = [string]$entry.kind; source = 'uia'
                title = $hwndTitle; button = $buttonName } | ConvertTo-Json -Compress))
            if ($ApprovalProof) {
              Confirm-ApprovalConsumed -title $hwndTitle -kind ([string]$entry.kind) -button $buttonName -source 'uia' -budgetMs $ConfirmMs | Out-Null
            }
            Show-TargetForeground -names $processNames -tag ('after-' + [string]$entry.kind) -tries $focusTries
          }
        }
      }
      if (-not $invoked) {
        # A task dialog keeps its buttons in a DirectUI host that UIA sometimes reports without
        # the Invoke pattern; the same allowlisted button is then pressed through its own HWND.
        $buttonHandle = [ReplayWindows]::FindButton($handle, [string]$entry.button)
        if ($buttonHandle -ne [IntPtr]::Zero) {
          [ReplayWindows]::ClickButton($handle, $buttonHandle) | Out-Null
          $handled[$clickKey] = $clickNow
          Write-Line ((@{ ts = (Get-Stamp); action = 'approved'; kind = [string]$entry.kind; source = 'win32'
              title = $hwndTitle; button = [string]$entry.button } | ConvertTo-Json -Compress))
          if ($ApprovalProof) {
            Confirm-ApprovalConsumed -title $hwndTitle -kind ([string]$entry.kind) -button ([string]$entry.button) -source 'win32' -budgetMs $ConfirmMs | Out-Null
          }
          Show-TargetForeground -names $processNames -tag ('after-' + [string]$entry.kind) -tries $focusTries
        } else {
          Write-Line ((@{ ts = (Get-Stamp); action = 'attempt'; title = $hwndTitle; uiaButtons = @($uiaNames)
              reason = 'allowlisted dialog found but its button was not reachable' } | ConvertTo-Json -Compress -Depth 4))
        }
      }
    }
    $hwndSignature = (($hwndRows | ForEach-Object { [string]$_.className + ':' + [string]$_.title }) -join ';')
    if ($hwndSignature -ne $lastHwndSignature) {
      $lastHwndSignature = $hwndSignature
      Write-Line ((@{ ts = (Get-Stamp); action = 'hwnd'; rows = @($hwndRows) } | ConvertTo-Json -Compress -Depth 4))
    }
    # Signature logging: every native message box on the desktop that appears or disappears,
    # including boxes owned by another pid, so a mismatch is evidence instead of silence.
    $signature = (($dialogs | ForEach-Object { [string]$_.pid + ':' + [string]$_.title }) -join ';')
    if ($signature -ne $lastSignature) {
      $lastSignature = $signature
      Write-Line ((@{ ts = (Get-Stamp); action = 'dialogs'; rows = @($dialogs) } | ConvertTo-Json -Compress -Depth 4))
    }
    if (($tick % 20) -eq 0) {
      $kids = @()
      try {
        foreach ($kid in @(Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $OwnerPid) -ErrorAction Stop)) {
          $kids += ([ordered]@{ pid = [int]$kid.ProcessId; name = [string]$kid.Name
              cmd = ([string]$kid.CommandLine).Substring(0, [Math]::Min(90, ([string]$kid.CommandLine).Length)) })
        }
      } catch { }
      Write-Line ((@{ ts = (Get-Stamp); action = 'heartbeat'; tick = $tick; ownerPid = $OwnerPid
          topLevel = if ($windows) { $windows.Count } else { 0 }; children = @($kids) } | ConvertTo-Json -Compress -Depth 4))
      # A screenshot is cheap and independent of UIA: it proves whether anything is on screen.
      if (($tick -eq 8 -or $tick -eq 30 -or $tick -eq 60) -and $LogPath) {
        $baseName = [System.IO.Path]::GetFileNameWithoutExtension($LogPath).Replace('approver', 'shot')
        $shot = [System.IO.Path]::Combine([System.IO.Path]::GetDirectoryName($LogPath), $baseName + '-tick' + $tick + '.png')
        $saved = Save-ScreenShot $shot
        Write-Line ((@{ ts = (Get-Stamp); action = 'shot'; tick = $tick; saved = $saved; path = $shot } | ConvertTo-Json -Compress))
      }
      # Own-window subtree: a modal box that is not a top-level UIA window still shows up here.
      # Bounded and self-measuring: a walk that is too slow is switched off, because a busy
      # observer would miss the very dialog it exists to click.
      if (($tick -eq 8 -or $tick -eq 30) -and -not $ownerTreeSlow) {
        $ownerRoot = $null
        foreach ($window in @($windows)) {
          try { if ([int]$window.Current.ProcessId -eq $OwnerPid) { $ownerRoot = $window; break } } catch { }
        }
        if ($ownerRoot) {
          $clock = [System.Diagnostics.Stopwatch]::StartNew()
          $treeRows = @(Get-OwnerTree $ownerRoot $OwnerPid)
          $clock.Stop()
          if ($clock.ElapsedMilliseconds -gt 3000) { $ownerTreeSlow = $true }
          Write-Line ((@{ ts = (Get-Stamp); action = 'owner_tree'; tick = $tick; elapsedMs = $clock.ElapsedMilliseconds
              rows = $treeRows } | ConvertTo-Json -Compress -Depth 5))
        }
      }
    }
    Start-Sleep -Milliseconds $PollMs
  }
  Write-Line ((@{ ts = (Get-Stamp); action = 'approver_done'; ownerPid = $OwnerPid } | ConvertTo-Json -Compress))
  exit 0
}

# ---- move-window ----
# One job: put this exact window handle onto display N. Size, position and DPI are all derived from
# the live monitor layout, so the scenario carries only a handle and a display index. The exit codes
# here are local to this action (the driver records them as evidence); the verdict only ever reads
# the app's own log.
if ($Action -eq 'move-window') {
  $move = [ordered]@{
    ok = $false; action = 'move_window'; displayIndex = $DisplayIndex; handle = $TargetHandle
    displays = @(); from = $null; to = $null; requested = $null; scaled = $false; maximized = $false
    onTarget = $false; reason = ''
  }
  # DPI awareness was claimed once at boot (per-monitor); claiming it again here would be a no-op.
  $handle = [IntPtr][long]$TargetHandle
  if ($TargetHandle -le 0) {
    $move.reason = 'handle_missing'
    Write-Line ($move | ConvertTo-Json -Compress -Depth 6)
    exit 2
  }
  if (-not [ReplayWindows]::IsWindow($handle)) {
    $move.reason = 'window_gone'
    Write-Line ($move | ConvertTo-Json -Compress -Depth 6)
    exit 3
  }
  $rows = @()
  foreach ($line in @([ReplayWindows]::MonitorRows())) {
    $cells = @(([string]$line).Split('|'))
    if ($cells.Count -lt 10) { continue }
    $rows += [pscustomobject]@{ x = [int]$cells[1]; y = [int]$cells[2]; width = [int]$cells[3]; height = [int]$cells[4]
      workX = [int]$cells[5]; workY = [int]$cells[6]; workWidth = [int]$cells[7]; workHeight = [int]$cells[8]; dpi = [int]$cells[9] }
  }
  $ordered = @($rows | Sort-Object -Property x, y)
  for ($slot = 0; $slot -lt $ordered.Count; $slot += 1) {
    $ordered[$slot] | Add-Member -NotePropertyName index -NotePropertyValue ($slot + 1) -Force
  }
  $move.displays = @($ordered)
  if ($ordered.Count -lt 1) {
    $move.reason = 'no_display'
    Write-Line ($move | ConvertTo-Json -Compress -Depth 6)
    exit 4
  }
  if ($DisplayIndex -lt 1 -or $DisplayIndex -gt $ordered.Count) {
    $move.reason = 'display_index_out_of_range'
    Write-Line ($move | ConvertTo-Json -Compress -Depth 6)
    exit 5
  }
  $target = $ordered[$DisplayIndex - 1]
  try { $move.maximized = [bool][ReplayWindows]::IsZoomed($handle) } catch { $move.maximized = $false }
  $fromCells = @(([string][ReplayWindows]::WindowRectText($handle)).Split('|'))
  if ($fromCells.Count -lt 4) {
    $move.reason = 'window_rect_unreadable'
    Write-Line ($move | ConvertTo-Json -Compress -Depth 6)
    exit 6
  }
  $fromX = [int]$fromCells[0]; $fromY = [int]$fromCells[1]; $fromW = [int]$fromCells[2]; $fromH = [int]$fromCells[3]
  $fromDpi = 96
  try { $fromDpi = [int][ReplayWindows]::CurrentDpi($handle) } catch { $fromDpi = 96 }
  $move.from = [pscustomobject]@{ x = $fromX; y = $fromY; width = $fromW; height = $fromH; dpi = $fromDpi }
  # Keep the DIP size: a 144-dpi window dropped unscaled onto a 96-dpi display shrinks by a third, and
  # the app's own cross-display invariant is exactly "the client size in DIP must not change".
  $scale = 1.0
  if ($fromDpi -gt 0 -and $target.dpi -gt 0) { $scale = [double]$target.dpi / [double]$fromDpi }
  $newW = [int][Math]::Round($fromW * $scale)
  $newH = [int][Math]::Round($fromH * $scale)
  if ($newW -lt 200) { $newW = $fromW; $scale = 1.0 }
  if ($newH -lt 200) { $newH = $fromH }
  if ($newW -gt [int]$target.workWidth) { $newW = [int]$target.workWidth }
  if ($newH -gt [int]$target.workHeight) { $newH = [int]$target.workHeight }
  $newX = [int]($target.workX + [Math]::Max(0, ($target.workWidth - $newW) / 2))
  $newY = [int]($target.workY + [Math]::Max(0, ($target.workHeight - $newH) / 2))
  $move.requested = [pscustomobject]@{ x = $newX; y = $newY; width = $newW; height = $newH; scale = [Math]::Round($scale, 3) }
  $move.scaled = [bool]($scale -ne 1.0)
  $placed = $false
  try { $placed = [ReplayWindows]::Move($handle, $newX, $newY, $newW, $newH) } catch { $placed = $false }
  # The shell needs a moment before GetWindowRect reports the settled rect; the DPI change and the
  # app's own WM_DPICHANGED handling both run inside that call.
  Start-Sleep -Milliseconds 600
  $toCells = @(([string][ReplayWindows]::WindowRectText($handle)).Split('|'))
  if ($toCells.Count -lt 4) {
    $move.reason = 'window_rect_unreadable_after_move'
    Write-Line ($move | ConvertTo-Json -Compress -Depth 6)
    exit 8
  }
  $toX = [int]$toCells[0]; $toY = [int]$toCells[1]; $toW = [int]$toCells[2]; $toH = [int]$toCells[3]
  $toDpi = 96
  try { $toDpi = [int][ReplayWindows]::CurrentDpi($handle) } catch { $toDpi = 96 }
  $move.to = [pscustomobject]@{ x = $toX; y = $toY; width = $toW; height = $toH; dpi = $toDpi }
  # SetWindowPos returning true only means "the request was accepted": the shell can still drop the
  # window back (minimum size, sticky placement). The centre of the settled rect has to sit inside the
  # target display, otherwise the move did not happen and the verdict must not be fed a lie.
  $centerX = [int]($toX + ($toW / 2))
  $centerY = [int]($toY + ($toH / 2))
  $move.onTarget = [bool]($centerX -ge $target.x -and $centerX -le ($target.x + $target.width) -and
    $centerY -ge $target.y -and $centerY -le ($target.y + $target.height))
  if ($move.onTarget) { $move.ok = $true; $move.reason = 'ok' }
  elseif (-not $placed) { $move.reason = 'set_window_pos_failed' }
  else { $move.reason = 'center_not_on_target' }
  Write-Line ($move | ConvertTo-Json -Compress -Depth 6)
  if ($move.ok) { exit 0 }
  exit 7
}

# ---- display-preflight ----
# Read-only: enumerate the displays and report, per display, the bounds, the working area and the
# effective DPI. This action deliberately does NOT answer "can cross_display run here": the three
# criteria (display count, second display DPI readable, the two scale ratios differ) live in
# scripts/replay-verdict.cjs so that --selfcheck proves them from fixtures and the orchestrator
# applies one single definition. ok/enumerated below mean only "the enumeration worked".
# Exit codes are local to this action: 0 enumerated, 3 could not enumerate. The verdict never reads
# them; scripts/replay.cjs treats a non-zero exit as fail-closed (reason unreadable).
if ($Action -eq 'display-preflight') {
  $pre = [ordered]@{
    ok = $false; action = 'display_preflight'; enumerated = $false; displayCount = 0; primary = ''
    dpiSource = 'GetDpiForMonitor'; dpiMode = 'none'; displays = @(); reason = ''; error = ''
  }
  $pre.dpiMode = $script:processDpiMode
  $screens = @()
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $screens = @([System.Windows.Forms.Screen]::AllScreens)
  } catch {
    $pre.reason = 'screen_api_unavailable'
    $pre.error = 'System.Windows.Forms.Screen: ' + $_.Exception.Message
    Write-Line ($pre | ConvertTo-Json -Compress -Depth 6)
    exit 3
  }
  if ($screens.Count -lt 1) {
    $pre.reason = 'no_display'
    $pre.error = 'AllScreens reported no display'
    Write-Line ($pre | ConvertTo-Json -Compress -Depth 6)
    exit 3
  }
  $raw = @()
  foreach ($screen in $screens) {
    $b = $screen.Bounds
    $w = $screen.WorkingArea
    # The centre of the display is the point whose monitor owns it: MonitorFromPoint answers with
    # MONITOR_DEFAULTTONEAREST, so a display that reports an odd rect still lands on a real monitor.
    $cx = [int]($b.X + ($b.Width / 2))
    $cy = [int]($b.Y + ($b.Height / 2))
    $dpiText = '|dpi_unavailable'
    try { $dpiText = [string][ReplayWindows]::DpiAt($cx, $cy) } catch { $dpiText = '|dpi_unavailable' }
    $dpiCells = @($dpiText -split '\|')
    $dpiState = 'dpi_unavailable'
    $dpi = 0
    $readable = $false
    if ($dpiCells.Count -ge 2) { $dpiState = [string]$dpiCells[1] }
    if ($dpiState -eq 'ok') {
      try { $dpi = [int]$dpiCells[0] } catch { $dpi = 0 }
      if ($dpi -gt 0) { $readable = $true } else { $dpiState = 'dpi_unavailable' }
    }
    $scale = $null
    if ($readable) { $scale = [Math]::Round([double]$dpi / 96.0, 3) }
    $raw += [pscustomobject]@{
      deviceName = [string]$screen.DeviceName
      primary = [bool]$screen.Primary
      x = [int]$b.X; y = [int]$b.Y; width = [int]$b.Width; height = [int]$b.Height
      workX = [int]$w.X; workY = [int]$w.Y; workWidth = [int]$w.Width; workHeight = [int]$w.Height
      dpi = [int]$dpi; dpiReadable = [bool]$readable; dpiState = $dpiState; scale = $scale
    }
  }
  # Sorted by position for the same reason move-window does it: display index N has to name the same
  # screen in both actions, otherwise the preflight would vouch for a display the move never visits.
  $ordered = @($raw | Sort-Object -Property x, y)
  $rows = @()
  for ($slot = 0; $slot -lt $ordered.Count; $slot += 1) {
    $entry = $ordered[$slot]
    $rows += [ordered]@{
      index = ($slot + 1)
      deviceName = $entry.deviceName
      primary = $entry.primary
      bounds = [ordered]@{ x = $entry.x; y = $entry.y; width = $entry.width; height = $entry.height }
      workingArea = [ordered]@{ x = $entry.workX; y = $entry.workY; width = $entry.workWidth; height = $entry.workHeight }
      dpi = $entry.dpi
      dpiReadable = $entry.dpiReadable
      dpiSource = $entry.dpiState
      scale = $entry.scale
    }
  }
  $primaryName = ''
  foreach ($row in $rows) { if ($row['primary']) { $primaryName = [string]$row['deviceName'] } }
  $pre.displays = @($rows)
  $pre.displayCount = $rows.Count
  $pre.primary = $primaryName
  $pre.enumerated = $true
  $pre.ok = $true
  $pre.reason = 'ok'
  Write-Line ($pre | ConvertTo-Json -Compress -Depth 6)
  exit 0
}

# ---- wechat-check ----
$processNames = @()
if ($ProcessNamesBase64) { $processNames = @() ; foreach ($entry in @(ConvertFrom-JsonArray $ProcessNamesBase64)) { $processNames += [string]$entry } }
$expectedTitle = Decode-Text $TitleBase64
$needle = Decode-Text $NeedleBase64
$report = [ordered]@{ ok = $false; reason = ''; expectedTitle = $expectedTitle; needle = $needle
  windows = @(); scanned = 0; sessionFound = $false; sessionName = ''; targetHandle = [long]0; targetPid = 0 }
$targets = @()
try { $windows = $auto::RootElement.FindAll($scopeChildren, $anyCondition) } catch { $windows = $null }
if ($windows) {
  foreach ($window in $windows) {
    $windowPid = 0; $title = ''
    try { $windowPid = [int]$window.Current.ProcessId } catch { continue }
    if (-not $windowPid) { continue }
    $processName = Get-OwnerProcessName $windowPid
    $allowedProcess = $false
    foreach ($name in $processNames) { if ($processName -ieq [string]$name) { $allowedProcess = $true } }
    if (-not $allowedProcess) { continue }
    try { $title = [string]$window.Current.Name } catch { }
    $className = ''
    try { $className = [string]$window.Current.ClassName } catch { }
    $report.windows += [ordered]@{ pid = $windowPid; processName = $processName; title = $title; className = $className }
    if ($expectedTitle -and $title -ne $expectedTitle) { continue }
    $targets += $window
  }
}
if ($report.windows.Count -eq 0) { $report.reason = 'no_window_for_allowed_process' }
elseif ($targets.Count -eq 0) { $report.reason = 'title_mismatch' }
elseif ($targets.Count -gt 1) { $report.reason = 'ambiguous_window' }
else {
  $target = $targets[0]
  # Hand the approved window's HWND to the move action: re-finding it later by title would be a
  # second, weaker identity check on the very window the caller just proved.
  try { $report.targetPid = [int]$target.Current.ProcessId } catch { }
  try { $report.targetHandle = [long]$target.Current.NativeWindowHandle } catch { $report.targetHandle = [long]0 }
  $rows = $target.FindAll($scopeDesc, $anyCondition)
  $report.scanned = $rows.Count
  foreach ($row in $rows) {
    $name = ''
    try { $name = [string]$row.Current.Name } catch { continue }
    if (-not $name) { continue }
    if ($name.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      $report.sessionFound = $true; $report.sessionName = $name; break
    }
  }
  if ($report.sessionFound) { $report.ok = $true; $report.reason = 'ok' } else { $report.reason = 'conversation_not_found' }
}
Write-Line ($report | ConvertTo-Json -Compress -Depth 6)
if ($report.ok) { exit 0 }
exit 3