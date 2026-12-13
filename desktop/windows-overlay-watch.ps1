$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WhaleOverlayRead {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int l,t,r,b; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x,y; }
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder t,int n);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint f,bool i,uint a);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr h,int i,StringBuilder s,int n,out int needed);
  public static bool DefaultDesktop() {
    IntPtr h=OpenInputDesktop(0,false,1); if(h==IntPtr.Zero) return false;
    try { int n; var s=new StringBuilder(256); return GetUserObjectInformation(h,2,s,512,out n) && s.ToString()=="Default"; }
    finally { CloseDesktop(h); }
  }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h,out p); return p; }
  public static string Title(IntPtr h) { var s=new StringBuilder(512); GetWindowText(h,s,512); return s.ToString(); }
  public delegate void EventProc(IntPtr hook,uint evt,IntPtr h,int obj,int child,uint thread,uint time);
  [DllImport("user32.dll")] public static extern IntPtr SetWinEventHook(uint min,uint max,IntPtr mod,EventProc proc,uint pid,uint thread,uint flags);
  [DllImport("user32.dll")] public static extern bool UnhookWinEvent(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr h; public uint m; public UIntPtr w; public IntPtr l; public uint time; public POINT p; public uint extra; }
  [DllImport("user32.dll")] public static extern bool PeekMessage(out MSG m,IntPtr h,uint min,uint max,uint remove);
  [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG m);
  [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref MSG m);
  [DllImport("kernel32.dll")] public static extern uint GetTickCount();
  public class LifeEvent { public string handle,kind; public long sequence,atMs; }
  static List<LifeEvent> events=new List<LifeEvent>(); static long sequence;
  public static bool EventOverflow;
  public static LifeEvent[] DrainEvents() { var result=events.ToArray(); events.Clear(); return result; }
  static EventProc callback; static IntPtr lifetimeHook; static IntPtr tracked; public static bool Destroyed;
  public static bool Track(IntPtr h,uint pid) {
    tracked=h; Destroyed=false; sequence=0; events.Clear(); EventOverflow=false;
    callback=(hook,evt,window,obj,child,thread,time)=> {
      if(window==IntPtr.Zero || obj!=0 || child!=0) return;
      if(evt==0x8000 && (Pid(window)!=pid || GetAncestor(window,2)!=window)) return;
      if(evt==0x8001 && window==tracked) Destroyed=true;
      uint age=unchecked(GetTickCount()-time);
      if(events.Count>=64 || age>10000) { EventOverflow=true; return; }
      events.Add(new LifeEvent { handle=window.ToInt64().ToString(), kind=evt==0x8000?"create":"destroy",
        sequence=++sequence, atMs=(DateTime.UtcNow.Ticks-621355968000000000L)/10000-age });
    };
    lifetimeHook=SetWinEventHook(0x8000,0x8001,IntPtr.Zero,callback,pid,0,0);
    return lifetimeHook!=IntPtr.Zero;
  }
  public static void Pump() { MSG m; while(PeekMessage(out m,IntPtr.Zero,0,0,1)) { TranslateMessage(ref m); DispatchMessage(ref m); } }
  public static void StopTrack() { if(lifetimeHook!=IntPtr.Zero) UnhookWinEvent(lifetimeHook); lifetimeHook=IntPtr.Zero; callback=null; }
}
'@
function Rect-Value($r) { return @{ x=$r.l; y=$r.t; width=$r.r-$r.l; height=$r.b-$r.t } }
try {
  $text=[Console]::In.ReadToEnd()
  if ($text.Length -gt 4096) { throw 'payload_size' }
  $payload=$text | ConvertFrom-Json
  foreach ($property in $payload.PSObject.Properties.Name) { if ($property -notin @('handle','processId','titleBase64','maxDurationMs','trackLifetime','processStarted')) { throw 'payload_fields' } }
  if ([string]$payload.handle -notmatch '^\d{1,20}$' -or [int]$payload.processId -lt 1 -or
      [int]$payload.maxDurationMs -lt 1 -or [int]$payload.maxDurationMs -gt 600000 -or
      [string]$payload.titleBase64 -notmatch '^[a-zA-Z0-9+/=]{1,1280}$') { throw 'payload_invalid' }
  $handle=[IntPtr]([int64]([uint64]$payload.handle))
  $title=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload.titleBase64))
  [WhaleOverlayRead]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
  $lifetime=$payload.trackLifetime -eq $true
  if ($lifetime) {
    if ([string]$payload.processStarted -notmatch '^\d{10,20}$' -or -not [WhaleOverlayRead]::Track($handle,[uint32]$payload.processId)) { throw 'lifetime_unavailable' }
    if ((Get-Process -Id $payload.processId).StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne [string]$payload.processStarted) { throw 'process_changed' }
  }
  $clock=[Diagnostics.Stopwatch]::StartNew()
  while ($clock.ElapsedMilliseconds -lt $payload.maxDurationMs) {
    [WhaleOverlayRead]::Pump()
    # Window identity is handle + owning process + create/destroy events. The caption is display text only:
    # an editor that has no unsaved-save marker yet adds a '*' to it on the first keystroke while the window
    # is unchanged, and the old "caption equals the bound caption" test turned that into alive=false, which
    # made the decoration watcher request a pause and left the task stuck behind it.
    $alive=[WhaleOverlayRead]::IsWindow($handle) -and [WhaleOverlayRead]::Pid($handle) -eq $payload.processId -and -not [WhaleOverlayRead]::Destroyed
    if ($alive -and $lifetime) { $alive=(Get-Process -Id $payload.processId).StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -ceq [string]$payload.processStarted }
    $locked=-not [WhaleOverlayRead]::DefaultDesktop()
    $row=@{ ok=$true; alive=[bool]$alive; locked=[bool]$locked; visible=$false; foreground=$false }
    if ($lifetime) { $row.events=@([WhaleOverlayRead]::DrainEvents()); $row.eventOverflow=[WhaleOverlayRead]::EventOverflow }
    if ($alive) {
      if ($lifetime) { $row.titleBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([WhaleOverlayRead]::Title($handle))) }
      $rect=[WhaleOverlayRead+RECT]::new(); $client=[WhaleOverlayRead+RECT]::new(); $origin=[WhaleOverlayRead+POINT]::new()
      if (-not [WhaleOverlayRead]::GetWindowRect($handle,[ref]$rect) -or -not [WhaleOverlayRead]::GetClientRect($handle,[ref]$client) -or
          -not [WhaleOverlayRead]::ClientToScreen($handle,[ref]$origin)) { throw 'geometry_unavailable' }
      $row.windowRect=Rect-Value $rect
      $row.clientRect=@{ x=$origin.x; y=$origin.y; width=$client.r-$client.l; height=$client.b-$client.t }
      $row.dpi=[int][WhaleOverlayRead]::GetDpiForWindow($handle)
      $row.visible=[WhaleOverlayRead]::IsWindowVisible($handle) -and -not [WhaleOverlayRead]::IsIconic($handle) -and -not $locked
      $row.foreground=[WhaleOverlayRead]::GetAncestor([WhaleOverlayRead]::GetForegroundWindow(),2) -eq $handle -and -not $locked
    }
    $row | ConvertTo-Json -Compress -Depth 5
    [Console]::Out.Flush()
    if (-not $alive -or $locked) { break }
    for ($pump=0; $pump -lt 10; $pump++) { [WhaleOverlayRead]::Pump(); Start-Sleep -Milliseconds 50 }
  }
} catch { @{ ok=$false } | ConvertTo-Json -Compress }
finally { [WhaleOverlayRead]::StopTrack() }
