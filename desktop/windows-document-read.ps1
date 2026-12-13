$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
public static class WhaleDocumentRead {
  public delegate bool EnumProc(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint flag);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc callback, IntPtr data);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder s,int n);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
  [DllImport("user32.dll",EntryPoint="SendMessageTimeoutW",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr ScalarMessage(IntPtr h,uint message,UIntPtr wp,IntPtr lp,uint flags,uint ms,out UIntPtr result);
  [DllImport("user32.dll",EntryPoint="SendMessageTimeoutW",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr TextMessage(IntPtr h,uint message,UIntPtr wp,StringBuilder lp,uint flags,uint ms,out UIntPtr result);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h,int index,StringBuilder text,int size,out int needed);
  public static bool DefaultDesktop() {
    var h=OpenInputDesktop(0,false,1); if(h==IntPtr.Zero) return false;
    try { int n; var s=new StringBuilder(256); return GetUserObjectInformation(h,2,s,512,out n) && s.ToString()=="Default"; }
    finally { CloseDesktop(h); }
  }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h,out p); return p; }
  public static string Class(IntPtr h) { var s=new StringBuilder(128); GetClassName(h,s,128); return s.ToString(); }
  public static string Title(IntPtr h) { var s=new StringBuilder(512); GetWindowText(h,s,512); return s.ToString(); }
  public static IntPtr UniqueEditor(IntPtr root,uint pid) {
    var editors=new List<IntPtr>(); int count=0; bool invalid=false;
    EnumChildWindows(root,(h,p)=> {
      if(++count>160) { invalid=true; return false; }
      if(IsWindowVisible(h) && Class(h)=="Scintilla") {
        if(Pid(h)!=pid || GetAncestor(h,2)!=root || !IsWindowEnabled(h)) { invalid=true; return false; }
        editors.Add(h);
      }
      return true;
    },IntPtr.Zero);
    if(invalid || editors.Count!=1) throw new Exception("unknown_editor"); return editors[0];
  }
  // Strict getter-only allowlist. No arbitrary message, remote pointer buffer, memory write or input injection.
  public static ulong ReadScalar(IntPtr h,uint message) {
    if(message!=14 && message!=2006 && message!=2137 && message!=2140 && message!=2159 && message!=2357) throw new Exception("message_denied");
    UIntPtr result;
    if(ScalarMessage(h,message,UIntPtr.Zero,IntPtr.Zero,0x23,250,out result)==IntPtr.Zero) throw new Exception("read_timeout");
    return result.ToUInt64();
  }
  public static string[] Evidence(IntPtr editor) {
    ulong doc=ReadScalar(editor,2357), byteLength=ReadScalar(editor,2006), length=ReadScalar(editor,14);
    if(doc==0 || byteLength>1048576 || length>1048576 || ReadScalar(editor,2137)!=65001 || ReadScalar(editor,2140)!=1 || ReadScalar(editor,2159)!=0) throw new Exception("document_denied");
    var text=new StringBuilder((int)length+1); UIntPtr copied;
    // WM_GETTEXT is system-marshaled. No cross-process allocation/dereference is used.
    if(TextMessage(editor,13,new UIntPtr(length+1),text,0x23,250,out copied)==IntPtr.Zero || copied.ToUInt64()>length || copied.ToUInt64()!=(ulong)text.Length) throw new Exception("text_incomplete");
    var utf8=new UTF8Encoding(false,true).GetBytes(text.ToString());
    try {
      if((ulong)utf8.Length!=byteLength || ReadScalar(editor,2357)!=doc || ReadScalar(editor,2006)!=byteLength || ReadScalar(editor,14)!=length ||
          ReadScalar(editor,2137)!=65001 || ReadScalar(editor,2140)!=1 || ReadScalar(editor,2159)!=0) throw new Exception("document_changed");
      string hash;
      using(var sha=SHA256.Create()) { hash=BitConverter.ToString(sha.ComputeHash(utf8)).Replace("-","").ToLowerInvariant(); }
      return new string[] { doc.ToString(), hash, byteLength.ToString(), text.Length.ToString() };
    } finally { Array.Clear(utf8,0,utf8.Length); }
  }
}
'@
try {
  $payload=[Console]::In.ReadLine() | ConvertFrom-Json
  $fields=@('rootHandle','processId','processStarted','rootRuntimeId','titleBase64','expiresAtMs')
  if (@($payload.PSObject.Properties).Count -ne 6 -or @($payload.PSObject.Properties.Name | Where-Object { $_ -notin $fields }).Count -gt 0 -or
      $payload.rootHandle -isnot [string] -or $payload.rootHandle -cnotmatch '^[1-9]\d{0,19}$' -or
      $payload.processId -isnot [int] -or $payload.processId -lt 1 -or $payload.processStarted -isnot [string] -or
      $payload.processStarted -cnotmatch '^\d{10,20}$' -or $payload.titleBase64 -isnot [string] -or $payload.titleBase64.Length -gt 1280 -or
      $payload.rootRuntimeId -isnot [Array] -or $payload.rootRuntimeId.Count -lt 1 -or $payload.rootRuntimeId.Count -gt 16 -or
      @($payload.rootRuntimeId | Where-Object { $_ -isnot [int] }).Count -gt 0 -or
      ($payload.expiresAtMs -isnot [long] -and $payload.expiresAtMs -isnot [int])) { throw 'invalid_request' }
  $title=[Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($payload.titleBase64))
  if ($title.Length -gt 240 -or $title -match '[\x00-\x1F\x7F]') { throw 'invalid_title' }
  $root=[IntPtr]([int64]$payload.rootHandle)
  function Assert-DocumentRoot {
    $clock=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($payload.expiresAtMs -le $clock -or $payload.expiresAtMs -gt $clock+600000 -or -not [WhaleDocumentRead]::DefaultDesktop() -or
        -not [WhaleDocumentRead]::IsWindow($root) -or [WhaleDocumentRead]::Pid($root) -ne [uint32]$payload.processId -or
        [WhaleDocumentRead]::GetAncestor($root,2) -ne $root -or [WhaleDocumentRead]::GetWindow($root,4) -ne [IntPtr]::Zero -or
        [WhaleDocumentRead]::Class($root) -cne 'Notepad++' -or [WhaleDocumentRead]::Title($root) -cne $title -or
        -not [WhaleDocumentRead]::IsWindowVisible($root) -or -not [WhaleDocumentRead]::IsWindowEnabled($root) -or
        [WhaleDocumentRead]::GetAncestor([WhaleDocumentRead]::GetForegroundWindow(),2) -ne $root) { throw 'root_changed' }
    $process=Get-Process -Id $payload.processId
    if ($process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $payload.processStarted) { throw 'instance_changed' }
    $element=[Windows.Automation.AutomationElement]::FromHandle($root)
    if (($element.GetRuntimeId() -join ',') -cne ($payload.rootRuntimeId -join ',')) { throw 'runtime_changed' }
  }
  Assert-DocumentRoot
  $editor=[WhaleDocumentRead]::UniqueEditor($root,[uint32]$payload.processId)
  $editorElement=[Windows.Automation.AutomationElement]::FromHandle($editor)
  $runtime=@($editorElement.GetRuntimeId())
  $first=[WhaleDocumentRead]::Evidence($editor)
  $second=[WhaleDocumentRead]::Evidence($editor)
  Assert-DocumentRoot
  if ([WhaleDocumentRead]::UniqueEditor($root,[uint32]$payload.processId) -ne $editor -or
      (($editorElement.GetRuntimeId() -join ',') -cne ($runtime -join ',')) -or ($first -join '|') -cne ($second -join '|')) { throw 'document_changed' }
  @{ok=$true;editorHandle=$editor.ToInt64().ToString();editorRuntimeId=$runtime;documentId=$first[0];textSha256=$first[1];
    utf8Bytes=[int]$first[2];utf16Length=[int]$first[3];readOnly=$true;modified=$false;codePage=65001} | ConvertTo-Json -Depth 4 -Compress
} catch {
  # Never expose editor text, file names, pointers, native exceptions or timeout buffers on failure.
  @{ok=$false;status='document_unverified'} | ConvertTo-Json -Compress
}
