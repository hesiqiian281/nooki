// Isolated native B2 probe only: starts minimized, never accepts or injects input,
// and exits itself after 30 seconds. No model, network, file or shell actions.
using System;
using System.Windows.Forms;
public static class ComputerAppFixture {
  [STAThread] public static void Main() {
    var form = new Form();
    form.Text = "Whale B2 isolated fixture";
    // ShowInTaskbar=false creates a hidden owner in WinForms; B2 intentionally
    // enumerates unowned main windows rather than B4's owned dialog leases.
    form.ShowInTaskbar = true;
    form.WindowState = FormWindowState.Minimized;
    form.Controls.Add(new Label { Text = "Synthetic launch fixture; no input", Dock = DockStyle.Fill });
    var timer = new Timer { Interval = 30000 };
    timer.Tick += (sender, args) => { timer.Stop(); form.Close(); };
    form.Shown += (sender, args) => timer.Start();
    Application.Run(form);
    timer.Dispose(); form.Dispose();
  }
}
