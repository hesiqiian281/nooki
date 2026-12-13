// Development-only, self-owned window. No input injection, model or network.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
public sealed class ComputerLeaseFixture : Form {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateWindowEx(uint ex,string cls,string text,uint style,int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr data);
  [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int mode);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l,t,r,b; }
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out RECT r);
  IntPtr popup;
  void EmitPopup(string phase) { Console.WriteLine("{\"phase\":\""+phase+"\",\"handle\":\""+popup.ToInt64()+"\",\"processId\":"+System.Diagnostics.Process.GetCurrentProcess().Id+",\"foreground\":\""+GetForegroundWindow().ToInt64()+"\"}"); Console.Out.Flush(); }
  void OpenPopup(bool password) {
    if(popup!=IntPtr.Zero) DestroyWindow(popup);
    popup=CreateWindowEx(0x08000000,"#32770",password?"Whale password test":"Whale find options",0x80C80000,180,180,300,180,Handle,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
    if(popup==IntPtr.Zero) throw new Exception("fixture_dialog_failed "+Marshal.GetLastWin32Error());
    CreateWindowEx(0,"STATIC",password?"Password":"Synthetic find options",0x50000000,20,20,200,25,popup,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
    if(password && CreateWindowEx(0,"EDIT","",0x50800020,20,50,200,25,popup,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero)==IntPtr.Zero) throw new Exception("fixture_edit_failed");
    ShowWindow(popup,4); EmitPopup(password?"password":"popup");
  }
  void CapturePopupPrototype() {
    // Own synthetic HWND only. This experiment is NOT a production fallback.
    RECT r; if(popup==IntPtr.Zero || !GetClientRect(popup,out r)) throw new Exception("fixture_capture_target");
    using(var image=new Bitmap(r.r-r.l,r.b-r.t)) {
      using(var g=Graphics.FromImage(image)) { g.Clear(Color.Magenta); IntPtr dc=g.GetHdc();
        try { if(!PrintWindow(popup,dc,1)) throw new Exception("fixture_print_failed"); } finally { g.ReleaseHdc(dc); } }
      int changed=0, black=0;
      for(int y=0;y<image.Height;y+=4) for(int x=0;x<image.Width;x+=4) { Color p=image.GetPixel(x,y); if(p.ToArgb()!=Color.Magenta.ToArgb()) changed++; if(p.R==0&&p.G==0&&p.B==0) black++; }
      Console.WriteLine("{\"phase\":\"capture\",\"width\":"+image.Width+",\"height\":"+image.Height+",\"changedSamples\":"+changed+",\"blackSamples\":"+black+",\"clientOnly\":true}"); Console.Out.Flush();
    }
  }
  protected override bool ShowWithoutActivation { get { return true; } }
  void Emit(string phase) { Console.WriteLine("{\"phase\":\""+phase+"\",\"handle\":\""+Handle.ToInt64()+"\",\"processId\":"+System.Diagnostics.Process.GetCurrentProcess().Id+",\"foreground\":\""+GetForegroundWindow().ToInt64()+"\"}"); Console.Out.Flush(); }
  [STAThread] public static void Main() {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    var form=new ComputerLeaseFixture { Text="Whale B4a isolated fixture", Size=new Size(420,320), Location=new Point(80,80), StartPosition=FormStartPosition.Manual };
    form.Controls.Add(new Label { Text="Synthetic lease test - no computer input", Dock=DockStyle.Fill });
    var deadline=new System.Windows.Forms.Timer { Interval=60000 };
    deadline.Tick+=(s,e)=>form.Close();
    form.Shown+=(s,e)=> {
      deadline.Start(); form.Emit("ready");
      var reader=new Thread(()=> { string command; while((command=Console.ReadLine())!=null) {
        string selected=command;
        try { form.BeginInvoke(new Action(()=> {
          if(selected=="change") { form.Text="Whale B4a changed ordinary title"; form.Location=new Point(130,120); form.Emit("changed"); }
          else if(selected=="popup") form.OpenPopup(false);
          else if(selected=="password") form.OpenPopup(true);
          else if(selected=="capture") form.CapturePopupPrototype();
          else if(selected=="close_popup") { if(form.popup!=IntPtr.Zero) DestroyWindow(form.popup); form.EmitPopup("popup_closed"); form.popup=IntPtr.Zero; }
          else if(selected=="destroy") { form.Emit("destroying"); form.Close(); }
        })); } catch { break; }
      } }); reader.IsBackground=true; reader.Start();
    };
    Application.Run(form); deadline.Dispose(); form.Dispose();
  }
}
