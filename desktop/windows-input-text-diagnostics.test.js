'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'); const { spawnSync } = require('node:child_process');
const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
const { fieldSensitivePattern } = require('./windows-input-fixture');
const { sliceBetween } = require('../scripts/test-slice.cjs');

const DEFAULT_CASES = `@{name='safe';patch=@{}}, @{name='field_unavailable';patch=@{available=$false}},
 @{name='foreign_process';patch=@{processId=4}}, @{name='password_or_unknown';patch=@{isPassword=$null}},
 @{name='disabled_or_unknown';patch=@{enabled=$false}}, @{name='not_focusable';patch=@{keyboardFocusable=$false}},
 @{name='read_only';patch=@{readOnly=$true}}, @{name='runtime_id_missing';patch=@{runtimeId=@()}},
 @{name='not_edit';patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Pane'))}},
 @{name='label_empty';patch=@{labelBase64=''}},
 @{name='label_sensitive';patch=@{labelBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('PRIVATE password'))}},
 @{name='label_encoding_invalid';patch=@{labelBase64='!'} }`;

function fixture(cases = DEFAULT_CASES) {
  const functions = sliceBetween(source, 'function Get-TextFieldDiagnostic(', '# Host-only proof from the inspected target');
  assert(functions.includes('function Assert-SafeTextField')); assert.doesNotMatch(functions, /WhaleWin32|SendInput|SendUnicode|Add-Type/);
  const script = `$ErrorActionPreference='Stop'
${fieldSensitivePattern(source)}
${functions}
$base=@{available=$true;processId=3;isPassword=$false;enabled=$true;keyboardFocusable=$true;readOnly=$false;runtimeId=@(42,1);controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Edit'));labelBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('Ordinary input'))}
$target=@{pid=3}
$cases=@(
${cases}
)
$rows=@(foreach($case in $cases) {
 $info=$base.Clone(); foreach($key in $case.patch.Keys) {$info[$key]=$case.patch[$key]}
 $script:AllowDocumentText = ($case.doc -eq $true)
 $errorCode='none'; try {Assert-SafeTextField $info $target 'focus'} catch {$errorCode=$_.Exception.Message}
 @{case=$case.case;name=$case.name;error=$errorCode;diagnostic=$script:TextDiagnostic}
})
$rows | ConvertTo-Json -Depth 5 -Compress
`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 65536 });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout.trim());
}

test('actual PowerShell text guard preserves every refusal and emits specific content-free reasons without native APIs', () => {
  for (const row of fixture()) {
    assert.equal(row.error, row.name === 'safe' ? 'none' : 'text_target_not_safe', row.name);
    assert.equal(row.diagnostic.reason, row.name); assert.equal(row.diagnostic.phase, 'focus');
    assert.doesNotMatch(JSON.stringify(row), /PRIVATE|Ordinary input|labelBase64|runtimeId|processId/);
  }
});

test('resident request resets diagnostic state and failure geometry uses the actual execute point', () => {
  assert.match(source, /function Invoke-SingleRequest \{\s*\$inputStarted = \$false\s*\$script:TextDiagnostic = \$null/);
  assert.match(source, /requestedX = .*\$action\.point\.x/);
  assert.match(source, /\$script:DiagnosticPoint = \$null/);
  assert.match(source, /function Assert-SafePoint[^}]*\$script:DiagnosticPoint = @\{ x=\$x; y=\$y \}/);
  assert.match(source, /requestedX = .*\$script:DiagnosticPoint\.x/);
  assert.match(source, /Assert-SafeTextField \$focused \$target 'focus'/);
});

test('full production PowerShell parses without executing native initialization or input', () => {
  const driver = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); $tokens=$null; $parseErrors=$null; '
    + '$null=[Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(),[ref]$tokens,[ref]$parseErrors); '
    + 'if($parseErrors.Count){$parseErrors | ForEach-Object {$_.Message}; exit 1}';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(driver, 'utf16le').toString('base64')],
    { input: source, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stdout + result.stderr);
});

// Notepad's document area is ControlType.Document (RichEditD2DPT) and Word's is Document too, so the
// Edit-only gate refused every keystroke in real run f7471f9ebdd8. The gate widens only when the host
// minted $script:AllowDocumentText for this one text action; the refusal word stays not_edit, and
// writability, non-password and focusability are still required on top of the flag.
test('Document and RichEdit body-text controls stay not_edit unless the host minted allowDocumentText', () => {
  const rows = fixture(`
 @{case='document_without_flag';name='not_edit';doc=$false;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Document'))}},
 @{case='richedit_without_flag';name='not_edit';doc=$false;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.RichEdit'))}},
 @{case='pane_with_flag';name='not_edit';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Pane'))}},
 @{case='edit_with_flag';name='safe';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Edit'))}},
 @{case='document_with_flag';name='safe';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Document'))}},
 @{case='richedit_with_flag';name='safe';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.RichEdit'))}},
 @{case='document_flag_read_only';name='read_only';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Document'));readOnly=$true}},
 @{case='document_flag_writability_unknown';name='not_edit';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Document'));readOnly=$null}},
 @{case='document_flag_password';name='password_or_unknown';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Document'));isPassword=$true}},
 @{case='document_flag_password_unknown';name='password_or_unknown';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Document'));isPassword=$null}},
 @{case='document_flag_not_focusable';name='not_focusable';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Document'));keyboardFocusable=$false}},
 @{case='document_flag_sensitive_label';name='label_sensitive';doc=$true;patch=@{controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Document'));labelBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('PRIVATE password')) }}
`);
  assert.equal(new Set(rows.map(row => row.case)).size, rows.length);
  for (const row of rows) {
    assert.equal(row.diagnostic.reason, row.name, row.case);
    assert.equal(row.error, row.name === 'safe' ? 'none' : 'text_target_not_safe', row.case);
    assert.equal(row.diagnostic.phase, 'focus', row.case);
  }
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|Ordinary input|labelBase64|runtimeId|processId/);
});

test('the document permission is a per-request host flag that only a real boolean action field can raise', () => {
  assert.match(source, /function Invoke-SingleRequest \{[\s\S]{0,800}?\$script:AllowDocumentText = \$false/);
  assert.match(source, /\$action\.allowDocumentText -is \[bool\] -and \$action\.allowDocumentText -eq \$true\) \{\s*\$script:AllowDocumentText = \$true/);
});
