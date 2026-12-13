$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading.Tasks;
public static class WhaleSubmitBody {
  public delegate bool EnumProc(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowUnicode(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint flag);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc callback, IntPtr data);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder s,int n);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
  [DllImport("user32.dll",EntryPoint="GetWindowLongPtrW")] static extern IntPtr ScalarLongPtr(IntPtr h,int index);
  [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern int ScalarLong(IntPtr h,int index);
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
  public static long Style(IntPtr h) {
    return IntPtr.Size==8 ? ScalarLongPtr(h,-16).ToInt64() : (long)ScalarLong(h,-16);
  }
  public static void Deadline(long deadline) { if(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>=deadline) throw new Exception("deadline"); }
  public static string ReadRequest() {
    var task=Task.Factory.StartNew(()=> { var text=new StringBuilder(); int value;
      while((value=Console.In.Read())!=-1 && value!=10) { if(text.Length>=8192) throw new Exception("request_size"); text.Append((char)value); }
      return text.ToString(); });
    if(!task.Wait(8000)) throw new Exception("request_timeout"); return task.Result;
  }
  // Strict getter-only allowlist: a fixed set of read-only messages, no arbitrary
  // message, no remote pointer buffer, no memory write and no input injection.
  //   WM_GETTEXTLENGTH (14), EM_GETPASSWORDCHAR (210), EM_GETMODIFY (184)
  public static ulong ReadScalar(IntPtr h,uint message) {
    if(message!=14 && message!=210 && message!=184) throw new Exception("message_denied");
    UIntPtr result;
    if(ScalarMessage(h,message,UIntPtr.Zero,IntPtr.Zero,0x23,250,out result)==IntPtr.Zero) throw new Exception("read_timeout");
    return result.ToUInt64();
  }
  // WM_GETTEXT returns the REAL text of a masked field, so both the ES_PASSWORD style
  // bit and the mask character are hard gates checked before any length or text read.
  public static void AssertPlainField(IntPtr field) {
    if(!IsWindow(field) || !IsWindowVisible(field) || !IsWindowEnabled(field) || !IsWindowUnicode(field)
      || GetParent(field)==IntPtr.Zero) throw new Exception("field_denied");
    if((Style(field) & 0x20L)!=0) throw new Exception("password_denied");
    if(ReadScalar(field,210)!=0) throw new Exception("password_denied");
  }
  // Exactly one plain text child of the bound root. Zero or several candidates refuse:
  // an ambiguous field is never resolved by picking the first one. A masked field is
  // skipped rather than selected, so a window holding only a password box has none.
  public static IntPtr UniqueField(IntPtr root,uint pid) {
    var fields=new List<IntPtr>(); int count=0; bool invalid=false;
    EnumChildWindows(root,(h,p)=> {
      if(++count>160) { invalid=true; return false; }
      if(!IsWindowVisible(h)) return true;
      string cls=Class(h);
      bool isText = cls=="Edit" || cls.StartsWith("RichEdit") || cls.Contains(".EDIT.");
      if(!isText) return true;
      if(Pid(h)!=pid || GetParent(h)!=root || !IsWindowEnabled(h) || !IsWindowUnicode(h)) { invalid=true; return false; }
      if((Style(h) & 0x20L)!=0) return true;
      fields.Add(h); return true;
    },IntPtr.Zero);
    if(invalid || fields.Count!=1) throw new Exception("unknown_field"); return fields[0];
  }
  public static string[] Evidence(IntPtr field,long deadline) {
    Deadline(deadline);
    ulong length=ReadScalar(field,14);
    if(length>1048576) throw new Exception("too_large");
    if((Style(field) & 0x20L)!=0 || ReadScalar(field,210)!=0) throw new Exception("password_denied");
    var text=new StringBuilder((int)length+1); byte[] utf8=null;
    try {
      Deadline(deadline); UIntPtr copied;
      // WM_GETTEXT is system-marshaled. No cross-process allocation or dereference is
      // used, and no UIA value is ever requested.
      if(TextMessage(field,13,new UIntPtr(length+1),text,0x23,250,out copied)==IntPtr.Zero
        || copied.ToUInt64()!=(ulong)text.Length) throw new Exception("text_incomplete");
      if((ulong)text.Length!=length) throw new Exception("field_changed");
      utf8=new UTF8Encoding(false,true).GetBytes(text.ToString());
      Deadline(deadline); string hash;
      using(var sha=SHA256.Create()) { hash=BitConverter.ToString(sha.ComputeHash(utf8)).Replace("-","").ToLowerInvariant(); }
      if(ReadScalar(field,14)!=length || (Style(field) & 0x20L)!=0 || ReadScalar(field,210)!=0) throw new Exception("field_changed");
      return new string[] { hash, ((ulong)utf8.Length).ToString(), ((ulong)text.Length).ToString(), ReadScalar(field,184)!=0 ? "1" : "0" };
    } finally { if(utf8!=null) Array.Clear(utf8,0,utf8.Length); text.Clear(); }
  }
}
'@
try {
  $payload=[WhaleSubmitBody]::ReadRequest() | ConvertFrom-Json
  $fields=@('rootHandle','processId','processStarted','rootRuntimeId','titleBase64','expiresAtMs')
  if ($payload -is [Array] -or @($payload.PSObject.Properties).Count -ne 6 -or
      @($payload.PSObject.Properties.Name | Where-Object { $_ -notin $fields }).Count -gt 0 -or
      $payload.rootHandle -isnot [string] -or $payload.rootHandle -cnotmatch '\A[1-9]\d{0,19}\z' -or
      $payload.processId -isnot [int] -or $payload.processId -lt 1 -or
      $payload.processStarted -isnot [string] -or $payload.processStarted -cnotmatch '\A\d{10,20}\z' -or
      $payload.titleBase64 -isnot [string] -or $payload.titleBase64.Length -gt 1280 -or
      $payload.rootRuntimeId -isnot [Array] -or $payload.rootRuntimeId.Count -lt 1 -or $payload.rootRuntimeId.Count -gt 16 -or
      @($payload.rootRuntimeId | Where-Object { $_ -isnot [int] }).Count -gt 0 -or
      ($payload.expiresAtMs -isnot [long] -and $payload.expiresAtMs -isnot [int])) { throw 'invalid_request' }
  $nowMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($payload.expiresAtMs -le $nowMs -or $payload.expiresAtMs -gt $nowMs+8000) { throw 'deadline' }
  $title=[Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($payload.titleBase64))
  if ($title.Length -gt 240 -or $title -match '[\x00-\x1f\x7f]') { throw 'invalid_title' }
  $root=[IntPtr]([int64]$payload.rootHandle)
  function Assert-BodyRoot {
    [WhaleSubmitBody]::Deadline($payload.expiresAtMs)
    if (-not [WhaleSubmitBody]::DefaultDesktop() -or -not [WhaleSubmitBody]::IsWindow($root) -or
        [WhaleSubmitBody]::Pid($root) -ne [uint32]$payload.processId -or [WhaleSubmitBody]::GetAncestor($root,2) -ne $root -or
        [WhaleSubmitBody]::GetWindow($root,4) -ne [IntPtr]::Zero -or
        [WhaleSubmitBody]::Title($root) -cne $title -or -not [WhaleSubmitBody]::IsWindowVisible($root) -or
        -not [WhaleSubmitBody]::IsWindowEnabled($root) -or
        [WhaleSubmitBody]::GetAncestor([WhaleSubmitBody]::GetForegroundWindow(),2) -ne $root) { throw 'root_changed' }
    $process=Get-Process -Id $payload.processId
    if ($process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $payload.processStarted) { throw 'instance_changed' }
    $element=[Windows.Automation.AutomationElement]::FromHandle($root)
    if (($element.GetRuntimeId() -join ',') -cne ($payload.rootRuntimeId -join ',')) { throw 'runtime_changed' }
  }
  Assert-BodyRoot
  $field=[WhaleSubmitBody]::UniqueField($root,[uint32]$payload.processId)
  [WhaleSubmitBody]::AssertPlainField($field)
  $first=[WhaleSubmitBody]::Evidence($field,$payload.expiresAtMs)
  $second=[WhaleSubmitBody]::Evidence($field,$payload.expiresAtMs)
  Assert-BodyRoot
  if ([WhaleSubmitBody]::UniqueField($root,[uint32]$payload.processId) -ne $field -or ($first -join '|') -cne ($second -join '|')) { throw 'field_changed' }
  $className=[WhaleSubmitBody]::Class($field); if ($className.Length -gt 64) { $className=$className.Substring(0,64) }
  @{ok=$true;controlHandle=$field.ToInt64().ToString();controlClass=$className;
    textSha256=$first[0];utf8Bytes=[int]$first[1];utf16Length=[int]$first[2];modified=($first[3] -ceq '1');
    readOnly=$false;codePage=65001} | ConvertTo-Json -Depth 4 -Compress
} catch {
  # Never expose field text, file names, pointers, native exceptions or buffers on failure.
  # Every refusal reports one status on purpose: which gate fired must not be inferable.
  @{ok=$false;status='body_unverified'} | ConvertTo-Json -Compress
  exit 1
}
