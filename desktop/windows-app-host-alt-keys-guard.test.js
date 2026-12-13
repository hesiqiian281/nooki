'use strict';
// Guard for the held-key probe in front of the ALT tap fallback. Both native helpers may press one
// ALT tap to win a refused foreground; neither may press it while the user is already holding a key,
// because one ALT down/up inside their combination would be swallowed by it. Everything here is
// offline: the branches run against stub classes whose native members only count calls, so no
// window, key or process is ever touched.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const hostModule = require('./windows-app-host');

const appScriptPath = path.join(__dirname, 'windows-app-host.ps1');
const appScriptBytes = fs.readFileSync(appScriptPath);
const appScript = appScriptBytes.toString('utf8');
const inputScriptPath = path.join(__dirname, 'windows-input.ps1');
const inputScriptBytes = fs.readFileSync(inputScriptPath);
const inputScript = inputScriptBytes.toString('utf8');
const jsSource = fs.readFileSync(path.join(__dirname, 'windows-app-host.js'), 'utf8');
const count = (haystack, needle) => haystack.split(needle).length - 1;

// The secure_desktop line also opens the launch branch, so the slice starts at the activation
// defaults instead - the line the adjacent test already pins as unique in the file.
const activateBranch = sliceBetween(appScript,
  "    $activatedBy='setforeground'; $setTries=0; $altTap=0",
  '    $after | ConvertTo-Json -Compress');
const focusBranch = sliceBetween(inputScript, "  if ($Mode -eq 'focus') {", "  if ($Mode -eq 'inspect') {");
const writeResult = sliceBetween(inputScript, 'function Write-Result($value) {', 'function Write-ServerResult');

function classText(source) {
  const marker = "Add-Type -TypeDefinition @'";
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, 'the helper class must stay a here-string literal');
  const end = source.indexOf("'@", at);
  assert.notEqual(end, -1);
  return source.slice(at + marker.length, end);
}
function runPowershell(script) {
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, windowsHide: true, encoding: 'utf8', timeout: 60000, maxBuffer: 262144 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
  return JSON.parse(result.stdout.trim());
}

let cachedActivate, cachedFocus, cachedClasses;
// Scenario order for both branches: 0 keys held while another actor restores the foreground,
// 1 no keys and the tap unlocks the retry, 2 keys held and the window stays refused, 3 no keys and
// the window stays refused. Only rows 0 and 1 can produce a receipt.
function activateRows() {
  if (cachedActivate) return cachedActivate;
  const caps = appScript.split(/\r?\n/).filter(line => /^\$(altTapKey|altTapKeyUp|altTapMax|maxSetAttempts|altTapWaitMs) = /.test(line)).join('\n');
  const script = `$ErrorActionPreference='Stop'
${caps}
Add-Type -TypeDefinition @'
using System;

public static class WhaleAppHost {
 public static int Mode, Tries, Taps, Sleeps, SleepMs, ForegroundCalls;
 public static bool AnyDown;
 public static bool DefaultDesktop() { return true; }
 public static IntPtr GetForegroundWindow() { return (IntPtr)1; }
 public static int Pid(IntPtr h) { return 999; }
 public static bool Foreground(IntPtr h) {
  ForegroundCalls++;
  if (Mode == 0) { return ForegroundCalls >= 2; }
  return Mode == 1 && Taps > 0;
 }
 public static bool IsIconic(IntPtr h) { return false; }
 public static bool IsWindowVisible(IntPtr h) { return true; }
 public static bool SetForegroundWindow(IntPtr h) { Tries++; return Mode == 1 && Taps > 0; }
 public static void keybd_event(byte key, byte scan, uint flags, UIntPtr extra) { if (flags == 0) { Taps++; } }
 public static bool AnyKeyDown() { return AnyDown; }
}
'@
function Start-Sleep { param([int]$Milliseconds) [WhaleAppHost]::Sleeps++; [WhaleAppHost]::SleepMs += $Milliseconds }
function Window-Identity($h) { @{processId=45; processStarted='133000000000000000'; imageSha256='aa'; imagePathBase64='YQ=='} }
function RunActivateBranch {
${activateBranch}
  $script:Observed=$after
}
$rows=@()
foreach ($scenario in 0..3) {
  [WhaleAppHost]::Mode=$scenario
  [WhaleAppHost]::AnyDown=($scenario -eq 0 -or $scenario -eq 2)
  [WhaleAppHost]::Tries=0; [WhaleAppHost]::Taps=0; [WhaleAppHost]::Sleeps=0; [WhaleAppHost]::SleepMs=0; [WhaleAppHost]::ForegroundCalls=0
  $script:Observed=$null
  $handle=[IntPtr]1
  $before=@{processId=45; processStarted='133000000000000000'; imageSha256='aa'; imagePathBase64='YQ=='}
  $errorCode='none'
  try { RunActivateBranch } catch { $errorCode=$_.Exception.Message }
  $obs=$script:Observed
  $rows += @{scenario=$scenario; error=$errorCode; tries=[WhaleAppHost]::Tries; taps=[WhaleAppHost]::Taps
   sleeps=[WhaleAppHost]::Sleeps; sleepMs=[WhaleAppHost]::SleepMs
   activatedBy=$(if ($obs) { $obs.activatedBy } else { '' })
   altTap=$(if ($obs) { $obs.altTap } else { -1 })
   setTries=$(if ($obs) { $obs.setTries } else { -1 })
   keys=$(if ($obs) { ($obs.Keys | Sort-Object) -join ';' } else { '' })
   skipped=$(if ($obs) { if ($obs.ContainsKey('altTapSkipped')) { $obs.altTapSkipped } else { '' } } else { 'no-receipt' })}
}
$rows | ConvertTo-Json -Depth 5 -Compress`;
  cachedActivate = runPowershell(script);
  return cachedActivate;
}

function focusRows() {
  if (cachedFocus) return cachedFocus;
  const resetSource = /^ *\$script:AltTapSkipped = \$false$/m.exec(inputScript);
  assert.notEqual(resetSource, null, 'Invoke-SingleRequest must clear the skip flag per request');
  const reset = resetSource[0].trim();
  const script = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;

public static class WhaleWin32 {
 public static int Mode, Attempts, Taps, Sleeps, SleepMs, Probes, ForegroundCalls;
 public static string Sequence = string.Empty;
 public static bool AnyDown;
 public static bool SetForegroundWindow(IntPtr h) { Attempts++; return Mode == 1 && Taps > 0; }
 public static void Sleep(int ms) { Sleeps++; SleepMs += ms; if (Sequence.Length > 0) { Sequence += ';'; } Sequence += ms.ToString(); }
 public static bool ForegroundIs(IntPtr h) {
  ForegroundCalls++;
  if (Mode == 0) { return ForegroundCalls >= 2; }
  return Mode == 1 && Taps > 0;
 }
 public static void keybd_event(byte key, byte scan, uint flags, UIntPtr extra) { if (flags == 0) { Taps++; } }
 public static bool AnyKeyDown() { Probes++; return AnyDown; }
}
'@
function Decode-Base64Text($v) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($v)) }
function Assert-ExpectedRect($target,$wr,$cr,$dpi,$foreground=$true) { $script:rectChecks++ }
function Enc($v) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($v)) }
$script:ServerResponse=$null
$script:ServerCapture=$true
$script:TargetTitleChanged=$false
$script:AltTapSkipped=$false
${writeResult}
function RunFocusBranch { ${focusBranch} }
$rows=@()
foreach ($scenario in 0..3) {
  [WhaleWin32]::Mode=$scenario
  [WhaleWin32]::AnyDown=($scenario -eq 0 -or $scenario -eq 2)
  [WhaleWin32]::Attempts=0; [WhaleWin32]::Taps=0; [WhaleWin32]::Sleeps=0; [WhaleWin32]::SleepMs=0
  [WhaleWin32]::Probes=0; [WhaleWin32]::ForegroundCalls=0; [WhaleWin32]::Sequence=''
  $script:ServerResponse=$null
  $script:TextDiagnostic=$null
  $script:TargetDiagnostic=$null
  ${reset}
  $script:rectChecks=0
  $payload=@{expectedWindowRect=@{};expectedClientRect=@{};expectedDpi=96;expiresAtMs=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+10000)}
  $ActionBase64=Enc ($payload | ConvertTo-Json -Depth 8 -Compress)
  $Mode='focus'
  $target=@{handle=[IntPtr]1}
  $errorCode='none'
  try { RunFocusBranch } catch { $errorCode=$_.Exception.Message }
  $r=$script:ServerResponse
  $rows += @{scenario=$scenario; error=$errorCode; attempts=[WhaleWin32]::Attempts; taps=[WhaleWin32]::Taps
   sleeps=[WhaleWin32]::Sleeps; sleepMs=[WhaleWin32]::SleepMs; probeCount=[WhaleWin32]::Probes
   sleepSeq=[WhaleWin32]::Sequence
   flag=$script:AltTapSkipped
   activatedBy=$(if ($r) { $r.activatedBy } else { '' })
   altTap=$(if ($r) { $r.altTap } else { -1 })
   setTries=$(if ($r) { $r.setTries } else { -1 })
   keys=$(if ($r) { ($r.Keys | Sort-Object) -join ';' } else { '' })
   skipped=$(if ($r) { if ($r.ContainsKey('altTapSkipped')) { $r.altTapSkipped } else { '' } } else { 'no-receipt' })}
}
$rows | ConvertTo-Json -Depth 5 -Compress`;
  cachedFocus = runPowershell(script);
  return cachedFocus;
}

function classRows() {
  if (cachedClasses) return cachedClasses;
  const rows = [];
  const script = `$ErrorActionPreference='Stop'
$rows=@()
${['WhaleAppHost', 'WhaleWin32'].map(name => {
  const text = classText(name === 'WhaleAppHost' ? appScript : inputScript);
  return `Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text, 'utf8').toString('base64')}')))
$t=[type]'${name}'
$method=$t.GetMethod('AnyKeyDown')
$rows += @{cls='${name}'; found=[bool]$method; isStatic=$(if ($method) { $method.IsStatic } else { $false })
 returns=$(if ($method) { $method.ReturnType.Name } else { '' }); extern=[bool]$t.GetMethod('GetAsyncKeyState')
 value=($t::AnyKeyDown()).GetType().Name}`;
}).join('\n')}
$rows | ConvertTo-Json -Depth 4 -Compress`;
  cachedClasses = runPowershell(script);
  return cachedClasses;
}
const rowOf = (rows, scenario) => rows.find(row => row.scenario === scenario);

const identity = { imagePath: 'C:\\Fixture\\editor.exe', imageSha256: 'a'.repeat(64),
  processId: 45, processStarted: '133000000000000000' };
const request = { sourceId: 'window:45:0', identity };
function helperReply(extra = {}) {
  return JSON.stringify({ ok: true, processId: identity.processId, processStarted: identity.processStarted,
    imageSha256: identity.imageSha256, imagePathBase64: Buffer.from(identity.imagePath).toString('base64'),
    foreground: true, ...extra });
}
function activate(reply, code = 0) {
  return hostModule.runWindowsAppHost('activate', request, { platform: 'win32', spawnImpl: () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stdin = new EventEmitter();
    child.stdin.end = () => queueMicrotask(() => { child.stdout.emit('data', reply); child.emit('close', code); });
    child.kill = () => {};
    return child;
  } });
}
const plainReceipt = { ok: true, foreground: true,
  identity: { processId: identity.processId, processStarted: identity.processStarted,
    imagePath: identity.imagePath, imageSha256: identity.imageSha256 } };

test('both helpers probe for a held key before they press one', () => {
  for (const [name, branch, probe, skip] of [
    ['windows-app-host.ps1', activateBranch, 'if ([WhaleAppHost]::AnyKeyDown()) { $altTapSkipped=$true; break }',
      'if ([WhaleAppHost]::AnyKeyDown()) { $altTapSkipped=$true; break }'],
    ['windows-input.ps1', focusBranch, 'if ([WhaleWin32].GetMethod(\'AnyKeyDown\')) { $keysDown=[WhaleWin32]::AnyKeyDown() }',
      'if ($keysDown) { $script:AltTapSkipped=$true; break }'],
  ]) {
    assert.equal(count(branch, 'AnyKeyDown') >= 1, true, name + ' must probe');
    assert.equal(branch.includes(probe), true, name + ' must contain the probe line');
    assert.equal(branch.includes(skip), true, name + ' must contain the skip line');
    const at = branch.indexOf(probe), tap = branch.indexOf('::keybd_event(');
    assert.equal(at > 0, true, name + ' must probe');
    assert.equal(at < tap, true, name + ' must probe before it ever presses a key');
    // A skip can never be reached from, or produce, the tap label.
    assert.equal(skip.includes('alt-tap'), false);
  }
  // The caps themselves are untouched: a skip withholds the tap, never the attempt budget.
  assert.match(appScript, /^\$maxSetAttempts = 2$/m);
  assert.match(inputScript, /^    \$maxSetAttempts = 2$/m);
  assert.match(appScript, /^\$altTapWaitMs = 250$/m);
  assert.match(inputScript, /^    \$altTapWaitMs = 250$/m);
});

test('the probe asks the physical key state and adds no dependency', () => {
  for (const source of [appScript, inputScript]) {
    assert.match(source, /public static extern short GetAsyncKeyState\(int key\);/);
    assert.match(source, /for \(int vk = 7; vk < 255; vk\+\+\) \{ if \(\(GetAsyncKeyState\(vk\) & 0x8000\) != 0\) return true; \}/);
    // GetKeyboardState answers from the calling thread's message queue; a console helper never
    // pumps messages, so that probe would read back all zero and never fire.
    assert.doesNotMatch(source, /GetKeyboardState\s*\(/);
    assert.doesNotMatch(source, /System\.Windows\.Forms|SendKeys|WScript|Process\.Start/);
    assert.match(source, /GetAsyncKeyState/);
  }
  assert.equal(count(appScript, 'GetAsyncKeyState(') > 1, true);
  assert.equal(count(inputScript, 'GetAsyncKeyState(') > 1, true);
});

test('the activation path withholds only the tap when a key is already held', () => {
  const held = rowOf(activateRows(), 0), tapped = rowOf(activateRows(), 1);
  assert.equal(held.error, 'none');
  assert.equal(held.taps, 0, 'a held key must never cost the user a key');
  assert.equal(held.sleeps, 0, 'a skipped tap waits for nothing');
  assert.equal(held.tries, 1);
  assert.equal(held.activatedBy, 'setforeground', 'a skipped tap must not relabel the activation');
  assert.equal(held.altTap, 0);
  assert.equal(held.skipped, 'keys-down');
  assert.equal(tapped.error, 'none');
  assert.equal(tapped.taps, 1, 'without a held key the one tap still happens');
  assert.equal(tapped.tries, 2, 'and the bounded retry still happens');
  assert.equal(tapped.sleepMs, 250, 'the retry still lands one 250 ms wait later');
  assert.equal(tapped.activatedBy, 'alt-tap');
  assert.equal(tapped.altTap, 1);
  assert.equal(tapped.skipped, '', 'a tap that happened must never look skipped');
});

test('the activation refusal keeps its exact code with and without a held key', () => {
  const heldRefusal = rowOf(activateRows(), 2), tapRefusal = rowOf(activateRows(), 3);
  assert.equal(heldRefusal.error, 'activation_denied');
  assert.equal(tapRefusal.error, 'activation_denied');
  assert.equal(heldRefusal.taps, 0);
  assert.equal(tapRefusal.taps, 1);
  assert.equal(heldRefusal.skipped, 'no-receipt', 'a refusal reports no success receipt');
  assert.equal(tapRefusal.skipped, 'no-receipt');
  assert.equal(count(appScript, "throw 'activation_denied'"), 1, 'the refusal code stays single and unchanged');
});

test('the activation receipt gains the skip only when the tap was withheld', () => {
  const held = rowOf(activateRows(), 0), tapped = rowOf(activateRows(), 1);
  // The receipt is the identity hashtable plus the four activation fields, plus the skip only
  // when the guard stood the fallback down.
  const identity = ['imagePathBase64', 'imageSha256', 'processId', 'processStarted'];
  assert.equal(held.keys, ['activatedBy', 'altTap', 'foreground', 'setTries', 'altTapSkipped', ...identity].sort().join(';'));
  assert.equal(tapped.keys, ['activatedBy', 'altTap', 'foreground', 'setTries', ...identity].sort().join(';'));
  // The receipt line stays inside the activate branch, after the unchanged receipt fields and
  // before the serialization - an unguarded activation keeps its exact old shape.
  const receipt = activateBranch.indexOf('$after.altTap=$altTap');
  const skip = activateBranch.indexOf("$after.altTapSkipped='keys-down'");
  assert.equal(receipt > 0 && skip > receipt, true);
});

test('the focus path withholds only the tap when a key is already held', () => {
  const held = rowOf(focusRows(), 0), tapped = rowOf(focusRows(), 1);
  assert.equal(held.error, 'none');
  assert.equal(held.taps, 0, 'a held key must never cost the user a key');
  assert.equal(held.attempts, 1);
  assert.equal(held.probeCount, 1);
  assert.equal(held.sleepSeq, '150', 'a skipped tap adds no wait of its own');
  assert.equal(held.activatedBy, 'setforeground', 'a skipped tap must not relabel the activation');
  assert.equal(held.altTap, 0);
  assert.equal(held.flag, true, 'the skip must be recorded for the receipt');
  assert.equal(tapped.error, 'none');
  assert.equal(tapped.taps, 1);
  assert.equal(tapped.attempts, 2);
  // The settle after the refused call already spent 150 of the tap wait, so the retry still lands
  // 250 ms after that call, and the second attempt settles once more before it gives up trying.
  assert.equal(tapped.sleepSeq, '150;100;150');
  assert.equal(tapped.activatedBy, 'alt-tap');
  assert.equal(tapped.altTap, 1);
  assert.equal(tapped.flag, false);
});

test('the focus refusal keeps its exact code with and without a held key', () => {
  const heldRefusal = rowOf(focusRows(), 2), tapRefusal = rowOf(focusRows(), 3);
  assert.equal(heldRefusal.error, 'target_focus_denied');
  assert.equal(tapRefusal.error, 'target_focus_denied');
  assert.equal(heldRefusal.taps, 0);
  assert.equal(tapRefusal.taps, 1);
  assert.equal(tapRefusal.attempts, 2, 'without a held key the retry must still happen');
  assert.equal(heldRefusal.skipped, 'no-receipt');
  assert.equal(count(inputScript, "throw 'target_focus_denied'"), 1);
});

test('the focus receipt gains the skip only when the tap was withheld, and resets per request', () => {
  assert.equal(rowOf(focusRows(), 0).skipped, 'keys-down');
  assert.equal(rowOf(focusRows(), 1).skipped, '');
  assert.equal(rowOf(focusRows(), 0).keys, 'activatedBy;altTap;altTapSkipped;focusRestored;foreground;ok;restoredFocusTarget;setTries;targetDiagnostic;textDiagnostic');
  assert.equal(rowOf(focusRows(), 1).keys, 'activatedBy;altTap;focusRestored;foreground;ok;restoredFocusTarget;setTries;targetDiagnostic;textDiagnostic');
  // The reset statement is the production one, executed by the driver before every scenario: the
  // second scenario would still carry the flag if it did not exist.
  const at = inputScript.indexOf('$script:AltTapSkipped = $false');
  assert.equal(at > 0, true);
  assert.equal(at > inputScript.indexOf('function Invoke-SingleRequest {'), true);
  assert.equal(at < inputScript.indexOf("  if ($Mode -eq 'focus') {"), true);
  assert.equal(count(inputScript, '$script:AltTapSkipped = $false'), 1);
  assert.equal(count(inputScript, "$value['altTapSkipped'] = 'keys-down'"), 1);
});

test('both helper classes compile and expose a static boolean AnyKeyDown', () => {
  const rows = classRows();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.found, true, row.cls + ' must expose AnyKeyDown');
    assert.equal(row.isStatic, true);
    assert.equal(row.returns, 'Boolean');
    assert.equal(row.extern, true, row.cls + ' must declare GetAsyncKeyState');
    assert.equal(row.value, 'Boolean', row.cls + ' must answer a boolean without throwing');
  }
});

test('the js layer passes the skip through without ever contradicting the tap', async () => {
  const skipped = await activate(helperReply({ activatedBy: 'setforeground', setTries: 2, altTap: 0,
    altTapSkipped: 'keys-down' }));
  assert.equal(skipped.ok, true);
  assert.equal(skipped.activatedBy, 'setforeground');
  assert.equal(skipped.altTap, 0);
  assert.equal(skipped.altTapSkipped, 'keys-down');
  // A reply that claims both is self-contradictory: the tap wins and the skip is dropped.
  const both = await activate(helperReply({ activatedBy: 'alt-tap', setTries: 2, altTap: 1,
    altTapSkipped: 'keys-down' }));
  assert.equal(both.activatedBy, 'alt-tap');
  assert.equal(both.altTap, 1);
  assert.equal(both.altTapSkipped, undefined);
  assert.equal('altTapSkipped' in both, false);
  const plain = await activate(helperReply());
  assert.deepEqual(plain, plainReceipt, 'an unguarded reply keeps its exact old shape');
});

test('the js layer drops everything but the literal and keeps its module surface', async () => {
  assert.deepEqual(Object.keys(hostModule).sort(), ['nativePayload', 'normalizeWindows', 'runWindowsAppHost']);
  const plain = await activate(helperReply());
  for (const junk of [true, 1, 'KEY-DOWN', 'keys_down', {}, [], null]) {
    const result = await activate(helperReply({ altTapSkipped: junk }));
    assert.deepEqual(result, plain, 'only the literal may pass: ' + JSON.stringify(junk));
  }
  // A success reply that then failed the foreground verdict stays diagnostic-free: the marker
  // belongs to the helper's own refusal (next test), not to this validation failure.
  const denied = await activate(helperReply({ foreground: false, altTapSkipped: 'keys-down' }));
  assert.deepEqual(denied, { ok: false, status: 'activation_denied', error: denied.error });
  assert.equal('altTapSkipped' in denied, false);
  assert.equal(count(jsSource, "fail('activation_denied')"), 1);
  const whitelist = /function activationDiagnostics[\s\S]*?\n}/.exec(jsSource);
  assert.notEqual(whitelist, null);
  assert.match(whitelist[0], /raw\.altTapSkipped === 'keys-down'/);
  assert.match(whitelist[0], /activatedBy !== 'alt-tap'/);
  for (const line of jsSource.split('\n').filter(text => text.includes('altTapSkipped')))
    assert.doesNotMatch(line, /[^\x00-\x7f]/, 'the added js lines stay ASCII');
});

test('a helper that refused after standing the tap down still reports the skip', async () => {
  const refusal = JSON.stringify({ ok: false, status: 'helper_failed',
    error: 'Application dispatch unavailable', altTapSkipped: 'keys-down' });
  const refused = await activate(refusal);
  assert.deepEqual(refused, { ok: false, status: 'helper_failed', error: refused.error,
    altTapSkipped: 'keys-down' });
  // A helper that says nothing keeps the exact refusal object it produced before this marker:
  // the change is additive on one literal and moves no status and no message.
  const quiet = await activate(JSON.stringify({ ok: false, status: 'helper_failed',
    error: 'Application dispatch unavailable' }));
  assert.deepEqual(quiet, { ok: false, status: 'helper_failed', error: quiet.error });
  assert.equal('altTapSkipped' in quiet, false);
  // Junk on a refusal is dropped exactly like junk on a success reply.
  for (const junk of [true, 1, 'KEY-DOWN', 'keys_down', {}, [], null]) {
    const result = await activate(JSON.stringify({ ok: false, status: 'helper_failed',
      error: 'Application dispatch unavailable', altTapSkipped: junk }));
    assert.deepEqual(result, quiet, 'only the literal may pass a refusal: ' + JSON.stringify(junk));
  }
  // The helper writes the marker once, in the catch that turned the attempt into a refusal.
  assert.equal(count(appScript, "if ($altTapSkipped) { $failure.altTapSkipped='keys-down' }"), 1);
  assert.equal(count(appScript, "$after.altTapSkipped='keys-down'"), 1);
});

test('the two helper files keep their frozen encodings', () => {
  assert.equal(appScriptBytes.every(byte => byte < 0x80), true, 'the activation helper stays ASCII-only');
  assert.equal(count(appScript, '\r\n'), count(appScript, '\n'), 'every line of the activation helper stays CRLF');
  assert.equal(inputScript.includes('\r'), false, 'the input helper stays LF-only');
  const nonAscii = inputScriptBytes.filter(byte => byte > 0x7f).length;
  assert.equal(nonAscii, 132, 'the frozen non-ASCII budget of the input helper must not move');
  assert.doesNotMatch(focusBranch, /[^\x00-\x7f]/, 'the added branch lines are ASCII only');
  assert.doesNotMatch(activateBranch, /[^\x00-\x7f]/);
});
