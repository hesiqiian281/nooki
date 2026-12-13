'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
const { fieldSensitivePattern } = require('./windows-input-fixture');
const { sliceBetween } = require('../scripts/test-slice.cjs');
let cached;
function fixture() {
  if (cached) return cached;
  const field = sliceBetween(source, 'function Get-TextFieldDiagnostic', '# Host-only proof');
  const exact = sliceBetween(source, 'function Assert-ConfirmedTarget', '# Host-only exact target');
  const safePoint = sliceBetween(source, 'function Assert-SafePoint', 'function Get-DisplayInfo');
  const scopes = sliceBetween(source, 'function Test-FieldBusinessContext', 'function Get-UiaPointInfo');
  const branch = sliceBetween(source, "  if ($action.PSObject.Properties.Name -contains 'useConfirmedFocus'", "  Write-Result @{ ok=$true; status='input_sent'; type=$type }");
  assert(field && exact && safePoint && branch);
  assert.doesNotMatch(field + exact + safePoint + branch, /DllImport|Process\.Start|SendKeys|Clipboard/);
  // Entire production confirmation + input dispatch, with only managed counters.
  // No production Add-Type/Win32 imports, worker or real input helper entry runs.
  const script = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
public static class WhaleWin32 {
 public static int Mouse, Characters, Keys, Wheel, Pointer; public static bool Obscured;
 public static bool ForegroundIs(object h) { return true; }
 public static bool FocusIsWithin(object h) { return true; }
 public static bool PointInClient(object h,int x,int y) { return true; }
 public static bool PointBelongsTo(object h,int x,int y) { return !Obscured; }
 public static void MovePointer(int x,int y) { Pointer++; }
 public static void SendMouse(int f,int n) { Mouse++; }
 public static void SendUnicode(string text) { Characters++; }
 public static void SendWheel(int n) { Wheel++; }
 public static void SendVirtualKey(ushort key,bool up) { Keys++; }
 public static void Sleep(int n) {}
}
'@
${fieldSensitivePattern(source)}
${field}
${exact}
${safePoint}
${scopes}
function Assert-FocusRestoreDeadline($expiry) {if($expiry -le 1) {throw 'expired'}}
function Assert-ExpectedRect($window,$wr,$cr,$dpi) {}
function Enc($value) {return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value))}
function Get-UiaPointInfo($x,$y) {
 $script:PointReads++; $info=$script:known.Clone()
 if($x -ge 30) {$info.runtimeId=@(42,8)}
 if($script:scenario -eq 'changed') {$info.runtimeId=@(42,99)}
 return $info
}
function Get-UiaFocusInfo {
 $script:FocusReads++; $info=$script:known.Clone()
 if($script:scenario -eq 'changed' -or ($script:kind -eq 'hotkey' -and $script:scenario -eq 'obscured')) {$info.runtimeId=@(42,99)}
 if($script:scenario -eq 'unlabelled_focus_swap') {$info.runtimeId=@(42,99)}
 if($script:scenario -eq 'unlabelled_focus_password') {$info.isPassword=$true}
 if($script:scenario -eq 'unlabelled_focus_readonly') {$info.readOnly=$true}
 if($script:scenario -eq 'unlabelled_focus_unknown') {$info.readOnly=$null}
 if($script:scenario -eq 'unlabelled_focus_label') {$info.labelBase64=(Enc 'Password')}
 if($script:scenario -eq 'focused_changed' -or ($script:scenario -eq 'focused_post_point_swap' -and $script:FocusReads -gt 1)) {$info.runtimeId=@(42,99)}
 if($script:scenario -eq 'focused_password') {$info.isPassword=$true}
 if($script:scenario -eq 'focused_readonly') {$info.readOnly=$true}
 if($script:scenario -like 'delete_late_*' -and $script:FocusReads -gt 2) {
  if($script:scenario -eq 'delete_late_swap') {$info.runtimeId=@(42,99)}
  if($script:scenario -eq 'delete_late_readonly') {$info.readOnly=$true}
  if($script:scenario -eq 'delete_late_password') {$info.isPassword=$true}
 }
 return $info
}
function Get-UiaFocusedTextPoint {return @{info=(Get-UiaFocusInfo);point=@{x=100;y=200}}}
$known=@{available=$true;processId=42;runtimeId=@(42,7);controlTypeBase64=(Enc 'ControlType.Edit');labelBase64=(Enc 'Message');isPassword=$false;enabled=$true;keyboardFocusable=$true;readOnly=$false}
$target=@{pid=42;handle='fixture'}; $rows=@()
foreach($kind in @('click','double_click','drag','scroll','type_text','hotkey')) {
 $scenarios=@('valid','empty','extra','changed','obscured')
 if($kind -eq 'type_text') {$scenarios+=@('unlabelled_valid','unlabelled_no_consent','unlabelled_string_consent','unlabelled_missing_proof','unlabelled_unknown','unlabelled_password','unlabelled_pane','unlabelled_readonly','unlabelled_focus_swap','unlabelled_focus_password','unlabelled_focus_readonly','unlabelled_focus_unknown','unlabelled_focus_label')}
 if($kind -eq 'type_text') {$scenarios+=@('focused_valid','focused_old_point_changed','focused_changed','focused_password','focused_readonly','focused_context','focused_expired','focused_obscured','focused_post_point_swap','focused_string_flag','focused_missing_proof','focused_long_text')}
 if($kind -eq 'hotkey') {$scenarios+=@('business_search','business_lost_search','business_confirmed_unknown','business_changed','business_expired')}
 if($kind -eq 'hotkey') {$scenarios+=@('delete_safe','delete_late_swap','delete_late_readonly','delete_late_password','delete_expired','delete_context','delete_no_scope','delete_two_proofs')}
 foreach($scenario in $scenarios) {
  [WhaleWin32]::Mouse=0; [WhaleWin32]::Characters=0; [WhaleWin32]::Keys=0; [WhaleWin32]::Wheel=0; [WhaleWin32]::Pointer=0
  [WhaleWin32]::Obscured=($scenario -eq 'focused_obscured' -or ($scenario -eq 'obscured' -and $kind -ne 'hotkey'))
  $PointReads=0; $FocusReads=0; $script:TextDiagnostic=$null; $script:DiagnosticPoint=$null; $inputStarted=$false
  $known.labelBase64=(Enc 'Message'); $known.isPassword=$false; $known.readOnly=$false; $known.controlTypeBase64=(Enc 'ControlType.Edit')
  $known.Remove('fieldContext')
  if($scenario -like 'unlabelled_*') {$known.labelBase64=(Enc '')}
  if($scenario -eq 'unlabelled_unknown') {$known.readOnly=$null}
  if($scenario -eq 'unlabelled_password') {$known.isPassword=$true}
  if($scenario -eq 'unlabelled_pane') {$known.controlTypeBase64=(Enc 'ControlType.Pane')}
  if($scenario -eq 'unlabelled_readonly') {$known.readOnly=$true}
  $proofs=@($known.Clone()); if($kind -eq 'drag') {$second=$known.Clone(); $second.runtimeId=@(42,8); $proofs+=@($second)}
  if($scenario -eq 'empty') {$proofs=@()}; if($scenario -eq 'extra') {$proofs+=@($known.Clone())}
  $payload=@{type=$kind;point=@{x=10;y=20};start=@{x=10;y=20};end=@{x=30;y=40};expectedTargets=$proofs;durationMs=100;text='fixture';combo='ENTER';direction='down';notches=1}
  if($scenario -like 'focused_*') {
   $payload.useConfirmedFocus=$true;$payload.confirmedFocusExpiresAtMs=100;$payload.allowUnlabelledText=$true
   $known.labelBase64=(Enc '');$payload.expectedTargets=@($known.Clone())
   $known.fieldContext=@{version=1;source='uia-context-v1';role='unknown';sensitive=$false;uniqueEdit=$true;
    contextHash=('a'*64);anchorHash=('b'*64);businessVersion=1;businessProfile='uia-stable-peers-v1';businessHash=('d'*64)}
   $payload.ordinaryFieldScope=@{version=1;role='ordinary_text';contextHash=('a'*64);anchorHash=('b'*64);
    businessVersion=1;businessProfile='uia-stable-peers-v1';businessHash=('d'*64);expiresAtMs=100}
   if($scenario -eq 'focused_old_point_changed') {$payload.point=@{x=30;y=40}}
   if($scenario -eq 'focused_context') {$known.fieldContext.businessHash=('e'*64)}
   if($scenario -eq 'focused_expired') {$payload.confirmedFocusExpiresAtMs=1}
   if($scenario -eq 'focused_string_flag') {$payload.useConfirmedFocus='true'}
   if($scenario -eq 'focused_missing_proof') {$payload.Remove('expectedTargets')}
   if($scenario -eq 'focused_long_text') {$payload.text=('x'*281)}
  }
  if($scenario -like 'business_*' -or $scenario -like 'delete_*') {
   $known.fieldContext=@{version=1;source='uia-context-v1';role='unknown';sensitive=$false;uniqueEdit=$true;
    contextHash=('c'*64);anchorHash=('b'*64);businessVersion=1;businessProfile='uia-stable-peers-v1';businessHash=('d'*64)}
   $payload.ordinaryFieldScope=@{version=1;role='search_query';contextHash=('a'*64);anchorHash=('b'*64);
    businessVersion=1;businessProfile='uia-stable-peers-v1';businessHash=('d'*64);expiresAtMs=100}
   if($scenario -eq 'business_search') {$known.fieldContext.role='search_query'}
   if($scenario -in @('business_confirmed_unknown','business_changed','business_expired')) {$payload.ordinaryFieldScope.role='ordinary_text'}
   if($scenario -eq 'business_changed') {$known.fieldContext.businessHash=('e'*64)}
   if($scenario -eq 'business_expired') {$payload.ordinaryFieldScope.expiresAtMs=1}
   if($scenario -like 'delete_*') {$payload.combo='DELETE';$payload.ordinaryFieldScope.role='ordinary_text'}
   if($scenario -eq 'delete_expired') {$payload.ordinaryFieldScope.expiresAtMs=1}
   if($scenario -eq 'delete_context') {$known.fieldContext.businessHash=('e'*64)}
   if($scenario -eq 'delete_no_scope') {$payload.Remove('ordinaryFieldScope')}
   if($scenario -eq 'delete_two_proofs') {$payload.expectedTargets=@($known.Clone(),$known.Clone())}
  }
  if($scenario -like 'unlabelled_*' -and $scenario -ne 'unlabelled_no_consent') {$payload.allowUnlabelledText=$true}
  if($scenario -eq 'unlabelled_string_consent') {$payload.allowUnlabelledText='true'}
  if($scenario -eq 'unlabelled_missing_proof') {$payload.Remove('expectedTargets')}
  # Crucial: JSON roundtrip produces PSCustomObject, not a Hashtable with Count.
  $action=($payload | ConvertTo-Json -Depth 8 -Compress | ConvertFrom-Json); $type=[string]$action.type
  $errorCode='none'; try {${branch}} catch {$errorCode=$_.Exception.Message}
  $rows+=@{kind=$kind;scenario=$scenario;error=$errorCode;pointCount=$confirmedPoints.Count;proofCount=$expectedTargets.Count;
    mouse=[WhaleWin32]::Mouse;characters=[WhaleWin32]::Characters;keys=[WhaleWin32]::Keys;wheel=[WhaleWin32]::Wheel;
    pointReads=$PointReads;focusReads=$FocusReads;inputStarted=$inputStarted;fieldReason=$script:TextDiagnostic.reason}
 }
}
$rows | ConvertTo-Json -Depth 5 -Compress
`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 131072 });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr); cached = JSON.parse(result.stdout.trim()); return cached;
}

test('actual confirmed click and double-click keep one JSON point and validate identity before mock input', () => {
  for (const kind of ['click', 'double_click']) {
    const row = fixture().find(r => r.kind === kind && r.scenario === 'valid');
    assert.equal(row.error, 'none'); assert.equal(row.pointCount, 1); assert.equal(row.proofCount, 1);
    assert.equal(row.pointReads, 1); assert.equal(row.mouse, kind === 'click' ? 2 : 4);
  }
});

test('ordinary editing Delete rechecks current exact writable field immediately before mock key delivery', () => {
  const rows = fixture().filter(r => r.scenario.startsWith('delete_'));
  assert.equal(rows.length, 8);
  const safe = rows.find(r => r.scenario === 'delete_safe'); assert.equal(safe.error, 'none'); assert.equal(safe.keys, 2);
  // Delete is an editing exception, never a global key: without the verified field scope
  // and exactly one confirmed identity the gesture is refused before any key is sent.
  for (const scenario of ['delete_no_scope', 'delete_two_proofs']) {
    const row = rows.find(r => r.scenario === scenario);
    assert.equal(row.error, 'confirmation_target_invalid', scenario);
    assert.equal(row.keys, 0, scenario);
  }
  for (const row of rows.filter(r => r.scenario !== 'delete_safe')) {
    assert.notEqual(row.error, 'none', row.scenario); assert.equal(row.keys, 0, row.scenario);
    assert.equal(row.mouse, 0); assert.equal(row.characters, 0);
  }
});

test('actual confirmed drag retains both points and checks both identities before mock mouse-down', () => {
  const row = fixture().find(r => r.kind === 'drag' && r.scenario === 'valid');
  assert.equal(row.error, 'none'); assert.equal(row.pointCount, 2); assert.equal(row.proofCount, 2);
  assert.equal(row.pointReads, 2); assert.equal(row.mouse, 2);
});

test('confirmed scroll, text and hotkey still execute their existing guarded branches', () => {
  for (const kind of ['scroll', 'type_text', 'hotkey']) {
    const row = fixture().find(r => r.kind === kind && r.scenario === 'valid'); assert.equal(row.error, 'none');
    assert.equal(row.proofCount, 1);
    if (kind === 'scroll') assert.equal(row.wheel, 1);
    if (kind === 'type_text') { assert.equal(row.characters, 1); assert.equal(row.focusReads, 1); }
    if (kind === 'hotkey') { assert.equal(row.keys, 2); assert.equal(row.focusReads, 1); }
  }
});

test('production Enter dispatch rejects cached search guesses and expired or changed business evidence before key injection', () => {
  for (const scenario of ['business_search', 'business_confirmed_unknown']) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.equal(row.error, 'none', scenario); assert.equal(row.keys, 2); assert.equal(row.mouse + row.characters, 0);
  }
  for (const scenario of ['business_lost_search', 'business_changed', 'business_expired']) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.equal(row.error, scenario === 'business_expired' ? 'expired' : 'field_scope_changed', scenario);
    assert.equal(row.keys + row.mouse + row.characters, 0); assert.equal(row.inputStarted, false);
  }
});

test('production confirmed text uses the proved focus with no pointer or click, even when the old point now hits another widget', () => {
  for (const scenario of ['focused_valid', 'focused_old_point_changed']) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.equal(row.error, 'none', scenario); assert.equal(row.characters, 1);
    assert.equal(row.mouse, 0); assert.equal(row.pointReads, 0); assert.equal(row.keys, 0);
  }
});
test('confirmed-focus text rejects identity, password, readonly, business, expiry, obscuration or malformed host proof before input', () => {
  for (const scenario of ['focused_changed', 'focused_password', 'focused_readonly', 'focused_context', 'focused_expired',
    'focused_obscured', 'focused_post_point_swap', 'focused_string_flag', 'focused_missing_proof', 'focused_long_text']) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.notEqual(row.error, 'none', scenario);
    assert.equal(row.mouse + row.characters + row.keys, 0, scenario); assert.equal(row.inputStarted, false, scenario);
  }
});

test('empty or extra confirmation proofs remain terminal before any mock input', () => {
  for (const row of fixture().filter(r => ['empty', 'extra'].includes(r.scenario))) {
    assert.equal(row.error, 'confirmation_target_invalid', JSON.stringify(row));
    assert.equal(row.mouse + row.characters + row.keys + row.wheel, 0); assert.equal(row.inputStarted, false);
  }
});

test('changed native identity or point obscuration cannot be confirmed away or inject mock input', () => {
  for (const row of fixture().filter(r => ['changed', 'obscured'].includes(r.scenario))) {
    assert.match(row.error, /^(confirmation_target_changed|point_obscured)$/);
    assert.equal(row.mouse + row.characters + row.keys + row.wheel, 0); assert.equal(row.inputStarted, false);
  }
});

test('actual native branch permits a confirmed writable unlabelled Edit, but no consent, string flags or absent proof cannot authorize it', () => {
  const valid = fixture().find(r => r.scenario === 'unlabelled_valid');
  assert.equal(valid.error, 'none'); assert.equal(valid.characters, 1); assert.equal(valid.focusReads, 1);
  assert.equal(valid.fieldReason, 'confirmed_unlabelled');
  for (const scenario of ['unlabelled_no_consent', 'unlabelled_string_consent', 'unlabelled_missing_proof']) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.equal(row.error, 'text_target_not_safe'); assert.equal(row.fieldReason, 'label_empty');
    assert.equal(row.mouse + row.characters, 0); assert.equal(row.inputStarted, false);
  }
});

test('consent cannot bypass password, opaque Pane, read-only or unknown writability', () => {
  for (const [scenario, reason] of [['unlabelled_unknown', 'writability_unknown'], ['unlabelled_password', 'password_or_unknown'],
    ['unlabelled_pane', 'not_edit'], ['unlabelled_readonly', 'read_only']]) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.equal(row.error, 'text_target_not_safe'); assert.equal(row.fieldReason, reason);
    assert.equal(row.mouse + row.characters, 0);
  }
});

test('after-click focus changes reject all characters and retain the already-issued click as uncertain', () => {
  for (const scenario of ['unlabelled_focus_swap', 'unlabelled_focus_password', 'unlabelled_focus_readonly', 'unlabelled_focus_unknown', 'unlabelled_focus_label']) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.match(row.error, /^(confirmation_target_changed|text_target_not_safe)$/);
    assert.equal(row.mouse, 2); assert.equal(row.characters, 0); assert.equal(row.inputStarted, true);
  }
});
