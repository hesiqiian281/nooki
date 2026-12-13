$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$operationId = ''
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading.Tasks;
public static class WhaleDraftRead {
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
  public static void Deadline(long deadline) { if(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>=deadline) throw new Exception("deadline"); }
  public static string ReadRequest() {
    var task=Task.Factory.StartNew(()=> { var text=new StringBuilder(); int value;
      while((value=Console.In.Read())!=-1 && value!=10) { if(text.Length>=8192) throw new Exception("request_size"); text.Append((char)value); }
      return text.ToString(); });
    if(!task.Wait(8000)) throw new Exception("request_timeout"); return task.Result;
  }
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
      } return true;
    },IntPtr.Zero);
    // EnumChildWindows has no defined success return value; use callback evidence.
    if(invalid || editors.Count!=1) throw new Exception("unknown_editor"); return editors[0];
  }
  // Fixed scalar getters only. The document pointer is an opaque ID, NEVER dereferenced.
  public static ulong ReadScalar(IntPtr h,uint message) {
    if(message!=14 && message!=2006 && message!=2137 && message!=2140 && message!=2159 && message!=2357) throw new Exception("message_denied");
    UIntPtr result;
    if(ScalarMessage(h,message,UIntPtr.Zero,IntPtr.Zero,0x23,250,out result)==IntPtr.Zero) throw new Exception("read_timeout"); return result.ToUInt64();
  }
  public static string[] Evidence(IntPtr editor,ulong expectedDoc,long deadline) {
    Deadline(deadline);
    ulong doc=ReadScalar(editor,2357), bytes=ReadScalar(editor,2006), length=ReadScalar(editor,14), modified=ReadScalar(editor,2159);
    if(doc==0 || doc!=expectedDoc || bytes>1048576 || length>bytes || ReadScalar(editor,2137)!=65001 || ReadScalar(editor,2140)!=0) throw new Exception("document_denied");
    var text=new StringBuilder((int)length+1); byte[] utf8=null;
    try {
      Deadline(deadline); UIntPtr copied;
      // WM_GETTEXT is system-marshaled; no cross-process buffer allocation.
      if(TextMessage(editor,13,new UIntPtr(length+1),text,0x23,250,out copied)==IntPtr.Zero
        || copied.ToUInt64()!=length || copied.ToUInt64()!=(ulong)text.Length) throw new Exception("text_incomplete");
      utf8=new UTF8Encoding(false,true).GetBytes(text.ToString());
      if((ulong)utf8.Length!=bytes || ReadScalar(editor,2357)!=doc || ReadScalar(editor,2006)!=bytes || ReadScalar(editor,14)!=length
        || ReadScalar(editor,2137)!=65001 || ReadScalar(editor,2140)!=0 || ReadScalar(editor,2159)!=modified) throw new Exception("document_changed");
      Deadline(deadline); string hash;
      using(var sha=SHA256.Create()) { hash=BitConverter.ToString(sha.ComputeHash(utf8)).Replace("-","").ToLowerInvariant(); }
      return new string[] { doc.ToString(),hash,bytes.ToString(),text.Length.ToString(),modified==0 ? "0" : "1" };
    } finally { if(utf8!=null) Array.Clear(utf8,0,utf8.Length); text.Clear(); }
  }
}
'@
try {
  $payload=[WhaleDraftRead]::ReadRequest() | ConvertFrom-Json
  $fields=@('rootHandle','processId','processStarted','rootRuntimeId','titleBase64','editorHandle','editorRuntimeId','documentId','operationId','expiresAtMs')
  if ($payload -is [Array] -or @($payload.PSObject.Properties).Count -ne 10 -or
      @($payload.PSObject.Properties.Name | Where-Object { $_ -notin $fields }).Count -gt 0 -or
      $payload.processId -isnot [int] -or $payload.processId -lt 1 -or
      $payload.processStarted -isnot [string] -or $payload.processStarted -cnotmatch '\A\d{10,20}\z' -or
      $payload.operationId -isnot [string] -or $payload.operationId -cnotmatch '\A[a-f0-9]{48}\z' -or
      $payload.titleBase64 -isnot [string] -or $payload.titleBase64.Length -gt 1280 -or
      ($payload.expiresAtMs -isnot [long] -and $payload.expiresAtMs -isnot [int])) { throw 'invalid_request' }
  foreach ($field in @('rootHandle','editorHandle','documentId')) {
    if ($payload.$field -isnot [string] -or $payload.$field -cnotmatch '\A[1-9]\d{0,19}\z') { throw 'invalid_handle' }
  }
  foreach ($field in @('rootRuntimeId','editorRuntimeId')) {
    if ($payload.$field -isnot [Array] -or $payload.$field.Count -lt 1 -or $payload.$field.Count -gt 16 -or
        @($payload.$field | Where-Object { $_ -isnot [int] }).Count -gt 0) { throw 'invalid_runtime' }
  }
  $operationId=$payload.operationId
  $nowMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($payload.expiresAtMs -le $nowMs -or $payload.expiresAtMs -gt $nowMs+8000) { throw 'deadline' }
  $title=[Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($payload.titleBase64))
  if ($title.Length -gt 240 -or $title -match '[\x00-\x1f\x7f]') { throw 'invalid_title' }
  $root=[IntPtr]([int64]$payload.rootHandle)
  $editor=[IntPtr]([int64]$payload.editorHandle)
  if ($root -eq $editor) { throw 'invalid_editor' }
  function Assert-DraftRoot {
    [WhaleDraftRead]::Deadline($payload.expiresAtMs)
    if (-not [WhaleDraftRead]::DefaultDesktop() -or -not [WhaleDraftRead]::IsWindow($root) -or
        [WhaleDraftRead]::Pid($root) -ne [uint32]$payload.processId -or [WhaleDraftRead]::GetAncestor($root,2) -ne $root -or
        [WhaleDraftRead]::GetWindow($root,4) -ne [IntPtr]::Zero -or [WhaleDraftRead]::Class($root) -cne 'Notepad++' -or
        [WhaleDraftRead]::Title($root) -cne $title -or -not [WhaleDraftRead]::IsWindowVisible($root) -or
        -not [WhaleDraftRead]::IsWindowEnabled($root) -or [WhaleDraftRead]::GetAncestor([WhaleDraftRead]::GetForegroundWindow(),2) -ne $root) { throw 'root_changed' }
    $process=Get-Process -Id $payload.processId
    if ($process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $payload.processStarted) { throw 'instance_changed' }
    $element=[Windows.Automation.AutomationElement]::FromHandle($root)
    $editorElement=[Windows.Automation.AutomationElement]::FromHandle($editor)
    if (($element.GetRuntimeId() -join ',') -cne ($payload.rootRuntimeId -join ',') -or
        ($editorElement.GetRuntimeId() -join ',') -cne ($payload.editorRuntimeId -join ',') -or
        [WhaleDraftRead]::UniqueEditor($root,[uint32]$payload.processId) -ne $editor) { throw 'runtime_changed' }
  }
  Assert-DraftRoot
  $first=[WhaleDraftRead]::Evidence($editor,[uint64]$payload.documentId,$payload.expiresAtMs)
  $second=[WhaleDraftRead]::Evidence($editor,[uint64]$payload.documentId,$payload.expiresAtMs)
  Assert-DraftRoot
  if (($first -join '|') -cne ($second -join '|')) { throw 'document_changed' }
  # No path/anonymity claim here; main MUST verify its own creation transaction.
  @{ok=$true;operationId=$operationId;rootHandle=$payload.rootHandle;processId=$payload.processId;editorHandle=$payload.editorHandle;
    documentId=$first[0];textSha256=$first[1];utf8Bytes=[int]$first[2];utf16Length=[int]$first[3];
    modified=($first[4] -ceq '1');readOnly=$false;codePage=65001} | ConvertTo-Json -Compress
} catch {
  @{ok=$false;operationId=$operationId;status='draft_unverified'} | ConvertTo-Json -Compress
  exit 1
}
