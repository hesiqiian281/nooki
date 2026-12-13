param([switch]$Server)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class WhaleLeaseRead {
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int l,t,r,b; }
 [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x,y; }
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h,ref POINT p);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint f);
 [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h,uint f);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
 public delegate bool ChildProc(IntPtr h,IntPtr data);
 [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h,ChildProc callback,IntPtr data);
 [DllImport("user32.dll",EntryPoint="GetWindowLongW")] public static extern int GetWindowLong(IntPtr h,int index);
 public static bool[] ScanPasswordStyles(IntPtr target,uint pid) {
   bool password=false,incomplete=false; int count=0;
   ChildProc callback=(h,data)=> {
     if(++count>80 || Pid(h)!=pid) { incomplete=true; return false; }
     if(Class(h).Equals("Edit",StringComparison.OrdinalIgnoreCase) && (GetWindowLong(h,-16)&0x20)!=0) password=true;
     return true;
   };
   EnumChildWindows(target,callback,IntPtr.Zero); return new bool[] { password,incomplete };
 }
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
 [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint f,bool i,uint a);
 [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr h,int i,StringBuilder s,int n,out int needed);
 public static bool DefaultDesktop() { IntPtr h=OpenInputDesktop(0,false,1); if(h==IntPtr.Zero)return false; try{int n; var s=new StringBuilder(256);return GetUserObjectInformation(h,2,s,512,out n)&&s.ToString()=="Default";}finally{CloseDesktop(h);} }
 public static uint Pid(IntPtr h){uint p;GetWindowThreadProcessId(h,out p);return p;}
 public static string Title(IntPtr h){var s=new StringBuilder(256);GetWindowText(h,s,256);return s.ToString();}
 public static string Class(IntPtr h){var s=new StringBuilder(128);GetClassName(h,s,128);return s.ToString();}
}
'@
function Window-Row([IntPtr]$h) {
  if (-not [WhaleLeaseRead]::IsWindow($h)) { throw 'target_closed' }
  $r=[WhaleLeaseRead+RECT]::new(); $c=[WhaleLeaseRead+RECT]::new(); $p=[WhaleLeaseRead+POINT]::new()
  if (-not [WhaleLeaseRead]::GetWindowRect($h,[ref]$r) -or -not [WhaleLeaseRead]::GetClientRect($h,[ref]$c) -or -not [WhaleLeaseRead]::ClientToScreen($h,[ref]$p)) { throw 'lease_geometry' }
  $element=[Windows.Automation.AutomationElement]::FromHandle($h)
  if (-not $element) { throw 'lease_runtime' }
  return @{ handle=$h.ToInt64().ToString(); processId=[int][WhaleLeaseRead]::Pid($h); titleBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([WhaleLeaseRead]::Title($h)));
    className=[WhaleLeaseRead]::Class($h); runtimeId=@($element.GetRuntimeId()); dpi=[int][WhaleLeaseRead]::GetDpiForWindow($h);
    visible=[WhaleLeaseRead]::IsWindowVisible($h) -and -not [WhaleLeaseRead]::IsIconic($h); enabled=[WhaleLeaseRead]::IsWindowEnabled($h);
    foreground=[WhaleLeaseRead]::GetAncestor([WhaleLeaseRead]::GetForegroundWindow(),2) -eq $h;
    windowRect=@{x=$r.l;y=$r.t;width=$r.r-$r.l;height=$r.b-$r.t}; clientRect=@{x=$p.x;y=$p.y;width=$c.r-$c.l;height=$c.b-$c.t} }
}
function Invoke-LeaseRequest([string]$text) {
  try {
    if ($text.Length -gt 4096) { throw 'payload_size' }
    $payload=$text | ConvertFrom-Json
    foreach ($key in $payload.PSObject.Properties.Name) { if ($key -notin @('rootHandle','processId','targetHandle')) { throw 'payload_fields' } }
    if ([string]$payload.rootHandle -notmatch '^\d{1,20}$' -or [int]$payload.processId -lt 1 -or ($payload.targetHandle -and [string]$payload.targetHandle -notmatch '^\d{1,20}$')) { throw 'payload_invalid' }
    if (-not [WhaleLeaseRead]::DefaultDesktop()) { throw 'locked' }
    [WhaleLeaseRead]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
    $root=[IntPtr]([int64]$payload.rootHandle)
    if (-not [WhaleLeaseRead]::IsWindow($root) -or [WhaleLeaseRead]::Pid($root) -ne [uint32]$payload.processId) { throw 'target_closed' }
    $target=if ($payload.targetHandle) { [IntPtr]([int64]$payload.targetHandle) } else { [WhaleLeaseRead]::GetAncestor([WhaleLeaseRead]::GetForegroundWindow(),2) }
    # Reject foreign HWNDs before reading their title, controls or geometry.
    if ($target -eq [IntPtr]::Zero -or [WhaleLeaseRead]::Pid($target) -ne [uint32]$payload.processId) { throw 'foreign_foreground' }
    $chain=@(); $owner=$target
    for ($i=0; $owner -ne $root -and $i -lt 2; $i++) { $owner=[WhaleLeaseRead]::GetWindow($owner,4); if ($owner -eq [IntPtr]::Zero -or [WhaleLeaseRead]::Pid($owner) -ne [uint32]$payload.processId) { throw 'foreign_foreground' }; $chain+=$owner.ToInt64().ToString() }
    if ($owner -ne $root) { throw 'foreign_foreground' }
    $rootRow=Window-Row $root; $targetRow=if ($target -eq $root) { $rootRow } else { Window-Row $target }
    $labels=@(); $password=$false; $truncated=$false
    if ($target -ne $root) {
      if ($targetRow.className -ne '#32770') { throw 'unsupported_popup' }
      $styleScan=[WhaleLeaseRead]::ScanPasswordStyles($target,[uint32]$payload.processId)
      $password=$styleScan[0]; $truncated=$styleScan[1]
      $element=[Windows.Automation.AutomationElement]::FromHandle($target)
      $walker=[Windows.Automation.TreeWalker]::ControlViewWalker
      $queue=[Collections.Generic.Queue[object]]::new(); $queue.Enqueue($element); $clock=[Diagnostics.Stopwatch]::StartNew(); $count=0
      while ($queue.Count -gt 0 -and $count -lt 80 -and $clock.ElapsedMilliseconds -lt 1000) {
        $current=$queue.Dequeue(); $count++
        if ($current.Current.ProcessId -ne $payload.processId) { throw 'popup_foreign_control' }
        if ([bool]$current.GetCurrentPropertyValue([Windows.Automation.AutomationElement]::IsPasswordProperty)) { $password=$true }
        # Edit.Name can be the field contents. Read only its static associated label.
        $name=''
        $nativeControl=[IntPtr]$current.Current.NativeWindowHandle
        if ($nativeControl -ne [IntPtr]::Zero -and [WhaleLeaseRead]::Pid($nativeControl) -ne [uint32]$payload.processId) { throw 'popup_foreign_control' }
        if ($current.Current.ControlType -eq [Windows.Automation.ControlType]::Edit -or
            ($nativeControl -ne [IntPtr]::Zero -and [WhaleLeaseRead]::Class($nativeControl) -eq 'Edit')) {
          if ($current.Current.LabeledBy) { $name=[string]$current.Current.LabeledBy.Current.Name }
        } else { $name=[string]$current.Current.Name }
        if ($name.Length -gt 180) { $name=$name.Substring(0,180) }; if ($name) { $labels+=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($name)) }
        $child=$walker.GetFirstChild($current)
        while ($child -and $queue.Count -lt 81) { $queue.Enqueue($child); $child=$walker.GetNextSibling($child) }
        if ($child) { $truncated=$true; break }
      }
      if ($queue.Count) { $truncated=$true }
    }
    if (-not [WhaleLeaseRead]::IsWindow($root) -or -not [WhaleLeaseRead]::IsWindow($target) -or [WhaleLeaseRead]::Pid($target) -ne [uint32]$payload.processId) { throw 'target_closed' }
    return @{ok=$true;root=$rootRow;target=$targetRow;ownerChain=@($chain);labelsBase64=@($labels);password=$password;truncated=$truncated}
  } catch { return @{ok=$false;status=[string]$_.Exception.Message} }
}
# Resident mode: same per-request work, only the process is reused. One-shot mode
# (no -Server) keeps the original single-JSON-on-stdout contract for the fallback path.
if ($Server) {
  $served = 0
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if (-not $line) { continue }
    if ($line -eq 'exit') { break }
    $requestId = $null; $result = $null
    try {
      $request = $line | ConvertFrom-Json
      $requestId = [int]$request.id
      $inner = [ordered]@{ rootHandle = [string]$request.rootHandle; processId = [int]$request.processId; targetHandle = [string]$request.targetHandle }
      $result = Invoke-LeaseRequest ($inner | ConvertTo-Json -Compress)
    } catch { $result = @{ ok = $false; status = 'server_error' } }
    [Console]::Out.WriteLine((@{ id = $requestId; result = $result } | ConvertTo-Json -Compress -Depth 8))
    [Console]::Out.Flush()
    $served++
    if ($served -ge 200) { break }
  }
  exit 0
}
Invoke-LeaseRequest ([Console]::In.ReadToEnd()) | ConvertTo-Json -Compress -Depth 6
