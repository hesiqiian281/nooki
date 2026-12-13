// R4 acceptance fixture (Whale). A visible, harmless, interactive window used only to accept
// the R4 capabilities: UIA short-lived ref (click / set text / ref invalidation), the approved
// window family (one owned modal dialog), and marker alignment under mixed DPI.
//
// Hard boundaries, deliberately identical to the B2 fixture's spirit:
//   * no network, no file read/write, no shell, no child process, no model call
//   * nothing is injected by the fixture; it only reacts to what a human or the host does
//   * the password field exists so acceptance can prove it is still REFUSED
//   * self-exits after 30 minutes so an unattended run cannot linger
using System;
using System.Windows.Forms;

public static class ComputerAppR4Fixture {
  [STAThread] public static void Main() {
    var form = new Form {
      Text = "Whale R4 acceptance fixture",
      Width = 560, Height = 340,
      StartPosition = FormStartPosition.CenterScreen,
      // The acceptance scanner SKIPS every IsOffscreen control, so the fixture must be
      // unambiguously on screen and in front: normal state, top-most, and explicitly raised.
      WindowState = FormWindowState.Normal,
      TopMost = true,
      ShowInTaskbar = true,
    };
    var hint = new Label {
      Text = "无害测试窗口：仅用于 R4 验收。无网络、无文件、无输入注入；30 分钟后自动关闭。",
      Left = 16, Top = 12, Width = 510, Height = 36,
    };
    var textBox = new TextBox { Name = "harmlessText", Left = 16, Top = 64, Width = 320 };
    var button = new Button { Name = "harmlessButton", Text = "无害按钮", Left = 350, Top = 62, Width = 160, Height = 26 };
    var password = new TextBox { Name = "harmlessPassword", Left = 16, Top = 104, Width = 320, UseSystemPasswordChar = true };
    var openModal = new Button { Name = "openHarmlessDialog", Text = "打开无害弹窗", Left = 16, Top = 146, Width = 170, Height = 28 };
    var status = new Label { Name = "harmlessStatus", Left = 16, Top = 190, Width = 500, Height = 24, Text = "状态：未操作" };

    var dialogOpen = false;
    button.Click += (sender, args) => { status.Text = "状态：无害按钮已被触发一次"; };
    openModal.Click += (sender, args) => {
      if (dialogOpen) return;
      dialogOpen = true;
      using (var dialog = new Form {
        Text = "Whale R4 harmless dialog",
        Width = 380, Height = 170,
        StartPosition = FormStartPosition.CenterParent,
        FormBorderStyle = FormBorderStyle.FixedDialog,
        MinimizeBox = false, MaximizeBox = false,
      }) {
        dialog.Controls.Add(new Label { Text = "无害模态弹窗（用于窗口族验收）", Left = 16, Top = 20, Width = 330 });
        var close = new Button { Text = "关闭", Left = 16, Top = 60, Width = 110 };
        close.Click += (cs, ce) => dialog.Close();
        dialog.Controls.Add(close);
        dialog.FormClosed += (ds, de) => { dialogOpen = false; status.Text = "状态：弹窗已关闭"; };
        dialog.ShowDialog(form);
      }
    };

    form.Controls.AddRange(new Control[] { hint, textBox, button, password, openModal, status });
    var timer = new Timer { Interval = 1800000 };   // 30 minutes: long enough to finish acceptance
    timer.Tick += (sender, args) => { timer.Stop(); form.Close(); };
    form.Shown += (sender, args) => { form.BringToFront(); form.Activate(); timer.Start(); };
    Application.Run(form);
    timer.Dispose(); form.Dispose();
  }
}
