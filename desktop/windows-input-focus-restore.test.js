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
  const safe = sliceBetween(source, 'function Assert-SafePoint', 'function Get-DisplayInfo');
  const restore = sliceBetween(source, 'function Restore-ConfirmedTextFocus', 'function Invoke-SingleRequest');
  const business = sliceBetween(source, 'function Test-FieldBusinessContext', 'function Get-OrdinaryFieldScopeDiagnostic');
  const focusBranch = sliceBetween(source, "  if ($Mode -eq 'focus') {", "  if ($Mode -eq 'inspect') {");
  assert.doesNotMatch(field + exact + safe + restore, /DllImport|SendUnicode|SendMouse|SendVirtualKey|MovePointer|Clipboard/);
  const script = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
public static class WhaleWin32 {
 public static bool Obscured, Lost; public static int Inputs, WindowFocus;
 public static bool SetForegroundWindow(object h) { WindowFocus++; return true; }
 public static void Sleep(int ms) {}
 public static bool ForegroundIs(object h) { return !Lost; }
 public static bool FocusIsWithin(object h) { return !Lost; }
 public static bool PointInClient(object h,int x,int y) { return true; }
 public static bool PointBelongsTo(object h,int x,int y) { return !Obscured; }
}
'@
${fieldSensitivePattern(source)}
${field}
${exact}
${safe}
${business}
${restore}
function Enc($v) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($v)) }
function Get-FocusRestoreCandidates($target) { $script:candidates }
function Get-UiaElementInfo($element) { $element.Info.Clone() }
function Get-UiaFocusInfo { $script:focused }
function MakeElement($info) {
 $element=[pscustomobject]@{Info=$info;Current=[pscustomobject]@{ProcessId=$info.processId;IsOffscreen=$false;
  BoundingRectangle=[pscustomobject]@{IsEmpty=$false;X=10;Y=20;Width=100;Height=50}}}
 $element | Add-Member -MemberType ScriptMethod -Name GetRuntimeId -Value { $this.Info.runtimeId }
 $element | Add-Member -MemberType ScriptMethod -Name SetFocus -Value {
  $script:sets++; $script:focused=$this.Info.Clone()
  if($script:scenario -eq 'post_runtime') {$script:focused.runtimeId=@(42,99)}
  if($script:scenario -eq 'post_password') {$script:focused.isPassword=$true}
  if($script:scenario -eq 'post_label') {$script:focused.labelBase64=(Enc 'PRIVATE-new-purpose')}
  if($script:scenario -eq 'post_writable') {$script:focused.readOnly=$null}
  if($script:scenario -eq 'post_foreground') {[WhaleWin32]::Lost=$true}
 }
 return $element
}
$target=@{pid=42;handle='fixture'}; $rows=@()
foreach($scenario in @('safe','missing','duplicate','rebuilt','label','password','foreign','readonly','unknown','disabled','not_focusable','opaque','offscreen','obscured','invalid','expired','no_deadline','post_runtime','post_password','post_label','post_writable','post_foreground','logical_rebuilt','logical_changed','logical_ambiguous','logical_unknown','logical_password',
 'logical_display_rebuilt','logical_business_changed','logical_business_missing','logical_display_ambiguous',
 'runtime_refreshed','runtime_role','runtime_ambiguous','runtime_sensitive','runtime_profile',
 'draft_unchanged','draft_addressee_changed','draft_anchor_changed','logical_draft_rebuilt')) {
 $info=@{available=$true;processId=42;runtimeId=@(42,7);controlTypeBase64=(Enc 'ControlType.Edit');labelBase64=(Enc '');isPassword=$false;enabled=$true;keyboardFocusable=$true;readOnly=$false}
 $proof=($info | ConvertTo-Json -Depth 5 -Compress | ConvertFrom-Json)
 if($scenario -like 'logical_*' -or $scenario -like 'runtime_*' -or $scenario -like 'draft_*') {
  $c=@{version=1;source='uia-context-v1';role='search_query';sensitive=$false;uniqueEdit=$true;parentRuntimeId=@(42,2);contextHash=('a'*64);anchorHash=('b'*64)}
  if($scenario -in @('logical_display_rebuilt','logical_business_changed','logical_business_missing','logical_display_ambiguous')) {
   $c.businessVersion=1;$c.businessProfile='uia-stable-peers-v1';$c.businessHash=('d'*64)
  }
  $proof | Add-Member -NotePropertyName logicalFieldContext -NotePropertyValue $c.Clone()
  $info.fieldContext=$c.Clone()
  if($scenario -like 'logical_*') {$info.runtimeId=@(42,99)}
  if($scenario -eq 'runtime_refreshed') {
   $proof.logicalFieldContext.businessVersion=1;$proof.logicalFieldContext.businessProfile='uia-stable-peers-v1';$proof.logicalFieldContext.businessHash=('d'*64)
   $info.fieldContext.businessVersion=1;$info.fieldContext.businessProfile='uia-stable-peers-v1';$info.fieldContext.businessHash=('e'*64)
   $info.fieldContext.contextHash=('c'*64);$info.fieldContext.anchorHash=('f'*64);$info.fieldContext.parentRuntimeId=@(42,9)
  }
  if($scenario -eq 'runtime_role') {$info.fieldContext.role='unknown'}
  if($scenario -eq 'runtime_ambiguous') {$info.fieldContext.uniqueEdit=$false}
  if($scenario -eq 'runtime_sensitive') {$info.fieldContext.sensitive=$true}
  if($scenario -eq 'runtime_profile') {
   $proof.logicalFieldContext.businessVersion=1;$proof.logicalFieldContext.businessProfile='uia-stable-peers-v1';$proof.logicalFieldContext.businessHash=('d'*64)
  }
  if($c.businessProfile) {$info.fieldContext.contextHash=('c'*64)}
  if($scenario -eq 'logical_business_changed') {$info.fieldContext.businessHash=('e'*64)}
  if($scenario -eq 'logical_business_missing') {$info.fieldContext.Remove('businessVersion');$info.fieldContext.Remove('businessProfile');$info.fieldContext.Remove('businessHash')}
  if($scenario -eq 'logical_changed') {$info.fieldContext.contextHash=('c'*64)}
  if($scenario -eq 'logical_unknown') {$info.fieldContext.role='unknown'}
  if($scenario -eq 'logical_password') {$info.isPassword=$true}
  if($scenario -like 'draft_*' -or $scenario -eq 'logical_draft_rebuilt') {
   # A chat draft: identity is the control, but the addressee lives in its surroundings.
   $c.role='message_draft'; $c.businessVersion=1; $c.businessProfile='uia-stable-peers-v1'; $c.businessHash=('d'*64)
   $proof.logicalFieldContext=$c.Clone(); $info.fieldContext=$c.Clone()
   $info.fieldContext.contextHash=('c'*64)
   if($scenario -eq 'draft_addressee_changed') {$info.fieldContext.businessHash=('e'*64)}
   if($scenario -eq 'draft_anchor_changed') {$info.fieldContext.anchorHash=('f'*64)}
  }
 }
 $script:sets=0; $script:TargetDiagnostic=$null; $script:TextDiagnostic=$null; [WhaleWin32]::Lost=$false; [WhaleWin32]::Obscured=($scenario -eq 'obscured')
 if($scenario -eq 'rebuilt') {$info.runtimeId=@(42,99)}
 if($scenario -eq 'label') {$info.labelBase64=(Enc 'PRIVATE-purpose')}
 if($scenario -eq 'password') {$info.isPassword=$true}
 if($scenario -eq 'foreign') {$info.processId=99}
 if($scenario -eq 'readonly') {$info.readOnly=$true}
 if($scenario -eq 'unknown') {$info.readOnly=$null}
 if($scenario -eq 'disabled') {$info.enabled=$false}
 if($scenario -eq 'not_focusable') {$info.keyboardFocusable=$false}
 if($scenario -eq 'opaque') {$info.controlTypeBase64=(Enc 'ControlType.Pane')}
 if($scenario -eq 'invalid') {$proof.isPassword='false'}
 $element=MakeElement $info; if($scenario -eq 'offscreen') {$element.Current.IsOffscreen=$true}
 $script:candidates=@($element); if($scenario -eq 'missing') {$script:candidates=@()}; if($scenario -eq 'duplicate') {$script:candidates+=@(MakeElement $info)}
 if($scenario -in @('logical_ambiguous','logical_display_ambiguous')) {$other=$info.Clone();$other.runtimeId=@(42,100);$script:candidates+=@(MakeElement $other)}
 $script:focused=@{available=$true;processId=42;runtimeId=@(42,88);controlTypeBase64=(Enc 'ControlType.Pane');labelBase64=(Enc '');isPassword=$false}
 $deadline=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+10000
 if($scenario -eq 'expired') {$deadline=1}; if($scenario -eq 'no_deadline') {$deadline=0}
 $errorCode='none'; try { Restore-ConfirmedTextFocus $target $proof $deadline } catch {$errorCode=$_.Exception.Message}
 $rows+=@{scenario=$scenario;error=$errorCode;sets=$script:sets;comparison=$script:TargetDiagnostic;inputs=[WhaleWin32]::Inputs}
}
$branchRows=@()
function Decode-Base64Text($v) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($v)) }
function Assert-ExpectedRect($target,$wr,$cr,$dpi,$foreground=$true) {
 $script:geometryChecks++
 if($script:scenario -eq 'pre_geometry' -or ($script:scenario -eq 'post_geometry' -and $script:geometryChecks -gt 1)) {throw 'target_geometry_changed'}
}
function Assert-WindowLease($target,$lease) { $script:leaseChecks++; if($script:scenario -eq 'lease_changed') {throw 'lease_runtime_changed'} }
function Write-Result($value) { $script:lastResult=$value }
foreach($scenario in @('branch_safe','pre_geometry','post_geometry','lease_changed','branch_expired','branch_missing','window_only')) {
 $script:sets=0; $script:geometryChecks=0; $script:leaseChecks=0; $script:lastResult=$null
 [WhaleWin32]::Lost=$false; [WhaleWin32]::Obscured=$false; [WhaleWin32]::WindowFocus=0
 $info=@{available=$true;processId=42;runtimeId=@(42,7);controlTypeBase64=(Enc 'ControlType.Edit');labelBase64=(Enc '');isPassword=$false;enabled=$true;keyboardFocusable=$true;readOnly=$false}
 $script:candidates=@(MakeElement $info); if($scenario -eq 'branch_missing') {$script:candidates=@()}
 $payload=@{expectedWindowRect=@{};expectedClientRect=@{};expectedDpi=96;expectedFocusTarget=$info;lease=@{fixture=$true};expiresAtMs=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+10000)}
 if($scenario -eq 'branch_expired') {$payload.expiresAtMs=1}
 if($scenario -eq 'window_only') {$payload.Remove('expectedFocusTarget')}
 $ActionBase64=Enc ($payload | ConvertTo-Json -Depth 8 -Compress); $Mode='focus'
 # Production branch contains return: isolate it in a function, not the driver.
 function RunFocusBranch { ${focusBranch} }
 $errorCode='none'; try {RunFocusBranch} catch {$errorCode=$_.Exception.Message}
 $branchRows+=@{scenario=$scenario;error=$errorCode;sets=$script:sets;geometryChecks=$script:geometryChecks;leaseChecks=$script:leaseChecks;
  windowFocus=[WhaleWin32]::WindowFocus;result=$script:lastResult;inputs=[WhaleWin32]::Inputs}
}
$rows+=@($branchRows)
$rows | ConvertTo-Json -Depth 6 -Compress`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 131072 });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr); cached = JSON.parse(result.stdout.trim()); return cached;
}
test('actual restore focuses the unique original Edit even when current focus is Pane, with no mock input', () => {
  const row = fixture().find(r => r.scenario === 'safe');
  assert.equal(row.error, 'none'); assert.equal(row.sets, 1); assert.equal(row.comparison.reason, 'same');
  assert(fixture().every(r => r.inputs === 0));
});
test('missing, rebuilt, duplicate or foreign native targets are not silently rebound', () => {
  for (const scenario of ['missing', 'rebuilt', 'foreign', 'duplicate']) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.equal(row.error, scenario === 'duplicate' ? 'focus_target_ambiguous' : 'focus_target_missing'); assert.equal(row.sets, 0);
  }
});
test('actual proof differences emit only bounded structural reasons and never labels, runtime IDs or process IDs', () => {
  for (const [scenario, reason] of [['label', 'label_changed'], ['password', 'password_changed'], ['opaque', 'control_type_changed'],
    ['post_runtime', 'runtime_changed'], ['post_password', 'password_changed'], ['post_label', 'label_changed']]) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.equal(row.error, 'confirmation_target_changed'); assert.equal(row.comparison.reason, reason);
    assert.doesNotMatch(JSON.stringify(row.comparison), /PRIVATE|runtimeId|processId|Base64/);
  }
});
test('read-only/unknown/disabled/opaque/offscreen/obscured/expired fields never get focus permission', () => {
  for (const scenario of ['readonly', 'unknown', 'disabled', 'not_focusable', 'offscreen', 'obscured', 'invalid', 'expired', 'no_deadline']) {
    const row = fixture().find(r => r.scenario === scenario); assert.notEqual(row.error, 'none', scenario); assert.equal(row.sets, 0);
  }
});
test('post-focus identity, password, writability or foreground changes cannot lead to input', () => {
  for (const row of fixture().filter(r => r.scenario.startsWith('post_'))) {
    assert.notEqual(row.error, 'none'); assert.equal(row.sets, 1); assert.equal(row.inputs, 0);
  }
});
test('production field discovery stays rooted, bounded and private; resident requests reset comparison state', () => {
  const discovery = sliceBetween(source, 'function Get-FocusRestoreCandidates', 'function Restore-ConfirmedTextFocus');
  assert.match(discovery, /FromHandle\(\$target\.handle\)/); assert.match(discovery, /-ge 512/); assert.match(discovery, /-gt 1500/);
  assert.doesNotMatch(discovery, /RootElement|FromPoint|Desktop|SendInput/);
  assert.match(source, /\$script:TargetDiagnostic = \$null/);
});
test('actual logical locator rebinds a rebuilt search field only with identical approved native context and unique match', () => {
  const row = fixture().find(r => r.scenario === 'logical_rebuilt'); assert.equal(row.error, 'none'); assert.equal(row.sets, 1);
  for (const scenario of ['logical_changed', 'logical_unknown', 'logical_password', 'logical_ambiguous']) {
    const refused = fixture().find(r => r.scenario === scenario); assert.notEqual(refused.error, 'none'); assert.equal(refused.sets, 0);
  }
});

test('a matching runtime id survives surrounding churn but never a purpose, password or ambiguity change', () => {
  const accepted = fixture().find(r => r.scenario === 'runtime_refreshed');
  assert.equal(accepted.error, 'none'); assert.equal(accepted.sets, 1); assert.equal(accepted.inputs, 0);
  assert.equal(accepted.comparison.scope.anchorChanged, true); assert.equal(accepted.comparison.scope.parentChanged, true);
  assert.equal(accepted.comparison.scope.businessChanged, true); assert.equal(accepted.comparison.scope.roleChanged, false);
  assert.doesNotMatch(JSON.stringify(accepted.comparison), /[a-f0-9]{64}|runtimeId|processId|Base64|PRIVATE/);
  for (const scenario of ['runtime_role', 'runtime_ambiguous', 'runtime_sensitive', 'runtime_profile']) {
    const refused = fixture().find(r => r.scenario === scenario);
    assert.equal(refused.error, 'field_scope_changed', scenario); assert.equal(refused.sets, 0);
  }
});

test('a chat draft keeps its surrounding display churn but never a changed addressee', () => {
  const accepted = fixture().find(r => r.scenario === 'draft_unchanged');
  assert.equal(accepted.error, 'none'); assert.equal(accepted.sets, 1); assert.equal(accepted.inputs, 0);
  assert.equal(accepted.comparison.scope.runtimeMatched, true);
  for (const scenario of ['draft_addressee_changed', 'draft_anchor_changed']) {
    const refused = fixture().find(r => r.scenario === scenario);
    assert.equal(refused.error, 'field_scope_changed', scenario);
    assert.equal(refused.sets, 0); assert.equal(refused.inputs, 0);
    assert.equal(refused.comparison.scope.runtimeMatched, true);
  }
  const rebuilt = fixture().find(r => r.scenario === 'logical_draft_rebuilt');
  assert.equal(rebuilt.error, 'none'); assert.equal(rebuilt.sets, 1); assert.equal(rebuilt.inputs, 0);
  assert.equal(rebuilt.comparison.scope.runtimeMatched, false);
});

test('production logical recovery shares the business contract and cannot ignore ambiguity or downgrade', () => {
  const accepted = fixture().find(r => r.scenario === 'logical_display_rebuilt');
  assert.equal(accepted.error, 'none'); assert.equal(accepted.sets, 1); assert.equal(accepted.inputs, 0);
  for (const scenario of ['logical_business_changed', 'logical_business_missing', 'logical_display_ambiguous']) {
    const refused = fixture().find(r => r.scenario === scenario);
    assert.notEqual(refused.error, 'none', scenario); assert.equal(refused.sets, 0); assert.equal(refused.inputs, 0);
  }
});
test('actual JSON focus-mode branch verifies geometry and lease on both sides of field recovery and requires a native focus receipt', () => {
  const row = fixture().find(r => r.scenario === 'branch_safe');
  assert.equal(row.error, 'none'); assert.equal(row.geometryChecks, 2); assert.equal(row.leaseChecks, 2);
  assert.equal(row.sets, 1); assert.equal(row.result.focusRestored, true); assert.equal(row.inputs, 0);
  const windowOnly = fixture().find(r => r.scenario === 'window_only');
  assert.equal(windowOnly.result.focusRestored, false); assert.equal(windowOnly.sets, 0);
});
test('actual focus-mode expiry, geometry, lease or missing field rejects without injected input or a false successful receipt', () => {
  for (const scenario of ['pre_geometry', 'post_geometry', 'lease_changed', 'branch_expired', 'branch_missing']) {
    const row = fixture().find(r => r.scenario === scenario); assert.notEqual(row.error, 'none');
    assert.equal(row.result, null); assert.equal(row.inputs, 0);
    assert.equal(row.sets, scenario === 'post_geometry' ? 1 : 0);
  }
});
test('a logical rebind reports what it actually proved instead of an identity it never compared', () => {
  const rebuilt = fixture().find(r => r.scenario === 'logical_rebuilt');
  assert.equal(rebuilt.error, 'none'); assert.equal(rebuilt.sets, 1); assert.equal(rebuilt.inputs, 0);
  // A2b-03: the logical candidate is not its own approval. The receipt names the rule that
  // actually held (same process/control type/label, not a password) and records that the
  // RuntimeId did change, instead of claiming reason 'same'.
  assert.equal(rebuilt.comparison.reason, 'logical_matched');
  assert.notEqual(rebuilt.comparison.reason, 'same');
  assert.equal(rebuilt.comparison.phase, 'focus');
  assert.equal(rebuilt.comparison.runtimeChanged, true);
  assert.equal(rebuilt.comparison.processChanged, false);
  assert.equal(rebuilt.comparison.controlTypeChanged, false);
  assert.equal(rebuilt.comparison.labelChanged, false);
  assert.equal(rebuilt.comparison.passwordChanged, false);
  assert.equal(rebuilt.comparison.proofPresent, true);
  assert.equal(rebuilt.comparison.actualAvailable, true);
  assert.equal(rebuilt.comparison.scope.runtimeMatched, false);
  const receipt = JSON.stringify(rebuilt.comparison);
  assert.doesNotMatch(receipt, /runtimeId|processId|Base64|PRIVATE/, receipt);
  // The exact runtime path still proves identity and still says so.
  const exact = fixture().find(r => r.scenario === 'safe');
  assert.equal(exact.comparison.reason, 'same');
});
