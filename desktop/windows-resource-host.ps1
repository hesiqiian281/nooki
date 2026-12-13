param([Parameter(Mandatory=$true)][ValidateSet('inspect','open')][string]$Mode)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$resourceOperation = ''
$resourceIssued = $false
$resourcePins = [Collections.Generic.List[IDisposable]]::new()
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;
public static class WhaleResourceHost {
  [StructLayout(LayoutKind.Sequential)] public struct FILE_INFO {
    public uint attributes; public System.Runtime.InteropServices.ComTypes.FILETIME creation, access, write;
    public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct STARTUPINFO {
    public int cb; public string reserved, desktop, title; public int x,y,xSize,ySize,xCount,yCount,fill,flags;
    public short show, reservedSize; public IntPtr reserved2, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)] public struct PROCESS_INFORMATION {
    public IntPtr process, thread; public uint processId, threadId;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateFileW(
    string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle file, out FILE_INFO info);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetFinalPathNameByHandleW(
    SafeFileHandle file, StringBuilder name, uint size, uint flags);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcessW(
    string app, StringBuilder command, IntPtr processAttr, IntPtr threadAttr, bool inherit, uint flags,
    IntPtr environment, string directory, ref STARTUPINFO startup, out PROCESS_INFORMATION process);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr handle,
    out System.Runtime.InteropServices.ComTypes.FILETIME creation, out System.Runtime.InteropServices.ComTypes.FILETIME exit,
    out System.Runtime.InteropServices.ComTypes.FILETIME kernel, out System.Runtime.InteropServices.ComTypes.FILETIME user);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr handle);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle,
    int index, StringBuilder value, int size, out int needed);
  public static bool DefaultDesktop() {
    IntPtr desktop = OpenInputDesktop(0,false,1); if(desktop==IntPtr.Zero) return false;
    try { int needed; var value=new StringBuilder(256); return GetUserObjectInformation(desktop,2,value,512,out needed) && value.ToString()=="Default"; }
    finally { CloseDesktop(desktop); }
  }
  public static SafeFileHandle Pin(string name, bool directory) {
    // No DELETE sharing: pins block rename/substitution. File pins also deny WRITE sharing.
    var handle=CreateFileW(name,directory?0x80u:0x80000000u,directory?3u:1u,IntPtr.Zero,3,
      0x00200000u | (directory?0x02000000u:0x08000000u),IntPtr.Zero);
    if(handle.IsInvalid) { int code=Marshal.GetLastWin32Error(); handle.Dispose(); throw new System.ComponentModel.Win32Exception(code,"pin_failed"); }
    try {
      FILE_INFO info;
      if(!GetFileInformationByHandle(handle,out info) || (info.attributes & 0x400)!=0
        || (((info.attributes & 0x10)!=0)!=directory)) throw new Exception("reparse_or_type");
      var final=new StringBuilder(4096); uint size=GetFinalPathNameByHandleW(handle,final,(uint)final.Capacity,0);
      if(size==0 || size>=final.Capacity) throw new Exception("final_path");
      string actual=final.ToString(); if(actual.StartsWith(@"\\?\")) actual=actual.Substring(4);
      if(!actual.TrimEnd('\\').Equals(name.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)) throw new Exception("path_changed");
      return handle;
    } catch { handle.Dispose(); throw; }
  }
  public static string ReadLineUntil(long deadline) {
    int ms=(int)Math.Max(1,Math.Min(600000,deadline-DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
    var task=Task.Factory.StartNew(()=>Console.In.ReadLine());
    if(!task.Wait(ms)) throw new Exception("deadline"); return task.Result;
  }
  public static string[] Launch(string image, string file, string operationId) {
    var info=new STARTUPINFO(); info.cb=Marshal.SizeOf(info); info.flags=1; info.show=4;
    PROCESS_INFORMATION process;
    // Private operation marker, fixed switches, one validated file. No shell/file association.
    if(!System.Text.RegularExpressions.Regex.IsMatch(operationId,"\\A[a-f0-9]{48}\\z")) throw new Exception("invalid_marker");
    var command=new StringBuilder("\""+image+"\" -multiInst -nosession -noPlugin -ro -titleAdd=WhaleResource-"+operationId+" \""+file+"\"");
    if(!CreateProcessW(image,command,IntPtr.Zero,IntPtr.Zero,false,0,IntPtr.Zero,
      System.IO.Path.GetDirectoryName(image),ref info,out process)) throw new Exception("create_failed");
    try {
      System.Runtime.InteropServices.ComTypes.FILETIME creation,exit,kernel,user;
      if(!GetProcessTimes(process.process,out creation,out exit,out kernel,out user)) throw new Exception("process_unverified");
      ulong started=((ulong)(uint)creation.dwHighDateTime<<32)|(uint)creation.dwLowDateTime;
      return new string[] { process.processId.ToString(), started.ToString() };
    } finally { CloseHandle(process.thread); CloseHandle(process.process); }
  }
}
'@
function Assert-ResourcePath([string]$value,[string]$extension) {
  if ($value.Length -gt 2048 -or $value -notmatch '^[a-zA-Z]:\\' -or $value -match '[\x00-\x1F\x7F"<>|?*/]' -or
      $value.Substring(2).Contains(':')) { throw 'invalid_path' }
  $parts=$value.Substring(3).Split([char]'\')
  foreach ($part in $parts) {
    if (-not $part -or $part -in @('.','..') -or $part -match '[. ]$' -or
        $part -match '(?i)^(con|prn|aux|nul|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(\.|$)') { throw 'invalid_part' }
  }
  if (-not [IO.Path]::GetFullPath($value).Equals($value,[StringComparison]::OrdinalIgnoreCase) -or
      -not [IO.Path]::GetExtension($value).Equals($extension,[StringComparison]::OrdinalIgnoreCase)) { throw 'invalid_extension' }
  return $value
}
function Pin-ResourceFile([string]$value) {
  $root=[IO.Path]::GetPathRoot($value)
  $resourcePins.Add([WhaleResourceHost]::Pin($root,$true))
  $current=$root
  $parts=$value.Substring($root.Length).Split([char]'\')
  for ($i=0; $i -lt $parts.Length-1; $i++) {
    $current=[IO.Path]::Combine($current,$parts[$i]); $resourcePins.Add([WhaleResourceHost]::Pin($current,$true))
  }
  $handle=[WhaleResourceHost]::Pin($value,$false)
  try { $stream=[IO.FileStream]::new($handle,[IO.FileAccess]::Read); $resourcePins.Add($stream); return $stream }
  catch { $handle.Dispose(); throw }
}
function Resource-Hash($stream) {
  $stream.Position=0; $hash=[Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
  finally { $hash.Dispose(); $stream.Position=0 }
}
function Assert-ResourceImage($stream) {
  if ($stream.Length -lt 256 -or $stream.Length -gt 134217728) { throw 'image_size' }
  $reader=[IO.BinaryReader]::new($stream,[Text.Encoding]::UTF8,$true)
  try {
    if ($reader.ReadUInt16() -ne 0x5A4D) { throw 'not_pe' }
    $stream.Position=0x3C; $offset=$reader.ReadInt32()
    if ($offset -lt 64 -or $offset -gt 1048576 -or $offset+94 -gt $stream.Length) { throw 'bad_pe' }
    $stream.Position=$offset; if ($reader.ReadUInt32() -ne 0x4550) { throw 'not_pe' }
    $stream.Position=$offset+24; if ($reader.ReadUInt16() -notin @(0x10B,0x20B)) { throw 'bad_pe' }
    $stream.Position=$offset+24+68; if ($reader.ReadUInt16() -ne 2) { throw 'not_gui' }
  } finally { $reader.Dispose(); $stream.Position=0 }
}
function Assert-ResourceDeadline($payload,[bool]$launching) {
  $clock=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($payload.holdUntilMs -le $clock -or ($launching -and $payload.authorizeUntilMs -le $clock) -or
      -not [WhaleResourceHost]::DefaultDesktop()) { throw 'deadline_or_desktop' }
}
function Write-ResourceResult($row) { [Console]::Out.WriteLine(($row | ConvertTo-Json -Depth 4 -Compress)); [Console]::Out.Flush() }
try {
  $inputText=[WhaleResourceHost]::ReadLineUntil([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+8000)
  if (-not $inputText -or $inputText.Length -gt 10000) { throw 'invalid_payload' }
  $payload=$inputText | ConvertFrom-Json
  $keys=@($payload.PSObject.Properties.Name)
  if ($keys.Count -ne 8 -or @($keys | Where-Object { $_ -notin @('imagePath','imageSha256','filePath','fileSha256','bytes','authorizeUntilMs','holdUntilMs','operationId') }).Count) { throw 'invalid_fields' }
  foreach ($field in @('imagePath','imageSha256','filePath','fileSha256','operationId')) {
    if ($payload.$field -isnot [string]) { throw 'invalid_values' }
  }
  $resourceOperation=[string]$payload.operationId
  if ($resourceOperation -cnotmatch '^[a-f0-9]{48}$' -or $payload.imageSha256 -cnotmatch '^[a-f0-9]{64}$' -or
      $payload.fileSha256 -cnotmatch '^[a-f0-9]{64}$' -or $payload.bytes -isnot [ValueType] -or
      $payload.bytes -lt 0 -or $payload.bytes -gt 1048576) { throw 'invalid_values' }
  $clock=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  foreach ($field in @('bytes','authorizeUntilMs','holdUntilMs')) {
    if ($payload.$field -isnot [int] -and $payload.$field -isnot [long]) { throw 'invalid_number' }
  }
  if ($payload.authorizeUntilMs -le $clock -or $payload.authorizeUntilMs -gt $clock+60000 -or
      $payload.holdUntilMs -lt $payload.authorizeUntilMs -or $payload.holdUntilMs -gt $clock+600000) { throw 'invalid_deadline' }
  Assert-ResourceDeadline $payload $true
  $image=Assert-ResourcePath ([string]$payload.imagePath) '.exe'
  if (-not [IO.Path]::GetFileName($image).Equals('notepad++.exe',[StringComparison]::OrdinalIgnoreCase)) { throw 'unsupported_adapter' }
  $file=Assert-ResourcePath ([string]$payload.filePath) '.txt'
  $imageStream=Pin-ResourceFile $image; Assert-ResourceImage $imageStream
  $fileStream=Pin-ResourceFile $file
  if ($fileStream.Length -ne $payload.bytes -or $fileStream.Length -gt 1048576) { throw 'file_size_changed' }
  $fileBytes=[byte[]]::new([int]$fileStream.Length)
  $offset=0
  while ($offset -lt $fileBytes.Length) {
    $read=$fileStream.Read($fileBytes,$offset,$fileBytes.Length-$offset); if ($read -eq 0) { throw 'short_read' }; $offset+=$read
  }
  $text=[Text.UTF8Encoding]::new($false,$true).GetString($fileBytes)
  if ($text -match '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]') { throw 'invalid_text' }
  $text=$null; $fileBytes=$null
  $imageHash=Resource-Hash $imageStream; $fileHash=Resource-Hash $fileStream
  if ($imageHash -cne $payload.imageSha256 -or $fileHash -cne $payload.fileSha256) { throw 'fingerprint_changed' }
  Assert-ResourceDeadline $payload $true
  $row=@{ ok=$true; operationId=$resourceOperation; event='inspected'; pinned=$true;
    imageSha256=$imageHash; fileSha256=$fileHash; bytes=[int]$fileStream.Length }
  if ($Mode -eq 'inspect') { Write-ResourceResult $row }
  else {
    $principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'elevated_host' }
    $row.event='ready'; Write-ResourceResult $row
    $commandText=[WhaleResourceHost]::ReadLineUntil([long]$payload.authorizeUntilMs)
    if (-not $commandText -or $commandText.Length -gt 200) { throw 'missing_go' }
    $command=$commandText | ConvertFrom-Json
    if (@($command.PSObject.Properties.Name).Count -ne 2 -or $command.operationId -isnot [string] -or
        $command.operation -isnot [string] -or $command.operationId -cne $resourceOperation -or $command.operation -cne 'go') { throw 'invalid_go' }
    Assert-ResourceDeadline $payload $true
    $resourceIssued=$true
    $processInfo=[WhaleResourceHost]::Launch($image,$file,$resourceOperation)
    Write-ResourceResult @{ ok=$true; operationId=$resourceOperation; event='launched'; pinned=$true;
      processId=[int]$processInfo[0]; processStarted=[string]$processInfo[1]; readOnlyRequested=$true }
    # Pin files/ancestors until main releases, helper EOF, or original task deadline.
    $releaseText=[WhaleResourceHost]::ReadLineUntil([long]$payload.holdUntilMs)
  }
} catch {
  $reasonCode=$_.Exception.GetBaseException().Message
  if ($reasonCode -notin @('pin_failed','reparse_or_type','final_path','path_changed','deadline','invalid_payload',
      'invalid_fields','invalid_values','invalid_number','invalid_deadline','deadline_or_desktop','invalid_path',
      'invalid_part','invalid_extension','unsupported_adapter','file_size_changed','short_read','invalid_text',
      'fingerprint_changed','image_size','not_pe','bad_pe','not_gui','elevated_host','missing_go','invalid_go',
      'create_failed','process_unverified')) { $reasonCode='helper_failed' }
  Write-ResourceResult @{ ok=$false; operationId=$resourceOperation; event='failed';
    status=$(if ($resourceIssued) { 'uncertain' } else { 'denied' }); reasonCode=$reasonCode;
    nativeError=$(if ($_.Exception.GetBaseException() -is [ComponentModel.Win32Exception]) { $_.Exception.GetBaseException().NativeErrorCode } else { 0 }) }
} finally {
  for ($index=$resourcePins.Count-1; $index -ge 0; $index--) { $resourcePins[$index].Dispose() }
}
