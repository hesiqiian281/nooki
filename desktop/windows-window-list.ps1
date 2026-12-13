param([switch]$Once, [switch]$Server)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
# Top-level window enumeration for the host's window list. Read-only: this helper never sends
# input, never clicks, never focuses and never changes a window's state.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class WhaleWindowList {
  private const int MAX_TITLE = 120;
  private delegate bool EnumWindowsProc(IntPtr handle, IntPtr parameter);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr parameter);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")]
  private static extern int GetWindowText(IntPtr handle, StringBuilder text, int maxCount);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr handle);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr handle);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr handle, out Rect rect);
  [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left; public int Top; public int Right; public int Bottom; }

  // Only three membership filters: not visible, minimized, empty title. Owner / WS_EX_TOOLWINDOW /
  // cloaked are deliberately not filtered: a longer list can only make the host's privacy gate stricter.
  public static string[] List() {
    List<string> rows = new List<string>();
    EnumWindows(delegate(IntPtr handle, IntPtr parameter) {
      if (!IsWindowVisible(handle)) return true;
      if (IsIconic(handle)) return true;
      Rect rect;
      if (!GetWindowRect(handle, out rect)) return true;
      // A window with no area has nothing on screen to look at.
      if (rect.Right - rect.Left <= 0 || rect.Bottom - rect.Top <= 0) return true;
      StringBuilder buffer = new StringBuilder(512);
      if (GetWindowText(handle, buffer, buffer.Capacity) <= 0) return true;
      string title = buffer.ToString().Trim();
      if (title.Length == 0) return true;
      if (title.Length > MAX_TITLE) {
        title = title.Substring(0, MAX_TITLE);
        // Never split a surrogate pair: half of one is not a title.
        if (char.IsHighSurrogate(title[title.Length - 1])) title = title.Substring(0, MAX_TITLE - 1);
      }
      uint processId;
      GetWindowThreadProcessId(handle, out processId);
      rows.Add(handle.ToInt64().ToString(System.Globalization.CultureInfo.InvariantCulture)
        + "|" + processId.ToString(System.Globalization.CultureInfo.InvariantCulture) + "|" + title);
      return true;
    }, IntPtr.Zero);
    return rows.ToArray();
  }
}
'@

function Write-ProbeRaw([string]$text) {
  [Console]::Out.WriteLine($text)
  [Console]::Out.Flush()
}

# One complete enumeration per request: the helper keeps no list of its own. The host's privacy
# gate and its short TTL cache are the only cache, and a stale list living here would be invisible
# to both of them.
function Get-WhaleWindowListResult() {
  try {
    $rows = [WhaleWindowList]::List()
    # Budget, fail closed: the caller falls back to Electron instead of receiving a truncated list.
    if ($rows.Length -gt 100) { return '{"ok":false,"error":"too_many_windows"}' }
    $items = New-Object 'System.Collections.Generic.List[object]'
    foreach ($row in $rows) {
      $parts = $row -split '\|', 3
      $items.Add([ordered]@{ hwnd = [Int64]$parts[0]; name = [string]$parts[2]; pid = [int]$parts[1] })
    }
    $json = ConvertTo-Json -InputObject $items.ToArray() -Compress -Depth 4
    # 24000 bytes leaves room for the "id"/"result" envelope inside the host's 32768-byte line cap.
    if ([Text.Encoding]::UTF8.GetByteCount($json) -gt 24000) { return '{"ok":false,"error":"result_too_large"}' }
    return '{"ok":true,"windows":' + $json + '}'
  } catch {
    return '{"ok":false,"error":"enumeration_failed"}'
  }
}

# Resident server mode: one process serves many enumerations over stdin/stdout line JSON,
# removing the per-call PowerShell cold start (measured 576-731ms: spawn + Add-Type).
if ($Server) {
  [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
  $served = 0
  while ($true) {
    # EOF ends the process: the host closed stdin, or the host itself died. No spinning, ever.
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if (-not $line) { continue }
    if ($line -ceq 'exit') { break }
    $requestId = ''
    $result = '{"ok":false,"error":"invalid_request"}'
    try {
      $req = $line | ConvertFrom-Json
      $requestId = [string]([int]$req.id)
      $result = Get-WhaleWindowListResult
    } catch {
      $result = '{"ok":false,"error":"invalid_request"}'
    }
    Write-ProbeRaw ('{"id":' + $requestId + ',"result":' + $result + '}')
    $served += 1
    # Bound a long-lived helper; the host retires the worker at the same count.
    if ($served -ge 1000) { break }
  }
  exit 0
}

Write-ProbeRaw (Get-WhaleWindowListResult)
exit 0
