'use strict';
// A2a-03: a label read that throws used to be indistinguishable from "no label", so the
// empty-label branch returned confirmed_unlabelled before any sensitive-word check.
// A2a-02: the field-sensitive vocabulary existed twice and the pre-write copy was missing
// words the field-context copy already refused.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
const { fieldSensitivePattern } = require('./windows-input-fixture');
const { sliceBetween } = require('../scripts/test-slice.cjs');

function run(script) {
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 131072 });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout.trim());
}

const DECODED = fieldSensitivePattern(source).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

test('an empty label still scans the element own names against the shared table before any write', () => {
  const body = sliceBetween(source, 'function Get-UiaElementInfo(', 'function Get-UiaContextParent');
  assert.ok(body.startsWith('function Get-UiaElementInfo'), body.slice(0, 80));
  assert.doesNotMatch(body, /DllImport|SendInput|Add-Type/);
  assert.match(body, /catch \{ \$label = ''; \$labelFailed = \$true \}/);
  assert.match(body, /labelFailed=\$labelFailed; unlabelledSensitive=\$unlabelledSensitive/);
  assert.match(body, /\$probeName -match \$script:FieldSensitiveNamePattern/);
  assert.match(body, /\$probeRest -match \$script:FieldSensitivePattern/);
  // PowerShell 5.1 swallows an exception raised by a property getter - verified: the read
  // returns $null and leaves $Error empty - so an unreadable element cannot be reproduced
  // from a stub here. The flag such a read sets is exercised by the Assert-SafeTextField
  // test below; this test covers what the read leaves behind: an empty label, which must
  // still be matched against the table instead of being taken as proof of harmlessness.
  const script = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
namespace System.Windows.Automation { public static class AutomationElement { public static int IsPasswordProperty = 0; } }
'@
${fieldSensitivePattern(source)}
function Get-UiaFieldContext($element) { return $null }
function Get-UiaWritableState($element) { return @{enabled=$true;keyboardFocusable=$true;readOnly=$false} }
${body}
function Wrap($current) {
 $element=[pscustomobject]@{Current=$current}
 $element | Add-Member -MemberType ScriptMethod -Name GetCurrentPropertyValue -Value { param($property) return $false }
 $element | Add-Member -MemberType ScriptMethod -Name GetRuntimeId -Value { return @(42,7) }
 return $element
}
function Plain($name,$class,$id,$help) {
 return Wrap ([pscustomobject]@{ControlType=[pscustomobject]@{ProgrammaticName='ControlType.Edit'};ProcessId=42;LabeledBy=$null;
  Name=$name;ClassName=$class;AutomationId=$id;HelpText=$help})
}
function Labelled($label) {
 $current=[pscustomobject]@{ControlType=[pscustomobject]@{ProgrammaticName='ControlType.Edit'};ProcessId=42;ClassName='Fixture';AutomationId='';HelpText='';
  Name='credential helper';LabeledBy=[pscustomobject]@{Current=[pscustomobject]@{Name=$label}}}
 return Wrap $current
}
$rows=@(foreach($case in @(
 @{name='unlabelled_sensitive_name';element=(Plain 'password field' 'Fixture' '' '')},
 @{name='unlabelled_sensitive_class';element=(Plain $null 'LoginEdit' '' '')},
 @{name='unlabelled_sensitive_id';element=(Plain $null 'Fixture' 'token-box' '')},
 @{name='unlabelled_sensitive_help';element=(Plain $null 'Fixture' '' 'bank card number')},
 @{name='unlabelled_sensitive_cjk_help';element=(Plain $null 'Fixture' '' ([char]0x9a8c+[char]0x8bc1+[char]0x7801))},
 @{name='unlabelled_plain';element=(Plain 'friend nickname' 'Fixture' '' '')},
 @{name='unlabelled_nickname_like_word';element=(Plain 'Monkey' 'Fixture' '' '')},
 @{name='labelled_skips_probe';element=(Labelled 'Message')}
)) {
 $info=Get-UiaElementInfo $case.element
 @{name=$case.name;available=$info.available;labelEmpty=(-not $info.labelBase64);labelFailed=$info.labelFailed;unlabelledSensitive=$info.unlabelledSensitive;
  runtimeId=@($info.runtimeId);readOnly=$info.readOnly}
})
ConvertTo-Json -InputObject $rows -Depth 5 -Compress
`;
  const rows = run(script);
  const row = name => rows.find(value => value.name === name);
  for (const name of ['unlabelled_sensitive_name', 'unlabelled_sensitive_class', 'unlabelled_sensitive_id', 'unlabelled_sensitive_help', 'unlabelled_sensitive_cjk_help']) {
    assert.equal(row(name).labelEmpty, true, name); assert.equal(row(name).unlabelledSensitive, true, name);
  }
  assert.deepEqual(row('unlabelled_plain'), { name: 'unlabelled_plain', available: true, labelEmpty: true, labelFailed: false, unlabelledSensitive: false, runtimeId: [42, 7], readOnly: false });
  assert.equal(row('unlabelled_nickname_like_word').unlabelledSensitive, false, 'a nickname that merely contains a weak English word stays ordinary');
  assert.equal(row('labelled_skips_probe').unlabelledSensitive, false, 'a readable label keeps the old labelled path');
  assert.doesNotMatch(JSON.stringify(rows), /password field|friend nickname|LoginEdit|token-box|bank card number|credential helper|Message/);
});
test('a confirmed unlabelled field is refused when the label was unreadable or its own names are sensitive', () => {
  const field = sliceBetween(source, 'function Get-TextFieldDiagnostic(', '# Host-only proof');
  const exact = sliceBetween(source, 'function Assert-ConfirmedTarget', '# Host-only exact target');
  assert.ok(field.includes('function Assert-SafeTextField') && exact.includes('function Assert-ConfirmedTarget'));
  const script = `$ErrorActionPreference='Stop'
${fieldSensitivePattern(source)}
${field}
${exact}
function Enc($value) { return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value)) }
$base=@{available=$true;processId=3;isPassword=$false;enabled=$true;keyboardFocusable=$true;readOnly=$false;runtimeId=@(42,1);
 controlTypeBase64=(Enc 'ControlType.Edit');labelBase64=(Enc '')}
$target=@{pid=3}
$cases=@(
 @{name='label_unavailable';patch=@{labelFailed=$true}},
 @{name='sensitive_unlabelled';patch=@{unlabelledSensitive=$true}},
 @{name='unreadable_and_sensitive';patch=@{labelFailed=$true;unlabelledSensitive=$true}},
 @{name='confirmed_unlabelled';patch=@{}},
 @{name='label_sensitive_login';patch=@{labelBase64=(Enc 'Login')}},
 @{name='label_sensitive_code';patch=@{labelBase64=(Enc ([string][char]0x9a8c+[char]0x8bc1+[char]0x7801))}}
)
$rows=@(foreach($case in $cases) {
 $info=$base.Clone(); foreach($key in $case.patch.Keys) {$info[$key]=$case.patch[$key]}
 $errorCode='none'; try {Assert-SafeTextField $info $target 'focus' $info} catch {$errorCode=$_.Exception.Message}
 @{name=$case.name;error=$errorCode;diagnostic=$script:TextDiagnostic}
})
$rows | ConvertTo-Json -Depth 5 -Compress
`;
  const rows = run(script);
  for (const name of ['label_unavailable', 'sensitive_unlabelled', 'unreadable_and_sensitive', 'label_sensitive_login', 'label_sensitive_code']) {
    const row = rows.find(value => value.name === name);
    assert.equal(row.error, 'text_target_not_safe', name);
    assert.equal(row.diagnostic.phase, 'focus', name);
    assert.notEqual(row.diagnostic.reason, 'confirmed_unlabelled', name);
  }
  assert.equal(rows.find(value => value.name === 'label_unavailable').diagnostic.reason, 'label_unavailable');
  assert.equal(rows.find(value => value.name === 'sensitive_unlabelled').diagnostic.reason, 'sensitive_unlabelled');
  assert.equal(rows.find(value => value.name === 'unreadable_and_sensitive').diagnostic.reason, 'label_unavailable');
  assert.equal(rows.find(value => value.name === 'label_sensitive_login').diagnostic.reason, 'label_sensitive');
  assert.equal(rows.find(value => value.name === 'label_sensitive_code').diagnostic.reason, 'label_sensitive');
  const plain = rows.find(value => value.name === 'confirmed_unlabelled');
  assert.equal(plain.error, 'none', 'an ordinary unlabelled field still reaches the approved path');
  assert.equal(plain.diagnostic.reason, 'confirmed_unlabelled'); assert.equal(plain.diagnostic.labelPresent, false);
  assert.doesNotMatch(JSON.stringify(rows), /Login|[\u9a8c\u8bc1\u7801]|labelBase64/);
});

test('one field-sensitivity table carries every word both former copies refused', () => {
  const line = /^\$script:FieldSensitivePattern='(.*)'$/m.exec(source);
  assert.ok(line, 'the base table must exist');
  assert.match(line[1], /^\(\?i\)/, 'the table keeps the case-insensitive prefix');
  assert.doesNotMatch(line[1], /[^\x00-\x7f]/, 'non-ASCII words stay \\uXXXX escapes');
  for (const word of ['password', 'passcode', 'credential', 'security', 'account', 'login', 'payment', 'secret', 'private',
    'privacy', 'billing', 'email', 'phone', 'token', 'key', 'card number', 'security code',
    '\u5bc6\u7801', '\u9a8c\u8bc1\u7801', '\u767b\u5f55', '\u652f\u4ed8', '\u53e3\u4ee4', '\u51ed\u636e', '\u5bc6\u94a5',
    '\u4ee4\u724c', '\u79d8\u5bc6', '\u79c1\u5bc6', '\u9690\u79c1', '\u8d26\u5355', '\u8d26\u6237', '\u8d26\u53f7',
    '\u90ae\u7bb1', '\u90ae\u4ef6', '\u624b\u673a', '\u7535\u8bdd', '\u4ed8\u6b3e', '\u94f6\u884c\u5361', '\u5b89\u5168\u7801']) {
    assert.ok(DECODED.includes(word), 'base table lost ' + word);
  }
  for (const word of ['login', '\u9a8c\u8bc1\u7801', 'email', '\u94f6\u884c\u5361'])
    assert.ok(DECODED.includes(word), 'the pre-write guard would lose ' + word);
  assert.equal(source.split("'(?i)password|").length - 1, 3, 'three named tables, no inline copies');
  assert.ok(source.split('$script:FieldSensitivePattern').length - 1 >= 3, 'vendor-text guards match the full table');
  assert.ok(source.split('$script:FieldContextSensitivePattern').length - 1 >= 3, 'the context guard reads the narrow table');
  assert.equal(source.split('$script:FieldSensitiveNamePattern').length - 1, 2, 'the own-name probe uses the shortest list and nothing else');
});

test('action and navigation words stay in their own tables, not in the field-sensitivity one', () => {
  const popup = /^\$script:PopupDangerPattern='(.*)'$/m.exec(source);
  const nav = /^\$script:NamedRowDenyPattern='(.*)'$/m.exec(source);
  assert.ok(popup && nav);
  const decodedPopup = popup[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const decodedNav = nav[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  for (const word of ['delete', '\u5220\u9664', '\u53d1\u9001']) assert.ok(decodedPopup.includes(word), word);
  for (const word of ['search', '\u641c\u7d22', '\u804a\u5929\u8bb0\u5f55']) assert.ok(decodedNav.includes(word), word);
  for (const table of [decodedPopup, decodedNav]) {
    for (const word of ['password', 'passcode', 'credential', 'token', '\u5bc6\u7801', '\u94f6\u884c\u5361'])
      assert.equal(table.includes(word), false, 'field-sensitivity word leaked into a click-word table: ' + word);
  }
  assert.match(source, /# Action words only - not field-sensitivity words/);
  assert.match(source, /# Navigation-row words only - not field-sensitivity words/);
});
