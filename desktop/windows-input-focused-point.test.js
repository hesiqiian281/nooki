'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
let cached;
function fixture() {
  if (cached) return cached;
  const actual = sliceBetween(source, 'function Get-UiaFocusedTextPoint', '# Whole-window focus');
  assert.match(actual, /AutomationElement\]::FocusedElement/);
  assert.doesNotMatch(actual, /FromPoint|SendUnicode|SendInput|SetFocus|DllImport/);
  // Replace only the OS element source with an in-memory element. No actual UIA
  // assembly or user-window read is performed; the production geometry body runs.
  const body = actual.replace(/  Add-Type -AssemblyName UIAutomation(?:Client|Types)\r?\n/g, '')
    .replace('[System.Windows.Automation.AutomationElement]::FocusedElement', '$script:focusedElement');
  const driver = `$ErrorActionPreference='Stop'
${body}
function Get-UiaElementInfo($e) {return @{available=$true;runtimeId=@(42,7)}}
$rows=@()
foreach($scenario in @('safe','missing','offscreen','empty','zero','negative','nan','infinite')) {
 $rect=[pscustomobject]@{IsEmpty=$false;X=20;Y=40;Width=100;Height=50}
 $script:focusedElement=[pscustomobject]@{Current=[pscustomobject]@{IsOffscreen=$false;BoundingRectangle=$rect}}
 if($scenario -eq 'missing') {$script:focusedElement=$null}
 if($scenario -eq 'offscreen') {$script:focusedElement.Current.IsOffscreen=$true}
 if($scenario -eq 'empty') {$rect.IsEmpty=$true}
 if($scenario -eq 'zero') {$rect.Width=0}
 if($scenario -eq 'negative') {$rect.Height=-1}
 if($scenario -eq 'nan') {$rect.X=[double]::NaN}
 if($scenario -eq 'infinite') {$rect.Y=[double]::PositiveInfinity}
 $errorCode='none';$value=$null;try {$value=Get-UiaFocusedTextPoint} catch {$errorCode=$_.Exception.Message}
 $rows+=@{scenario=$scenario;error=$errorCode;value=$value}
}
$rows | ConvertTo-Json -Depth 6 -Compress`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: driver, windowsHide: true, encoding: 'utf8', timeout: 20000 });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr); cached = JSON.parse(result.stdout.trim()); return cached;
}
test('production focused field point comes from the current native rectangle, not old screenshot coordinates', () => {
  const row = fixture().find(r => r.scenario === 'safe');
  assert.equal(row.error, 'none'); assert.deepEqual(row.value.point, { x: 70, y: 65 });
  assert.deepEqual(row.value.info.runtimeId, [42, 7]);
});
test('missing, hidden, empty, invalid or nonfinite native field bounds cannot supply a text point', () => {
  for (const row of fixture().filter(r => r.scenario !== 'safe')) {
    assert.equal(row.error, 'focus_target_not_safe', row.scenario); assert.equal(row.value, null);
  }
});
