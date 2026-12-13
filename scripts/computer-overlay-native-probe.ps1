$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# Read-only test fixture introspection. Never reads arbitrary application content or sends input.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OverlayProbeRead {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int l,t,r,b; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x,y; }
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h,ref POINT p);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint f);
  [DllImport("user32.dll",EntryPoint="GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr h,int index);
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h,out uint a);
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h,out p); return p; }
  public static uint Affinity(IntPtr h) { uint a; return GetWindowDisplayAffinity(h,out a) ? a : 0; }
}
'@
try {
  $text = [Console]::In.ReadToEnd()
  if ($text.Length -gt 4096) { throw 'probe_input' }
  $probe = $text | ConvertFrom-Json
  $target = [IntPtr]([int64]$probe.target)
  if ([OverlayProbeRead]::Pid($target) -ne [uint32]$probe.processId) { throw 'not_owned_fixture' }
  [OverlayProbeRead]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
  $rect = [OverlayProbeRead+RECT]::new(); $client = [OverlayProbeRead+RECT]::new(); $origin = [OverlayProbeRead+POINT]::new()
  if (-not [OverlayProbeRead]::GetWindowRect($target,[ref]$rect) -or -not [OverlayProbeRead]::GetClientRect($target,[ref]$client) -or
      -not [OverlayProbeRead]::ClientToScreen($target,[ref]$origin)) { throw 'fixture_rect' }
  $point = [OverlayProbeRead+POINT]::new(); $point.x = $origin.x + 50; $point.y = $origin.y + 50
  $row = @{ ok=$true; foreground=[OverlayProbeRead]::GetForegroundWindow().ToInt64().ToString();
    windowRect=@{ x=$rect.l; y=$rect.t; width=$rect.r-$rect.l; height=$rect.b-$rect.t };
    clientRect=@{ x=$origin.x; y=$origin.y; width=$client.r-$client.l; height=$client.b-$client.t };
    dpi=[int][OverlayProbeRead]::GetDpiForWindow($target);
    hitFixture=[OverlayProbeRead]::GetAncestor([OverlayProbeRead]::WindowFromPoint($point),2) -eq $target }
  if ($probe.overlay) {
    $overlay = [IntPtr]([int64]$probe.overlay)
    if ([OverlayProbeRead]::Pid($overlay) -ne [uint32]$probe.processId) { throw 'not_owned_overlay' }
    $row.overlayStyle=[OverlayProbeRead]::GetWindowLongPtr($overlay,-20).ToInt64()
    $row.overlayAffinity=[int][OverlayProbeRead]::Affinity($overlay)
  }
  $row | ConvertTo-Json -Compress -Depth 4
} catch { @{ok=$false; error=$_.Exception.Message} | ConvertTo-Json -Compress }
