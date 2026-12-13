'use strict';
// Guard for the diagnostics a *refused* activation carries. The refusal is exactly the moment
// "tapped and still refused" and "never tapped because a key was held" used to read the same, so
// both halves are pinned here: the helper catch that builds the refusal receipt, and the js
// whitelist that has to pass those fields on a failure and not only on a success.
// Everything is offline: the ps1 branch is cut out with sliceBetween and executed against a stub
// class whose native members only count calls, so no window, key or process is ever touched.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const hostModule = require('./windows-app-host');

const LF = String.fromCharCode(10), CR = String.fromCharCode(13);
const asciiOnly = text => [...text].every(char => char.charCodeAt(0) < 0x80);
const scriptPath = path.join(__dirname, 'windows-app-host.ps1');
const scriptBytes = fs.readFileSync(scriptPath);
const script = scriptBytes.toString('utf8');
const jsSource = fs.readFileSync(path.join(__dirname, 'windows-app-host.js'), 'utf8');
const count = (haystack, needle) => haystack.split(needle).length - 1;

// Both halves are cut, never grepped: a whole-file "includes" would pass just as happily if the
// diagnostics were written on the success receipt instead of on the refusal.
const activateBranch = sliceBetween(script,
  "    $activatedBy='setforeground'; $setTries=0; $altTap=0",
  '    $after | ConvertTo-Json -Compress');
const refusalReceipt = sliceBetween(script, '  $status=if ($launchIssued)',
  '  $failure | ConvertTo-Json -Compress');
const refusalBranch = sliceBetween(jsSource, 'if (raw?.ok !== true) {', 'return finish(refused);');
const snapshotLine = '$attempt=@{ setTries=$setTries; altTap=$altTap; lastAttempt=$activatedBy }';

function runPowershell(source) {
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(reader, 'utf16le').toString('base64')],
    { input: source, windowsHide: true, encoding: 'utf8', timeout: 60000, maxBuffer: 262144 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
  return JSON.parse(result.stdout.trim());
}

// Scenario 0: a held key withheld the tap and the window stayed refused (1 try, 0 taps).
// Scenario 1: nothing held, one tap was spent and the retry still refused (2 tries, 1 tap).
// Scenario 2: a refusal that never reached the attempt at all.
// The branch is inlined rather than wrapped in a function on purpose: the receipt reads the
// attempt variables, and a function body would scope them away from the catch - and one script
// scope with a top-level try is exactly the production shape.
function refusalRows() {
  const caps = script.split(LF).map(line => line.endsWith(CR) ? line.slice(0, -1) : line)
    .filter(line => ['$altTapKey = ', '$altTapKeyUp = ', '$altTapMax = ', '$maxSetAttempts = ', '$altTapWaitMs = ']
      .some(prefix => line.startsWith(prefix))).join(LF);
  const source = `$ErrorActionPreference='Stop'
${caps}
Add-Type -TypeDefinition @'
using System;

public static class WhaleAppHost {
 public static int Tries, Taps;
 public static bool AnyDown;
 public static bool DefaultDesktop() { return true; }
 public static IntPtr GetForegroundWindow() { return (IntPtr)1; }
 public static int Pid(IntPtr h) { return 999; }
 public static bool Foreground(IntPtr h) { return false; }
 public static bool IsIconic(IntPtr h) { return false; }
 public static bool IsWindowVisible(IntPtr h) { return true; }
 public static bool SetForegroundWindow(IntPtr h) { Tries++; return false; }
 public static void keybd_event(byte key, byte scan, uint flags, UIntPtr extra) { if (flags == 0) { Taps++; } }
 public static bool AnyKeyDown() { return AnyDown; }
}
'@
function Start-Sleep { param([int]$Milliseconds) }
function Window-Identity($h) {
  @{processId=45; processStarted='133000000000000000'; imageSha256='aa'; imagePathBase64='YQ=='}
}
$launchIssued=$false
$rows=@()
foreach ($scenario in 0..2) {
  $activatedBy=$null; $setTries=$null; $altTap=$null; $altTapSkipped=$null; $attempt=$null
  [WhaleAppHost]::AnyDown=($scenario -eq 0)
  [WhaleAppHost]::Tries=0; [WhaleAppHost]::Taps=0
  $errorCode='none'; $receipt=$null; $keys=''
  $handle=[IntPtr]1
  $before=@{processId=45; processStarted='133000000000000000'; imageSha256='aa'; imagePathBase64='YQ=='}
  try {
    if ($scenario -eq 2) { throw 'invalid_handle' }
${activateBranch}
  } catch {
    $errorCode=$_.Exception.Message
${refusalReceipt}
    $keys=($failure.Keys | Sort-Object) -join ';'
    $receipt=$failure | ConvertTo-Json -Depth 4 -Compress
  }
  $rows += @{scenario=$scenario; error=$errorCode; tries=[WhaleAppHost]::Tries; taps=[WhaleAppHost]::Taps
   keys=$keys; receipt=$receipt}
}
$rows | ConvertTo-Json -Depth 5 -Compress`;
  return runPowershell(source);
}
const rowOf = (rows, scenario) => rows.find(row => row.scenario === scenario);

test('the refused attempt reaches the receipt the helper prints, with its own numbers', () => {
  const rows = refusalRows();
  const withheld = rowOf(rows, 0), tapped = rowOf(rows, 1), never = rowOf(rows, 2);
  // Both refusals keep the exact throw the caller already maps, and the stub proves the numbers in
  // the receipt are the attempt that was refused rather than its defaults.
  assert.equal(withheld.error, 'activation_denied');
  assert.equal(tapped.error, 'activation_denied');
  assert.equal(withheld.tries, 1);
  assert.equal(withheld.taps, 0);
  const skip = JSON.parse(withheld.receipt);
  assert.equal(skip.ok, false);
  assert.equal(skip.status, 'helper_failed');
  assert.equal(skip.setTries, 1, 'the receipt must carry the tries the refusal actually spent');
  assert.equal(skip.altTap, 0, 'a withheld tap reports zero taps, not the tap budget');
  assert.equal(skip.lastAttempt, 'setforeground');
  assert.equal(skip.altTapSkipped, 'keys-down');
  assert.equal(tapped.tries, 2);
  assert.equal(tapped.taps, 1);
  const spent = JSON.parse(tapped.receipt);
  assert.equal(spent.ok, false);
  assert.equal(spent.setTries, 2);
  assert.equal(spent.altTap, 1, 'a tap that was spent and still refused must be visible');
  assert.equal(spent.lastAttempt, 'alt-tap');
  assert.equal('altTapSkipped' in spent, false, 'a tap that happened can never read as withheld');
  // The two refusals are distinguishable from the receipt alone - that is the whole point.
  assert.notEqual(['setTries', 'altTap'].map(key => skip[key]).join(),
    ['setTries', 'altTap'].map(key => spent[key]).join());
  // A refusal that never reached the attempt adds nothing: the receipt keeps its exact old shape.
  assert.equal(never.error, 'invalid_handle');
  assert.equal(never.keys, 'error;ok;status');
  assert.deepEqual(JSON.parse(never.receipt),
    { ok: false, status: 'helper_failed', error: 'Application dispatch unavailable' });
});

test('the diagnostics are written before the refusal leaves the branch', () => {
  // The snapshot line must exist inside the cut branch, ahead of the verdict that throws, so the
  // numbers cannot be reconstructed from defaults after the throw.
  assert.equal(count(activateBranch, snapshotLine), 1, 'the branch must snapshot the attempt it just made');
  const at = activateBranch.indexOf(snapshotLine);
  assert.equal(at > activateBranch.indexOf("if ($altTap -gt 0) { $activatedBy='alt-tap' }"), true,
    'the snapshot must be taken after the last label is decided');
  assert.equal(at < activateBranch.indexOf('$after=Window-Identity $handle'), true,
    'and before the verdict that can throw');
  assert.equal(at < activateBranch.indexOf("throw 'activation_denied'"), true);
  // Only the receipt reads it, and the refusal code itself is untouched and still single.
  assert.equal(count(refusalReceipt, '$failure.setTries=$attempt.setTries'), 1);
  assert.equal(count(refusalReceipt, '$failure.altTap=$attempt.altTap'), 1);
  assert.equal(count(refusalReceipt, '$failure.lastAttempt=$attempt.lastAttempt'), 1);
  assert.equal(count(script, "throw 'activation_denied'"), 1);
  assert.equal(count(script, "if ($altTapSkipped) { $failure.altTapSkipped='keys-down' }"), 1);
  assert.equal(asciiOnly(refusalReceipt), true, 'the receipt stays ASCII');
});

test('a failure receipt is whitelisted through, not only a successful one', async () => {
  const refused = await activate(JSON.stringify({ ok: false, status: 'helper_failed',
    error: 'Application dispatch unavailable', setTries: 2, altTap: 1, lastAttempt: 'alt-tap' }));
  assert.equal(refused.ok, false, 'the refusal stays a refusal');
  assert.equal(refused.status, 'helper_failed', 'the status mapping is unchanged');
  assert.equal(refused.setTries, 2);
  assert.equal(refused.altTap, 1);
  assert.equal(refused.lastAttempt, 'alt-tap');
  const withheld = await activate(JSON.stringify({ ok: false, status: 'helper_failed',
    error: 'Application dispatch unavailable', setTries: 1, altTap: 0,
    lastAttempt: 'setforeground', altTapSkipped: 'keys-down' }));
  assert.equal(withheld.setTries, 1);
  assert.equal(withheld.altTap, 0);
  assert.equal(withheld.lastAttempt, 'setforeground');
  assert.equal(withheld.altTapSkipped, 'keys-down');
  // identity_changed is a refusal too, and it keeps its own status while carrying the attempt.
  const moved = await activate(JSON.stringify({ ok: false, status: 'identity_changed',
    setTries: 2, altTap: 0, lastAttempt: 'setforeground' }));
  assert.equal(moved.status, 'identity_changed');
  assert.equal(moved.setTries, 2);
  // Junk on a refusal is dropped exactly like junk on a success reply.
  for (const junk of [true, -1, 2.5, 17, '1', 'ALT-TAP', 'alt tap', {}, [], null]) {
    const noisy = await activate(JSON.stringify({ ok: false, status: 'helper_failed', setTries: junk,
      altTap: junk, lastAttempt: junk }));
    assert.deepEqual(noisy, { ok: false, status: 'helper_failed', error: noisy.error },
      'only the whitelisted values may pass a refusal: ' + JSON.stringify(junk));
  }
  // A success reply keeps the same fields on the same whitelist, and the module surface is intact.
  assert.deepEqual(Object.keys(hostModule).sort(), ['nativePayload', 'normalizeWindows', 'runWindowsAppHost']);
  const won = await activate(helperReply({ activatedBy: 'alt-tap', setTries: 2, altTap: 1,
    lastAttempt: 'alt-tap', altTapSkipped: 'keys-down' }));
  assert.equal(won.ok, true);
  assert.equal(won.lastAttempt, 'alt-tap');
  assert.equal('altTapSkipped' in won, false, 'a claimed tap still drops the skip');
});

test('the whitelist runs on the refusal branch and the success path keeps its bytes', () => {
  // The refusal branch applies the same whitelist the success branch does - a whitelist wired only
  // into the success return would leave every refusal as bare as it was before.
  assert.equal(refusalBranch.includes("if (mode === 'activate') Object.assign(refused, activationDiagnostics(raw));"),
    true, 'the refusal branch must whitelist the refusal');
  assert.equal(refusalBranch.includes("'identity_changed'"), true, 'the refusal keeps its two statuses');
  assert.equal(refusalBranch.includes("'helper_failed'"), true);
  assert.equal(jsSource.includes("{ ok: true, identity, foreground: true, ...activationDiagnostics(raw) } "
    + ": fail('activation_denied')"), true, 'the success receipt stays exactly as it was');
  assert.equal(count(jsSource, '...activationDiagnostics(raw)'), 1);
  assert.equal(count(jsSource, "fail('activation_denied')"), 1);
  const whitelist = sliceBetween(jsSource, 'function activationDiagnostics(raw) {',
    'function runWindowsAppHost(');
  for (const word of ["'already'", "'setforeground'", "'alt-tap'"]) {
    assert.equal(whitelist.includes(word), true, 'the route literals stay whitelisted: ' + word);
  }
  assert.equal(whitelist.includes('raw.lastAttempt'), true);
  assert.equal(whitelist.includes('raw.setTries'), true);
  assert.equal(whitelist.includes('raw.altTap'), true);
  assert.equal(asciiOnly(refusalBranch), true, 'the added js lines stay ASCII');
});

const identity = { imagePath: path.win32.join('C:', 'Fixture', 'editor.exe'), imageSha256: 'a'.repeat(64),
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
