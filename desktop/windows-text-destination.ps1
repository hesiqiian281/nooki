$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$operationId = ''
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;
public static class WhaleTextDestination {
  [StructLayout(LayoutKind.Sequential)] public struct FILE_INFO {
    public uint attributes; public System.Runtime.InteropServices.ComTypes.FILETIME creation, access, write;
    public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateFileW(
    string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle file, out FILE_INFO info);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetFinalPathNameByHandleW(
    SafeFileHandle file, StringBuilder name, uint size, uint flags);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern uint GetDriveTypeW(string root);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool GetVolumeInformationByHandleW(
    SafeFileHandle file, StringBuilder label, uint labelSize, out uint serial, out uint componentLimit,
    out uint flags, StringBuilder system, uint systemSize);
  sealed class Pin : IDisposable {
    public SafeFileHandle handle; public string path, key;
    public void Dispose() { if(handle!=null) handle.Dispose(); }
  }
  static void CheckDeadline(long deadline) {
    if(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>=deadline) throw new Exception("deadline");
  }
  public static string ReadRequest() {
    // Bound initial stdin even before its JSON deadline is available.
    var task=Task.Factory.StartNew(()=> {
      var text=new StringBuilder(); int value;
      while((value=Console.In.Read())!=-1 && value!=10) {
        if(text.Length>=8192) throw new Exception("request_size"); text.Append((char)value);
      }
      return text.ToString();
    });
    if(!task.Wait(8000)) throw new Exception("request_timeout"); return task.Result;
  }
  public static string NormalizePath(string value) {
    if(value==null || value.Length>2048 || !Regex.IsMatch(value,@"\A[a-zA-Z]:\\")
      || Regex.IsMatch(value,@"[\x00-\x1f\x7f""<>|?*/]") || value.Substring(2).Contains(":")) throw new Exception("invalid_path");
    var parts=value.Substring(3).Split('\\');
    if(parts.Length<1 || parts.Length>64) throw new Exception("path_depth");
    foreach(string part in parts) {
      if(part.Length==0 || part.Length>255 || part=="." || part==".." || part.EndsWith(".") || part.EndsWith(" ")
        || Regex.IsMatch(part,@"\A(?:con|prn|aux|nul|conin\$|conout\$|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(?:\.|\z)",RegexOptions.IgnoreCase)) throw new Exception("invalid_part");
    }
    if(!Path.GetFullPath(value).Equals(value,StringComparison.Ordinal)
      || !Path.GetExtension(value).Equals(".txt",StringComparison.OrdinalIgnoreCase)) throw new Exception("invalid_path");
    return value;
  }
  static string Key(SafeFileHandle handle, string path) {
    FILE_INFO info;
    if(!GetFileInformationByHandle(handle,out info) || (info.attributes & 0x10)==0 || (info.attributes & 0x400)!=0
      || (info.indexHigh==0 && info.indexLow==0)) throw new Exception("directory_unverified");
    var final=new StringBuilder(4096); uint size=GetFinalPathNameByHandleW(handle,final,(uint)final.Capacity,0);
    if(size==0 || size>=final.Capacity) throw new Exception("final_path");
    string actual=final.ToString(); if(actual.StartsWith(@"\\?\")) actual=actual.Substring(4);
    if(!actual.TrimEnd('\\').Equals(path.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)) throw new Exception("path_changed");
    return path.ToUpperInvariant()+"\t"+info.volume.ToString("X8",CultureInfo.InvariantCulture)
      +":"+info.indexHigh.ToString("X8",CultureInfo.InvariantCulture)+info.indexLow.ToString("X8",CultureInfo.InvariantCulture)
      +":"+((uint)info.creation.dwHighDateTime).ToString("X8",CultureInfo.InvariantCulture)
      +((uint)info.creation.dwLowDateTime).ToString("X8",CultureInfo.InvariantCulture);
  }
  static Pin OpenDirectory(string path) {
    // Read attributes, OPEN_EXISTING, open reparse point itself, no DELETE share.
    // No content read or write access and no create/truncate disposition.
    var handle=CreateFileW(@"\\?\"+path,0x80u,3u,IntPtr.Zero,3u,0x02200000u,IntPtr.Zero);
    if(handle.IsInvalid) { handle.Dispose(); throw new Exception("directory_unavailable"); }
    try { return new Pin { handle=handle,path=path,key=Key(handle,path) }; }
    catch { handle.Dispose(); throw; }
  }
  static string Volume(Pin root) {
    uint serial,componentLimit,flags; var label=new StringBuilder(256); var system=new StringBuilder(64);
    FILE_INFO info;
    if(!GetVolumeInformationByHandleW(root.handle,label,(uint)label.Capacity,out serial,out componentLimit,out flags,system,(uint)system.Capacity)
      || system.ToString()!="NTFS" || !GetFileInformationByHandle(root.handle,out info) || info.volume!=serial) throw new Exception("volume_unsupported");
    return serial.ToString("X8",CultureInfo.InvariantCulture)+":"+system.ToString();
  }
  static void AssertAbsent(string path) {
    var handle=CreateFileW(@"\\?\"+path,0x80u,7u,IntPtr.Zero,3u,0x02200000u,IntPtr.Zero);
    int error=Marshal.GetLastWin32Error(); bool invalid=handle.IsInvalid; handle.Dispose();
    // Access denied, sharing violations, missing parents or unknown I/O errors
    // are NOT evidence of absence. Any successfully opened object rejects.
    if(!invalid || error!=2) throw new Exception("destination_unverified");
  }
  public static string Inspect(string raw, long deadline) {
    string file=NormalizePath(raw),root=Path.GetPathRoot(file);
    var pins=new List<Pin>();
    try {
      CheckDeadline(deadline); if(GetDriveTypeW(root)!=3) throw new Exception("drive_unsupported");
      pins.Add(OpenDirectory(root)); string volume=Volume(pins[0]);
      string current=root; var parts=file.Substring(root.Length).Split('\\');
      for(int i=0;i<parts.Length-1;i++) { CheckDeadline(deadline); current=Path.Combine(current,parts[i]); pins.Add(OpenDirectory(current)); }
      CheckDeadline(deadline); AssertAbsent(file);
      foreach(var pin in pins) {
        CheckDeadline(deadline);
        if(Key(pin.handle,pin.path)!=pin.key) throw new Exception("directory_changed");
        using(var again=OpenDirectory(pin.path)) if(again.key!=pin.key) throw new Exception("directory_changed");
      }
      if(GetDriveTypeW(root)!=3 || Volume(pins[0])!=volume) throw new Exception("volume_changed");
      AssertAbsent(file); CheckDeadline(deadline);
      var canonical=new StringBuilder("new-local-text-v1\n"+volume+"\n");
      foreach(var pin in pins) canonical.Append(pin.key).Append('\n');
      byte[] bytes=Encoding.UTF8.GetBytes(canonical.ToString());
      try { using(var sha=SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant(); }
      finally { Array.Clear(bytes,0,bytes.Length); }
    } finally { for(int i=pins.Count-1;i>=0;i--) pins[i].Dispose(); }
  }
}
'@
try {
  $request = [WhaleTextDestination]::ReadRequest() | ConvertFrom-Json
  $keys = @($request.PSObject.Properties.Name)
  if ($request -is [Array] -or $keys.Count -ne 3 -or @($keys | Where-Object { $_ -notin @('filePath','operationId','expiresAtMs') }).Count -ne 0 -or
      $request.filePath -isnot [string] -or $request.operationId -isnot [string] -or $request.operationId -cnotmatch '\A[a-f0-9]{48}\z' -or
      ($request.expiresAtMs -isnot [long] -and $request.expiresAtMs -isnot [int])) { throw 'invalid_payload' }
  $operationId = $request.operationId
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($request.expiresAtMs -le $nowMs -or $request.expiresAtMs -gt $nowMs + 8000) { throw 'deadline' }
  $verifiedPath = [WhaleTextDestination]::NormalizePath($request.filePath)
  $digest = [WhaleTextDestination]::Inspect($verifiedPath,$request.expiresAtMs)
  @{ok=$true;operationId=$operationId;kind='new-local-text';path=$verifiedPath;parentIdentity=$digest;exists=$false;reparse=$false} | ConvertTo-Json -Compress
} catch {
  # No error text, environment, directory list or user content is reported.
  @{ok=$false;operationId=$operationId;status='destination_unverified'} | ConvertTo-Json -Compress
  exit 1
}
