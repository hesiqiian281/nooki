'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { fieldSensitivePattern } = require('./windows-input-fixture');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { sliceAfterAnchor, sliceBetween } = require('../scripts/test-slice.cjs');

// A native double is a whole script; -EncodedCommand puts it on one command line, which
// Windows caps at 32767 characters. A temp file has no such limit and keeps the here-strings.
function runNativeScript(script) {
  const file = path.join(os.tmpdir(), `whale-native-${process.pid}-${Math.random().toString(16).slice(2)}.ps1`);
  fs.writeFileSync(file, script, 'utf8');
  try {
    return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  } finally { fs.rmSync(file, { force: true }); }
}

test('Windows input is isolated from read-only UIA and packaged as a separate helper', () => {
  const projectRoot = path.resolve(__dirname, '..');
  const script = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
  const packageConfig = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  assert.match(script, /ValidateSet\('inspect', 'capture', 'hitTest', 'focus', 'focusTest', 'execute', 'search', 'stray', 'server'\)/);
  assert.match(script, /SetThreadDpiAwarenessContext/);
  assert.match(script, /WindowFromPoint/);
  assert.match(script, /Assert-ExpectedRect/);
  assert.match(script, /Assert-SafePoint/);
  assert.match(script, /SendInput\(1, inputs/);
  assert.match(script, /inputStarted/);
  assert.match(script, /status=\$\(if \(\$inputStarted\) \{ 'uncertain' \} else \{ 'rejected' \}\)/);
  // Window focus alone does not prove where text will land. The safe field and
  // its identity are checked again AFTER the click and before Unicode emission.
  assert.match(script, /-not \[WhaleWin32\]::FocusIsWithin\(\$target\.handle\)/);
  assert.match(script, /-cne 'ControlType\.Edit'/);
  assert.match(script, /Assert-SafeTextField \$focused \$target 'focus' \$approvedTextTarget\s+Assert-ConfirmedTarget \$focused \$info 'focus'\s+if \(\$action\.ordinaryFieldScope\) \{ Assert-OrdinaryFieldScope \$focused \$action\.ordinaryFieldScope \}\s+\[WhaleWin32\]::SendUnicode/);
  assert.match(script, /\\u5bc6\\u7801/);
  assert.doesNotMatch(script, /SendKeys|Clipboard|powershell\.exe|cmd\.exe|Process\.Start/);
  assert.doesNotMatch(script, /\$pid\s*=/i, 'PowerShell PID is a read-only automatic variable');
  assert.doesNotMatch(script, /\[ushort\]/i, 'Windows PowerShell uses uint16, not the C# ushort alias');
  assert.match(script, /RootWindow\(IntPtr hWnd\).*GetAncestor\(hWnd, 2\)/);
  assert.doesNotMatch(script, /GetAncestor\(hWnd, 3\)/, 'owned popups must not inherit target authorization');
  assert.ok(packageConfig.build.extraResources.some((item) =>
    item.from === 'desktop/windows-input.ps1' && item.to === 'desktop/windows-input.ps1'));
});

test('actual PowerShell type_text branch refuses opaque/password/changed focus using no-input native doubles', () => {
  const { spawnSync } = require('node:child_process');
  const source = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
  const safe = sliceBetween(source, 'function Get-TextFieldDiagnostic', '# Host-only proof');
  const exact = sliceBetween(source, 'function Assert-ConfirmedTarget', '# Host-only exact target');
  const branch = sliceAfterAnchor(source, "  } elseif ($type -eq 'type_text') {", "  } elseif ($type -eq 'hotkey') {");
  assert.ok(safe && exact && branch);
  const script = `
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
public static class WhaleWin32 {
 public static int MouseCalls, UnicodeCalls; public static bool LoseFocus;
 public static bool FocusIsWithin(object h) { return !(LoseFocus && MouseCalls > 0); }
 public static bool ForegroundIs(object h) { return FocusIsWithin(h); }
 public static void MovePointer(int x,int y) {}
 public static void SendMouse(int flag,int n) { MouseCalls++; }
 public static void SendUnicode(string text) { UnicodeCalls++; }
}
'@
${fieldSensitivePattern(source)}
${safe}
${exact}
function Assert-SafePoint($target,$x,$y) {}
function Assert-ExpectedRect($target,$w,$c,$dpi) { if ($script:scenario -eq 'geometry' -and [WhaleWin32]::MouseCalls -gt 0) { throw 'target_geometry_changed' } }
function Get-UiaPointInfo($x,$y) { return $script:initial }
function Get-UiaFocusInfo { return $script:focused }
function Enc($text) { return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)) }
$rows=@()
foreach ($scenario in @('safe','opaque','unavailable','password','disabled','readonly','empty-label','sensitive','different-field','lost-focus','geometry','post-password','post-disabled')) {
 [WhaleWin32]::MouseCalls=0; [WhaleWin32]::UnicodeCalls=0; [WhaleWin32]::LoseFocus=($scenario -eq 'lost-focus')
 $initial=@{ available=$true;processId=42;runtimeId=@(42,7);controlTypeBase64=(Enc 'ControlType.Edit');labelBase64=(Enc 'Message');isPassword=$false;enabled=$true;keyboardFocusable=$true;readOnly=$false }
 if ($scenario -eq 'opaque') { $initial.controlTypeBase64=Enc 'ControlType.Pane' }
 if ($scenario -eq 'unavailable') { $initial.available=$false }
 if ($scenario -eq 'password') { $initial.isPassword=$true }
 if ($scenario -eq 'disabled') { $initial.enabled=$false }
 if ($scenario -eq 'readonly') { $initial.readOnly=$true }
 if ($scenario -eq 'empty-label') { $initial.labelBase64=Enc '' }
 if ($scenario -eq 'sensitive') { $initial.labelBase64=Enc 'Account password' }
 $focused=$initial.Clone()
 if ($scenario -eq 'different-field') { $focused.runtimeId=@(42,8) }
 if ($scenario -eq 'post-password') { $focused.isPassword=$true }
 if ($scenario -eq 'post-disabled') { $focused.enabled=$false }
 $target=@{pid=42;handle='fixture'}; $action=@{text='fixture';point=@{x=10;y=20};expectedDpi=96}
 $errorName=''; try { ${branch} } catch { $errorName=$_.Exception.Message }
 $rows+=@{scenario=$scenario;mouse=[WhaleWin32]::MouseCalls;characters=[WhaleWin32]::UnicodeCalls;error=$errorName}
}
ConvertTo-Json -Compress -InputObject $rows
`;
  // -EncodedCommand puts the whole script on one command line, which Windows caps at 32767
  // characters; the three field-sensitivity tables pushed it over. -Command - reads stdin.
  const result = runNativeScript(script);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const rows = JSON.parse(result.stdout.trim());
  for (const row of rows) {
    assert.equal(row.characters, row.scenario === 'safe' ? 1 : 0, JSON.stringify(row));
    assert.equal(row.error === '', row.scenario === 'safe', JSON.stringify(row));
  }
  assert.equal(rows.find(row => row.scenario === 'opaque').mouse, 0);
  assert.equal(rows.find(row => row.scenario === 'different-field').mouse, 2);
});

test('main process permits focus verification mode but does not accept arbitrary helper modes', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  // The mode allowlist and the packaged helper path moved verbatim into the injected
  // runner module; main.js must still be the one that wires it in.
  const runner = fs.readFileSync(path.join(__dirname, 'computer-input-runner.js'), 'utf8');
  assert.match(runner, /!\['inspect', 'hitTest', 'focus', 'focusTest', 'execute', 'search'\]\.includes\(mode\)/);
  assert.match(runner, /path\.join\(process\.resourcesPath, 'desktop', 'windows-input\.ps1'\)/);
  assert.match(main, /createComputerInputRunner/);
});

test('continuous UIA carries a native foreground and geometry guard to both existing patterns', () => {
  const script = fs.readFileSync(path.join(__dirname, 'windows-uia.ps1'), 'utf8');
  // invoke / setValue 两条路径（就是下面断言的那个「两个既有 pattern」）随 UIA 族搬进
  // desktop-tool-uia.js，几何护栏的调用点断言跟着搬过去。
  const uia = fs.readFileSync(path.join(__dirname, 'desktop-tool-uia.js'), 'utf8');
  assert.match(script, /Assert-ComputerWindow\s+\$null = \$invokePattern\.Invoke\(\)/);
  assert.match(script, /Assert-ComputerWindow\s+\$null = \$valuePattern\.SetValue\(\$text\)/);
  assert.match(script, /GetForegroundWindow\(\), 2/);
  assert.match(script, /target_geometry_changed/);
  assert.match(script, /target_dpi_changed/);
  assert.match(script, /finally[\s\S]*SetThreadDpiAwarenessContext\(\$previousComputerDpiContext\)/);
  assert.equal((uia.match(/'-ExpectedGeometryBase64'/g) || []).length, 2);
  // 把窗口绑定递进这两条路径的调用点随电脑工具路由搬进了新模块，断言跟着它走。
  const router = fs.readFileSync(path.join(__dirname, 'computer-tool-router.js'), 'utf8');
  assert.match(router, /computerBinding: context\.binding/);
});

test('the request attempt flag is one variable: handed into the native writer and set before the search fallback types', () => {
  const source = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
  // One flag for the whole request. A $script: twin next to the request-scoped variable is
  // what let a completed SetValue report 'rejected' from Invoke-SingleRequest's catch.
  assert.doesNotMatch(source, /\$script:inputStarted/);
  assert.match(source, /function Set-UiaConfirmedValue\(\$target, \$action, \$approvedTextTarget, \[string\]\$text, \[ref\]\$started\)/);
  // Written before SetValue: a throw after the write is an uncertain attempt, not a rejection.
  assert.match(source, /if \(\$null -ne \$started\) \{ \$started\.Value = \$true \}\n  \$null = \$pattern\.SetValue\(\$text\)/);
  assert.equal((source.match(/Set-UiaConfirmedValue [^\n]*\(\[ref\]\$inputStarted\)/g) || []).length, 2);
  // The Unicode fallback sends packet by packet and can throw between packets, so the
  // attempt flag is raised before the first character, not after the last.
  assert.match(source, /if \(\[string\]\$_\.Exception\.Message -ne 'native_value_unavailable'\) \{ throw \}[\s\S]{0,700}?\$inputStarted = \$true\s+\[WhaleWin32\]::InputMarker[\s\S]{0,200}?SendUnicode\(\$searchQuery\)/);
});

test('the server announces ready before it reads a single request, so an early death is provably zero input', () => {
  const source = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
  // Without this handshake a helper that died on startup looks exactly like one that died
  // mid-keystroke: every pending request had to be reported as uncertain, which stopped runs
  // that had in fact sent nothing. The announcement must precede the read loop, because the
  // claim it backs is 'if ready was never seen, no request was ever read'.
  const ready = source.indexOf("Write-ServerResult @{ id = 0; ready = $true; status = 'ready' }");
  const readLoop = source.indexOf('  while ($true) {', ready > 0 ? ready : 0);
  assert.ok(ready > 0, 'the ready handshake is written');
  assert.ok(readLoop > ready, 'the ready handshake comes before the read loop');
  // The failure side of the same handshake: a DPI failure still answers id 0, never a request.
  assert.match(source, /Write-ServerResult @\{ id = 0; ready = \$false; status = 'dpi_context_unavailable' \}/);
});
test('actual click and double-click apply the same own-popup rule before any mock input', () => {
  // The production branch keeps two SafePoint checks per pointer action: the pre-flight
  // pass and the fresh one right before the press. Both must answer 'own popup' alike,
  // or a single click is admitted where a double click is refused on the same point.
  const source = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
  const { spawnSync } = require('node:child_process');
  const safePoint = sliceBetween(source, 'function Assert-SafePoint', 'function Get-DisplayInfo');
  // Two balanced slices of the production pointer path: the pre-flight pass every pointer
  // action runs, then the click / double-click press chain (closed on its own here).
  const preCheck = sliceBetween(source, "  if ($type -in @('click','double_click','scroll','drag')) {", "\n\n  if ($type -eq 'click') {");
  const press = sliceBetween(source, "  if ($type -eq 'click') {", "  } elseif ($type -eq 'scroll') {") + "  }\n";
  assert.ok(safePoint && preCheck && press);
  assert.ok(press.includes("if ($type -eq 'double_click')"));
  const script = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
public static class WhaleWin32 {
 public static int Mouse, Pointer; public static bool Belongs;
 public static bool ForegroundIs(object h) { return true; }
 public static bool PointInClient(object h,int x,int y) { return true; }
 public static bool PointBelongsTo(object h,int x,int y) { return Belongs; }
 public static void MovePointer(int x,int y) { Pointer++; }
 public static void SendMouse(int flag,int n) { Mouse++; }
 public static void Sleep(int n) {}
}
'@
${safePoint}
function Test-OwnPopupClickTarget($window,$x,$y) { return [bool]\$script:ownPopup }
${preCheck}
\$rows=@()
foreach (\$kind in @('click','double_click')) {
 foreach (\$case in @('own_popup','own_popup_unproven','foreign_window')) {
  [WhaleWin32]::Mouse=0; [WhaleWin32]::Pointer=0
  \$script:ownPopup=(\$case -ne 'foreign_window'); [WhaleWin32]::Belongs=\$false
  \$payload=@{type=\$kind;point=@{x=10;y=20};ownPopupClick=(\$case -eq 'own_popup')}
  \$action=(\$payload | ConvertTo-Json -Depth 5 -Compress | ConvertFrom-Json); \$type=[string]\$action.type
  \$target=@{pid=42;handle='fixture'}; \$inputStarted=\$false; \$errorName=''
  try { ${press} } catch { \$errorName=\$_.Exception.Message }
  \$rows+=@{kind=\$kind;case=\$case;error=\$errorName;mouse=[WhaleWin32]::Mouse}
 }
}
ConvertTo-Json -Depth 5 -Compress -InputObject \$rows
`;
  // -EncodedCommand puts the whole script on one command line, which Windows caps at 32767
  // characters. -Command - reads the same script from stdin instead.
  const result = runNativeScript(script);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const rows = JSON.parse(result.stdout.trim());
  for (const kind of ['click', 'double_click']) {
    const own = rows.find(row => row.kind === kind && row.case === 'own_popup');
    assert.equal(own.error, '', JSON.stringify(own));
    assert.equal(own.mouse, kind === 'click' ? 2 : 4, JSON.stringify(own));
    // The relaxation is only for the window's own popup: a foreign window stays refused.
    const foreign = rows.find(row => row.kind === kind && row.case === 'foreign_window');
    assert.equal(foreign.error, 'point_obscured', JSON.stringify(foreign));
    assert.equal(foreign.mouse, 0, JSON.stringify(foreign));
    // A point that really sits on our own popup is not enough: the host has to have
    // proved it, otherwise the gesture would reach our panel instead of the target.
    const unproven = rows.find(row => row.kind === kind && row.case === 'own_popup_unproven');
    assert.equal(unproven.error, 'point_obscured', JSON.stringify(unproven));
    assert.equal(unproven.mouse, 0, JSON.stringify(unproven));
  }
});
test('every own-popup allowance is gated by the host proof', () => {
  const source = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
  const gated = source.split('\n').filter(line => line.includes('Assert-SafePoint') && line.includes('-AllowOwnPopup'));
  assert.ok(gated.length >= 4, 'the pointer path lost its safe-point checks');
  for (const line of gated) {
    assert.ok(line.includes('ownPopupClick'), 'ungated own popup allowance: ' + line.trim());
  }
});
