param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('inspect', 'capture', 'hitTest', 'focus', 'focusTest', 'execute', 'search', 'stray', 'server')]
  [string]$Mode,
  # Not Mandatory: server mode binds none of these from the command line. The one-shot
  # modes still validate everything inside Get-TargetWindow before any use.
  [string]$WindowHandle = '',
  [int]$ExpectedProcessId = 0,
  [string]$ExpectedTitleBase64 = '',
  [string]$ActionBase64 = '',
  [string]$CapturePath = '',
  [ValidateRange(0, 2147483647)]
  [int]$InputMarker = 0,
  [int]$X = -1,
  [int]$Y = -1
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class WhaleWin32 {
  // Metadata only; never substitutes for the native target/risk checks.
  public static IntPtr InputMarker = IntPtr.Zero;
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION U; }
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
    public uint cbSize; public uint flags; public IntPtr hwndActive; public IntPtr hwndFocus;
    public IntPtr hwndCapture; public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret;
    public RECT rcCaret;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Auto)] public struct MONITORINFOEX {
    public uint cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string szDevice;
  }

  [DllImport("user32.dll", SetLastError=true)] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint flags);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
  public static string Class(IntPtr h) { var s=new StringBuilder(128); GetClassName(h,s,128); return s.ToString(); }
  [DllImport("user32.dll", SetLastError=true)] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint GetDpiForWindow(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool GetGUIThreadInfo(uint threadId, ref GUITHREADINFO info);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
  [DllImport("user32.dll", CharSet=CharSet.Auto, SetLastError=true)] public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFOEX info);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref int size);

  public static RECT WindowRect(IntPtr hWnd) {
    RECT value; if (!GetWindowRect(hWnd, out value)) throw new InvalidOperationException("window_rect_unavailable"); return value;
  }
  public static RECT ClientScreenRect(IntPtr hWnd) {
    RECT client; if (!GetClientRect(hWnd, out client)) throw new InvalidOperationException("client_rect_unavailable");
    POINT point = new POINT(); point.X = client.Left; point.Y = client.Top;
    if (!ClientToScreen(hWnd, ref point)) throw new InvalidOperationException("client_origin_unavailable");
    return new RECT { Left=point.X, Top=point.Y, Right=point.X+(client.Right-client.Left), Bottom=point.Y+(client.Bottom-client.Top) };
  }
  public static string Title(IntPtr hWnd) { StringBuilder text = new StringBuilder(1024); GetWindowText(hWnd, text, text.Capacity); return text.ToString(); }
  public static uint ProcessId(IntPtr hWnd) { uint pid; GetWindowThreadProcessId(hWnd, out pid); return pid; }
  // GA_ROOT, not GA_ROOTOWNER: an owned dialog is not the authorized window.
  public static IntPtr RootWindow(IntPtr hWnd) { return GetAncestor(hWnd, 2); }
  public static MONITORINFOEX MonitorRect(IntPtr hWnd) {
    IntPtr monitor = MonitorFromWindow(hWnd, 2);
    MONITORINFOEX info = new MONITORINFOEX(); info.cbSize = (uint)Marshal.SizeOf(typeof(MONITORINFOEX));
    if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info)) throw new InvalidOperationException("target_monitor_unavailable");
    return info;
  }
  public static bool ForegroundIs(IntPtr target) {
    IntPtr foreground = GetForegroundWindow(); return foreground != IntPtr.Zero && RootWindow(foreground) == target;
  }
  // Per-key probe, not GetKeyboardState: that one answers from this thread's message queue and a
  // console helper never pumps messages, so it reads back all zero. VK 0x01-0x06 are the mouse
  // buttons; a held button is no keyboard combo for a key tap to swallow.
  public static bool AnyKeyDown() {
    for (int vk = 7; vk < 255; vk++) { if ((GetAsyncKeyState(vk) & 0x8000) != 0) return true; }
    return false;
  }
  public static bool FocusIsWithin(IntPtr target) {
    uint pid; uint threadId = GetWindowThreadProcessId(target, out pid);
    GUITHREADINFO info = new GUITHREADINFO(); info.cbSize = (uint)Marshal.SizeOf(typeof(GUITHREADINFO));
    return threadId != 0 && GetGUIThreadInfo(threadId, ref info) && info.hwndFocus != IntPtr.Zero
      && RootWindow(info.hwndFocus) == target && ProcessId(info.hwndFocus) == pid;
  }
  // A different top-level window from the same application may cover the point: WeChat
  // opens its search panel over the field it belongs to, and that panel can live in a
  // sibling process. Same executable counts as the same application. Not proof of
  // authority - the caller still re-tests any offered point against this window.
  static string ProcessPath(uint processId) {
    IntPtr handle = OpenProcess(0x1000, false, processId); if (handle == IntPtr.Zero) return "";
    try {
      StringBuilder name = new StringBuilder(1024); int size = name.Capacity;
      return QueryFullProcessImageName(handle, 0, name, ref size) ? name.ToString(0, size) : "";
    } catch { return ""; } finally { CloseHandle(handle); }
  }
  public static string CoveringProcessName(IntPtr target, int x, int y) {
    POINT point = new POINT { X=x, Y=y }; IntPtr hit = WindowFromPoint(point);
    if (hit == IntPtr.Zero) return "";
    uint processId = ProcessId(RootWindow(hit));
    if (processId == 0 || processId == ProcessId(target)) return "";
    try { return System.Diagnostics.Process.GetProcessById((int)processId).ProcessName ?? ""; } catch { return ""; }
  }
  // Same executable counts as the same application: WeChat's search panel can live in a
  // sibling process. Zero means unknown, and unknown is never a match.
  public static bool SameApplication(uint first, uint second) {
    if (first == 0 || second == 0) return false;
    if (first == second) return true;
    string self = ProcessPath(first), other = ProcessPath(second);
    return self.Length > 0 && string.Equals(self, other, StringComparison.OrdinalIgnoreCase);
  }
  public static bool PointInOwnPopup(IntPtr target, int x, int y) {
    POINT point = new POINT { X=x, Y=y }; IntPtr hit = WindowFromPoint(point);
    if (hit == IntPtr.Zero || RootWindow(hit) == target) return false;
    return SameApplication(ProcessId(target), ProcessId(hit));
  }
  // Process id of whatever window WindowFromPoint names, or 0 when it cannot be read.
  public static uint PointWindowProcess(int x, int y) {
    POINT point = new POINT { X=x, Y=y }; IntPtr hit = WindowFromPoint(point);
    return hit == IntPtr.Zero ? 0 : ProcessId(hit);
  }
  public static bool PointBelongsTo(IntPtr target, int x, int y) {
    POINT point = new POINT { X=x, Y=y }; IntPtr hit = WindowFromPoint(point);
    return hit != IntPtr.Zero && RootWindow(hit) == target && ProcessId(hit) == ProcessId(target);
  }
  public static bool PointInClient(IntPtr target, int x, int y) {
    RECT rect = ClientScreenRect(target); return x >= rect.Left && x < rect.Right && y >= rect.Top && y < rect.Bottom;
  }
  public static void MovePointer(int x, int y) { if (!SetCursorPos(x, y)) throw new InvalidOperationException("cursor_move_failed"); }
  // Offline candidate only: production MovePointer above is unchanged.
  // Two reference quantizers must agree. Neither proves OS pixel placement;
  // a future executor must recheck native topology/cursor/hit before clicking.
  public static int NormalizePointerAxis(int point, int origin, int extent) {
    long offset = (long)point - origin;
    if (extent < 1 || extent > 65536 || origin < -32768 || origin > 32767 ||
        (long)origin + extent > 32768 || point < -32768 || point > 32767 || offset < 0 || offset >= extent)
      throw new InvalidOperationException("pointer_coordinate_invalid");
    if (extent == 1) return 0;
    int first = (int)((offset * 65536 + extent - 1) / extent);
    int last = (int)(((offset + 1) * 65536 + extent - 1) / extent - 1);
    int[] candidates = new int[] { first + (last - first) / 2, first, last };
    foreach (int value in candidates) {
      long binPixel = (long)value * extent / 65536;
      long endpointPixel = (long)Math.Round((double)value * (extent - 1) / 65535, MidpointRounding.AwayFromZero);
      if (value >= 0 && value <= 65535 && binPixel == offset && endpointPixel == offset) return value;
    }
    throw new InvalidOperationException("pointer_precision_unsupported");
  }
  public static INPUT BuildMarkedPointerInput(int x, int y, RECT desktop, IntPtr marker) {
    long markerValue = marker.ToInt64();
    long width = (long)desktop.Right - desktop.Left, height = (long)desktop.Bottom - desktop.Top;
    if (markerValue < 1 || markerValue > 2147483647 || width < 1 || width > 65536 || height < 1 || height > 65536)
      throw new InvalidOperationException("pointer_scope_invalid");
    INPUT value = new INPUT(); value.type = 0;
    value.U.mi = new MOUSEINPUT { dx=NormalizePointerAxis(x, desktop.Left, (int)width),
      dy=NormalizePointerAxis(y, desktop.Top, (int)height), mouseData=0, dwFlags=0xc001,
      time=0, dwExtraInfo=marker };
    return value;
  }
  public static void SendMouse(uint flags, uint data) {
    INPUT[] inputs = new INPUT[1]; inputs[0].type = 0;
    inputs[0].U.mi = new MOUSEINPUT { mouseData=data, dwFlags=flags, dwExtraInfo=InputMarker };
    if (SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) != 1) throw new InvalidOperationException("input_incomplete");
  }
  public static void SendWheel(int delta) { SendMouse(0x0800, unchecked((uint)delta)); }
  public static void SendVirtualKey(ushort key, bool keyUp) {
    INPUT[] inputs = new INPUT[1]; inputs[0].type = 1;
    inputs[0].U.ki = new KEYBDINPUT { wVk=key, dwFlags=keyUp ? 0x0002u : 0u, dwExtraInfo=InputMarker };
    if (SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) != 1) throw new InvalidOperationException("input_incomplete");
  }
  public static INPUT[][] UnicodePackets(string value) {
    if (value == null || value.Length < 1 || value.Length > 280) throw new InvalidOperationException("text_invalid");
    var packets = new System.Collections.Generic.List<INPUT[]>();
    for (int i=0; i<value.Length; i++) {
      int units = Char.IsHighSurrogate(value[i]) ? 2 : 1;
      if (Char.IsLowSurrogate(value[i]) || (units == 2 && (i+1 >= value.Length || !Char.IsLowSurrogate(value[i+1]))))
        throw new InvalidOperationException("text_invalid");
      INPUT[] inputs = new INPUT[units * 2];
      for (int j=0; j<units; j++) {
        inputs[j*2].type = 1; inputs[j*2].U.ki = new KEYBDINPUT { wScan=value[i+j], dwFlags=0x0004u, dwExtraInfo=InputMarker };
        inputs[j*2+1].type = 1; inputs[j*2+1].U.ki = new KEYBDINPUT { wScan=value[i+j], dwFlags=0x0006u, dwExtraInfo=InputMarker };
      }
      packets.Add(inputs); i += units - 1;
    }
    return packets.ToArray();
  }
  public static IntPtr TextFocus() {
    GUITHREADINFO info = new GUITHREADINFO(); info.cbSize = (uint)Marshal.SizeOf(typeof(GUITHREADINFO));
    if (!GetGUIThreadInfo(0, ref info) || info.hwndFocus == IntPtr.Zero) throw new InvalidOperationException("target_focus_changed");
    return info.hwndFocus;
  }
  public static void SendUnicode(string value) {
    // Validate all UTF-16 before emitting anything, and keep surrogate pairs
    // together. No clipboard, key-state reset, read of old text or resend.
    INPUT[][] packets = UnicodePackets(value);
    IntPtr foreground = GetForegroundWindow(), focus = TextFocus();
    if (foreground == IntPtr.Zero) throw new InvalidOperationException("target_focus_changed");
    foreach (INPUT[] inputs in packets) {
      if (GetForegroundWindow() != foreground || TextFocus() != focus) throw new InvalidOperationException("target_focus_changed");
      foreach (int key in new int[] { 0x10, 0x11, 0x12, 0x5b, 0x5c })
        if ((GetAsyncKeyState(key) & 0x8000) != 0) throw new InvalidOperationException("text_keyboard_busy");
      if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length) throw new InvalidOperationException("input_incomplete");
      Sleep(12); // Bounded pacing for VK_PACKET consumers, not a success/readback claim.
    }
  }
  public static void Sleep(int milliseconds) { System.Threading.Thread.Sleep(milliseconds); }
}
'@

$script:ServerResponse = $null
$script:ServerCapture = $false
# Title drift is a diagnostic, never a verdict. Set by Get-TargetWindow on every request.
$script:TargetTitleChanged = $false
# Window class per handle, remembered for this process only: a handle that comes back
# with another class belongs to another window, not to the one that was bound.
$script:WindowClasses = @{}
function Write-Result($value) {
  # In server mode the response is captured and emitted by the loop with the request id
  # attached; one-shot modes write the single line directly. The capture flag is a
  # separate variable on purpose: the server loop reassigns $Mode per request, so it can
  # never be the capture discriminator. WriteLine + explicit flush so the host sees each
  # response immediately.
  # A drifted title rides along as a diagnostic. Handle, process and class decide identity;
  # the caption follows the open document or chat session and never invalidates a binding.
  if ($script:TargetTitleChanged -and $value -is [hashtable] -and -not $value.ContainsKey('titleChanged')) { $value['titleChanged'] = $true }
  # A tap withheld because a key was already held rides out the same way, and only then: a receipt
  # must never claim a tap that was not pressed, nor hide one that was deliberately skipped.
  if ($script:AltTapSkipped -and $value -is [hashtable] -and -not $value.ContainsKey('altTapSkipped')) { $value['altTapSkipped'] = 'keys-down' }
  if ($script:ServerCapture) { $script:ServerResponse = $value; return }
  [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 8))
  [Console]::Out.Flush()
}

function Write-ServerResult($value) {
  [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 8))
  [Console]::Out.Flush()
}

function Rect-Object($rect) {
  return @{ x=[int]$rect.Left; y=[int]$rect.Top; width=[int]($rect.Right-$rect.Left); height=[int]($rect.Bottom-$rect.Top) }
}

function Decode-Base64Text([string]$value) {
  return [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($value))
}

function Get-TargetWindow {
  if ($WindowHandle -notmatch '^\d{1,20}$' -or $ExpectedProcessId -lt 0) { throw 'target_invalid' }
  $handleValue = [UInt64]$WindowHandle
  $handle = [IntPtr]([Int64]$handleValue)
  if (-not [WhaleWin32]::IsWindow($handle)) { throw 'target_closed' }
  $targetProcessId = [WhaleWin32]::ProcessId($handle)
  # Identity is the handle, the process and the window class - nothing else. A title is
  # not identity: Notepad rewrites it on every save, a chat client on every session switch,
  # a browser on every navigation. Comparing it here killed the whole run for an ordinary
  # click, so it is demoted to the titleChanged diagnostic Write-Result attaches. Class
  # never changes for a live handle, so a different class is a different window.
  if ($ExpectedProcessId -gt 0 -and $targetProcessId -ne [uint32]$ExpectedProcessId) { throw 'target_changed' }
  $targetClass = [WhaleWin32]::Class($handle)
  if ($targetClass) {
    if ($script:WindowClasses.ContainsKey($WindowHandle) -and $script:WindowClasses[$WindowHandle] -cne $targetClass) { throw 'target_changed' }
    $script:WindowClasses[$WindowHandle] = $targetClass
  }
  $title = [WhaleWin32]::Title($handle)
  $expectedTitle = Decode-Base64Text $ExpectedTitleBase64
  $script:TargetTitleChanged = [bool]($title -cne $expectedTitle)
  if (-not [WhaleWin32]::IsWindowVisible($handle) -or [WhaleWin32]::IsIconic($handle)) { throw 'target_not_visible' }
  return @{ handle=$handle; pid=[int]$targetProcessId; class=$targetClass; title=$title; titleChanged=$script:TargetTitleChanged }
}

function Assert-ExpectedRect($window, $expectedWindowRect, $expectedClientRect, $expectedDpi, [bool]$requireForeground = $true) {
  if (-not $expectedWindowRect -or -not $expectedClientRect) { throw 'target_geometry_missing' }
  if ($requireForeground -and -not [WhaleWin32]::ForegroundIs($window.handle)) { throw 'target_not_foreground' }
  foreach ($pair in @(
    @{ actual=(Rect-Object ([WhaleWin32]::WindowRect($window.handle))); expected=$expectedWindowRect },
    @{ actual=(Rect-Object ([WhaleWin32]::ClientScreenRect($window.handle))); expected=$expectedClientRect }
  )) {
    if (-not $pair.expected) { throw 'target_geometry_missing' }
    foreach ($key in @('x','y','width','height')) {
      if ([int]$pair.actual[$key] -ne [int]$pair.expected.$key) { throw 'target_geometry_changed' }
    }
  }
  $dpi = [WhaleWin32]::GetDpiForWindow($window.handle)
  if ($expectedDpi -lt 48 -or $expectedDpi -gt 768 -or $dpi -ne $expectedDpi) { throw 'target_dpi_changed' }
}

# Three tables, one rule: the full table is only matched against vendor-supplied UI text
# (labels, class names, help text); anything that can also carry a peer nickname uses the
# narrow table, and the element own Name uses the shortest list. Add words to the full table;
# never restate a list inline at a call site.
$script:FieldSensitivePattern='(?i)password|passcode|credential|secret|private|privacy|billing|security|account|login|email|phone|token|key|payment|card number|security code|\u5bc6\u7801|\u53e3\u4ee4|\u51ed\u636e|\u5bc6\u94a5|\u4ee4\u724c|\u79d8\u5bc6|\u79c1\u5bc6|\u9690\u79c1|\u8d26\u5355|\u8d26\u6237|\u8d26\u53f7|\u90ae\u7bb1|\u90ae\u4ef6|\u624b\u673a|\u7535\u8bdd|\u652f\u4ed8|\u4ed8\u6b3e|\u94f6\u884c\u5361|\u5b89\u5168\u7801|\u9a8c\u8bc1\u7801|\u767b\u5f55'
# Matched against window text that also carries peer nicknames, so it stays the narrow list it
# has always been: a contact named Monkey must not turn the chat editor into a credential field.
$script:FieldContextSensitivePattern='(?i)password|passcode|credential|security|account|login|payment|\u5bc6\u7801|\u9a8c\u8bc1\u7801|\u767b\u5f55|\u652f\u4ed8'
# The element own Name is user data too (WeChat names the chat editor after the peer), so an
# unlabelled probe takes only words that cannot plausibly sit inside a person nickname.
$script:FieldSensitiveNamePattern='(?i)password|passcode|credential|security code|card number|\u5bc6\u7801|\u9a8c\u8bc1\u7801|\u94f6\u884c\u5361|\u5b89\u5168\u7801|\u652f\u4ed8|\u4ed8\u6b3e|\u767b\u5f55'
# A popup of the same application (search panel, dropdown list) is a separate top-level
# window, so the point cannot belong to the authorized one. Only a single labelled left
# click may be aimed there, and only at a plain, non-destructive, non-password control.
# Action words only - not field-sensitivity words (that table is above). A row named
# "delete" says what a click would erase, not that the field holds a credential: keep apart.
$script:PopupDangerPattern='(?i)delete|remove|erase|uninstall|format|sign\s*out|log\s*out|quit|exit|revoke|reset|send|web\s*search|search\s*the\s*web|\u5220\u9664|\u6e05\u7a7a|\u6e05\u9664|\u9000\u51fa|\u5378\u8f7d|\u6ce8\u9500|\u89e3\u6563|\u64a4\u56de|\u91cd\u7f6e|\u683c\u5f0f\u5316|\u53d1\u9001|\u641c\u7d22\u7f51\u7edc\u7ed3\u679c|\u7f51\u7edc\u641c\u7d22|\u7f51\u9875\u641c\u7d22|\u641c\u4e00\u641c|agree|allow|confirm|continue|join|report|block|pin|\u540c\u610f|\u5141\u8bb8|\u786e\u8ba4|\u786e\u5b9a|\u7ee7\u7eed|\u52a0\u5165|\u4e3e\u62a5|\u62c9\u9ed1|\u7f6e\u9876|\u514d\u6253\u6270'
# A search panel floats a "search / search chat records / search the web" navigation row
# above the results and echoes the query into some of its rows. Clicking that row opens a
# separate window and takes the foreground away mid-task, so it is never a click candidate.
# Navigation-row words only - not field-sensitivity words (that table is above). Matching
# "search/聊天记录" describes where a click lands, not what a field stores: keep apart.
$script:NamedRowDenyPattern='(?i)^(search|search\s+the\s+web|\u641c\u7d22|\u641c\u4e00\u641c|\u67e5\u770b\u66f4\u591a|\u66f4\u591a\u7ed3\u679c|\u5168\u90e8\u7ed3\u679c|\u804a\u5929\u8bb0\u5f55)|\u804a\u5929\u8bb0\u5f55'
# A click-through overlay answers WM_NCHITTEST with HTTRANSPARENT, so real mouse input
# falls through it while WindowFromPoint still names its HWND (Microsoft Q&A 6012044,
# 2026-09-23). Window identity is therefore a supporting signal only: the accessibility
# element drawn at the pixel has to belong to this same application as well. Returns an
# empty string when a single labelled left click may be aimed there, otherwise the reason.
function Get-OwnPopupClickReason($window,[int]$x,[int]$y) {
  $targetProcess = 0
  try { $targetProcess = [int][WhaleWin32]::ProcessId($window.handle) } catch { $targetProcess = 0 }
  if ($targetProcess -eq 0) { return 'target_process_unknown' }
  $sameAppWindow = $false
  try { $sameAppWindow = [WhaleWin32]::PointInOwnPopup($window.handle,$x,$y) } catch { $sameAppWindow = $false }
  if (-not $sameAppWindow) {
    $hitProcess = 0
    try { $hitProcess = [int][WhaleWin32]::PointWindowProcess($x,$y) } catch { $hitProcess = 0 }
    # A window we can positively name as another application keeps the old refusal.
    if ($hitProcess -ne 0 -and -not [WhaleWin32]::SameApplication([uint32]$targetProcess,[uint32]$hitProcess)) { return 'foreign_window' }
  }
  try {
    $element=[System.Windows.Automation.AutomationElement]::FromPoint([System.Windows.Point]::new([double]$x,[double]$y))
    if (-not $element) { return 'no_element' }
    $elementProcess = 0
    try { $elementProcess = [int]$element.Current.ProcessId } catch { $elementProcess = 0 }
    if (-not [WhaleWin32]::SameApplication([uint32]$targetProcess,[uint32]$elementProcess)) { return 'element_foreign' }
    $info=Get-UiaElementInfo $element
    if ($info.available -ne $true) { return 'unavailable' }
    if ($info.isPassword -ne $false) { return 'password' }
    $type=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$info.controlTypeBase64))
    if (@('ControlType.ListItem','ControlType.Text','ControlType.Button','ControlType.MenuItem','ControlType.TreeItem',
          'ControlType.Image','ControlType.List','ControlType.Hyperlink') -notcontains $type) { return 'control_type' }
    $label=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$info.labelBase64))
    if ([string]::IsNullOrWhiteSpace($label)) { return 'no_label' }
    if ($label -match $script:PopupDangerPattern) { return 'danger_label' }
    return ''
  } catch { return 'element_error' }
}
function Test-OwnPopupClickTarget($window,[int]$x,[int]$y) {
  return ((Get-OwnPopupClickReason $window $x $y) -eq '')
}
# A search panel can open the standalone 搜索聊天记录 / 搜一搜 window. It carries no state of its
# own, but it keeps the foreground, and every later capture then fails on a window nobody bound -
# the run looks stuck and the window never closes itself. Closing it is the only non-destructive
# way back: the bound conversation is untouched. Only a window that belongs to the bound process,
# that is not the bound window, and whose whole title is one of these names is ever closed.
$script:StrayTransientTitle='(?i)^(搜索聊天记录|搜一搜|search chat history)\s*$'
function Close-TransientStrayWindow($bound) {
  $foreground=[WhaleWin32]::GetForegroundWindow()
  if ($foreground -eq [IntPtr]::Zero) { return @{ ok=$true; closed=$false; status='stray_none'; reason='no_foreground' } }
  if ($foreground -eq $bound.handle) { return @{ ok=$true; closed=$false; status='stray_none'; reason='bound_foreground' } }
  $title=[WhaleWin32]::Title($foreground)
  if ([string]::IsNullOrWhiteSpace($title) -or $title -notmatch $script:StrayTransientTitle) {
    return @{ ok=$true; closed=$false; status='stray_none'; reason='not_transient'; title=$title }
  }
  $owner=[uint32]0
  [void][WhaleWin32]::GetWindowThreadProcessId($foreground,[ref]$owner)
  if ([int]$owner -ne [int]$bound.pid) { return @{ ok=$true; closed=$false; status='stray_none'; reason='other_process'; title=$title } }
  [void][WhaleWin32]::PostMessage($foreground,0x0010,[IntPtr]::Zero,[IntPtr]::Zero)
  for ($i=0; $i -lt 20; $i++) { [WhaleWin32]::Sleep(25); if (-not [WhaleWin32]::IsWindow($foreground)) { break } }
  [void][WhaleWin32]::SetForegroundWindow($bound.handle)
  [WhaleWin32]::Sleep(150)
  return @{ ok=$true; closed=$true; status='stray_closed'; reason='closed'; title=$title; boundForeground=[int][WhaleWin32]::ForegroundIs($bound.handle) }
}
function Assert-SafePoint($window, [int]$x, [int]$y, [switch]$AllowOwnPopup) {
  $script:DiagnosticPoint = @{ x=$x; y=$y }
  if (-not [WhaleWin32]::ForegroundIs($window.handle)) { throw 'target_not_foreground' }
  if (-not [WhaleWin32]::PointInClient($window.handle, $x, $y)) { throw 'point_outside_client' }
  if (-not [WhaleWin32]::PointBelongsTo($window.handle, $x, $y)) {
    if (-not ($AllowOwnPopup -and (Test-OwnPopupClickTarget $window $x $y))) { throw 'point_obscured' }
  }
}

function Get-DisplayInfo($window) {
  $rect = [WhaleWin32]::MonitorRect($window.handle)
  return @{ device=$rect.szDevice; rect=@{ x=[int]$rect.rcMonitor.Left; y=[int]$rect.rcMonitor.Top; width=[int]($rect.rcMonitor.Right-$rect.rcMonitor.Left); height=[int]($rect.rcMonitor.Bottom-$rect.rcMonitor.Top) } }
}

function Get-UiaWritableState($element) {
  $readOnly = $null
  $valuePattern = $null
  if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)) {
    $readOnly = [bool]$valuePattern.Current.IsReadOnly
  }
  return @{ enabled=[bool]$element.Current.IsEnabled; keyboardFocusable=[bool]$element.Current.IsKeyboardFocusable; readOnly=$readOnly }
}

function Get-UiaElementInfo($element) {
  if (-not $element) { return @{ available=$false } }
  $controlType = [string]$element.Current.ControlType.ProgrammaticName
  $isPassword = [bool]$element.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsPasswordProperty)
  $label = ''
  $labelFailed = $false
  if ($controlType -eq 'ControlType.Edit') {
    try { if ($element.Current.LabeledBy) { $label = [string]$element.Current.LabeledBy.Current.Name } } catch { $label = ''; $labelFailed = $true }
  } else {
    try { $label = [string]$element.Current.Name } catch { $label = ''; $labelFailed = $true }
  }
  if ($label.Length -gt 120) { $label = $label.Substring(0,120) }
  # A read that threw is not the same fact as a field that has no label, and an empty label
  # is no licence to skip the sensitive-word table: with no label, the element's own names
  # are the only evidence left, so the same table is matched against them. A probe that
  # cannot read them counts as sensitive - fail closed, never as "plain unlabelled".
  $unlabelledSensitive = $false
  if ([string]::IsNullOrWhiteSpace($label)) {
    try {
      $probeName = [string]$element.Current.Name
      $probeRest = ([string]$element.Current.ClassName) + [char]10 + ([string]$element.Current.AutomationId) + [char]10 + ([string]$element.Current.HelpText)
      if ((($probeName -match $script:FieldSensitiveNamePattern) -or ($probeRest -match $script:FieldSensitivePattern))) { $unlabelledSensitive = $true }
    } catch { $unlabelledSensitive = $true }
  }
  $elementProcessId = [int]$element.Current.ProcessId
  $typeEncoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($controlType))
  $labelEncoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($label))
  $fieldContext=$null
  if ($controlType -eq 'ControlType.Edit') { try { $fieldContext=Get-UiaFieldContext $element } catch { $fieldContext=$null } }
  return (@{ available=$true; processId=$elementProcessId; controlTypeBase64=$typeEncoded; labelBase64=$labelEncoded; isPassword=$isPassword; runtimeId=@($element.GetRuntimeId()); fieldContext=$fieldContext; labelFailed=$labelFailed; unlabelledSensitive=$unlabelledSensitive } + (Get-UiaWritableState $element))
}

function Get-UiaContextParent($element) { [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($element) }
function Get-UiaContextPeers($parent, [int]$maxRows = 256) {
  $walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
  $rows=@(); $child=$walker.GetFirstChild($parent)
  while ($null -ne $child) {
    # A slice is not a fact about the container: a partial sibling list reads as "no send
    # button here, no addressee", so a container that cannot be read in full yields no rows
    # at all and says why. The cap only bounds the walk - 64 was low enough that every Edit
    # inside an ordinary message list was invisible to both the field context and the snaps.
    if ($rows.Count -ge $maxRows) { return @{ complete=$false; elements=@(); truncated=$true; reason='siblings_over_cap'; maxRows=$maxRows } }
    $rows+=@($child); $child=$walker.GetNextSibling($child)
  }
  return @{ complete=$true; elements=$rows; truncated=$false; reason=''; maxRows=$maxRows }
}
function Field-ContextHash($value) {
  $bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $value -Depth 8 -Compress))
  $sha=[Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
}
function Field-ContextText($value) {
  $text=[string]$value
  if ($text.Length -gt 160) { throw 'field_context_unavailable' }
  return $text
}
function Test-TransientFieldPeer($marker) {
  # Three independent native signals. Arbitrary Text/List/Button names, unknown
  # IDs and recipient-bearing messages are never discarded as "dynamic".
  $shape=($marker.type -ceq 'ControlType.ProgressBar' -and $marker.id -cmatch '^(LoadingProgress|LoadProgress|ProgressIndicator|BusyIndicator)$') -or
    ($marker.type -ceq 'ControlType.StatusBar' -and $marker.id -cmatch '^(StatusMessage|StatusHint)$') -or
    ($marker.type -ceq 'ControlType.ToolTip' -and $marker.id -cmatch '^TransientTooltip$')
  $display=$marker.name -match '^(?i:loading(?:\.{0,3}|\s+\d{1,3}%)?|ready|busy|searching\.{0,3}|\u6b63\u5728\u52a0\u8f7d\.{0,3}|\u52a0\u8f7d\u4e2d\.{0,3}|\u5c31\u7eea|\u641c\u7d22\u4e2d\.{0,3}|\d{1,3}%)$'
  return [bool]($shape -and $display)
}
function Get-UiaFieldContext($element) {
  $parent=Get-UiaContextParent $element
  if (-not $parent -or $parent.Current.ProcessId -ne $element.Current.ProcessId) { return $null }
  $peers=Get-UiaContextPeers $parent
  if (-not $peers.complete) { return $null }
  $edits=@($peers.elements | Where-Object { $_.Current.ControlType.ProgrammaticName -ceq 'ControlType.Edit' })
  $self=@($edits | Where-Object { (($_.GetRuntimeId() -join ',') -ceq ($element.GetRuntimeId() -join ',')) })
  if ($self.Count -ne 1) { return $null }
  $context=@(); $node=$parent
  for ($depth=0; $depth -lt 3 -and $node; $depth++) {
    if ($node.Current.ProcessId -ne $element.Current.ProcessId) { break }
    $context+=@([ordered]@{ runtime=@($node.GetRuntimeId()); type=[string]$node.Current.ControlType.ProgrammaticName;
      id=(Field-ContextText $node.Current.AutomationId); name=(Field-ContextText $node.Current.Name) })
    if ($node.Current.ControlType.ProgrammaticName -ceq 'ControlType.Window') { break }
    $node=Get-UiaContextParent $node
  }
  $markers=@(); $businessMarkers=@(); $sendCount=0; $headerCount=0
  foreach ($peer in $peers.elements) {
    if ($peer.Current.IsOffscreen -or $peer.Current.ControlType.ProgrammaticName -ceq 'ControlType.Edit') { continue }
    $name=Field-ContextText $peer.Current.Name
    $type=[string]$peer.Current.ControlType.ProgrammaticName
    $marker=[ordered]@{type=$type;name=$name;id=(Field-ContextText $peer.Current.AutomationId)}
    $markers+=@($marker)
    if (-not (Test-TransientFieldPeer $marker)) { $businessMarkers+=@($marker) }
    if ($type -ceq 'ControlType.Button' -and $name -match '^(?i:send|\u53d1\u9001)(?:\s*\([a-zA-Z]\))?$') { $sendCount++ }
    if (($type -ceq 'ControlType.Text') -and (-not [string]::IsNullOrWhiteSpace($name)) -and
        (([string]$peer.Current.AutomationId) -match '^(?i:ChatTitle|ConversationTitle)$')) { $headerCount++ }
  }
  $name=Field-ContextText $element.Current.Name; $help=Field-ContextText $element.Current.HelpText; $label=''
  if ($element.Current.LabeledBy) { $label=Field-ContextText $element.Current.LabeledBy.Current.Name }
  $sensitive=($name -match $script:FieldContextSensitivePattern -or
    (($context | ConvertTo-Json -Depth 5 -Compress)+($markers | ConvertTo-Json -Compress)+$help+$label) -match $script:FieldContextSensitivePattern)
  $role='unknown'
  $searchPurpose='^(?i:search|search contacts|search conversations|\u641c\u7d22|\u641c\u7d22\u8054\u7cfb\u4eba|\u641c\u7d22\u804a\u5929)$'
  $searchId=([string]$element.Current.AutomationId) -match '^(?i:SearchBox|SearchEdit|SearchInput|SearchField)$'
  $searchClass=([string]$element.Current.ClassName) -match '^(?i:SearchBox|SearchEdit|SearchInput|SearchField|QSearchEdit)$'
  $searchType=([string]$element.Current.LocalizedControlType) -match '^(?i:search box|search field|\u641c\u7d22\u6846)$'
  # WeChat's search box exposes none of the generic markers: no AutomationId, no
  # help text, no label, localized type "edit". It reports its exact purpose as the
  # field name, and its vendor class stays constant while a typed query can replace
  # that name. Each is accepted only under the single-edit, no-send-button rule below.
  $vendorSearchClass=([string]$element.Current.ClassName) -cmatch '^mmui::XValidatorTextEdit$'
  # WeChat's chat editor exposes no send Button peer until text exists, so the generic
  # draft rule (send button + chat title) never fires. Its vendor class is the constant
  # part; it is accepted only with the same single-edit, non-sensitive constraints.
  $vendorDraftClass=([string]$element.Current.ClassName) -cmatch '^mmui::ChatInputField$'
  $strongSearch=($help -match $searchPurpose -or $label -match $searchPurpose -or $name -match $searchPurpose -or
    ($searchId -and $searchClass) -or ($searchType -and ($searchId -or $searchClass)) -or $vendorSearchClass)
  if (-not $sensitive -and $edits.Count -eq 1 -and $sendCount -eq 0 -and $strongSearch) { $role='search_query' }
  elseif (-not $sensitive -and $edits.Count -eq 1 -and
    (($sendCount -eq 1 -and $headerCount -eq 1) -or $vendorDraftClass)) { $role='message_draft' }
  $anchor=[ordered]@{parent=@($parent.GetRuntimeId());type=[string]$element.Current.ControlType.ProgrammaticName;
    id=(Field-ContextText $element.Current.AutomationId);class=(Field-ContextText $element.Current.ClassName);help=$help;label=$label}
  # Keep full context for diagnostics/legacy scope. The opt-in business contract
  # includes all ancestors, exact field anchor, editor structure and every
  # unclassified sibling in its original order. No recipient inference.
  # Purpose classification is checked separately. An Edit's displayed search
  # placeholder may disappear after typing; that must not mint a search Enter grant.
  $business=[ordered]@{ancestors=$context;anchor=$anchor;
    editCount=$edits.Count;editIds=@($edits | ForEach-Object { Field-ContextText $_.Current.AutomationId });peers=$businessMarkers}
  return @{version=1;source='uia-context-v1';role=$role;sensitive=[bool]$sensitive;uniqueEdit=($edits.Count -eq 1);
    parentRuntimeId=@($parent.GetRuntimeId());contextHash=(Field-ContextHash ([ordered]@{ancestors=$context;peers=$markers;anchor=$anchor}));anchorHash=(Field-ContextHash $anchor);
    ancestorsHash=(Field-ContextHash $context);peersHash=(Field-ContextHash $markers);
    businessVersion=1;businessProfile='uia-stable-peers-v1';businessHash=(Field-ContextHash $business);
    transientPeersPresent=[bool]($markers.Count -gt $businessMarkers.Count)}
}

function Test-FieldBusinessContext($expected, $actual) {
  if (-not $expected -or -not $actual) { return $false }
  $hasBusiness=if ($expected -is [Collections.IDictionary]) {
    $expected.Contains('businessProfile') -or $expected.Contains('businessHash') -or $expected.Contains('businessVersion')
  } else { @($expected.PSObject.Properties | Where-Object { $_.Name -in @('businessProfile','businessHash','businessVersion') }).Count -gt 0 }
  if ($hasBusiness) {
    return [bool]($expected.businessVersion -eq 1 -and $actual.businessVersion -eq 1 -and
      $expected.businessProfile -ceq 'uia-stable-peers-v1' -and $actual.businessProfile -ceq $expected.businessProfile -and
      [string]$expected.businessHash -cmatch '^[a-f0-9]{64}$' -and [string]$actual.businessHash -cmatch '^[a-f0-9]{64}$' -and
      $expected.businessHash -ceq $actual.businessHash)
  }
  return [bool]([string]$expected.contextHash -cmatch '^[a-f0-9]{64}$' -and $expected.contextHash -ceq $actual.contextHash)
}

function Get-OrdinaryFieldScopeDiagnostic($info, $scope) {
  $c=$info.fieldContext
  $reason='same'
  if (-not $scope -or $scope.version -ne 1 -or $scope.role -notin @('search_query','message_draft','ordinary_text') -or
      [string]$scope.contextHash -notmatch '^[a-f0-9]{64}$' -or [string]$scope.anchorHash -notmatch '^[a-f0-9]{64}$') { $reason='scope_invalid' }
  elseif (-not $c) { $reason='context_missing' }
  elseif ($c.version -ne 1 -or $c.source -cne 'uia-context-v1') { $reason='context_invalid' }
  elseif ($c.sensitive -ne $false) { $reason='sensitive_context' }
  elseif ($c.uniqueEdit -isnot [bool] -or (-not $c.uniqueEdit -and $scope.role -ne 'ordinary_text')) { $reason='ambiguous_context' }
  elseif ($c.anchorHash -cne $scope.anchorHash) { $reason='anchor_changed' }
  elseif ($c.role -ne 'unknown' -and $c.role -cne $scope.role) { $reason='role_changed' }
  elseif (-not (Test-FieldBusinessContext $scope $c)) {
    # A search box whose own anchor, ancestry and freshly re-classified purpose are
    # unchanged, while only its sibling set moved, is the same control after a display
    # refresh. Every condition must hold on the live re-observation: an unknown role, a
    # moved anchor or a non-search field keeps the strict business refusal.
    $peersOnly=[bool]($scope.role -ceq 'search_query' -and $c.role -ceq 'search_query' -and
      $c.sensitive -eq $false -and $c.uniqueEdit -eq $true -and
      $scope.businessVersion -eq 1 -and $scope.businessProfile -ceq 'uia-stable-peers-v1' -and
      $c.businessVersion -eq 1 -and $c.businessProfile -ceq 'uia-stable-peers-v1' -and
      [string]$scope.anchorHash -cmatch '^[a-f0-9]{64}$' -and [string]$c.anchorHash -cmatch '^[a-f0-9]{64}$' -and
      [string]$scope.ancestorsHash -cmatch '^[a-f0-9]{64}$' -and [string]$c.ancestorsHash -cmatch '^[a-f0-9]{64}$' -and
      $c.anchorHash -ceq $scope.anchorHash -and $c.ancestorsHash -ceq $scope.ancestorsHash)
    $reason=$(if (-not $scope.businessProfile) {'context_changed'} elseif ($peersOnly) {'peers_refreshed'} else {'business_changed'}) }
  elseif ($c.contextHash -cne $scope.contextHash) { $reason='display_refreshed' }
  return @{reason=$reason;contextPresent=([bool]$c);contextChanged=([bool]($c -and $c.contextHash -cne $scope.contextHash));
    anchorChanged=([bool]($c -and $c.anchorHash -cne $scope.anchorHash));
    ancestorsChanged=$(if ($c.ancestorsHash -match '^[a-f0-9]{64}$' -and $scope.ancestorsHash -match '^[a-f0-9]{64}$') { [bool]($c.ancestorsHash -cne $scope.ancestorsHash) } else { $null });
    peersChanged=$(if ($c.peersHash -match '^[a-f0-9]{64}$' -and $scope.peersHash -match '^[a-f0-9]{64}$') { [bool]($c.peersHash -cne $scope.peersHash) } else { $null });
    businessChanged=$(if ($scope.businessProfile) { [bool](-not (Test-FieldBusinessContext $scope $c)) } else { $null });
    transientPeersPresent=$(if ($c.transientPeersPresent -is [bool]) {$c.transientPeersPresent} else {$null});
    roleChanged=([bool]($c -and $c.role -ne 'unknown' -and $c.role -cne $scope.role));
    sensitive=([bool]($c -and $c.sensitive -ne $false));uniqueEdit=([bool]($c -and $c.uniqueEdit -eq $true))}
}
function Assert-OrdinaryFieldScope($info, $scope) {
  $diagnostic=Get-OrdinaryFieldScopeDiagnostic $info $scope
  if (-not $script:TargetDiagnostic) { $script:TargetDiagnostic=@{phase='point';reason='unknown'} }
  $script:TargetDiagnostic.scope=$diagnostic
  if ($diagnostic.reason -notin @('same','display_refreshed','peers_refreshed')) { throw 'field_scope_changed' }
  try { Assert-FocusRestoreDeadline ([double]$scope.expiresAtMs) }
  catch { $script:TargetDiagnostic.scope.reason='scope_expired'; throw }
  # The field itself is re-checked by pid only: Get-TextFieldDiagnostic reads nothing but
  # $target.pid, and identity is proven above by Get-OrdinaryFieldScopeDiagnostic and
  # Assert-ConfirmedTarget. Do not add fields to this synthetic target.
  $diagnostic=Get-TextFieldDiagnostic $info @{pid=$info.processId}
  if ($diagnostic.reason -ne 'safe' -or $info.readOnly -ne $false) { throw 'text_target_not_safe' }
}

function Get-UiaPointInfo([int]$x, [int]$y) {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName WindowsBase
  Get-UiaElementInfo ([System.Windows.Automation.AutomationElement]::FromPoint([System.Windows.Point]::new([double]$x, [double]$y)))
}

# A pointer aimed at a small field often lands on the bar behind it: the model aims at
# what it sees, the hit test reports the container, and the click lands nowhere. For
# exactly that case, offer the one editable field near the point - either a descendant
# of the container or a peer, with the rectangle inflated by the tolerance. This is a
# suggestion, never evidence: the caller re-runs the hit test on the offered point and
# uses that result, so a wrong offer can only move a click onto a field that is already
# there.
function Get-UiaSnapEditPoint($element,[int]$x,[int]$y,[int]$tolerance = 64) {
  if (-not $element) { return $null }
  # IsPasswordProperty is a static member of the assembly loaded by the caller's
  # Get-UiaPointInfo; loading it here too keeps the helper answerable on its own.
  Add-Type -AssemblyName UIAutomationClient
  $ownType = [string]$element.Current.ControlType.ProgrammaticName
  if ($ownType -eq 'ControlType.Edit') { return $null }
  if ($ownType -notin @('ControlType.Group','ControlType.Pane','ControlType.Custom','ControlType.Text')) { return $null }
  $found = @{}
  $collect = {
    param($candidate)
    try {
      if ([string]$candidate.Current.ControlType.ProgrammaticName -ne 'ControlType.Edit') { return }
      if ($candidate.Current.IsOffscreen -or -not $candidate.Current.IsEnabled) { return }
      if ([bool]$candidate.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsPasswordProperty)) { return }
      $rect = $candidate.Current.BoundingRectangle
      if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) { return }
      if ($x -lt ($rect.Left - $tolerance) -or $x -gt ($rect.Right + $tolerance) -or $y -lt ($rect.Top - $tolerance) -or $y -gt ($rect.Bottom + $tolerance)) { return }
      $centerX = [int]($rect.Left + $rect.Width / 2)
      $centerY = [int]($rect.Top + $rect.Height / 2)
      if ($centerX -eq $x -and $centerY -eq $y) { return }
      $key = "$($rect.Left)|$($rect.Top)|$($rect.Width)|$($rect.Height)"
      $script:__snapFound[$key] = @{ x=$centerX; y=$centerY; distance=[int][math]::Sqrt([math]::Pow($centerX-$x,2)+[math]::Pow($centerY-$y,2)) }
    } catch { }
  }
  $script:__snapFound = $found
  # The field often sits a level or two below the bar the pointer landed on, so descend
  # a little; the same complete-or-skip contract as the rest of the context helpers
  # applies, and a container with too many children is skipped rather than sampled.
  $script:SnapScanTruncated = $false
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@($element, 0))
  $budget = 300
  while ($queue.Count -gt 0 -and $budget -gt 0) {
    $entry = $queue.Dequeue()
    $node = $entry[0]; $depth = $entry[1]
    if ($depth -ge 3) { continue }
    # A container too wide to read in full is a hole in the walk, not an empty one: it
    # truncates the scan exactly like the budget does.
    $peers = Get-UiaContextPeers $node
    if (-not $peers.complete) { $script:SnapScanTruncated = $true; continue }
    foreach ($child in $peers.elements) {
      $budget--
      & $collect $child
      $queue.Enqueue(@($child, ($depth + 1)))
    }
  }
  try {
    $parent = Get-UiaContextParent $element
    if ($parent) {
      $peers = Get-UiaContextPeers $parent
      if ($peers.complete) { foreach ($child in $peers.elements) { & $collect $child } }
      else { $script:SnapScanTruncated = $true }
    }
  } catch { }
  # The bounded walk is recorded and handed to the caller: exactly one candidate or nothing
  # stays the rule, but the suggestion now says whether the walk that produced it read the
  # whole neighbourhood or stopped early, so a partial read is never taken for a full one.
  $script:SnapScanTruncated = [bool]($script:SnapScanTruncated -or ($queue.Count -gt 0 -and $budget -le 0))
  $all = @($script:__snapFound.Values)
  $script:__snapFound = $null
  if ($all.Count -ne 1) { return $null }
  return $all[0]
}


# The same application can cover the point with its own popup (WeChat's search panel
# opens over the field it belongs to). Walking the authorized window for the single
# editable field near the point lets the host aim at the field instead of giving up;
# the caller still re-tests that point, so nothing is clicked until it proves a field.
function Get-UiaSnapEditInWindow($root,[int]$x,[int]$y,[int]$tolerance = 64,[int]$budget = 600) {
  if (-not $root) { return $null }
  Add-Type -AssemblyName UIAutomationClient
  $found = @{}
  $script:SnapScanTruncated = $false
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue($root)
  while ($queue.Count -gt 0 -and $budget -gt 0) {
    $node = $queue.Dequeue()
    $peers = Get-UiaContextPeers $node
    if (-not $peers.complete) { $script:SnapScanTruncated = $true; continue }
    foreach ($child in $peers.elements) {
      $budget--
      try {
        if ([string]$child.Current.ControlType.ProgrammaticName -eq 'ControlType.Edit' -and
            -not $child.Current.IsOffscreen -and $child.Current.IsEnabled -and
            -not [bool]$child.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsPasswordProperty)) {
          $rect = $child.Current.BoundingRectangle
          if (-not $rect.IsEmpty -and $rect.Width -gt 0 -and $rect.Height -gt 0 -and
              $x -ge ($rect.Left - $tolerance) -and $x -le ($rect.Right + $tolerance) -and
              $y -ge ($rect.Top - $tolerance) -and $y -le ($rect.Bottom + $tolerance)) {
            $centerX = [int]($rect.Left + $rect.Width / 2)
            $centerY = [int]($rect.Top + $rect.Height / 2)
            $found["$($rect.Left)|$($rect.Top)|$($rect.Width)|$($rect.Height)"] = @{ x=$centerX; y=$centerY
              distance=[int][math]::Sqrt([math]::Pow($centerX-$x,2)+[math]::Pow($centerY-$y,2)) }
          }
        }
        $queue.Enqueue($child)
      } catch { }
    }
  }
  $script:SnapScanTruncated = [bool]($script:SnapScanTruncated -or ($queue.Count -gt 0 -and $budget -le 0))
  $all = @($found.Values)
  if ($all.Count -ne 1) { return $null }
  return $all[0]
}
# The walks record how far they got; the caller now reports that next to the suggestion, so a
# point grown out of a partial read is never handed out as if the neighbourhood had been read.
function Get-UiaSnapScanState { if ($script:SnapScanTruncated -eq $true) { return 'truncated' } return 'complete' }
# Resolve a click target by its visible label instead of guessing coordinates. Model
# coordinates miss list rows (WeChat's search panel puts "文件传输助手" in several
# places); the label is what the user actually names. Only enabled, on-screen controls
# of the target process are considered, and the match must be unique.
# A control's Name often folds in a subtitle: WeChat writes a session row as
# "文件传输助手\n<preview>\n<time>". The first line is the title the user reads, and it
# is the only line worth matching a name against.
function Get-UiaLabelTitle([string]$name) {
  if ([string]::IsNullOrWhiteSpace($name)) { return '' }
  $first = $name.Replace([string][char]13,'').Split([char]10)[0]
  return $first.Trim()
}

function Find-UiaSearchFieldElement($target) {
  # The window's own search box is the only Edit the host will ever write a lookup term
  # into. Exactly one candidate is required: two searchable edits means the host cannot
  # prove which one it is about to type into, so it refuses and the caller refunds.
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($target.handle)
  if (-not $root) { return $null }
  $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  $candidates = @()
  foreach ($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
    try {
      if ($element.Current.IsOffscreen -or -not $element.Current.IsEnabled -or $element.Current.IsPassword) { continue }
      $name = [string]$element.Current.Name
      $class = [string]$element.Current.ClassName
      if (-not ($class -cmatch '^mmui::XValidatorTextEdit$' -or $name -match '(?i)搜索|search')) { continue }
      $rect = $element.Current.BoundingRectangle
      if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) { continue }
      $candidates += $element
    } catch { continue }
  }
  if ($candidates.Count -ne 1) { return $null }
  return $candidates[0]
}
function Get-UiaNamedScanState() {
  if ($script:NamedScanHoles -gt 0) { return 'unreadable' }
  if ($script:NamedScanTruncated -eq $true) { return 'incomplete' }
  return 'complete'
}
function Remove-UiaNestedNamedHits([object[]]$hits) {
  # One visible row can be exposed twice: the row itself and the label text drawn inside it. Two
  # copies of one rectangle are one target, and counting them as two made a row that is plainly on
  # screen report "ambiguous" - the user sees it, the host refuses to click it. A hit whose
  # rectangle sits inside another hit rectangle is the inner copy, so it is dropped in favour of
  # the outer control (whose centre is the row centre). Rows never nest, so this cannot merge two
  # genuinely different rows; when same-name rows sit side by side the ambiguity still stands.
  $list = @($hits)
  if ($list.Count -lt 2) { return $list }
  $kept = @()
  foreach ($hit in $list) {
    $rect = $hit.rect
    $covered = $false
    foreach ($other in $list) {
      if ([object]::ReferenceEquals($hit.element, $other.element)) { continue }
      $outer = $other.rect
      $sameRect = ($outer.Left -eq $rect.Left -and $outer.Top -eq $rect.Top -and $outer.Width -eq $rect.Width -and $outer.Height -eq $rect.Height)
      $otherType = [string]$other.element.Current.ControlType.ProgrammaticName
      $ownType = [string]$hit.element.Current.ControlType.ProgrammaticName
      if ($sameRect) {
        # Same pixels: keep the clickable row shape over the bare label.
        if ($otherType -eq 'ControlType.ListItem' -and $ownType -ne 'ControlType.ListItem') { $covered = $true; break }
        continue
      }
      if ($outer.Left -le $rect.Left -and $outer.Top -le $rect.Top -and
          ($outer.Left + $outer.Width) -ge ($rect.Left + $rect.Width) -and
          ($outer.Top + $outer.Height) -ge ($rect.Top + $rect.Height)) { $covered = $true; break }
    }
    if (-not $covered) { $kept += $hit }
  }
  if ($kept.Count -eq 0) { return $list }
  return $kept
}
function Find-UiaNamedTarget([int]$processId,[string]$text,[int]$preferHandle = 0) {
  $script:NamedPreferHandle=[int]$preferHandle
  $script:NamedScanTruncated=$false
  $script:NamedScanErrors=0
  $script:NamedScanHoles=0
  $script:NamedScanState='complete'
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $root=[System.Windows.Automation.AutomationElement]::RootElement
  $windows=@($root.FindAll([System.Windows.Automation.TreeScope]::Children,
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$processId))))
  $allowed=@('ControlType.ListItem','ControlType.Text','ControlType.Button','ControlType.MenuItem','ControlType.TreeItem','ControlType.TabItem','ControlType.Hyperlink')
  # The model pastes labels the way the user wrote them, sometimes wrapped in quotes or
  # bracketed with 「」; the control's Name never carries those, so trim them off first.
  $quotes=[char[]]@([char]0x300C,[char]0x300D,[char]0x201C,[char]0x201D,[char]0x300E,[char]0x300F,[char]0xFF02,[char]0xFF07,[char]0x0022,[char]0x0027)
  $needle=$text.Trim().Trim($quotes).Trim()
  if ([string]::IsNullOrWhiteSpace($needle)) { return @() }
  $accept={
    param($element,$window,$exact)
    try {
      if ($allowed -notcontains [string]$element.Current.ControlType.ProgrammaticName) { return $null }
      if ($element.Current.IsOffscreen -or -not $element.Current.IsEnabled) { return $null }
      $rect=$element.Current.BoundingRectangle
      if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) { return $null }
      if ((Get-UiaLabelTitle ([string]$element.Current.Name)) -match $script:NamedRowDenyPattern) { return $null }
      if (-not $exact -and $script:NamedPreferHandle -ne 0 -and [int]$window.Current.NativeWindowHandle -ne $script:NamedPreferHandle) { return $null }
      return @{ element=$element; rect=$rect; window=$window; exact=$exact }
    } catch { $script:NamedScanErrors++; return $null }
  }
  $exactHits=@()
  foreach ($window in $windows) {
    $found=@($window.FindAll([System.Windows.Automation.TreeScope]::Descendants,
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,$needle))))
    foreach ($element in $found) {
      $hit=& $accept $element $window $true
      if ($hit) { $exactHits+=$hit }
    }
  }
  if ($exactHits.Count -gt 0) { return (Remove-UiaNestedNamedHits $exactHits) }
  # No control carries that Name verbatim. Walk the tree once, bounded, and collect both
  # the controls whose *title line* is the name and the ones whose label merely contains
  # it. A row's Name folds in its subtitle ("文件传输助手\n<preview>\n<time>"), so the
  # first line is the real title; a message preview that only mentions the name must not
  # compete with the row actually called that. Ambiguity is reported, never guessed.
  $walker=[System.Windows.Automation.TreeWalker]::RawViewWalker
  # One walk budget per top-level window, not one for all of them: WeChat's main window, a
  # detached chat window and its search panel are separate HWNDs, so a shared budget let the
  # first window consume every node and the second one was never entered - a target that
  # existed was reported missing. The window list itself stays the outer bound.
  $perWindowBudget=3000
  $titleHits=@()
  $looseHits=@()
  foreach ($window in $windows) {
    $budget=$perWindowBudget
    $queue=New-Object System.Collections.Queue
    $queue.Enqueue($window)
    while ($queue.Count -gt 0 -and $budget -gt 0) {
      $current=$queue.Dequeue(); $budget--
      try {
        $name=[string]$current.Current.Name
        if ($name) {
          $title=Get-UiaLabelTitle $name
          $titleMatch=$title.Equals($needle,[System.StringComparison]::OrdinalIgnoreCase)
          if ($titleMatch -or $name.IndexOf($needle,[System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $hit=& $accept $current $window $titleMatch
            if ($hit) { if ($titleMatch) { $titleHits+=$hit } else { $looseHits+=$hit } }
          }
        }
      } catch { $script:NamedScanErrors++ }
      # One COM fault while the children were enumerated used to drop that whole subtree, and
      # the caller then reported the name as "not on screen". A subtree that could not be read
      # is a hole in the walk, so it is counted as one - never an absent row.
      try {
        $child=$walker.GetFirstChild($current)
        while ($child) { $queue.Enqueue($child); $child=$walker.GetNextSibling($child) }
      } catch { $script:NamedScanErrors++; $script:NamedScanHoles++ }
    }
    # Stopping on the budget with nodes still queued means this window was not read in full,
    # so the result is truncated and must not be read as "the only match".
    if ($queue.Count -gt 0 -and $budget -le 0) { $script:NamedScanTruncated=$true }
  }
  # A control or subtree that could not be read is a hole in the walk, never an absent row, so
  # the faults fold into the same mark the budget uses: a lone "label contains" hit is then
  # reported as ambiguous instead of being clicked as a false unique match.
  if ($script:NamedScanErrors -gt 0) { $script:NamedScanTruncated=$true }
  $script:NamedScanState=Get-UiaNamedScanState
  if ($titleHits.Count -gt 0) { return (Remove-UiaNestedNamedHits $titleHits) }
  # Zero hits while a subtree could not be read is not "absent": the walk has a hole, and
  # reporting absence there made the caller say "no such row" about a row it never saw.
  if ($looseHits.Count -eq 0 -and $script:NamedScanHoles -gt 0) { throw 'named_target_unreadable' }
  return (Remove-UiaNestedNamedHits $looseHits)
}

function ConvertTo-UiaRefRuntimeId($value) {
  # The host sends the segments either as a JSON array or as one PowerShell-joined string
  # ("42 329534 4 -2147483503"); both name the same control, neither may be guessed at.
  if ($null -eq $value) { return $null }
  if ($value -is [string]) {
    $parts = @($value -split '[,\s]+' | Where-Object { $_ -ne '' })
  } else {
    $parts = @($value)
  }
  if ($parts.Count -lt 1 -or $parts.Count -gt 16) { return $null }
  $segments = New-Object 'System.Collections.Generic.List[int]'
  foreach ($part in $parts) {
    $segment = 0
    if (-not [int]::TryParse([string]$part, [ref]$segment)) { return $null }
    $null = $segments.Add($segment)
  }
  return ,$segments.ToArray()
}
function Find-UiaRefTarget([int]$processId,[int[]]$runtimeId,[string]$controlType,[int]$preferHandle = 0) {
  # A ref is a claim about a control, not about the pixels it occupied when the snapshot was
  # taken. Re-find that control by its runtime id in the window it came from, so the aim is
  # measured on the rectangle the control holds NOW; the caller's own x/y are the older frame.
  # The walk is bounded like the name lookup: a subtree that cannot be read is a hole, so the
  # miss it returns says whether the window was read in full or only in part.
  $script:RefScanState = 'complete'
  $script:RefFoundControlType = ''
  if (-not $runtimeId -or $runtimeId.Count -lt 1 -or $runtimeId.Count -gt 16) { return $null }
  $needle = [string]::Join(',', [string[]]$runtimeId)
  $expectedType = ([string]$controlType).Trim()
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $windows = @($root.FindAll([System.Windows.Automation.TreeScope]::Children,
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$processId))))
  if ($preferHandle -ne 0) {
    $preferred = @($windows | Where-Object { try { [int]$_.Current.NativeWindowHandle -eq $preferHandle } catch { $false } })
    if ($preferred.Count -gt 0) { $windows = $preferred }
  }
  if ($windows.Count -eq 0) { $script:RefScanState = 'missing_window'; return $null }
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $budget = 800
  foreach ($window in $windows) {
    $queue = New-Object System.Collections.Queue
    $queue.Enqueue($window)
    while ($queue.Count -gt 0 -and $budget -gt 0) {
      $current = $queue.Dequeue(); $budget--
      try {
        $currentId = [string]::Join(',', [string[]]$current.GetRuntimeId())
        if ($currentId -ceq $needle) {
          # Same control, or a control that inherited the id? A different known kind means
          # this is not the control the ref named; say so instead of aiming at it.
          $currentType = [string]$current.Current.ControlType.ProgrammaticName
          if ($expectedType -and $currentType -and ($currentType -cne $expectedType)) {
            $script:RefScanState = 'kind_changed'
            $script:RefFoundControlType = $currentType
            return $null
          }
          $rect = $current.Current.BoundingRectangle
          if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) {
            # The identity survived but the control has no usable rectangle (collapsed or
            # scrolled away): nothing can be aimed at, so this is a miss, not a zero point.
            $script:RefScanState = 'no_geometry'
            return $null
          }
          return @{ element = $current; rect = $rect; controlType = $currentType }
        }
      } catch { $script:RefScanState = 'unreadable' }
      try {
        $child = $walker.GetFirstChild($current)
        while ($child) { $queue.Enqueue($child); $child = $walker.GetNextSibling($child) }
      } catch { $script:RefScanState = 'incomplete' }
    }
    if ($queue.Count -gt 0 -and $budget -le 0) { $script:RefScanState = 'incomplete'; break }
  }
  return $null
}
function Get-UiaFocusInfo() {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $element = [System.Windows.Automation.AutomationElement]::FocusedElement
  if (-not $element) { throw 'focused_element_unavailable' }
  Get-UiaElementInfo $element
}

# Read the currently focused field's own native rectangle, never the model's old
# point. The caller verifies this identity and focus again before any characters.
function Get-UiaFocusedTextPoint {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $element=[System.Windows.Automation.AutomationElement]::FocusedElement
  if (-not $element -or $element.Current.IsOffscreen) { throw 'focus_target_not_safe' }
  $rect=$element.Current.BoundingRectangle
  if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0 -or
      [double]::IsNaN($rect.X+$rect.Y+$rect.Width+$rect.Height) -or
      [double]::IsInfinity($rect.X+$rect.Y+$rect.Width+$rect.Height)) { throw 'focus_target_not_safe' }
  return @{info=(Get-UiaElementInfo $element);point=@{x=[int]($rect.X+$rect.Width/2);y=[int]($rect.Y+$rect.Height/2)}}
}

# Whole-window focus is not proof of a safe field. An opaque Chromium Pane is
# refused until a separately verified application-specific adapter is available.
function Get-UiaFocusedValueElement {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  [System.Windows.Automation.AutomationElement]::FocusedElement
}

function Set-UiaConfirmedValue($target, $action, $approvedTextTarget, [string]$text, [ref]$started) {
  Assert-FocusRestoreDeadline $action.confirmedFocusExpiresAtMs
  $element = Get-UiaFocusedValueElement
  if (-not $element) { throw 'focused_element_unavailable' }
  $info = Get-UiaElementInfo $element
  Assert-ConfirmedTarget $info @($action.expectedTargets)[0] 'focus'
  Assert-SafeTextField $info $target 'focus' $approvedTextTarget
  if ($action.ordinaryFieldScope) { Assert-OrdinaryFieldScope $info $action.ordinaryFieldScope }
  $pattern = $null
  if (-not $element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -or $pattern.Current.IsReadOnly) {
    throw 'native_value_unavailable'
  }
  Assert-ExpectedRect $target $action.expectedWindowRect $action.expectedClientRect ([int]$action.expectedDpi)
  if (-not [WhaleWin32]::ForegroundIs($target.handle) -or -not [WhaleWin32]::FocusIsWithin($target.handle)) { throw 'target_focus_changed' }
  $fresh = Get-UiaFocusInfo
  Assert-ConfirmedTarget $fresh $info 'focus'
  Assert-SafeTextField $fresh $target 'focus' $approvedTextTarget
  if ($action.ordinaryFieldScope) { Assert-OrdinaryFieldScope $fresh $action.ordinaryFieldScope }
  Assert-FocusRestoreDeadline $action.confirmedFocusExpiresAtMs
  # SetValue is a replacement, enabled solely by the host's native consent for
  # this exact field/body. Never inspect old field content or retry another backend.
  # The attempt flag belongs to the request, which hands it in by reference: this writer
  # runs one call frame down, and a script-scope twin would leave the caller reporting
  # 'rejected' for text that was already written into the field.
  if ($null -ne $started) { $started.Value = $true }
  $null = $pattern.SetValue($text)
}

# Contract: this diagnostic reads nothing but $target.pid (pinned by
# desktop/windows-input-text-diagnostic-contract.test.js). It answers "can this control be
# written safely", never "is this the same control" -- the latter belongs to
# Assert-ConfirmedTarget and the field context, so sharing it cannot quietly relax identity.
function Get-TextFieldDiagnostic($info, $target, [string]$phase = 'point') {
  $controlType = ''
  try { $controlType = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($info.controlTypeBase64)) } catch { }
  $diagnostic = @{ phase=$phase; reason='safe'; controlType=$controlType;
    available=$info.available; processMatch=($null -ne $info -and $info.processId -eq $target.pid);
    password=$info.isPassword; enabled=$info.enabled; focusable=$info.keyboardFocusable; readOnly=$info.readOnly;
    runtimePresent=[bool]$info.runtimeId; labelPresent=$null }
  if (-not $info -or -not $info.available) { $diagnostic.reason='field_unavailable' }
  elseif ($info.processId -ne $target.pid) { $diagnostic.reason='foreign_process' }
  elseif ($info.isPassword -ne $false) { $diagnostic.reason='password_or_unknown' }
  elseif ($info.enabled -ne $true) { $diagnostic.reason='disabled_or_unknown' }
  elseif ($info.keyboardFocusable -ne $true) { $diagnostic.reason='not_focusable' }
  elseif ($info.readOnly -eq $true) { $diagnostic.reason='read_only' }
  elseif (-not $info.runtimeId) { $diagnostic.reason='runtime_id_missing' }
  # Body-text controls report ControlType.Document (Notepad's RichEditD2DPT document area, Word),
  # so the Edit-only gate refused every keystroke in real run f7471f9ebdd8. Widening only the
  # control type is safe because $script:AllowDocumentText is minted by the host for this exact
  # text action only; the refusal word stays not_edit so existing assertions and log parsing keep
  # working. Writability must be a strict false - an unknown readOnly value is not writable.
  elseif ($controlType -cne 'ControlType.Edit' -and -not ($script:AllowDocumentText -eq $true -and ($controlType -ceq 'ControlType.Document' -or $controlType -ceq 'ControlType.RichEdit') -and $info.readOnly -eq $false -and $info.isPassword -eq $false -and $info.keyboardFocusable -eq $true)) { $diagnostic.reason='not_edit' }
  return $diagnostic
}

function Assert-SafeTextField($info, $target, [string]$phase = 'point', $approvedTextTarget = $null) {
  $script:TextDiagnostic = Get-TextFieldDiagnostic $info $target $phase
  if ($script:TextDiagnostic.reason -ne 'safe') { throw 'text_target_not_safe' }
  try {
  $fieldLabel = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($info.labelBase64))
  } catch { $script:TextDiagnostic.reason='label_encoding_invalid'; throw 'text_target_not_safe' }
  $script:TextDiagnostic.labelPresent = -not [string]::IsNullOrWhiteSpace($fieldLabel)
  if ([string]::IsNullOrWhiteSpace($fieldLabel)) {
    if (-not $approvedTextTarget) { $script:TextDiagnostic.reason='label_empty'; throw 'text_target_not_safe' }
    Assert-ConfirmedTarget $info $approvedTextTarget
    if ($info.readOnly -ne $false) { $script:TextDiagnostic.reason='writability_unknown'; throw 'text_target_not_safe' }
    # Consent proves who the field is, not that it is safe to write into: an unreadable
    # label and a sensitive name both stay refused before this line.
    if ($info.labelFailed -eq $true) { $script:TextDiagnostic.reason='label_unavailable'; throw 'text_target_not_safe' }
    if ($info.unlabelledSensitive -eq $true) { $script:TextDiagnostic.reason='sensitive_unlabelled'; throw 'text_target_not_safe' }
    $script:TextDiagnostic.reason='confirmed_unlabelled'
    return
  }
  if ($fieldLabel -match $script:FieldSensitivePattern) { $script:TextDiagnostic.reason='label_sensitive'; throw 'text_target_not_safe' }
}

# Host-only proof from the inspected target, never a model risk label. Check
# again inside the input helper, after native consent and before any input.
function Assert-ConfirmedTarget($actual, $expected, [string]$phase = 'point') {
  $script:TargetDiagnostic = Get-ConfirmationTargetDiagnostic $actual $expected $phase
  if ($script:TargetDiagnostic.reason -ne 'same') { throw 'confirmation_target_changed' }
}

function Get-ConfirmationTargetDiagnostic($actual, $expected, [string]$phase = 'point') {
  $row = @{ phase=$phase; reason='same'; actualAvailable=[bool]$actual;
    proofPresent=[bool]$expected; processChanged=$false; runtimeChanged=$false;
    controlTypeChanged=$false; labelChanged=$false; passwordChanged=$false }
  if (-not $actual) { $row.reason='actual_missing'; return $row }
  if (-not $expected) { $row.reason='proof_missing'; return $row }
  $row.processChanged=($actual.processId -ne $expected.processId)
  $row.runtimeChanged=(-not $actual.runtimeId -or -not $expected.runtimeId -or
    (($actual.runtimeId -join ',') -cne ($expected.runtimeId -join ',')))
  $row.controlTypeChanged=([string]$actual.controlTypeBase64 -cne [string]$expected.controlTypeBase64)
  $row.labelChanged=([string]$actual.labelBase64 -cne [string]$expected.labelBase64)
  $row.passwordChanged=([bool]$actual.isPassword -ne [bool]$expected.isPassword)
  foreach ($pair in @(@('processChanged','process_changed'), @('runtimeChanged','runtime_changed'),
      @('controlTypeChanged','control_type_changed'), @('labelChanged','label_changed'), @('passwordChanged','password_changed'))) {
    if ($row[$pair[0]]) { $row.reason=$pair[1]; break }
  }
  return $row
}

# A logical (non-RuntimeId) rebind is accepted on the field's own approved native evidence,
# the same fields desktop/computer-field-scopes.js:110-112 compares, so the receipt has to
# name that instead of reusing 'same'. RuntimeId is recorded, never compared: this path
# exists because it changed.
function Get-LogicalFocusDiagnostic($actual, $approved) {
  $row = @{ phase='focus'; reason='logical_matched'; actualAvailable=[bool]$actual;
    proofPresent=[bool]$approved; processChanged=$false; runtimeChanged=$false;
    controlTypeChanged=$false; labelChanged=$false; passwordChanged=$false }
  if (-not $actual) { $row.reason='actual_missing'; return $row }
  if (-not $approved) { $row.reason='proof_missing'; return $row }
  $row.runtimeChanged=([bool](-not $actual.runtimeId -or -not $approved.runtimeId -or
    (($actual.runtimeId -join ',') -cne ($approved.runtimeId -join ','))))
  $row.processChanged=($actual.processId -ne $approved.processId)
  $row.controlTypeChanged=([string]$actual.controlTypeBase64 -cne [string]$approved.controlTypeBase64)
  $row.labelChanged=([string]$actual.labelBase64 -cne [string]$approved.labelBase64)
  $row.passwordChanged=([bool]$actual.isPassword -ne [bool]$approved.isPassword)
  foreach ($pair in @(@('processChanged','process_changed'), @('controlTypeChanged','control_type_changed'),
      @('labelChanged','label_changed'), @('passwordChanged','password_changed'))) {
    if ($row[$pair[0]]) { $row.reason=$pair[1]; break }
  }
  if ($row.reason -ceq 'logical_matched' -and $actual.isPassword -ne $false) { $row.reason='password_changed' }
  return $row
}

# Host-only exact target proof, including a separately approved direct-owned dialog.
function Assert-WindowLease($target, $proof) {
  if (-not $proof -or [string]$proof.rootHandle -notmatch '^\d{1,20}$' -or
      [string]$proof.targetHandle -cne $target.handle.ToInt64().ToString() -or
      [string]$proof.processStarted -notmatch '^\d{10,20}$') { throw 'lease_invalid' }
  if ((Get-Process -Id $target.pid).StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne [string]$proof.processStarted) { throw 'lease_process_changed' }
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $root=[IntPtr]([int64]([uint64]$proof.rootHandle))
  if (-not [WhaleWin32]::IsWindow($root) -or [WhaleWin32]::ProcessId($root) -ne $target.pid) { throw 'lease_process_changed' }
  $rootRuntime=[System.Windows.Automation.AutomationElement]::FromHandle($root).GetRuntimeId()
  $runtime=[System.Windows.Automation.AutomationElement]::FromHandle($target.handle).GetRuntimeId()
  if (-not $runtime -or -not $rootRuntime -or [string]::Join(',', $rootRuntime) -cne [string]::Join(',', $proof.rootRuntimeId) -or
      [string]::Join(',', $runtime) -cne [string]::Join(',', $proof.targetRuntimeId)) { throw 'lease_runtime_changed' }
  if ([WhaleWin32]::Class($target.handle) -cne [string]$proof.targetClass) { throw 'lease_owner_changed' }
  if ($root -ne $target.handle) {
    if ([string]$proof.targetClass -cne '#32770' -or @($proof.ownerChain).Count -ne 1 -or
        [string]$proof.ownerChain[0] -cne [string]$proof.rootHandle -or
        [WhaleWin32]::GetWindow($target.handle,4) -ne $root) { throw 'lease_owner_changed' }
  } elseif (@($proof.ownerChain).Count -ne 0) { throw 'lease_owner_changed' }
}

# One full request, shared by the one-shot modes and the resident server loop. All
# parameters arrive as script-scope variables (single-shot: from param(); server:
# assigned per request line), so the body is byte-identical to the original flow.
# Bounded, window-rooted discovery. No desktop-wide search or model selector.
function Get-FocusRestoreCandidates($target) {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $root=[System.Windows.Automation.AutomationElement]::FromHandle($target.handle)
  if (-not $root) { throw 'focus_target_missing' }
  $walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
  $queue=[System.Collections.Generic.Queue[object]]::new(); $queue.Enqueue($root)
  $clock=[Diagnostics.Stopwatch]::StartNew(); $queued=1
  while ($queue.Count -gt 0) {
    if ($clock.ElapsedMilliseconds -gt 1500) { throw 'focus_search_limit' }
    $node=$queue.Dequeue(); $node
    $child=$walker.GetFirstChild($node)
    while ($null -ne $child) {
      if ($queued -ge 512 -or $clock.ElapsedMilliseconds -gt 1500) { throw 'focus_search_limit' }
      $queue.Enqueue($child); $queued++
      $child=$walker.GetNextSibling($child)
    }
  }
}

# ---- Read-only window frame capture ------------------------------------------------------------
# The only production site of the PrintWindow API in this repository. Nothing below reads the
# screen frame buffer: the target window is asked to paint itself into an offscreen bitmap, so
# whatever occludes it stays out of the result and no desktop copy is needed.
$script:CaptureMaxPixels = 4194304
$script:CaptureMaxPngBytes = 8388608
$script:CaptureUniqueColors = 200000

function Test-CaptureSink([string]$candidate) {
  if (-not $candidate) { return $false }
  if (-not [System.IO.Path]::IsPathRooted($candidate)) { return $false }
  if (-not $candidate.EndsWith('.png', [StringComparison]::OrdinalIgnoreCase)) { return $false }
  # The caller names the sink, but only inside this shape: a request can never aim the write at
  # an existing file of another name, never creates a directory, and never names a path twice.
  if ([System.IO.Path]::GetFileName($candidate) -notmatch '^[0-9a-f]{32}\.png$') { return $false }
  $folder = [System.IO.Path]::GetDirectoryName($candidate)
  if (-not $folder) { return $false }
  return [System.IO.Directory]::Exists($folder)
}

function Initialize-CaptureScanner {
  if ('WhaleCapture' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class WhaleCapture
{
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);

    // Flag 2 (PW_RENDERFULLCONTENT) is the only one this project may use: flag 0 hands back a
    // black surface for composition-rendered windows and flag 1 renders the client area only,
    // so neither the whole-window paint nor the frame identity would hold.
    public static bool PaintWindow(IntPtr hWnd, IntPtr hdc)
    {
        return PrintWindow(hWnd, hdc, 2);
    }

    // One pass over the locked 32bpp surface -> { nonBlack, unique, total }. Alpha is left out
    // of the color identity because Format32bppRgb keeps it at zero.
    public static int[] ScanPixels(IntPtr scan0, int width, int height, int stride, int uniqueLimit)
    {
        if (uniqueLimit < 1) { uniqueLimit = 1; }
        byte[] row = new byte[stride];
        HashSet<int> seen = new HashSet<int>();
        int nonBlack = 0;
        int total = 0;
        for (int y = 0; y < height; y++)
        {
            Marshal.Copy(new IntPtr(scan0.ToInt64() + (long)y * stride), row, 0, stride);
            for (int x = 0; x < width; x++)
            {
                int i = x * 4;
                int color = (row[i + 2] << 16) | (row[i + 1] << 8) | row[i];
                if (color != 0) { nonBlack++; }
                total++;
                if (seen.Count < uniqueLimit) { seen.Add(color); }
            }
        }
        return new int[] { nonBlack, seen.Count, total };
    }
}
'@
}

function Invoke-CaptureWindowFrame($target) {
  if (-not (Test-CaptureSink $CapturePath)) {
    return @{ ok=$false; status='worker_failed'; error='capture_sink_rejected' }
  }
  $windowRect = [WhaleWin32]::WindowRect($target.handle)
  $clientRect = [WhaleWin32]::ClientScreenRect($target.handle)
  $windowWidth = [int]($windowRect.Right - $windowRect.Left)
  $windowHeight = [int]($windowRect.Bottom - $windowRect.Top)
  $clientWidth = [int]($clientRect.Right - $clientRect.Left)
  $clientHeight = [int]($clientRect.Bottom - $clientRect.Top)
  if ($windowWidth -lt 1 -or $windowHeight -lt 1 -or $clientWidth -lt 1 -or $clientHeight -lt 1) {
    return @{ ok=$false; status='print_failed'; error='capture_geometry_invalid' }
  }
  # Refuse before allocating anything: a stale or misreporting window can advertise a surface
  # that would cost hundreds of megabytes to materialize.
  if ($windowWidth -gt 8192 -or $windowHeight -gt 8192 -or
      ([long]$windowWidth * [long]$windowHeight) -gt $script:CaptureMaxPixels -or
      ([long]$clientWidth * [long]$clientHeight) -gt $script:CaptureMaxPixels) {
    return @{ ok=$false; status='too_large'; error='capture_too_large' }
  }
  Initialize-CaptureScanner
  Add-Type -AssemblyName System.Drawing
  $frame = $null
  $client = $null
  $graphics = $null
  $stream = $null
  try {
    $frame = New-Object System.Drawing.Bitmap($windowWidth, $windowHeight, [System.Drawing.Imaging.PixelFormat]::Format32bppRgb)
    $graphics = [System.Drawing.Graphics]::FromImage($frame)
    $hdc = $graphics.GetHdc()
    try { $painted = [WhaleCapture]::PaintWindow($target.handle, $hdc) }
    finally { $graphics.ReleaseHdc($hdc); $graphics.Dispose(); $graphics = $null }
    if (-not $painted) { return @{ ok=$false; status='print_failed'; error='capture_print_failed' } }
    # The paint covers the whole window; the client area is cropped out of that one frame instead
    # of being painted a second time, so a request costs exactly one render.
    $offsetX = [int]($clientRect.Left - $windowRect.Left)
    $offsetY = [int]($clientRect.Top - $windowRect.Top)
    if ($offsetX -lt 0 -or $offsetY -lt 0 -or ($offsetX + $clientWidth) -gt $windowWidth -or ($offsetY + $clientHeight) -gt $windowHeight) {
      return @{ ok=$false; status='print_failed'; error='capture_client_outside_window' }
    }
    $client = $frame.Clone((New-Object System.Drawing.Rectangle($offsetX, $offsetY, $clientWidth, $clientHeight)), [System.Drawing.Imaging.PixelFormat]::Format32bppRgb)
    $frame.Dispose()
    $frame = $null
    $bounds = New-Object System.Drawing.Rectangle(0, 0, $clientWidth, $clientHeight)
    $locked = $client.LockBits($bounds, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppRgb)
    try { $scan = [WhaleCapture]::ScanPixels($locked.Scan0, $clientWidth, $clientHeight, $locked.Stride, $script:CaptureUniqueColors) }
    finally { $client.UnlockBits($locked) }
    $nonBlack = [int]$scan[0]
    $unique = [int]$scan[1]
    $pixelTotal = [int]$scan[2]
    if ($pixelTotal -lt 1) { return @{ ok=$false; status='empty_bitmap'; error='capture_empty_bitmap' } }
    # A black surface is a failed capture, never a valid observation: below 1% lit pixels or
    # fewer than 50 distinct colors the frame is rejected instead of being handed to the caller.
    $nonBlackPermille = [int][Math]::Floor(([double]$nonBlack * 1000.0) / [double]$pixelTotal)
    if ($nonBlackPermille -lt 10 -or $unique -lt 50) {
      return @{ ok=$false; status='empty_bitmap'; error='capture_empty_bitmap' }
    }
    $stream = New-Object System.IO.MemoryStream
    $client.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    $png = $stream.ToArray()
    if ($png.Length -gt $script:CaptureMaxPngBytes) {
      return @{ ok=$false; status='too_large'; error='capture_too_large' }
    }
    $temporary = $CapturePath + '.part'
    try {
      [System.IO.File]::WriteAllBytes($temporary, $png)
      if ([System.IO.File]::Exists($CapturePath)) { [System.IO.File]::Delete($CapturePath) }
      [System.IO.File]::Move($temporary, $CapturePath)
    } catch {
      if ([System.IO.File]::Exists($temporary)) { try { [System.IO.File]::Delete($temporary) } catch { } }
      return @{ ok=$false; status='worker_failed'; error='capture_write_failed' }
    }
    # Only geometry and a byte count travel back on the pipe: the frame itself never fits the
    # worker response line, and no window text may leave this process either.
    return @{
      ok=$true; status='ok'; width=$clientWidth; height=$clientHeight; bytes=[int]$png.Length;
      windowRect=(Rect-Object $windowRect); clientRect=(Rect-Object $clientRect)
    }
  } finally {
    if ($stream) { $stream.Dispose() }
    if ($client) { $client.Dispose() }
    if ($frame) { $frame.Dispose() }
    if ($graphics) { $graphics.Dispose() }
  }
}

# Focus only: SetFocus emits no click, keystroke, invoke or text. A rebuilt
# RuntimeId is NOT substituted without an application-specific logical proof.
function Restore-ConfirmedTextFocus($target, $expected, [double]$expiresAtMs, [switch]$ContextRequired) {
  Assert-FocusRestoreDeadline $expiresAtMs
  if (-not $expected -or $expected.processId -ne $target.pid -or
      $expected.isPassword -isnot [bool] -or $expected.isPassword -ne $false -or
      -not $expected.runtimeId -or @($expected.runtimeId).Count -gt 64 -or
      @($expected.runtimeId | Where-Object { $_ -isnot [int] }).Count -gt 0 -or
      $expected.controlTypeBase64 -cne [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Edit'))) {
    throw 'focus_target_invalid'
  }
  $candidates=@(Get-FocusRestoreCandidates $target)
  $matches=@(foreach ($element in $candidates) {
    if ($element.Current.ProcessId -eq $target.pid -and
        (($element.GetRuntimeId() -join ',') -ceq ($expected.runtimeId -join ','))) { $element }
  })
  $matchedByRuntimeId=$matches.Count -gt 0
  $approved=$expected
  $logicalMatched=$false
  if ($matches.Count -eq 0 -and $expected.logicalFieldContext) {
    $matches=@(foreach ($element in $candidates) {
      if ($element.Current.ProcessId -ne $target.pid) { continue }
      $candidateInfo=Get-UiaElementInfo $element
      if ((Test-LogicalFieldContext $candidateInfo $expected.logicalFieldContext) -and
          $candidateInfo.controlTypeBase64 -ceq $expected.controlTypeBase64 -and $candidateInfo.labelBase64 -ceq $expected.labelBase64 -and
          $candidateInfo.isPassword -eq $false) { $element }
    })
    # Never approve the candidate with itself: the approved proof stays the request's own,
    # so the comparison below is evidence against an independent record, not a tautology.
    if ($matches.Count -eq 1) { $logicalMatched=$true }
  }
  if ($matches.Count -eq 0) { throw 'focus_target_missing' }
  if ($matches.Count -ne 1) { throw 'focus_target_ambiguous' }
  $element=$matches[0]; $info=Get-UiaElementInfo $element
  if ($logicalMatched) {
    $script:TargetDiagnostic=Get-LogicalFocusDiagnostic $info $approved
    if ($script:TargetDiagnostic.reason -ne 'logical_matched') { throw 'confirmation_target_changed' }
  } else {
    Assert-ConfirmedTarget $info $approved 'focus'
  }
  Assert-FocusFieldContext $info $expected.logicalFieldContext $matchedByRuntimeId -ContextRequired:$ContextRequired
  $script:TextDiagnostic=Get-TextFieldDiagnostic $info $target 'focus'
  if ($script:TextDiagnostic.reason -ne 'safe' -or $info.readOnly -ne $false -or $element.Current.IsOffscreen) {
    throw 'focus_target_not_safe'
  }
  $rect=$element.Current.BoundingRectangle
  if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) { throw 'focus_target_not_safe' }
  Assert-SafePoint $target ([int]($rect.X+$rect.Width/2)) ([int]($rect.Y+$rect.Height/2))
  Assert-FocusRestoreDeadline $expiresAtMs
  $element.SetFocus()
  Assert-FocusRestoreDeadline $expiresAtMs
  if (-not [WhaleWin32]::ForegroundIs($target.handle) -or -not [WhaleWin32]::FocusIsWithin($target.handle)) { throw 'target_focus_changed' }
  $focused=Get-UiaFocusInfo
  if ($logicalMatched) {
    # Unchanged strictness: the focused control is still the very element this branch
    # selected, RuntimeId included. Only the receipt changes, so it says what was proved.
    Assert-ConfirmedTarget $focused $info 'focus'
    $script:TargetDiagnostic=Get-LogicalFocusDiagnostic $focused $approved
  } else {
    Assert-ConfirmedTarget $focused $approved 'focus'
  }
  Assert-FocusFieldContext $focused $expected.logicalFieldContext $matchedByRuntimeId -ContextRequired:$ContextRequired
  $script:TextDiagnostic=Get-TextFieldDiagnostic $focused $target 'focus'
  if ($script:TextDiagnostic.reason -ne 'safe' -or $focused.readOnly -ne $false) { throw 'focus_target_not_safe' }
  $script:RestoredFocusTarget=$focused
}

function Test-LogicalFieldContext($info, $expected) {
  $c=$info.fieldContext
  return [bool]($expected -and $c -and $expected.version -eq 1 -and $c.version -eq 1 -and
    $expected.source -ceq 'uia-context-v1' -and $c.source -ceq 'uia-context-v1' -and
    $expected.role -in @('search_query','message_draft') -and $c.role -ceq $expected.role -and
    $expected.sensitive -eq $false -and $c.sensitive -eq $false -and $expected.uniqueEdit -eq $true -and $c.uniqueEdit -eq $true -and
    [string]$expected.contextHash -match '^[a-f0-9]{64}$' -and [string]$expected.anchorHash -match '^[a-f0-9]{64}$' -and
    (Test-FieldBusinessContext $expected $c) -and $expected.anchorHash -ceq $c.anchorHash -and
    (($expected.parentRuntimeId -join ',') -ceq ($c.parentRuntimeId -join ',')))
}

# A RuntimeId match already proves this is the very same control, and the host's own
# click can legitimately change its surroundings: WeChat opens a search panel with an
# extra cancel button, which the neighbour and ancestor hashes cannot tell apart from a
# rebuilt field. On that path the field's own purpose and safety evidence must still
# hold; the surrounding hashes are re-identification evidence only, so they may drift.
function Get-FieldBusinessProfile($context) {
  if (-not $context) { return $null }
  if ($null -eq $context.businessVersion -and $null -eq $context.businessProfile -and $null -eq $context.businessHash) { return 'none' }
  if ($context.businessVersion -eq 1 -and $context.businessProfile -ceq 'uia-stable-peers-v1' -and
    [string]$context.businessHash -cmatch '^[a-f0-9]{64}$') { return [string]$context.businessProfile }
  return 'invalid'
}

function Test-HostRefreshedFieldContext($info, $expected) {
  $c=$info.fieldContext
  return [bool]($expected -and $c -and $expected.version -eq 1 -and $c.version -eq 1 -and
    $expected.source -ceq 'uia-context-v1' -and $c.source -ceq 'uia-context-v1' -and
    $expected.role -in @('search_query','message_draft') -and $c.role -ceq $expected.role -and
    $expected.sensitive -eq $false -and $c.sensitive -eq $false -and
    $expected.uniqueEdit -eq $true -and $c.uniqueEdit -eq $true -and
    $expected.role -ceq 'search_query' -and
    (Get-FieldBusinessProfile $c) -ceq 'uia-stable-peers-v1' -and
    (Get-FieldBusinessProfile $expected) -ceq 'uia-stable-peers-v1')
}

function Get-HostRefreshedFieldScopeDiagnostic($info, $expected) {
  $c=$info.fieldContext
  return @{identity='runtime';reason='display_refreshed';contextPresent=([bool]$c);
    roleChanged=([bool](-not $c -or $c.role -cne $expected.role));
    sensitive=([bool](-not $c -or $c.sensitive -ne $false));
    uniqueEdit=([bool](-not $c -or $c.uniqueEdit -ne $true));
    anchorChanged=([bool]($c -and $c.anchorHash -cne $expected.anchorHash));
    businessChanged=([bool]($c -and -not (Test-FieldBusinessContext $expected $c)));
    ancestorsChanged=([bool]($c -and $c.ancestorsHash -cne $expected.ancestorsHash));
    peersChanged=([bool]($c -and $c.peersHash -cne $expected.peersHash));
    contextChanged=([bool]($c -and $c.contextHash -cne $expected.contextHash));
    parentChanged=([bool]($c -and (($c.parentRuntimeId -join ',') -cne ($expected.parentRuntimeId -join ','))))}
}

function Set-FocusScopeDiagnostic($info, $expected, [string]$identity) {
  if ($script:TargetDiagnostic -isnot [hashtable]) { $script:TargetDiagnostic=@{phase='focus';reason='unknown'} }
  $diagnostic=Get-HostRefreshedFieldScopeDiagnostic $info $expected
  $diagnostic.identity=$identity
  $diagnostic.runtimeMatched=($identity -ceq 'runtime')
  $script:TargetDiagnostic.scope=$diagnostic
}

function Assert-FocusFieldContext($info, $expected, [bool]$matchedByRuntimeId, [switch]$ContextRequired) {
  if (-not $expected) {
    # "This request required a field context and none could be collected" is not the same
    # as "this request did not ask for one": the collection failure swallowed at
    # windows-input.ps1:376-377 would otherwise pass verification silently.
    if ($ContextRequired) {
      $script:TargetDiagnostic=@{ phase='focus'; reason='field_context_unavailable'; actualAvailable=[bool]$info;
        proofPresent=$false; processChanged=$false; runtimeChanged=$false; controlTypeChanged=$false;
        labelChanged=$false; passwordChanged=$false }
      throw 'field_context_unavailable'
    }
    return
  }
  if (-not $matchedByRuntimeId) {
    if (-not (Test-LogicalFieldContext $info $expected)) { Set-FocusScopeDiagnostic $info $expected 'context'; throw 'field_scope_changed' }
    Set-FocusScopeDiagnostic $info $expected 'context'
    return
  }
  if (Test-HostRefreshedFieldContext $info $expected) { Set-FocusScopeDiagnostic $info $expected 'runtime'; return }
  # A chat draft's surroundings are its addressee, so a matching RuntimeId is not
  # enough: the same control shows whatever conversation is open now. It must still
  # match its full context - which is possible, unlike the search-only relaxation,
  # so the draft path is strict here instead of unconditionally refused.
  if ($expected.role -ceq 'message_draft' -and (Test-LogicalFieldContext $info $expected)) {
    Set-FocusScopeDiagnostic $info $expected 'runtime'
    return
  }
  Set-FocusScopeDiagnostic $info $expected 'runtime'
  throw 'field_scope_changed'
}

function Assert-FocusRestoreDeadline([double]$expiresAtMs) {
  if ([double]::IsNaN($expiresAtMs) -or [double]::IsInfinity($expiresAtMs) -or $expiresAtMs -le 0) { throw 'focus_target_invalid' }
  if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $expiresAtMs) { throw 'expired' }
}

function Invoke-SingleRequest {
  $inputStarted = $false
  $script:TextDiagnostic = $null
  $script:TargetDiagnostic = $null
  $script:AltTapSkipped = $false
  $script:AllowDocumentText = $false
  $script:RestoredFocusTarget = $null
  $script:DiagnosticPoint = $null
  $script:NamedCandidates = $null
  $script:NamedScanTruncated = $false
  $script:SnapScanTruncated = $false
  $target = $null
  $previousDpiContext = [IntPtr]::Zero
  try {
  $previousDpiContext = [WhaleWin32]::SetThreadDpiAwarenessContext([IntPtr](-4))
  if ($previousDpiContext -eq [IntPtr]::Zero) { throw 'dpi_context_unavailable' }
  $target = Get-TargetWindow

  if ($Mode -eq 'focus') {
    $script:RestoredFocusTarget = $null
    if (-not $ActionBase64) { throw 'target_geometry_missing' }
    $focusGeometry = Decode-Base64Text $ActionBase64 | ConvertFrom-Json
    Assert-ExpectedRect $target $focusGeometry.expectedWindowRect $focusGeometry.expectedClientRect ([int]$focusGeometry.expectedDpi) $false
    if ($focusGeometry.PSObject.Properties.Name -contains 'expectedFocusTarget') { Assert-FocusRestoreDeadline $focusGeometry.expiresAtMs }
    # Foreground fallback, the same one desktop/windows-app-host.ps1 takes on its activation
    # path: a process that does not own the foreground is refused SetForegroundWindow, and one
    # ALT tap - key down plus key up, no character and no pointer event - marks this helper as
    # an input owner so the single retry is granted. The caps and the counters live here, so
    # every request starts from zero and a resident server request can never inherit the
    # budget of the request before it.
    $altTapKey = 0x12
    $altTapKeyUp = 0x2
    $altTapMax = 1
    $maxSetAttempts = 2
    $altTapWaitMs = 250
    $activatedBy='setforeground'; $setTries=0; $altTap=0
    $altTapSkipped=$false
    while ($setTries -lt $maxSetAttempts) {
      $setOk=[WhaleWin32]::SetForegroundWindow($target.handle); $setTries++
      [WhaleWin32]::Sleep(150)
      # Both signals have to say no before a tap. The return value alone is advisory - it is
      # documented to report failure even when it did raise the window - and the foreground
      # check alone cannot tell a refused call from a window that lost the foreground again.
      if ($setOk -or [WhaleWin32]::ForegroundIs($target.handle)) { break }
      if ($setTries -ge $maxSetAttempts -or $altTap -ge $altTapMax) { break }
      # A key held right now would be swallowed by the tap, so the fallback stands aside: no tap,
      # no wait, and the refusal below is the one it would have reached anyway. A native surface
      # that cannot answer counts as nothing held - this guard only ever withholds a tap.
      $keysDown=$false
      if ([WhaleWin32].GetMethod('AnyKeyDown')) { $keysDown=[WhaleWin32]::AnyKeyDown() }
      if ($keysDown) { $script:AltTapSkipped=$true; break }
      [WhaleWin32]::keybd_event([byte]$altTapKey,0,[uint32]0,[UIntPtr]::Zero)
      [WhaleWin32]::keybd_event([byte]$altTapKey,0,[uint32]$altTapKeyUp,[UIntPtr]::Zero)
      $altTap++
      # The settle above already spent 150 of the tap wait, so the retry still lands one
      # $altTapWaitMs after the refused call, not one settle plus one more full wait.
      [WhaleWin32]::Sleep($altTapWaitMs - 150)
    }
    if (-not [WhaleWin32]::ForegroundIs($target.handle)) { throw 'target_focus_denied' }
    if ($altTap -gt 0) { $activatedBy='alt-tap' }
    $focusRestored=$false
    if ($focusGeometry.PSObject.Properties.Name -contains 'expectedFocusTarget') {
      if ($focusGeometry.lease) { Assert-WindowLease $target $focusGeometry.lease }
      # The payload, not this side, knows whether the caller bound the restore to a field
      # context; when it did and none was collected, the check fails closed instead of
      # passing as an absent one.
      $fieldContextRequired = (($focusGeometry.PSObject.Properties.Name -contains 'expectedFieldContextRequired') -and ($focusGeometry.expectedFieldContextRequired -eq $true))
      Restore-ConfirmedTextFocus $target $focusGeometry.expectedFocusTarget $focusGeometry.expiresAtMs -ContextRequired:$fieldContextRequired
      Assert-ExpectedRect $target $focusGeometry.expectedWindowRect $focusGeometry.expectedClientRect ([int]$focusGeometry.expectedDpi)
      if ($focusGeometry.lease) { Assert-WindowLease $target $focusGeometry.lease }
      $focusRestored=$true
    }
    Write-Result @{ ok=$true; foreground=$true; focusRestored=$focusRestored; restoredFocusTarget=$script:RestoredFocusTarget; textDiagnostic=$script:TextDiagnostic; targetDiagnostic=$script:TargetDiagnostic; activatedBy=$activatedBy; setTries=$setTries; altTap=$altTap }
    return
  }

  if ($Mode -eq 'inspect') {
    $windowRect = [WhaleWin32]::WindowRect($target.handle)
    $clientRect = [WhaleWin32]::ClientScreenRect($target.handle)
    $dpi = [WhaleWin32]::GetDpiForWindow($target.handle)
    if ($dpi -lt 48 -or $dpi -gt 768) { throw 'target_dpi_unavailable' }
    Write-Result @{
      ok=$true; titleBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($target.title));
      processId=$target.pid; windowRect=(Rect-Object $windowRect); clientRect=(Rect-Object $clientRect);
      dpi=[int]$dpi; display=(Get-DisplayInfo $target); foreground=[WhaleWin32]::ForegroundIs($target.handle)
    }
    return
  }

  if ($Mode -eq 'capture') {
    Write-Result (Invoke-CaptureWindowFrame $target)
    return
  }

  if ($Mode -eq 'stray') {
    Write-Result (Close-TransientStrayWindow $target)
    return
  }
  if ($Mode -eq 'search') {
    if (-not $ActionBase64) { throw 'action_invalid' }
    $searchJson = Decode-Base64Text $ActionBase64
    $searchAction = $searchJson | ConvertFrom-Json
    if ($searchAction.PSObject.Properties.Name -contains 'lease') { Assert-WindowLease $target $searchAction.lease }
    Assert-ExpectedRect $target $searchAction.expectedWindowRect $searchAction.expectedClientRect ([int]$searchAction.expectedDpi)
    $searchType = [string]$searchAction.type
    if ($searchType -notin @('query', 'dismiss')) { throw 'search_action_invalid' }
    $searchElement = Find-UiaSearchFieldElement $target
    if (-not $searchElement) {
      Write-Result @{ ok=$false; status='search_field_missing'; error='search_field_missing' }
      return
    }
    $searchInfo = Get-UiaElementInfo $searchElement
    if ($searchType -eq 'dismiss') {
      [void]$searchElement.SetFocus()
      [WhaleWin32]::Sleep(80)
      [WhaleWin32]::SendVirtualKey([uint16]0x1B, $false)
      [WhaleWin32]::SendVirtualKey([uint16]0x1B, $true)
      Write-Result @{ ok=$true; status='search_dismissed' }
      return
    }
    $searchQuery = [string]$searchAction.text
    if ([string]::IsNullOrWhiteSpace($searchQuery) -or $searchQuery.Length -gt 80 -or $searchQuery -match '[\x00-\x1F\x7F]') { throw 'search_query_invalid' }
    $searchContext = Get-UiaFieldContext $searchElement
    if (-not $searchContext -or [string]$searchContext.role -ne 'search_query' -or $searchContext.sensitive -ne $false -or $searchContext.uniqueEdit -ne $true) {
      Write-Result @{ ok=$false; status='search_field_not_safe'; error='search_field_not_safe' }
      return
    }
    [void]$searchElement.SetFocus()
    [WhaleWin32]::Sleep(120)
    $searchWrite = @{
      expectedTargets = @($searchInfo)
      confirmedFocusExpiresAtMs = [double]$searchAction.expiresAtMs
      expectedWindowRect = $searchAction.expectedWindowRect
      expectedClientRect = $searchAction.expectedClientRect
      expectedDpi = $searchAction.expectedDpi
    }
    try {
      Set-UiaConfirmedValue $target $searchWrite $searchInfo $searchQuery ([ref]$inputStarted)
    } catch {
      if ([string]$_.Exception.Message -ne 'native_value_unavailable') { throw }
      if (-not [WhaleWin32]::ForegroundIs($target.handle) -or -not [WhaleWin32]::FocusIsWithin($target.handle)) { throw 'target_focus_changed' }
      # SendUnicode emits packet by packet and throws between packets on a focus change,
      # so characters may already be in the field from here on: report an input attempt
      # instead of 'rejected', which would let the caller resend and duplicate the text.
      $inputStarted = $true
      [WhaleWin32]::InputMarker = [IntPtr]$InputMarker
      [WhaleWin32]::SendUnicode($searchQuery)
      [WhaleWin32]::Sleep(150)
    }
    Write-Result @{ ok=$true; status='search_query_typed' }
    return
  }
  if ($Mode -eq 'hitTest') {
    if (-not $ActionBase64) { throw 'target_geometry_missing' }
    $hitGeometry = Decode-Base64Text $ActionBase64 | ConvertFrom-Json
    Assert-ExpectedRect $target $hitGeometry.expectedWindowRect $hitGeometry.expectedClientRect ([int]$hitGeometry.expectedDpi)
    # A ref-aimed request names a control; re-measure it here, before the ownership, foreground,
    # obscuring and safety checks judge the point. The caller's x/y came from an older frame and
    # is only what those checks would have judged if this lookup were skipped.
    $refAimed = $false
    if ($hitGeometry.PSObject.Properties.Name -contains 'refRuntimeId') {
      $refRuntimeId = ConvertTo-UiaRefRuntimeId $hitGeometry.refRuntimeId
      $refControlType = ''
      if ($hitGeometry.PSObject.Properties.Name -contains 'refControlType') { $refControlType = [string]$hitGeometry.refControlType }
      if ($null -eq $refRuntimeId) {
        $script:RefScanState = 'invalid_runtime_id'
        $refHit = $null
      } else {
        $refHit = Find-UiaRefTarget $target.pid $refRuntimeId $refControlType $target.handle
      }
      if (-not $refHit) {
        # Named so the caller can tell the user the ref no longer holds: nothing was aimed at
        # and nothing was sent, so this is a refundable refusal like any other miss.
        $miss = @{ ok = $false; status = 'ref_target_missing'; error = 'ref_target_missing'; refScan = [string]$script:RefScanState }
        if ($script:RefFoundControlType) { $miss.foundControlType = [string]$script:RefFoundControlType }
        Write-Result $miss
        return
      }
      $X = [int]($refHit.rect.Left + $refHit.rect.Width / 2)
      $Y = [int]($refHit.rect.Top + $refHit.rect.Height / 2)
      $refAimed = $true
    }
    # A named lookup overwrites the caller's point with the found control's centre. Flag it so the
    # answer reports the point this request really proved instead of the caller's own guess.
    $namedAimed = $false
    # Resolve by visible label when the caller names one: model coordinates miss list rows,
    # and the label is what the user actually sees. The point is then re-tested like any
    # other, so a named row still has to pass every ownership and content check below.
    if ($hitGeometry.PSObject.Properties.Name -contains 'namedText') {
      $namedText = [string]$hitGeometry.namedText
      if ([string]::IsNullOrWhiteSpace($namedText) -or $namedText.Length -gt 80) { throw 'named_target_invalid' }
      # Two reads: a label that resolves to several controls is often the window mid-repaint
      # (a search panel opening, a row re-exposed after a keystroke). A second look costs one
      # scan and sends no input, while a false "ambiguous" costs the caller a whole step, so
      # look once more before refusing.
      $named = @()
      $namedAttempts = 2
      $namedAttempt = 0
      while ($namedAttempt -lt $namedAttempts) {
        $namedAttempt++
        $named = @(Find-UiaNamedTarget $target.pid $namedText $target.handle)
        if ($named.Count -eq 0) { throw 'named_target_missing' }
        # A walk that stopped on its node budget saw only part of the window. An exact title
        # line is still that row's own evidence (truncation can only add looser matches), but a
        # single "label contains" hit may have a better candidate one node away, so it is
        # reported as ambiguous instead of being clicked as a false unique match.
        $namedTruncatedLoose = ($script:NamedScanTruncated -eq $true -and @($named | Where-Object { $_.exact -ne $true }).Count -gt 0)
        if (-not ($named.Count -gt 1 -or $namedTruncatedLoose)) { $namedAttempt = $namedAttempts }
        elseif ($namedAttempt -lt $namedAttempts) { Start-Sleep -Milliseconds 350 }
      }
      if ($named.Count -gt 1 -or $namedTruncatedLoose) {
        # Report what actually carries the name, so the caller can pick one by its own time
        # and point instead of guessing. Screen coordinates of visible controls only.
        $script:NamedCandidates = @($named | Select-Object -First 5 | ForEach-Object {
          $candidateRect = $_.rect
          $candidateTitle = Get-UiaLabelTitle ([string]$_.element.Current.Name)
          @{
            label = $candidateTitle.Substring(0, [Math]::Min(24, $candidateTitle.Length))
            controlType = [string]$_.element.Current.ControlType.ProgrammaticName
            x = [int]($candidateRect.X + $candidateRect.Width / 2)
            y = [int]($candidateRect.Y + $candidateRect.Height / 2)
          }
        })
        throw 'named_target_ambiguous'
      }
      $X = [int]($named[0].rect.Left + $named[0].rect.Width / 2)
      $Y = [int]($named[0].rect.Top + $named[0].rect.Height / 2)
      $namedAimed = $true
    }
    if ($X -lt -32768 -or $X -gt 32767 -or $Y -lt -32768 -or $Y -gt 32767) { throw 'point_out_of_range' }
    if (-not [WhaleWin32]::ForegroundIs($target.handle)) { throw 'target_not_foreground' }
    if (-not [WhaleWin32]::PointInClient($target.handle, $X, $Y)) { throw 'point_outside_client' }
    if (-not [WhaleWin32]::PointBelongsTo($target.handle, $X, $Y)) {
      # This branch is the first UIA use in a one-shot process: every other load in this file
      # sits inside a helper called later, so load the assemblies before the reads below.
      Add-Type -AssemblyName UIAutomationClient
      Add-Type -AssemblyName UIAutomationTypes
      Add-Type -AssemblyName WindowsBase
      # The application's own popup may cover the point. Offer the field near it and let
      # the caller re-test that point; anything else keeps the previous refusal.
      $ownPopupHere = $false
      try { $ownPopupHere = [WhaleWin32]::PointInOwnPopup($target.handle, $X, $Y) } catch { $ownPopupHere = $false }
      # Snapping to a nearby field only makes sense inside a popup of our own; a plain
      # row is decided by the click gate, which judges the element drawn at the pixel.
      if ($ownPopupHere) {
        $windowElement = [System.Windows.Automation.AutomationElement]::FromHandle($target.handle)
        $ownPopupSnap = Get-UiaSnapEditInWindow $windowElement $X $Y
        if ($ownPopupSnap) {
          Write-Result @{ ok=$true; obscuredByOwnPopup=$true; snapPoint=$ownPopupSnap; snapScan=(Get-UiaSnapScanState) }
          return
        }
      }
      $popupReason = ''
      try { $popupReason = [string](Get-OwnPopupClickReason $target $X $Y) } catch { $popupReason = 'element_error' }
      if ($popupReason -eq '') {
        $popupElement=[System.Windows.Automation.AutomationElement]::FromPoint([System.Windows.Point]::new([double]$X,[double]$Y))
        Write-Result (@{ ok=$true; ownPopupClick=$true } + (Get-UiaElementInfo $popupElement))
        return
      }
      $covering = ''
      try { $covering = [WhaleWin32]::CoveringProcessName($target.handle, $X, $Y) } catch { $covering = '' }
      $ownPopup = $ownPopupHere
      $popupUnsafe=$true
      Write-Result @{ ok=$false; status='point_obscured'; error='point_obscured'
        obscuredBy=([string]$covering); ownPopup=$ownPopup; popupUnsafe=$popupUnsafe; popupReason=$popupReason }
      return
    }
    $info = Get-UiaPointInfo $X $Y
    if ($info.processId -and $info.processId -ne $target.pid) { throw 'point_obscured' }
    $result = @{ ok=$true } + $info
    if ($namedAimed) { $result.namedPoint = @{ x = $X; y = $Y } }
    if ($refAimed) { $result.refAnchored = @{ x = $X; y = $Y } }
    try {
      $hitElement = [System.Windows.Automation.AutomationElement]::FromPoint([System.Windows.Point]::new([double]$X, [double]$Y))
      $snap = Get-UiaSnapEditPoint $hitElement $X $Y
    } catch { $snap = $null }
    if ($snap) { $result.snapPoint = $snap; $result.snapScan = (Get-UiaSnapScanState) }
    Write-Result $result
    return
  }

  if ($Mode -eq 'focusTest') {
    if (-not [WhaleWin32]::ForegroundIs($target.handle) -or -not [WhaleWin32]::FocusIsWithin($target.handle)) { throw 'target_focus_changed' }
    $info = Get-UiaFocusInfo
    if ($info.processId -ne $target.pid) { throw 'focused_element_changed' }
    Write-Result (@{ ok=$true } + $info)
    return
  }

  if (-not $ActionBase64) { throw 'action_invalid' }
  [WhaleWin32]::InputMarker = [IntPtr]$InputMarker
  $actionJson = Decode-Base64Text $ActionBase64
  $action = $actionJson | ConvertFrom-Json
  if ($action.PSObject.Properties.Name -contains 'lease') { Assert-WindowLease $target $action.lease }
  Assert-ExpectedRect $target $action.expectedWindowRect $action.expectedClientRect ([int]$action.expectedDpi)
  $type = [string]$action.type
  if ($action.PSObject.Properties.Name -contains 'useConfirmedFocus' -and
      ($action.useConfirmedFocus -isnot [bool] -or $action.useConfirmedFocus -ne $true -or $type -ne 'type_text' -or
       $action.PSObject.Properties.Name -notcontains 'expectedTargets' -or @($action.expectedTargets).Count -ne 1)) { throw 'confirmation_target_invalid' }
  if ($action.PSObject.Properties.Name -contains 'useValuePattern' -and
      ($action.useValuePattern -isnot [bool] -or $action.useValuePattern -ne $true -or $type -ne 'type_text' -or
       $action.useConfirmedFocus -ne $true -or @($action.expectedTargets).Count -ne 1)) { throw 'confirmation_target_invalid' }
  if ($action.ordinaryFieldScope -and ($type -notin @('click','type_text','hotkey') -or
      $action.PSObject.Properties.Name -notcontains 'expectedTargets' -or @($action.expectedTargets).Count -ne 1)) { throw 'confirmation_target_invalid' }
  if ($action.PSObject.Properties.Name -contains 'expectedTargets') {
    # Capture the complete if-expression as an array. Arrays returned INSIDE an
    # if-branch are pipeline-enumerated; on Windows PowerShell 5.1 a lone JSON
    # point becomes PSCustomObject with Count=$null and falsely fails 1 == 1.
    $confirmedPoints = @(if ($type -eq 'drag') { $action.start; $action.end } else { $action.point })
    $expectedTargets = @($action.expectedTargets)
    if ($type -eq 'hotkey') {
      if ($expectedTargets.Count -ne 1) { throw 'confirmation_target_invalid' }
      Assert-ConfirmedTarget (Get-UiaFocusInfo) $expectedTargets[0] 'focus'
      if ($action.ordinaryFieldScope) { Assert-OrdinaryFieldScope (Get-UiaFocusInfo) $action.ordinaryFieldScope }
    } elseif ($type -eq 'type_text' -and $action.useConfirmedFocus -eq $true) {
      Assert-FocusRestoreDeadline $action.confirmedFocusExpiresAtMs
      Assert-ConfirmedTarget (Get-UiaFocusInfo) $expectedTargets[0] 'focus'
      if ($action.ordinaryFieldScope) { Assert-OrdinaryFieldScope (Get-UiaFocusInfo) $action.ordinaryFieldScope }
    } else {
      if ($expectedTargets.Count -ne $confirmedPoints.Count) { throw 'confirmation_target_invalid' }
      for ($targetIndex=0; $targetIndex -lt $confirmedPoints.Count; $targetIndex++) {
        $confirmedPoint = $confirmedPoints[$targetIndex]
        Assert-SafePoint $target ([int]$confirmedPoint.x) ([int]$confirmedPoint.y) -AllowOwnPopup:($action.ownPopupClick -eq $true)
        $confirmedInfo=Get-UiaPointInfo ([int]$confirmedPoint.x) ([int]$confirmedPoint.y)
        Assert-ConfirmedTarget $confirmedInfo $expectedTargets[$targetIndex]
        if ($action.ordinaryFieldScope) { Assert-OrdinaryFieldScope $confirmedInfo $action.ordinaryFieldScope }
      }
    }
  }
  if ($type -in @('click','double_click','scroll','drag')) {
    $points = @()
    if ($type -eq 'drag') {
      $points = @($action.start, $action.end)
    } else {
      $points = @($action.point)
    }
    # A scroll is the one non-destructive input. When the target application own popup covers the
    # point the wheel still lands inside that same application - the popup gate below refuses any
    # pixel whose owning process is not the bound one - so a scroll may be proved with the very
    # gate a single left click already uses. ownPopupScroll is scroll-only and absent by default,
    # so no other caller and no other gesture widens by accident.
    foreach ($point in $points) { Assert-SafePoint $target ([int]$point.x) ([int]$point.y) -AllowOwnPopup:($action.ownPopupClick -eq $true -or ($type -eq 'scroll' -and $action.ownPopupScroll -eq $true)) }
  }

  if ($type -eq 'click') {
    [WhaleWin32]::MovePointer([int]$action.point.x, [int]$action.point.y)
    Assert-SafePoint $target ([int]$action.point.x) ([int]$action.point.y) -AllowOwnPopup:($action.ownPopupClick -eq $true)
    $inputStarted = $true
    try { [WhaleWin32]::SendMouse(0x0002, 0) }
    finally { [WhaleWin32]::SendMouse(0x0004, 0) }
  } elseif ($type -eq 'double_click') {
    [WhaleWin32]::MovePointer([int]$action.point.x, [int]$action.point.y)
    # Own-popup clicks are only admitted when the host proved the confirmed point was
    # our own popup; the gesture never widens that.
    Assert-SafePoint $target ([int]$action.point.x) ([int]$action.point.y) -AllowOwnPopup:($action.ownPopupClick -eq $true)
    $inputStarted = $true
    for ($i=0; $i -lt 2; $i++) {
      try { [WhaleWin32]::SendMouse(0x0002, 0) }
      finally { [WhaleWin32]::SendMouse(0x0004, 0) }
      if ($i -eq 0) { [WhaleWin32]::Sleep(80) }
    }
  } elseif ($type -eq 'scroll') {
    $notches = [int]$action.notches
    if ($notches -lt 1 -or $notches -gt 5 -or [string]$action.direction -notin @('up','down')) { throw 'scroll_amount_invalid' }
    $delta = $notches * 120 * $(if ([string]$action.direction -eq 'up') { 1 } else { -1 })
    [WhaleWin32]::MovePointer([int]$action.point.x, [int]$action.point.y)
    # The host proves a popup pixel for a scroll exactly as it does for a single left click; the
    # foreground window and the client rectangle are still asserted first, and a wheel changes
    # nothing, so this relaxation covers scroll alone.
    Assert-SafePoint $target ([int]$action.point.x) ([int]$action.point.y) -AllowOwnPopup:($action.ownPopupClick -eq $true -or $action.ownPopupScroll -eq $true)
    $inputStarted = $true
    [WhaleWin32]::SendWheel([int]$delta)
  } elseif ($type -eq 'drag') {
    $duration = [int]$action.durationMs
    if ($duration -lt 100 -or $duration -gt 1500) { throw 'drag_duration_invalid' }
    $start = $action.start; $end = $action.end
    [WhaleWin32]::MovePointer([int]$start.x, [int]$start.y)
    Assert-SafePoint $target ([int]$start.x) ([int]$start.y)
    $inputStarted = $true
    try {
      [WhaleWin32]::SendMouse(0x0002, 0)
      $segments = [Math]::Max(2, [Math]::Min(30, [int][Math]::Ceiling($duration / 50)))
      for ($i=1; $i -le $segments; $i++) {
        $ratio = $i / $segments
        $x = [int][Math]::Round([int]$start.x + ([int]$end.x - [int]$start.x) * $ratio)
        $y = [int][Math]::Round([int]$start.y + ([int]$end.y - [int]$start.y) * $ratio)
        Assert-SafePoint $target $x $y
        [WhaleWin32]::MovePointer($x, $y)
        [WhaleWin32]::Sleep([Math]::Max(1, [int]($duration / $segments)))
      }
    } finally { [WhaleWin32]::SendMouse(0x0004, 0) }
  } elseif ($type -eq 'type_text') {
    $text = [string]$action.text
    $approvedTextTarget = $null
    if ($action.PSObject.Properties.Name -contains 'allowUnlabelledText' -and
        $action.allowUnlabelledText -is [bool] -and $action.allowUnlabelledText -eq $true -and
        $action.PSObject.Properties.Name -contains 'expectedTargets' -and @($action.expectedTargets).Count -eq 1) {
      $approvedTextTarget = @($action.expectedTargets)[0]
    }
    # The host mints this for one computer_type_text with an any/draft purpose only; the action
    # field is the transport, never the permission. A real boolean is required, so a forged
    # string 'true' in the JSON cannot open the Document/RichEdit gate.
    if ($action.allowDocumentText -is [bool] -and $action.allowDocumentText -eq $true) {
      $script:AllowDocumentText = $true
    }
    if ([string]::IsNullOrWhiteSpace($text) -or $text.Length -gt 280 -or $text -match '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]') { throw 'text_invalid' }
    if ($action.useValuePattern -eq $true) {
      Set-UiaConfirmedValue $target $action $approvedTextTarget $text ([ref]$inputStarted)
      Write-Result @{ ok=$true; status='input_sent'; type=$type; textMethod='uia_value' }
      return
    }
    if ($action.useConfirmedFocus -eq $true) {
      Assert-FocusRestoreDeadline $action.confirmedFocusExpiresAtMs
      $expected=@($action.expectedTargets)[0]
      $focusedPoint=Get-UiaFocusedTextPoint
      Assert-ConfirmedTarget $focusedPoint.info $expected 'focus'
      Assert-SafeTextField $focusedPoint.info $target 'focus' $approvedTextTarget
      Assert-SafePoint $target $focusedPoint.point.x $focusedPoint.point.y
      Assert-ExpectedRect $target $action.expectedWindowRect $action.expectedClientRect ([int]$action.expectedDpi)
      if (-not [WhaleWin32]::FocusIsWithin($target.handle)) { throw 'target_focus_changed' }
      $focused=Get-UiaFocusInfo
      Assert-ConfirmedTarget $focused $expected 'focus'
      Assert-SafeTextField $focused $target 'focus' $approvedTextTarget
      if ($action.ordinaryFieldScope) { Assert-OrdinaryFieldScope $focused $action.ordinaryFieldScope }
      Assert-FocusRestoreDeadline $action.confirmedFocusExpiresAtMs
      $inputStarted=$true
      [WhaleWin32]::SendUnicode($text)
    } else {
    Assert-SafePoint $target ([int]$action.point.x) ([int]$action.point.y)
    $info = Get-UiaPointInfo ([int]$action.point.x) ([int]$action.point.y)
    Assert-SafeTextField $info $target 'point' $approvedTextTarget
    if (-not [WhaleWin32]::FocusIsWithin($target.handle)) { $script:TextDiagnostic.reason='focus_not_in_window'; throw 'text_target_not_safe' }
    if ([string]::IsNullOrWhiteSpace($text) -or $text.Length -gt 280 -or $text -match '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]') { throw 'text_invalid' }
    [WhaleWin32]::MovePointer([int]$action.point.x, [int]$action.point.y)
    Assert-SafePoint $target ([int]$action.point.x) ([int]$action.point.y)
    $inputStarted = $true
    try { [WhaleWin32]::SendMouse(0x0002, 0) }
    finally { [WhaleWin32]::SendMouse(0x0004, 0) }
    # A mouse click can replace the field or change keyboard focus. No characters
    # are emitted until the new focus matches the original safe field identity.
    Assert-ExpectedRect $target $action.expectedWindowRect $action.expectedClientRect ([int]$action.expectedDpi)
    if (-not [WhaleWin32]::ForegroundIs($target.handle) -or -not [WhaleWin32]::FocusIsWithin($target.handle)) { throw 'target_focus_changed' }
    $focused = Get-UiaFocusInfo
    Assert-SafeTextField $focused $target 'focus' $approvedTextTarget
    Assert-ConfirmedTarget $focused $info 'focus'
    if ($action.ordinaryFieldScope) { Assert-OrdinaryFieldScope $focused $action.ordinaryFieldScope }
    [WhaleWin32]::SendUnicode($text)
    }
  } elseif ($type -eq 'hotkey') {
    $combo = ([string]$action.combo).ToUpperInvariant()
    $allowed = @('TAB','SHIFT+TAB','UP','DOWN','LEFT','RIGHT','HOME','END','PAGEUP','PAGEDOWN','ESC','CTRL+A','CTRL+Z','CTRL+Y','CTRL+F','CTRL+C','CTRL+V','ALT+LEFT','ALT+RIGHT','ENTER','CTRL+ENTER','CTRL+S','DELETE')
    if ($combo -notin $allowed) { throw 'hotkey_not_allowed' }
    if (-not [WhaleWin32]::ForegroundIs($target.handle) -or -not [WhaleWin32]::FocusIsWithin($target.handle)) { throw 'target_focus_changed' }
    if ($action.ordinaryFieldScope -and $combo -eq 'ENTER' -and $action.ordinaryFieldScope.role -eq 'search_query' -and
        (Get-UiaFocusInfo).fieldContext.role -cne 'search_query') { throw 'field_scope_changed' }
    if ($combo -eq 'DELETE') {
      # Delete is an editing exception inside a verified writable field, never a
      # global key: without that proof the gesture is refused before any key.
      if (-not $action.ordinaryFieldScope -or @($action.expectedTargets).Count -ne 1) { throw 'confirmation_target_invalid' }
      # An editing exception, never a global Delete grant. Recheck immediately
      # before key delivery as focus may have left the approved writable Edit.
      $deleteFocus = Get-UiaFocusInfo
      Assert-ConfirmedTarget $deleteFocus $expectedTargets[0] 'focus'
      Assert-SafeTextField $deleteFocus $target 'focus' $expectedTargets[0]
      Assert-OrdinaryFieldScope $deleteFocus $action.ordinaryFieldScope
    }
    $map = @{ TAB=0x09; UP=0x26; DOWN=0x28; LEFT=0x25; RIGHT=0x27; HOME=0x24; END=0x23; PAGEUP=0x21; PAGEDOWN=0x22; ESC=0x1B; ENTER=0x0D; DELETE=0x2E; A=0x41; Z=0x5A; Y=0x59; F=0x46; C=0x43; V=0x56; S=0x53; CTRL=0x11; ALT=0x12; SHIFT=0x10 }
    $parts = $combo.Split('+')
    $key = $parts[$parts.Length-1]
    $modifiers = if ($parts.Length -gt 1) { $parts[0..($parts.Length-2)] } else { @() }
    $inputStarted = $true
    $pressedModifiers = [System.Collections.Generic.List[string]]::new()
    $keyDown = $false
    try {
      foreach ($modifier in $modifiers) {
        [WhaleWin32]::SendVirtualKey([uint16]$map[$modifier], $false)
        $pressedModifiers.Add($modifier)
      }
      [WhaleWin32]::SendVirtualKey([uint16]$map[$key], $false)
      $keyDown = $true
      [WhaleWin32]::SendVirtualKey([uint16]$map[$key], $true)
      $keyDown = $false
    }
    finally {
      if ($keyDown) { [WhaleWin32]::SendVirtualKey([uint16]$map[$key], $true) }
      for ($i=$pressedModifiers.Count-1; $i -ge 0; $i--) {
        [WhaleWin32]::SendVirtualKey([uint16]$map[$pressedModifiers[$i]], $true)
      }
    }
  } else { throw 'action_not_allowed' }

  Write-Result @{ ok=$true; status='input_sent'; type=$type }
  return
} catch {
  $message = [string]$_.Exception.Message
  # Anonymous geometry evidence for the diagnosis channel. Numbers and booleans only:
  # no titles, no handles, no process ids, no paths, no text and no screenshot data.
  # It never changes a verdict - the status code below is still the whole decision -
  # and it is best-effort, so any failure here leaves the response exactly as before.
  $geometry = $null
  try {
    if ($null -ne $target -and $target.handle -ne [IntPtr]::Zero -and [WhaleWin32]::IsWindow($target.handle)) {
      $wr = Rect-Object ([WhaleWin32]::WindowRect($target.handle))
      $cr = Rect-Object ([WhaleWin32]::ClientScreenRect($target.handle))
      $mr = Rect-Object ([WhaleWin32]::MonitorRect($target.handle).rcMonitor)
      $geometry = @{
        windowRect = $wr; clientRect = $cr; monitorRect = $mr
        dpi = [int][WhaleWin32]::GetDpiForWindow($target.handle)
        requestedX = [int]$(if ($script:DiagnosticPoint) { $script:DiagnosticPoint.x } elseif ($Mode -eq 'execute' -and $action.point) { $action.point.x } else { $X })
        requestedY = [int]$(if ($script:DiagnosticPoint) { $script:DiagnosticPoint.y } elseif ($Mode -eq 'execute' -and $action.point) { $action.point.y } else { $Y })
        foreground = [bool][WhaleWin32]::ForegroundIs($target.handle)
      }
      $geometry.pointInWindow = [bool]($geometry.requestedX -ge $wr.x -and $geometry.requestedX -lt ($wr.x + $wr.width) -and $geometry.requestedY -ge $wr.y -and $geometry.requestedY -lt ($wr.y + $wr.height))
      $geometry.pointInClient = [bool][WhaleWin32]::PointInClient($target.handle, $geometry.requestedX, $geometry.requestedY)
    }
  } catch { $geometry = $null }
  Write-Result @{ ok=$false; status=$(if ($inputStarted) { 'uncertain' } else { 'rejected' }); uncertain=$inputStarted; error=$message; geometry=$geometry; namedCandidates=$script:NamedCandidates; namedScan=$script:NamedScanState; namedScanTruncated=$script:NamedScanTruncated; namedScanErrors=$script:NamedScanErrors; textDiagnostic=$script:TextDiagnostic; targetDiagnostic=$script:TargetDiagnostic }
  return
} finally {
  if ($previousDpiContext -ne [IntPtr]::Zero) {
    [void][WhaleWin32]::SetThreadDpiAwarenessContext($previousDpiContext)
  }
}
}

# Resident server mode: one process serves many requests over stdin/stdout line JSON,
# removing the per-request PowerShell cold start (~0.6-1.5s each). The per-request
# security contract is unchanged: every request re-reads handle/pid/title/geometry/
# foreground and re-runs the full assertion chain inside Invoke-SingleRequest.
if ($Mode -eq 'server') {
  $script:ServerCapture = $true
  [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
  $previousDpiContext = [WhaleWin32]::SetThreadDpiAwarenessContext([IntPtr](-4))
  if ($previousDpiContext -eq [IntPtr]::Zero) {
    Write-ServerResult @{ id = 0; ready = $false; status = 'dpi_context_unavailable' }
    exit 1
  }
  # Startup handshake. Nothing below is read until this line is out, so a helper that
  # never said ready cannot have executed a single request: the host may call that
  # zero input instead of guessing whether a keystroke landed.
  Write-ServerResult @{ id = 0; ready = $true; status = 'ready' }
  $served = 0
  try {
    while ($true) {
      $line = [Console]::In.ReadLine()
      if ($null -eq $line) { break }
      $line = $line.Trim()
      if (-not $line) { continue }
      if ($line -eq 'exit') { break }
      $requestId = $null
      $req = $null
      try {
        $req = $line | ConvertFrom-Json
        $requestId = [int]$req.id
        $Mode = [string]$req.mode
        if ($Mode -notin @('inspect', 'capture', 'hitTest', 'focus', 'focusTest', 'execute', 'search')) { throw 'mode_not_allowed' }
        $WindowHandle = [string]$req.windowHandle
        $ExpectedProcessId = [int]$req.expectedProcessId
        $ExpectedTitleBase64 = [string]$req.expectedTitleBase64
        $ActionBase64 = [string]$req.actionBase64
        $CapturePath = [string]$req.capturePath
        $InputMarker = [int]$req.inputMarker
        $X = if ($null -ne $req.x) { [int]$req.x } else { -1 }
        $Y = if ($null -ne $req.y) { [int]$req.y } else { -1 }
        $script:ServerResponse = $null
        $result = Invoke-SingleRequest
        Write-ServerResult @{ id = $requestId; result = $(if ($null -ne $script:ServerResponse) { $script:ServerResponse } else { @{ ok = $false; status = 'server_error'; error = 'no_response' } }) }
      } catch {
        $status = [string]$_.Exception.Message
        if ($status -notmatch '^[a-z_][a-z0-9_]{2,60}$') { $status = 'server_error' }
        Write-ServerResult @{ id = $requestId; result = @{ ok = $false; status = $status; error = $status } }
      }
      $served += 1
      # Bound UIA COM accumulation in a long-lived session: retire the worker after a
      # healthy number of requests so the host restarts it with a fresh process.
      if ($served -ge 400) { break }
    }
  } finally {
    if ($previousDpiContext -ne [IntPtr]::Zero) {
      [void][WhaleWin32]::SetThreadDpiAwarenessContext($previousDpiContext)
    }
  }
  exit 0
}

Invoke-SingleRequest
