'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { sliceBetween } = require('../scripts/test-slice.cjs');
test('actual focused native ValuePattern writer rechecks scope and writes exact text once; no old-value read or fallback', () => {
  const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  const body = sliceBetween(source, 'function Set-UiaConfirmedValue(', 'function Get-TextFieldDiagnostic(');
  assert(body.startsWith('function Set-UiaConfirmedValue'));
  const text = '测试A123：你好，鲸鱼娘。🙂';
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName UIAutomationClient
Add-Type -TypeDefinition @'
using System;
public class State { public bool IsReadOnly; public string Value { get { throw new Exception("old_value_forbidden"); } } }
public class Provider { public State Current=new State(); public int Calls; public string Text; public bool Fail;
 public void SetValue(string text) { Calls++; Text=text; if(Fail) throw new Exception("after_attempt"); } }
public class Element { public Provider Provider=new Provider(); public bool Unsupported;
 public bool TryGetCurrentPattern(object tag, out object pattern) { pattern=Provider; return !Unsupported; } }
public static class WhaleWin32 { public static bool Lost; public static bool ForegroundIs(object h) { return !Lost; }
 public static bool FocusIsWithin(object h) { return !Lost; } }
'@
function Get-UiaFocusedValueElement { return $script:element }
function Get-UiaElementInfo($element) { return @{runtimeId=1;isPassword=($script:mode -eq 'password');readOnly=$false} }
function Get-UiaFocusInfo { return @{runtimeId=$(if($script:mode -eq 'swap'){2}else{1});isPassword=$false;readOnly=$false} }
function Assert-ConfirmedTarget($actual,$expected,$phase) { if($actual.runtimeId -ne $expected.runtimeId){throw 'changed'} }
function Assert-SafeTextField($info,$target,$phase,$approved) { if($info.isPassword -or $info.readOnly){throw 'unsafe'} }
function Assert-OrdinaryFieldScope($info,$scope) { if($script:mode -eq 'scope'){throw 'scope_changed'} }
function Assert-FocusRestoreDeadline($deadline) { if($script:mode -eq 'expired'){throw 'expired'} }
function Assert-ExpectedRect($target,$wr,$cr,$dpi) { if($script:mode -eq 'geometry'){throw 'changed'} }
${body}
$text=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text).toString('base64')}'))
foreach($mode in @('valid','unsupported','readonly','swap','password','scope','expired','geometry','focus','throw')) {
 $script:mode=$mode; $script:element=[Element]::new(); $script:inputStarted=$false
 $script:element.Unsupported=($mode -eq 'unsupported'); $script:element.Provider.Current.IsReadOnly=($mode -eq 'readonly')
 $script:element.Provider.Fail=($mode -eq 'throw'); [WhaleWin32]::Lost=($mode -eq 'focus')
 $action=@{expectedTargets=@(@{runtimeId=1});ordinaryFieldScope=@{role='ordinary_text'};confirmedFocusExpiresAtMs=10000;expectedDpi=96}
 $failed=$false
 try { Set-UiaConfirmedValue @{handle=1} $action $null $text ([ref]$script:inputStarted) } catch { $failed=$true; [Console]::Error.WriteLine($mode+': '+$_.Exception.Message) }
 @{mode=$mode;failed=$failed;calls=$script:element.Provider.Calls;started=$script:inputStarted;
  exact=($script:element.Provider.Text -ceq $text)} | ConvertTo-Json -Compress
}
`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const rows = result.stdout.trim().split(/\r?\n/).filter(s => s.startsWith('{')).map(s => JSON.parse(s));
  assert.equal(rows.length, 10);
  assert.deepEqual(rows[0], { mode: 'valid', failed: false, calls: 1, started: true, exact: true }, result.stderr);
  for (const row of rows.slice(1)) {
    assert.equal(row.failed, true, row.mode);
    assert.equal(row.calls, row.mode === 'throw' ? 1 : 0, row.mode);
    assert.equal(row.started, row.mode === 'throw', row.mode);
  }
  assert.doesNotMatch(body, /SendUnicode|SendInput|SendKeys|Clipboard|\.Current\.Value\b/);
  assert.match(source, /useValuePattern[\s\S]*useConfirmedFocus/);
});
