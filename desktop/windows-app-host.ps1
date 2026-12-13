param([Parameter(Mandatory=$true)][ValidateSet('list','inspectFile','launch','activate')][string]$Mode)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# The payload arrives as UTF-8 JSON on stdin. Without this the reader falls back to the
# console's OEM/ANSI code page, so a Chinese imagePath decodes into mojibake before
# Assert-SafeFile or the base64 identity comparison ever sees it.
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$launchIssued = $false
# Foreground fallback (product-approved option 1): a process that does not own the foreground
# is refused SetForegroundWindow. One ALT tap - key down plus key up, never a character and
# never a pointer event - marks this helper as an input owner so the single retry is granted.
$altTapKey = 0x12
$altTapKeyUp = 0x2
$altTapMax = 1
$maxSetAttempts = 2
$altTapWaitMs = 250
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class WhaleAppHost {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder text, int size, out int needed);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct STARTUPINFO {
    public int cb; public string reserved, desktop, title; public int x,y,xSize,ySize,xCount,yCount,fill,flags;
    public short show, reservedSize; public IntPtr reserved2, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)] public struct PROCESS_INFORMATION { public IntPtr process, thread; public uint processId, threadId; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CreateProcessW(
    string app, StringBuilder command, IntPtr processAttr, IntPtr threadAttr, bool inherit, uint flags,
    IntPtr environment, string directory, ref STARTUPINFO info, out PROCESS_INFORMATION process);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
  public static bool DefaultDesktop() {
    IntPtr d=OpenInputDesktop(0,false,1); if(d==IntPtr.Zero) return false;
    try { int needed; var name=new StringBuilder(256); return GetUserObjectInformation(d,2,name,512,out needed) && name.ToString()=="Default"; }
    finally { CloseDesktop(d); }
  }
  public static uint Pid(IntPtr h) { uint pid; GetWindowThreadProcessId(h,out pid); return pid; }
  public static string Title(IntPtr h) { var s=new StringBuilder(512); GetWindowText(h,s,s.Capacity); return s.ToString(); }
  public static IntPtr[] Windows() {
    var list=new List<IntPtr>(); EnumWindows((h,p)=> { if(IsWindowVisible(h) && GetWindow(h,4)==IntPtr.Zero && Title(h).Length>0) list.Add(h); return list.Count<=100; },IntPtr.Zero);
    return list.ToArray();
  }
  public static bool Foreground(IntPtr h) { return GetAncestor(GetForegroundWindow(),2)==h; }
  // GetKeyboardState answers from this thread's message queue, and a console helper never pumps
  // messages, so it reads back all zero - a guard that never fires. The per-key probe reports the
  // physical state instead. VK 0x01-0x06 are the mouse buttons: a held button is no keyboard
  // combo for a key tap to swallow.
  public static bool AnyKeyDown() {
    for (int vk = 7; vk < 255; vk++) { if ((GetAsyncKeyState(vk) & 0x8000) != 0) return true; }
    return false;
  }
  public static bool Launch(string exe) {
    var info=new STARTUPINFO(); info.cb=Marshal.SizeOf(info); PROCESS_INFORMATION process;
    // Explicit application name and argv[0] only. No PATH, ShellExecute, runas, args or inherited handles.
    if(!CreateProcessW(exe,new StringBuilder("\""+exe+"\""),IntPtr.Zero,IntPtr.Zero,false,0,
      IntPtr.Zero,System.IO.Path.GetDirectoryName(exe),ref info,out process)) return false;
    CloseHandle(process.thread); CloseHandle(process.process); return true;
  }
}
'@
function Assert-SafeFile([string]$imagePath) {
  if ($imagePath.Length -gt 2048 -or $imagePath -notmatch '^[a-zA-Z]:\\' -or $imagePath -match '[\x00-\x1F\x7F"<>|?*]' -or
      $imagePath.Substring(2).Contains(':') -or $imagePath -notmatch '(?i)\.exe$') { throw 'invalid_file' }
  $full = [IO.Path]::GetFullPath($imagePath)
  if (-not $full.Equals($imagePath,[StringComparison]::OrdinalIgnoreCase)) { throw 'invalid_file' }
  $file = [IO.FileInfo]::new($full)
  if (-not $file.Exists -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'invalid_file' }
  $parent = $file.Directory
  while ($parent) { if ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'reparse_parent' }; $parent=$parent.Parent }
  $name = $file.Name
  if ($name -match '(?i)^(cmd|powershell|pwsh|wt|windowsterminal|wscript|cscript|mshta|rundll32|regsvr32|explorer|regedit|mmc|control|taskmgr|chrome|msedge|firefox|brave|opera|msiexec|setup|install|installer|uninstall|uninstaller|reg|schtasks|shutdown|bcdedit|diskpart|net|netsh|sc|wmic|wsl|bash|python(w|[0-9.]+)?|node|javaw?|conhost)\.exe$') { throw 'blocked_file' }
  return $full
}
function File-Hash($stream) {
  $stream.Position=0; $sha=[Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose(); $stream.Position=0 }
}
function Assert-GuiImage($stream) {
  $reader=[IO.BinaryReader]::new($stream,[Text.Encoding]::UTF8,$true)
  try {
    if ($stream.Length -lt 256 -or $reader.ReadUInt16() -ne 0x5A4D) { throw 'invalid_pe' }
    $stream.Position=0x3C; $offset=$reader.ReadInt32()
    if ($offset -lt 64 -or $offset -gt 1048576 -or $offset+94 -gt $stream.Length) { throw 'invalid_pe' }
    $stream.Position=$offset; if ($reader.ReadUInt32() -ne 0x4550) { throw 'invalid_pe' }
    $stream.Position=$offset+24; if ($reader.ReadUInt16() -notin @(0x10B,0x20B)) { throw 'invalid_pe' }
    $stream.Position=$offset+24+68; if ($reader.ReadUInt16() -ne 2) { throw 'not_gui_image' }
  } finally { $reader.Dispose(); $stream.Position=0 }
}
function Window-Identity($handle) {
  if (-not [WhaleAppHost]::IsWindow($handle)) { throw 'window_closed' }
  $processId=[WhaleAppHost]::Pid($handle); $p=Get-Process -Id $processId
  $started=$p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString(); $image=Assert-SafeFile $p.Path
  $stream=[IO.File]::OpenRead($image)
  try { $hash=File-Hash $stream } finally { $stream.Dispose() }
  $again=Get-Process -Id $processId
  if ([WhaleAppHost]::Pid($handle) -ne $processId -or $again.Path -cne $image -or
      $again.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $started) { throw 'identity_changed' }
  return @{ ok=$true; processId=[int]$processId; processStarted=$started; imageSha256=$hash;
    imagePathBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($image)) }
}
try {
  $inputText=[Console]::In.ReadToEnd()
  if ($inputText.Length -gt 10000) { throw 'invalid_payload' }
  $payload=$inputText | ConvertFrom-Json
  if (-not [WhaleAppHost]::DefaultDesktop()) { throw 'secure_desktop' }
  if ($Mode -eq 'list') {
    $handles=[WhaleAppHost]::Windows(); $rows=@()
    foreach ($handle in $handles) {
      $rows+=@{ handle=$handle.ToInt64().ToString(); processId=[int][WhaleAppHost]::Pid($handle);
        titleBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([WhaleAppHost]::Title($handle)));
        minimized=[bool][WhaleAppHost]::IsIconic($handle) }
    }
    @{ ok=$true; windows=@($rows); truncated=($handles.Count -gt 100) } | ConvertTo-Json -Depth 4 -Compress
  } elseif ($Mode -in @('inspectFile','launch')) {
    $image=Assert-SafeFile ([string]$payload.imagePath); $stream=[IO.File]::OpenRead($image)
    try {
      Assert-GuiImage $stream; $hash=File-Hash $stream
      if ($Mode -eq 'inspectFile') {
        @{ ok=$true; imageSha256=$hash; imagePathBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($image)) } | ConvertTo-Json -Compress
      } else {
        $principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
        if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'elevated_host' }
        if ($payload.imageSha256 -cne $hash -or $hash -notmatch '^[a-f0-9]{64}$') { throw 'identity_changed' }
        if (-not [WhaleAppHost]::DefaultDesktop()) { throw 'secure_desktop' }
        $launchIssued=$true
        if (-not [WhaleAppHost]::Launch($image)) { throw 'launch_failed' }
        @{ ok=$true; launched=$true } | ConvertTo-Json -Compress
      }
    } finally { $stream.Dispose() }
  } else {
    if ([string]$payload.handle -notmatch '^\d{1,20}$') { throw 'invalid_handle' }
    $handle=[IntPtr]([Int64]([UInt64]$payload.handle)); $before=Window-Identity $handle
    $path=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($before.imagePathBase64))
    if ($before.processId -ne $payload.processId -or $before.processStarted -cne $payload.processStarted -or
        $before.imageSha256 -cne $payload.imageSha256 -or -not $path.Equals($payload.imagePath,[StringComparison]::OrdinalIgnoreCase)) { throw 'identity_changed' }
    if ([WhaleAppHost]::IsIconic($handle)) { [WhaleAppHost]::ShowWindow($handle,9) | Out-Null }
    if (-not [WhaleAppHost]::DefaultDesktop()) { throw 'secure_desktop' }
    $activatedBy='setforeground'; $setTries=0; $altTap=0
    $altTapSkipped=$false
    # Foreground is a process-wide fact while the final check below is handle-wide, so this early
    # exit needs both: a process that owns the foreground through another window still goes
    # through SetForegroundWindow, exactly as it did before this fallback existed.
    if ([WhaleAppHost]::Pid([WhaleAppHost]::GetForegroundWindow()) -eq $before.processId -and
        [WhaleAppHost]::Foreground($handle) -and -not [WhaleAppHost]::IsIconic($handle)) { $activatedBy='already' }
    else {
      while ($setTries -lt $maxSetAttempts) {
        $setOk=[WhaleAppHost]::SetForegroundWindow($handle); $setTries++
        # Both signals must say no before a tap: the API return value is advisory (documented to
        # report failure even when it raised the window) and the foreground check alone cannot
        # tell a refused call from a window that lost the foreground again.
        if ($setOk -or [WhaleAppHost]::Foreground($handle)) { break }
        if ($setTries -ge $maxSetAttempts -or $altTap -ge $altTapMax) { break }
        # A key the user is holding right now would be swallowed by the tap - one ALT down/up
        # inside their combo - so the fallback stands aside: no tap, no extra wait, and the
        # verdict below is the refusal it would have been anyway.
        if ([WhaleAppHost]::AnyKeyDown()) { $altTapSkipped=$true; break }
        # One key, pressed and released in the same breath; nothing is typed, nothing moves.
        [WhaleAppHost]::keybd_event([byte]$altTapKey,0,[uint32]0,[UIntPtr]::Zero)
        [WhaleAppHost]::keybd_event([byte]$altTapKey,0,[uint32]$altTapKeyUp,[UIntPtr]::Zero)
        $altTap++
        Start-Sleep -Milliseconds $altTapWaitMs
      }
      # A first-attempt success and a success that only the tap unlocked must not read the same.
      if ($altTap -gt 0) { $activatedBy='alt-tap' }
    }
    # The snapshot the refusal receipt reads. It is taken before the verdict, so a refusal
    # explains itself instead of leaving the caller to guess which route was refused.
    $attempt=@{ setTries=$setTries; altTap=$altTap; lastAttempt=$activatedBy }
    $after=Window-Identity $handle
    if ($after.processId -ne $before.processId -or $after.processStarted -cne $before.processStarted -or
        $after.imageSha256 -cne $before.imageSha256 -or $after.imagePathBase64 -cne $before.imagePathBase64 -or
        [WhaleAppHost]::IsIconic($handle) -or -not [WhaleAppHost]::IsWindowVisible($handle) -or -not [WhaleAppHost]::Foreground($handle)) { throw 'activation_denied' }
    $after.foreground=$true; $after.activatedBy=$activatedBy; $after.setTries=$setTries; $after.altTap=$altTap
    # Additive, and only when the guard stood the fallback down: the receipt never claims a tap
    # that was not pressed, and an unguarded activation keeps its exact old shape.
    if ($altTapSkipped) { $after.altTapSkipped='keys-down' }
    $after | ConvertTo-Json -Compress
  }
} catch {
  $status=if ($launchIssued) { 'launch_uncertain' } elseif ($_.Exception.Message -eq 'identity_changed') { 'identity_changed' } else { 'helper_failed' }
  $failure=@{ ok=$false; status=$status; error='Application dispatch unavailable' }
  # A refusal is where these numbers matter most: without them "tapped and still refused" reads
  # exactly like "never tapped because a key was held". Only a run that reached the attempt
  # leaves the snapshot, so a list/launch refusal and a refusal before any attempt keep their
  # exact old shape.
  if ($attempt) { $failure.setTries=$attempt.setTries; $failure.altTap=$attempt.altTap; $failure.lastAttempt=$attempt.lastAttempt }
  # A refused activation under a held key is the one case where the withheld tap explains the
  # refusal; without the marker it reads exactly like a refusal no key had a hand in.
  if ($altTapSkipped) { $failure.altTapSkipped='keys-down' }
  $failure | ConvertTo-Json -Compress
}
