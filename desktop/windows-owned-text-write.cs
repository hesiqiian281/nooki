// A4a private native executor. Compiled with the FIXED read-only destination
// class by windows-owned-text-write.ps1; no caller-selected source or commands.
public static partial class WhaleTextDestination {
  [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle file, int kind, System.IntPtr data, uint bytes);
  [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
  struct RenameLayout { public uint replace; public System.IntPtr root; public uint bytes; public ushort first; }
  public static string ReadWriteLine(long deadline) {
    var task=System.Threading.Tasks.Task.Factory.StartNew(()=> {
      var s=new System.Text.StringBuilder(); int v;
      while((v=System.Console.In.Read())!=-1 && v!=10) {
        if(s.Length>=110000) throw new System.Exception("request_size"); s.Append((char)v);
      }
      return s.ToString();
    });
    long remaining=deadline-System.DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    if(remaining<=0 || !task.Wait((int)System.Math.Min(8000,remaining))) throw new System.Exception("deadline");
    CheckDeadline(deadline); return task.Result;
  }
  static string SaveDigest(System.Collections.Generic.List<Pin> pins, string root, string volume, long deadline) {
    CheckDeadline(deadline);
    if(GetDriveTypeW(root)!=3 || Volume(pins[0])!=volume) throw new System.Exception("volume_changed");
    var canonical=new System.Text.StringBuilder("new-local-text-v1\n"+volume+"\n");
    foreach(var pin in pins) {
      CheckDeadline(deadline);
      if(Key(pin.handle,pin.path)!=pin.key) throw new System.Exception("directory_changed");
      using(var again=OpenDirectory(pin.path)) if(again.key!=pin.key) throw new System.Exception("directory_changed");
      canonical.Append(pin.key).Append('\n');
    }
    using(var sha=System.Security.Cryptography.SHA256.Create())
      return System.BitConverter.ToString(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(canonical.ToString()))).Replace("-","").ToLowerInvariant();
  }
  static string FileKey(Microsoft.Win32.SafeHandles.SafeFileHandle file, string path, int bytes) {
    FILE_INFO info;
    if(!GetFileInformationByHandle(file,out info) || (info.attributes & (0x10u|0x400u))!=0 || info.links!=1
      || info.sizeHigh!=0 || info.sizeLow!=(uint)bytes || (info.indexHigh==0 && info.indexLow==0)) throw new System.Exception("file_unverified");
    var final=new System.Text.StringBuilder(4096); uint size=GetFinalPathNameByHandleW(file,final,(uint)final.Capacity,0);
    if(size==0 || size>=final.Capacity || !final.ToString().Equals(@"\\?\"+path,System.StringComparison.OrdinalIgnoreCase)) throw new System.Exception("file_path_changed");
    return info.volume.ToString("X8")+":"+info.indexHigh.ToString("X8")+info.indexLow.ToString("X8")+":"+info.creation.dwHighDateTime+":"+info.creation.dwLowDateTime;
  }
  static void ReadBack(System.IO.FileStream stream, byte[] expected) {
    stream.Position=0; var actual=new byte[expected.Length+1];
    try {
      int n=0,got;
      while(n<actual.Length && (got=stream.Read(actual,n,actual.Length-n))>0) n+=got;
      if(n!=expected.Length) throw new System.Exception("readback_size");
      for(int i=0;i<n;i++) if(actual[i]!=expected[i]) throw new System.Exception("readback_changed");
    } finally { System.Array.Clear(actual,0,actual.Length); }
  }
  static void PublishName(Microsoft.Win32.SafeHandles.SafeFileHandle file, string destination) {
    // Full path with NULL RootDirectory; all ancestors are still pinned with
    // no DELETE sharing. No replace flag, no POSIX/ignore-readonly fallback.
    byte[] name=System.Text.Encoding.Unicode.GetBytes(@"\\?\"+destination);
    int rootOffset=(int)System.Runtime.InteropServices.Marshal.OffsetOf(typeof(RenameLayout),"root");
    int bytesOffset=(int)System.Runtime.InteropServices.Marshal.OffsetOf(typeof(RenameLayout),"bytes");
    int nameOffset=(int)System.Runtime.InteropServices.Marshal.OffsetOf(typeof(RenameLayout),"first");
    int length=System.Math.Max(System.Runtime.InteropServices.Marshal.SizeOf(typeof(RenameLayout)),nameOffset+name.Length+2);
    System.IntPtr buffer=System.Runtime.InteropServices.Marshal.AllocHGlobal(length);
    try {
      System.Runtime.InteropServices.Marshal.Copy(new byte[length],0,buffer,length);
      System.Runtime.InteropServices.Marshal.WriteInt32(buffer,0,0); // ReplaceIfExists=FALSE
      System.Runtime.InteropServices.Marshal.WriteIntPtr(buffer,rootOffset,System.IntPtr.Zero);
      System.Runtime.InteropServices.Marshal.WriteInt32(buffer,bytesOffset,name.Length);
      System.Runtime.InteropServices.Marshal.Copy(name,0,System.IntPtr.Add(buffer,nameOffset),name.Length);
      if(!SetFileInformationByHandle(file,3,buffer,(uint)length)) throw new System.Exception("publish_failed");
    } finally { System.Runtime.InteropServices.Marshal.FreeHGlobal(buffer); System.Array.Clear(name,0,name.Length); }
  }
  static void RemoveOwnedStage(Microsoft.Win32.SafeHandles.SafeFileHandle file) {
    // Delete ONLY our still-open, unpublished CREATE_NEW handle. Never unlink
    // by path, delete a final target, traverse a directory or retry publication.
    if(file==null || file.IsInvalid || file.IsClosed) return;
    var p=System.Runtime.InteropServices.Marshal.AllocHGlobal(1);
    try { System.Runtime.InteropServices.Marshal.WriteByte(p,1); SetFileInformationByHandle(file,4,p,1); }
    finally { System.Runtime.InteropServices.Marshal.FreeHGlobal(p); }
  }
  public static string WriteOwned(string raw, string parentIdentity, string digest, string encoded, long deadline,
      System.Action ready, System.Func<bool> commit) {
    if(!System.Text.RegularExpressions.Regex.IsMatch(parentIdentity??"",@"\A[a-f0-9]{64}\z")
      || !System.Text.RegularExpressions.Regex.IsMatch(digest??"",@"\A[a-f0-9]{64}\z") || encoded==null || encoded.Length>87384) throw new System.Exception("invalid_payload");
    byte[] body=System.Convert.FromBase64String(encoded);
    var pins=new System.Collections.Generic.List<Pin>();
    Microsoft.Win32.SafeHandles.SafeFileHandle handle=null; System.IO.FileStream stream=null; bool published=false;
    try {
      if(body.Length>65536 || System.Convert.ToBase64String(body)!=encoded) throw new System.Exception("body_size");
      string text=new System.Text.UTF8Encoding(false,true).GetString(body);
      if(System.Text.RegularExpressions.Regex.IsMatch(text,@"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")) throw new System.Exception("body_invalid");
      using(var sha=System.Security.Cryptography.SHA256.Create())
        if(System.BitConverter.ToString(sha.ComputeHash(body)).Replace("-","").ToLowerInvariant()!=digest) throw new System.Exception("body_digest");
      string file=NormalizePath(raw),root=System.IO.Path.GetPathRoot(file),current=root;
      CheckDeadline(deadline); if(GetDriveTypeW(root)!=3) throw new System.Exception("drive_unsupported");
      pins.Add(OpenDirectory(root)); string volume=Volume(pins[0]);
      var parts=file.Substring(root.Length).Split('\\');
      for(int i=0;i<parts.Length-1;i++) { CheckDeadline(deadline); current=System.IO.Path.Combine(current,parts[i]); pins.Add(OpenDirectory(current)); }
      if(SaveDigest(pins,root,volume,deadline)!=parentIdentity) throw new System.Exception("parent_changed");
      AssertAbsent(file);
      // A single unpredictable name, exclusive creation; no collision retry.
      string stage=System.IO.Path.Combine(current,".whale-owned-"+System.Guid.NewGuid().ToString("N")+".tmp");
      // GENERIC_READ|GENERIC_WRITE|DELETE, READ sharing only, CREATE_NEW,
      // OPEN_REPARSE_POINT. The returned handle is the ownership proof.
      handle=CreateFileW(@"\\?\"+stage,0xC0010000u,1u,System.IntPtr.Zero,1u,0x00200000u,System.IntPtr.Zero);
      if(handle.IsInvalid) throw new System.Exception("create_failed");
      stream=new System.IO.FileStream(handle,System.IO.FileAccess.ReadWrite,4096,false);
      stream.Write(body,0,body.Length); stream.Flush(true); ReadBack(stream,body);
      string owned=FileKey(handle,stage,body.Length);
      if(SaveDigest(pins,root,volume,deadline)!=parentIdentity) throw new System.Exception("parent_changed");
      AssertAbsent(file); CheckDeadline(deadline);
      ready(); // MAIN must recheck the same draft/context before commit.
      if(!commit()) throw new System.Exception("commit_denied");
      CheckDeadline(deadline);
      if(SaveDigest(pins,root,volume,deadline)!=parentIdentity || FileKey(handle,stage,body.Length)!=owned) throw new System.Exception("identity_changed");
      AssertAbsent(file); CheckDeadline(deadline);
      PublishName(handle,file); published=true;
      // No await/callback between rename and final same-handle readback.
      stream.Flush(true); ReadBack(stream,body);
      if(FileKey(handle,file,body.Length)!=owned || SaveDigest(pins,root,volume,deadline)!=parentIdentity) throw new System.Exception("identity_changed");
      CheckDeadline(deadline); return digest;
    } finally {
      try {
        try { if(!published) RemoveOwnedStage(handle); }
        finally { if(stream!=null) stream.Dispose(); else if(handle!=null) handle.Dispose(); }
      } finally {
        try { for(int i=pins.Count-1;i>=0;i--) pins[i].Dispose(); }
        finally { System.Array.Clear(body,0,body.Length); }
      }
    }
  }
}
