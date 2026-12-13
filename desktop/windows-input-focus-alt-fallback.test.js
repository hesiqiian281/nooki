'use strict';
// Guard for the ALT tap fallback on the windows-input focus path. The helper may press exactly
// one key, once, and only after SetForegroundWindow both refused and left the target without the
// foreground. Everything here is offline: the branch runs against a stub class whose native
// members only count calls, so no window, key or process is ever touched.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const scriptPath = require.resolve('./windows-input.ps1');
const scriptBytes = fs.readFileSync(scriptPath);
const source = scriptBytes.toString('utf8');
const focusBranch = sliceBetween(source, "  if ($Mode -eq 'focus') {", "  if ($Mode -eq 'inspect') {");
const count = (haystack, needle) => haystack.split(needle).length - 1;
const RECEIPT_HEAD = 'Write-Result @{ ok=$true; foreground=$true; focusRestored=$focusRestored; ' +
  'restoredFocusTarget=$script:RestoredFocusTarget; textDiagnostic=$script:TextDiagnostic; ' +
  'targetDiagnostic=$script:TargetDiagnostic';

let cached;
function fixture() {
  if (cached) return cached;
  const script = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;

public static class WhaleWin32 {
 public static int Mode, Attempts, Taps, WindowFocus, Sleeps;
 public static bool Lost;
 public static string Keys = string.Empty, Flags = string.Empty;
 public static bool SetForegroundWindow(object h) {
  WindowFocus++; Attempts++;
  if (Mode == 0) { Lost=false; return true; }
  if (Mode == 1) { if (Taps > 0) { Lost=false; return true; } return false; }
  if (Mode == 2) { return false; }
  Lost=true; return true;
 }
 public static void Sleep(int ms) { Sleeps++; }
 public static bool ForegroundIs(object h) { return !Lost; }
 public static void keybd_event(byte key, byte scan, uint flags, UIntPtr extra) {
  Keys += key.ToString() + ';'; Flags += flags.ToString() + ';'; if (flags == 0) { Taps++; }
  if (Mode == 1) { Lost=false; }
 }
}
'@
function Decode-Base64Text($v) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($v)) }
function Assert-ExpectedRect($target,$wr,$cr,$dpi,$foreground=$true) { $script:geometryChecks++ }
function Write-Result($value) { $script:lastResult=$value }
function Enc($v) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($v)) }
$rows=@()
foreach($scenario in @('granted','tap_unlocks','refused','set_ok_lost','second_request')) {
  [WhaleWin32]::Mode=@{granted=0;tap_unlocks=1;refused=2;set_ok_lost=3;second_request=0}[$scenario]
  if($scenario -eq 'granted' -or $scenario -eq 'second_request') {[WhaleWin32]::Lost=$false} else {[WhaleWin32]::Lost=$true}
  # The last row deliberately keeps the native counters: a request must not inherit a budget.
  if($scenario -ne 'second_request') {
   [WhaleWin32]::Attempts=0; [WhaleWin32]::Taps=0; [WhaleWin32]::WindowFocus=0; [WhaleWin32]::Sleeps=0
   [WhaleWin32]::Keys=''; [WhaleWin32]::Flags=''
  }
  $script:geometryChecks=0; $script:lastResult=$null
  $payload=@{expectedWindowRect=@{};expectedClientRect=@{};expectedDpi=96;expiresAtMs=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+10000)}
  $ActionBase64=Enc ($payload | ConvertTo-Json -Depth 8 -Compress); $Mode='focus'
  # The production branch contains return: isolate it in a function, not in the driver.
  function RunFocusBranch { ${focusBranch} }
  $errorCode='none'; try {RunFocusBranch} catch {$errorCode=$_.Exception.Message}
  $rows+=@{scenario=$scenario;error=$errorCode;attempts=[WhaleWin32]::Attempts;taps=[WhaleWin32]::Taps;
   windowFocus=[WhaleWin32]::WindowFocus;keys=[WhaleWin32]::Keys;flags=[WhaleWin32]::Flags;result=$script:lastResult}
}
$rows | ConvertTo-Json -Depth 6 -Compress`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 131072 });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr);
  cached = JSON.parse(result.stdout.trim());
  return cached;
}
const rowOf = scenario => fixture().find(row => row.scenario === scenario);

test('the focus path declares the ALT tap caps and presses one key at most once', () => {
  const caps = [['$altTapKey = 0x12', 0x12], ['$altTapKeyUp = 0x2', 0x2], ['$altTapMax = 1', 1],
    ['$maxSetAttempts = 2', 2], ['$altTapWaitMs = 250', 250]];
  for (const [line, value] of caps) {
    assert.equal(count(focusBranch, line), 1, line + ' must be declared once inside the focus branch');
    assert.equal(Number(line.split(' = ')[1]), value);
  }
  const wait = /\$altTapWaitMs = (\d+)/.exec(focusBranch);
  assert.notEqual(wait, null, 'the tap wait must be a plain millisecond literal');
  assert.equal(Number(wait[1]) <= 300, true, 'the wait must stay below 300 ms');
  assert.equal(/\$altTapMax = (\d+)/.exec(focusBranch)[1], '1', 'at most one tap');
  assert.equal(/\$maxSetAttempts = (\d+)/.exec(focusBranch)[1], '2', 'at most two activations');
  const taps = [...focusBranch.matchAll(/::keybd_event\(([^)]*)\)/g)].map(match => match[1]);
  assert.equal(taps.length, 2, 'exactly one key down and one key up');
  for (const args of taps) assert.equal(args.startsWith('[byte]$altTapKey,'), true, 'only VK_MENU may be injected');
  assert.deepEqual(taps.map(args => args.split(',')[2]), ['[uint32]0', '[uint32]$altTapKeyUp']);
  assert.doesNotMatch(focusBranch, /mouse_event|SendInput|SetCursorPos|AttachThreadInput|SendKeys|WScript/);
  // The lines added here are ASCII only; the frozen Chinese literals elsewhere are none of my business.
  assert.doesNotMatch(focusBranch, /[^\x00-\x7f]/);
});

test('the tap is gated on a refused activation and a still-missing foreground, then retried once', () => {
  const steps = ['$altTapKey = 0x12', 'while ($setTries -lt $maxSetAttempts) {',
    '$setOk=[WhaleWin32]::SetForegroundWindow($target.handle); $setTries++',
    'if ($setOk -or [WhaleWin32]::ForegroundIs($target.handle)) { break }',
    'if ($setTries -ge $maxSetAttempts -or $altTap -ge $altTapMax) { break }',
    '::keybd_event([byte]$altTapKey,0,[uint32]0',
    '::keybd_event([byte]$altTapKey,0,[uint32]$altTapKeyUp',
    '$altTap++',
    '[WhaleWin32]::Sleep($altTapWaitMs - 150)',
    "if (-not [WhaleWin32]::ForegroundIs($target.handle)) { throw 'target_focus_denied' }"].map(needle => focusBranch.indexOf(needle));
  assert.equal(steps.every(index => index > 0), true, JSON.stringify(steps));
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'tap, retry and verdict must stay in this order');
  // Both counters are re-declared inside the branch, so a resident request starts from zero.
  assert.equal(count(focusBranch, "$activatedBy='setforeground'; $setTries=0; $altTap=0"), 1);
  assert.equal(focusBranch.indexOf('$setTries=0') < focusBranch.indexOf('while ($setTries'), true);
  assert.equal(count(focusBranch, '$setTries=0'), 1);
  assert.equal(count(focusBranch, '$altTap=0'), 1);
  // The settle already spent 150 of the wait, so the two activations stay 250 ms apart, not 400.
  assert.equal(/Sleep\(\$altTapWaitMs - 150\)/.test(focusBranch), true);
});

test('the verdict keeps the exact refusal string and adds no second way to fail', () => {
  assert.equal(count(source, 'target_focus_denied'), 1, 'this file has exactly one refusal code');
  assert.equal(count(source, "throw 'target_focus_denied'"), 1);
  assert.match(source, /^    if \(-not \[WhaleWin32\]::ForegroundIs\(\$target\.handle\)\) \{ throw 'target_focus_denied' \}$/m);
  // Nothing else in the branch may mint another refusal code.
  assert.deepEqual([...focusBranch.matchAll(/throw '([a-z_]+)'/g)].map(match => match[1]),
    ['target_geometry_missing', 'target_focus_denied']);
});

test('the focus receipt stays backward compatible and only gains the tap diagnostics', () => {
  assert.equal(count(focusBranch, RECEIPT_HEAD), 1, 'the pre-fallback receipt must survive verbatim');
  const receipt = /Write-Result @\{[^}]*\}/.exec(focusBranch)[0];
  for (const key of ['ok', 'foreground', 'focusRestored', 'restoredFocusTarget', 'textDiagnostic', 'targetDiagnostic'])
    assert.equal(new RegExp(key + '=').test(receipt), true, key + ' must stay in the receipt');
  for (const key of ['activatedBy', 'setTries', 'altTap'])
    assert.equal(new RegExp(key + '=').test(receipt), true, key + ' is the additive part');
  assert.equal(focusBranch.indexOf("$activatedBy='alt-tap'") > focusBranch.indexOf('$altTap++'), true);
  const granted = rowOf('granted');
  assert.equal(granted.error, 'none');
  assert.deepEqual(Object.keys(granted.result).sort(), ['activatedBy', 'altTap', 'focusRestored', 'foreground',
    'ok', 'restoredFocusTarget', 'setTries', 'targetDiagnostic', 'textDiagnostic']);
  assert.equal(granted.result.ok, true);
  assert.equal(granted.result.foreground, true);
  assert.equal(granted.result.activatedBy, 'setforeground');
  assert.equal(granted.result.setTries, 1);
  assert.equal(granted.result.altTap, 0);
});

test('an unlocked retry reports one tap after two activations; a granted first try sends nothing', () => {
  const granted = rowOf('granted');
  assert.equal(granted.attempts, 1);
  assert.equal(granted.taps, 0, 'a granted activation must never press a key');
  const unlocked = rowOf('tap_unlocks');
  assert.equal(unlocked.error, 'none');
  assert.equal(unlocked.attempts, 2);
  assert.equal(unlocked.taps, 1, 'exactly one tap unlocks the retry');
  assert.equal(unlocked.result.activatedBy, 'alt-tap', 'a tap that happened must be reported as alt-tap');
  assert.equal(unlocked.result.setTries, 2);
  assert.equal(unlocked.result.altTap, 1);
  assert.equal(unlocked.keys, '18;18;', 'the injected key is VK_MENU, down then up, nothing else');
  assert.equal(unlocked.flags, '0;2;', 'key down then key up');
});

test('a refusal that a tap cannot unlock still ends in target_focus_denied after two tries', () => {
  const refused = rowOf('refused');
  assert.equal(refused.error, 'target_focus_denied');
  assert.equal(refused.attempts, 2, 'the retry must still happen');
  assert.equal(refused.taps, 1, 'and it must still be exactly one tap');
  assert.equal(refused.keys, '18;18;', 'one key pair, never a character');
  assert.equal(refused.result, null, 'a refusal reports no success receipt');
  // A successful return value ends the loop before any key is pressed, even without the foreground.
  const lost = rowOf('set_ok_lost');
  assert.equal(lost.error, 'target_focus_denied');
  assert.equal(lost.attempts, 1, 'an accepted activation is never retried');
  assert.equal(lost.taps, 0, 'and it never justifies a tap');
  // The next request over the same resident helper starts clean.
  const second = rowOf('second_request');
  assert.equal(second.error, 'none');
  assert.equal(second.result.setTries, 1);
  assert.equal(second.result.altTap, 0);
  assert.equal(second.result.activatedBy, 'setforeground');
  assert.equal(second.taps, 0);
});
