'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
const { fieldSensitivePattern } = require('./windows-input-fixture');
const { sliceBetween } = require('../scripts/test-slice.cjs');
let cached, driver;
function fixture() {
  if (cached) return cached;
  const context = sliceBetween(source, 'function Get-UiaContextParent', 'function Get-UiaPointInfo');
  const field = sliceBetween(source, 'function Get-TextFieldDiagnostic', '# Host-only proof');
  assert.doesNotMatch(context + field, /DllImport|SendInput|SendMouse|SendUnicode|Clipboard/);
  const script = `$ErrorActionPreference='Stop'
${fieldSensitivePattern(source)}
${context}
${field}
function Get-UiaContextParent($element) { $element.Parent }
function Get-UiaContextPeers($parent) { @{complete=($parent.Children.Count -le 64);elements=@($parent.Children)} }
function Assert-FocusRestoreDeadline($expiry) { if($expiry -le 1) { throw 'expired' } }
function Node($kind,$name,$id,$runtime) {
 $node=[pscustomobject]@{Current=[pscustomobject]@{ProcessId=42;ControlType=[pscustomobject]@{ProgrammaticName=$kind};
  Name=$name;AutomationId=$id;ClassName='Fixture';HelpText='';LabeledBy=$null;IsOffscreen=$false};Runtime=$runtime;Parent=$null;Children=@()}
 $node | Add-Member -MemberType ScriptMethod -Name GetRuntimeId -Value {$this.Runtime}; return $node
}
$rows=@()
foreach($scenario in @('search','help_search','class_search','stable_search_query','localized_search','name_search','vendor_search','vendor_search_with_send','id_only','class_only','localized_only','search_with_send','draft','draft_content_search','vendor_draft','vendor_draft_sensitive','no_header','two_headers','two_edits','sensitive','changed_header','too_many','changed_scope','expired_scope','changed_ancestors','changed_peers',
 'business_status','business_progress','business_tooltip','business_hide','business_insert','business_header','business_text','business_button',
 'business_unknown_status','business_sensitive','business_ancestor','business_editors','business_legacy','business_downgrade','business_malformed','business_unknown_field',
 'business_search_name','business_arbitrary_status','business_peer_order','business_unknown_editors',
 'peers_refreshed_search','peers_refreshed_draft','peers_refreshed_anchor','peers_refreshed_unknown')) {
 $parent=Node 'ControlType.Pane' 'Fixture composer' 'composer' @(42,2)
 $edit=Node 'ControlType.Edit' '' 'input' @(42,7); $edit.Parent=$parent
 $send=Node 'ControlType.Button' 'Send' 'send' @(42,8)
 $header=Node 'ControlType.Text' 'Zmarker-recipient' 'ChatTitle' @(42,9)
 $parent.Children=@($edit,$send,$header)
 if($scenario -eq 'search') {$edit.Current.Name='Search';$edit.Current.AutomationId='SearchBox';$parent.Children=@($edit)}
 if($scenario -eq 'help_search') {$edit.Current.HelpText='Search contacts';$parent.Children=@($edit)}
 if($scenario -in @('class_search','stable_search_query','localized_search','id_only','class_only','localized_only')) {$parent.Children=@($edit)}
 if($scenario -eq 'class_search') {$edit.Current.Name='Search';$edit.Current.ClassName='QSearchEdit'}
 if($scenario -eq 'stable_search_query') {$edit.Current.Name='ordinary query';$edit.Current.AutomationId='SearchBox';$edit.Current.ClassName='SearchEdit'}
 if($scenario -eq 'localized_search') {$edit.Current.AutomationId='SearchInput';$edit.Current | Add-Member -NotePropertyName LocalizedControlType -NotePropertyValue 'search box'}
 if($scenario -eq 'id_only') {$edit.Current.AutomationId='SearchBox'}
 if($scenario -eq 'class_only') {$edit.Current.ClassName='SearchEdit'}
 if($scenario -eq 'localized_only') {$edit.Current | Add-Member -NotePropertyName LocalizedControlType -NotePropertyValue 'search box'}
 if($scenario -eq 'search_with_send') {$edit.Current.Name='ordinary query';$edit.Current.AutomationId='SearchBox';$edit.Current.ClassName='SearchEdit'}
 if($scenario -eq 'draft_content_search') {$edit.Current.Name='Search'}
 if($scenario -in @('name_search','vendor_search','vendor_search_with_send','vendor_draft')) {$parent.Children=@($edit)}
 if($scenario -eq 'vendor_draft') {$edit.Current.ClassName='mmui::ChatInputField'}
 if($scenario -eq 'vendor_draft_sensitive') {$edit.Current.ClassName='mmui::ChatInputField';$parent.Current.Name='Account login password'}
 if($scenario -eq 'name_search') {$edit.Current.Name=([string][char]0x641C+[char]0x7D22);$edit.Current.ClassName='mmui::XValidatorTextEdit'}
 if($scenario -in @('vendor_search','vendor_search_with_send')) {$edit.Current.ClassName='mmui::XValidatorTextEdit'}
 if($scenario -eq 'vendor_search_with_send') {$parent.Children=@($edit,$send,$header)}
 if($scenario -eq 'no_header') {$header.Current.AutomationId='generic'}
 if($scenario -eq 'two_headers') {$parent.Children+=@(Node 'ControlType.Text' 'Other' 'ChatTitle' @(42,10))}
 if($scenario -eq 'two_edits') {$parent.Children+=@(Node 'ControlType.Edit' '' 'other' @(42,10))}
 if($scenario -eq 'sensitive') {$parent.Current.Name='Account login password';$edit.Current.Name='Search'}
 if($scenario -eq 'too_many') {for($i=0;$i -lt 65;$i++) {$parent.Children+=@(Node 'ControlType.Button' 'Other' 'other' @($i))}}
 if($scenario -like 'business_*' -or $scenario -like 'peers_*') {
  $indicator=Node 'ControlType.StatusBar' 'Loading' 'StatusMessage' @(42,11)
  if($scenario -eq 'business_progress') {$indicator.Current.ControlType.ProgrammaticName='ControlType.ProgressBar';$indicator.Current.AutomationId='LoadingProgress'}
  if($scenario -eq 'business_tooltip') {$indicator.Current.ControlType.ProgrammaticName='ControlType.ToolTip';$indicator.Current.AutomationId='TransientTooltip'}
  if($scenario -eq 'business_text') {$indicator.Current.ControlType.ProgrammaticName='ControlType.Text'}
  if($scenario -eq 'business_button') {$indicator.Current.ControlType.ProgrammaticName='ControlType.Button'}
  if($scenario -eq 'business_unknown_status') {$indicator.Current.AutomationId='UnknownStatus'}
  if($scenario -eq 'business_insert') {$indicator.Current.IsOffscreen=$true}
  if($scenario -in @('business_unknown_field','business_unknown_editors')) {$parent.Children=@($edit)}
  if($scenario -eq 'business_search_name') {$edit.Current.Name='Search';$edit.Current.AutomationId='SearchBox';$parent.Children=@($edit)}
  $parent.Children+=@($indicator)
 }
 # A search box whose sibling set moves while its own anchor and ancestry stay put:
 # the indicator stops being a transient display peer and becomes a business peer.
 if($scenario -like 'peers_*') {
  $edit.Current.Name='Search'
  $parent.Children=@($edit,$indicator)
  if($scenario -eq 'peers_refreshed_draft') {$parent.Children=@($edit,$send,$header,$indicator)}
 }
 $c=Get-UiaFieldContext $edit; $second=$null
 if($scenario -eq 'changed_header') {$header.Current.Name='Zmarker-different-recipient'; $second=Get-UiaFieldContext $edit}
 $info=@{available=$true;processId=42;runtimeId=@(42,7);controlTypeBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ControlType.Edit'));
  isPassword=$false;enabled=$true;keyboardFocusable=$true;readOnly=$false;fieldContext=$c}
 $scope=@{version=1;role='message_draft';contextHash=$c.contextHash;anchorHash=$c.anchorHash;ancestorsHash=$c.ancestorsHash;peersHash=$c.peersHash;expiresAtMs=100}
 if($scenario -eq 'changed_ancestors') {$parent.Current.Name='Different container';$info.fieldContext=Get-UiaFieldContext $edit}
 if($scenario -eq 'changed_peers') {$header.Current.Name='Zmarker-different-recipient';$info.fieldContext=Get-UiaFieldContext $edit}
 if($scenario -in @('search','help_search','class_search','stable_search_query','localized_search','name_search','vendor_search')) {$scope.role='search_query'}
 if($scenario -eq 'changed_scope') {$scope.contextHash=('f'*64)}
 if($scenario -eq 'expired_scope') {$scope.expiresAtMs=1}
 if($scenario -like 'business_*' -or $scenario -like 'peers_*') {
  if($scenario -ne 'business_legacy') {$scope.businessVersion=$c.businessVersion;$scope.businessProfile=$c.businessProfile;$scope.businessHash=$c.businessHash}
  if($scenario -in @('business_unknown_field','business_unknown_editors')) {$scope.role='ordinary_text'}
  if($scenario -eq 'business_search_name') {$scope.role='search_query';$edit.Current.Name='ordinary query'}
  $indicator.Current.Name='Ready'
  if($scenario -eq 'business_header') {$header.Current.Name='Zmarker-different-recipient'}
  if($scenario -eq 'business_sensitive') {$indicator.Current.Name='Password login'}
  if($scenario -eq 'business_arbitrary_status') {$indicator.Current.Name='Zmarker-unknown-message'}
  if($scenario -eq 'business_peer_order') {$parent.Children=@($edit,$header,$send,$indicator)}
  if($scenario -eq 'business_ancestor') {$parent.Current.Name='Different composer'}
  if($scenario -eq 'business_hide') {$indicator.Current.IsOffscreen=$true}
  if($scenario -eq 'business_insert') {$indicator.Current.IsOffscreen=$false}
  if($scenario -in @('business_editors','business_unknown_editors')) {$parent.Children+=@(Node 'ControlType.Edit' '' 'other' @(42,10))}
  # The live re-observation differs only in siblings, except where the purpose is no
  # longer a search box or the anchor itself moved.
  if($scenario -like 'peers_*') {
   $indicator.Current.ControlType.ProgrammaticName='ControlType.Text'
   if($scenario -ne 'peers_refreshed_draft') {$scope.role='search_query'}
   if($scenario -eq 'peers_refreshed_anchor') {$edit.Current.ClassName='FixtureRefreshed'}
   if($scenario -eq 'peers_refreshed_unknown') {$edit.Current.Name='ordinary query'}
  }
  $second=Get-UiaFieldContext $edit;$info.fieldContext=$second
  if($scenario -eq 'business_downgrade') {$info.fieldContext.Remove('businessVersion');$info.fieldContext.Remove('businessProfile');$info.fieldContext.Remove('businessHash')}
  if($scenario -eq 'business_malformed') {$scope.businessVersion=0;$scope.businessProfile='';$scope.businessHash=''}
 }
 $script:TargetDiagnostic=$null
 $errorCode='none'; try {Assert-OrdinaryFieldScope $info ($scope | ConvertTo-Json -Compress | ConvertFrom-Json)} catch {$errorCode=$_.Exception.Message}
 $rows+=@{scenario=$scenario;context=$c;second=$second;error=$errorCode;scopeDiagnostic=$script:TargetDiagnostic.scope}
}
$rows | ConvertTo-Json -Depth 8 -Compress`;
  driver = script;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 131072 });
  assert.ifError(r.error); assert.equal(r.status, 0, r.stderr); cached = JSON.parse(r.stdout.trim()); return cached;
}
test('actual native context recognizes exact search purpose and composer with a single send button and named header', () => {
  for (const [scenario, role] of [['search', 'search_query'], ['help_search', 'search_query'], ['draft', 'message_draft'], ['draft_content_search', 'message_draft'], ['vendor_draft', 'message_draft']]) {
    const row = fixture().find(r => r.scenario === scenario); assert.equal(row.context.role, role); assert.equal(row.error, 'none');
  }
});

test('additional independent native search evidence survives a typed query; lone markers never grant search or override a composer', () => {
  for (const scenario of ['class_search', 'stable_search_query', 'localized_search']) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.equal(row.context.role, 'search_query', scenario); assert.equal(row.error, 'none');
  }
  for (const scenario of ['id_only', 'class_only', 'localized_only'])
    assert.equal(fixture().find(r => r.scenario === scenario).context.role, 'unknown');
  assert.equal(fixture().find(r => r.scenario === 'search_with_send').context.role, 'message_draft');
});
test('a field that names itself search, or carries the vendor search class, is a search box even with no id, help or localized type', () => {
  for (const scenario of ['name_search', 'vendor_search']) {
    const row = fixture().find(r => r.scenario === scenario);
    assert.equal(row.context.role, 'search_query', scenario); assert.equal(row.error, 'none');
  }
  assert.equal(fixture().find(r => r.scenario === 'vendor_search_with_send').context.role, 'message_draft');
});
test('native context refuses ambiguous or oversized structure and does not promote absent purpose or sensitive context', () => {
  assert.equal(fixture().find(r => r.scenario === 'too_many').context, null);
  assert.equal(fixture().find(r => r.scenario === 'two_edits').context.role, 'unknown');
  for (const scenario of ['no_header', 'two_headers', 'vendor_draft_sensitive'])
    assert.equal(fixture().find(r => r.scenario === scenario).context.role, 'unknown', scenario);
  const sensitive = fixture().find(r => r.scenario === 'sensitive'); assert.equal(sensitive.context.sensitive, true); assert.equal(sensitive.context.role, 'unknown'); assert.equal(sensitive.error, 'field_scope_changed');
});
test('native context binds recipient change without returning names, help text, values or raw AutomationIds', () => {
  const row = fixture().find(r => r.scenario === 'changed_header');
  assert.notEqual(row.context.contextHash, row.second.contextHash);
  for (const value of fixture()) assert.doesNotMatch(JSON.stringify(value.context), /Zmarker|composer|Search contacts|input|send|ChatTitle/);
});
test('production ordinary scope rejects changed context and expiry at the native boundary', () => {
  assert.equal(fixture().find(r => r.scenario === 'changed_scope').error, 'field_scope_changed');
  assert.equal(fixture().find(r => r.scenario === 'expired_scope').error, 'expired');
});

test('production scope refusals identify finite context, sensitive and expiry causes without storing hashes or labels', () => {
  for (const [scenario, reason] of [['draft', 'same'], ['changed_scope', 'context_changed'], ['sensitive', 'sensitive_context'], ['expired_scope', 'scope_expired'], ['too_many', 'scope_invalid']]) {
    const row = fixture().find(value => value.scenario === scenario);
    assert.equal(row.scopeDiagnostic.reason, reason, scenario);
    assert.doesNotMatch(JSON.stringify(row.scopeDiagnostic), /Zmarker|[a-f0-9]{64}|contextHash|anchorHash|composer/);
  }
  for (const [scenario, changed, stable] of [['changed_ancestors', 'ancestorsChanged', 'peersChanged'], ['changed_peers', 'peersChanged', 'ancestorsChanged']]) {
    const row = fixture().find(value => value.scenario === scenario);
    assert.equal(row.error, 'field_scope_changed'); assert.equal(row.scopeDiagnostic.reason, 'context_changed');
    assert.equal(row.scopeDiagnostic[changed], true); assert.equal(row.scopeDiagnostic[stable], false);
    assert.doesNotMatch(JSON.stringify(row.scopeDiagnostic), /Zmarker|[a-f0-9]{64}/);
  }
});

test('production native business scope accepts only clearly identified transient display changes', () => {
  for (const scenario of ['business_status', 'business_progress', 'business_tooltip', 'business_hide', 'business_insert', 'business_unknown_field']) {
    const row = fixture().find(value => value.scenario === scenario);
    assert.equal(row.error, 'none', scenario); assert.equal(row.scopeDiagnostic.reason, 'display_refreshed');
    assert.equal(row.scopeDiagnostic.peersChanged, true); assert.equal(row.scopeDiagnostic.businessChanged, false);
    assert.equal(row.context.businessHash, row.second.businessHash);
  }
});

test('business scope still rejects recipient, unknown display, buttons, ancestry, extra editors and sensitive changes', () => {
  for (const scenario of ['business_header', 'business_text', 'business_button', 'business_unknown_status', 'business_sensitive', 'business_ancestor', 'business_editors',
    'business_arbitrary_status', 'business_peer_order', 'business_unknown_editors']) {
    const row = fixture().find(value => value.scenario === scenario);
    assert.equal(row.error, 'field_scope_changed', scenario);
    assert.notEqual(row.scopeDiagnostic.reason, 'display_refreshed', scenario);
  }
});

test('a search box whose only live change is its sibling set is accepted as a peers refresh on the same anchor and ancestry', () => {
  const row = fixture().find(value => value.scenario === 'peers_refreshed_search');
  assert.equal(row.context.role, 'search_query'); assert.equal(row.second.role, 'search_query');
  assert.equal(row.context.anchorHash, row.second.anchorHash); assert.equal(row.context.ancestorsHash, row.second.ancestorsHash);
  assert.notEqual(row.context.businessHash, row.second.businessHash);
  assert.equal(row.second.sensitive, false); assert.equal(row.second.uniqueEdit, true);
  assert.equal(row.error, 'none'); assert.equal(row.scopeDiagnostic.reason, 'peers_refreshed');
});

test('the peers refresh stays search-only: a draft, a moved anchor and an unverified purpose still refuse', () => {
  const draft = fixture().find(value => value.scenario === 'peers_refreshed_draft');
  assert.equal(draft.context.role, 'message_draft'); assert.equal(draft.second.role, 'message_draft');
  assert.equal(draft.context.anchorHash, draft.second.anchorHash); assert.notEqual(draft.context.businessHash, draft.second.businessHash);
  assert.equal(draft.error, 'field_scope_changed'); assert.equal(draft.scopeDiagnostic.reason, 'business_changed');
  const anchor = fixture().find(value => value.scenario === 'peers_refreshed_anchor');
  assert.equal(anchor.second.role, 'search_query'); assert.equal(anchor.second.ancestorsHash, anchor.context.ancestorsHash);
  assert.notEqual(anchor.context.anchorHash, anchor.second.anchorHash);
  assert.equal(anchor.error, 'field_scope_changed'); assert.equal(anchor.scopeDiagnostic.reason, 'anchor_changed');
  const unknown = fixture().find(value => value.scenario === 'peers_refreshed_unknown');
  assert.equal(unknown.context.role, 'search_query'); assert.equal(unknown.second.role, 'unknown');
  assert.equal(unknown.context.anchorHash, unknown.second.anchorHash); assert.notEqual(unknown.context.businessHash, unknown.second.businessHash);
  assert.equal(unknown.error, 'field_scope_changed'); assert.equal(unknown.scopeDiagnostic.reason, 'business_changed');
});

test('production search placeholder loss preserves ordinary editing evidence, not a fresh search Enter classification', () => {
  const row = fixture().find(value => value.scenario === 'business_search_name');
  assert.equal(row.context.role, 'search_query'); assert.equal(row.second.role, 'unknown');
  assert.equal(row.context.businessHash, row.second.businessHash); assert.equal(row.error, 'none');
  assert.match(source, /\(Get-UiaFocusInfo\)\.fieldContext\.role -cne 'search_query'/);
});

test('legacy scopes remain exact and a malformed or downgraded business contract cannot grant editing', () => {
  for (const scenario of ['business_legacy', 'business_downgrade', 'business_malformed'])
    assert.equal(fixture().find(value => value.scenario === scenario).error, 'field_scope_changed', scenario);
});
test('production fingerprints remain identical across fresh PowerShell processes, not dependent on Hashtable iteration', () => {
  const first = fixture();
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: driver, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 131072 });
  assert.ifError(r.error); assert.equal(r.status, 0, r.stderr);
  const second = JSON.parse(r.stdout.trim());
  assert.deepEqual(first.map(row => row.context && [row.context.contextHash, row.context.anchorHash, row.context.businessHash]),
    second.map(row => row.context && [row.context.contextHash, row.context.anchorHash, row.context.businessHash]));
});

// ---------------------------------------------------------------------------
// A2b-03 / A2b-04: what the focus path may claim. A logical rebind is never approved with the
// candidate's own observation, and a request that required a field context cannot pass when
// none could be collected (windows-input.ps1:376-377 swallows that failure into $null).
// ---------------------------------------------------------------------------
let focusCached;
function focusFixture() {
  if (focusCached) return focusCached;
  const business = sliceBetween(source, 'function Test-FieldBusinessContext', 'function Get-OrdinaryFieldScopeDiagnostic');
  const focus = sliceBetween(source, 'function Test-LogicalFieldContext', 'function Assert-FocusRestoreDeadline');
  assert.match(focus, /function Assert-FocusFieldContext/);
  assert.doesNotMatch(business + focus, /DllImport|SendInput|SendMouse|SendUnicode|Clipboard/);
  const script = `$ErrorActionPreference='Stop'
${business}
${focus}
function Get-UiaContextParent($element) { return $null }
function Get-UiaContextPeers($parent) { @{complete=$true;elements=@()} }
$info=@{available=$true;processId=42;runtimeId=@(42,7);controlTypeBase64='QQ==';labelBase64='QQ==';isPassword=$false;fieldContext=$null}
$rows=@()
$script:TargetDiagnostic=$null
$errorCode='none'; try { Assert-FocusFieldContext $info $null $false } catch { $errorCode=$_.Exception.Message }
$rows+=@{scenario='not_required';error=$errorCode;diagnostic=$script:TargetDiagnostic}
$script:TargetDiagnostic=$null
$errorCode='none'; try { Assert-FocusFieldContext $info $null $false -ContextRequired } catch { $errorCode=$_.Exception.Message }
$rows+=@{scenario='required';error=$errorCode;reason=$script:TargetDiagnostic.reason;phase=$script:TargetDiagnostic.phase;proofPresent=$script:TargetDiagnostic.proofPresent}
$rows | ConvertTo-Json -Depth 6 -Compress`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 131072 });
  assert.ifError(r.error); assert.equal(r.status, 0, r.stderr);
  focusCached = JSON.parse(r.stdout.trim());
  return focusCached;
}

test('a required field context cannot be skipped when none was collected', () => {
  const optional = focusFixture().find(value => value.scenario === 'not_required');
  assert.equal(optional.error, 'none', 'a request that never asked for a context is unchanged');
  assert.equal(optional.diagnostic, null);
  const required = focusFixture().find(value => value.scenario === 'required');
  assert.equal(required.error, 'field_context_unavailable');
  assert.equal(required.reason, 'field_context_unavailable', 'the refusal is named in the receipt');
  assert.equal(required.phase, 'focus');
  assert.equal(required.proofPresent, false);
});

test('the field-context requirement comes from the request, never from an assumption', () => {
  assert.match(source, /function Assert-FocusFieldContext\(\$info, \$expected, \[bool\]\$matchedByRuntimeId, \[switch\]\$ContextRequired\)/);
  assert.match(source, /function Restore-ConfirmedTextFocus\(\$target, \$expected, \[double\]\$expiresAtMs, \[switch\]\$ContextRequired\)/);
  assert.equal((source.match(/-ContextRequired:\$ContextRequired/g) || []).length, 2, 'both native comparisons carry the requirement');
  const branch = sliceBetween(source, "  if ($Mode -eq 'focus') {", "  if ($Mode -eq 'inspect') {");
  assert.match(branch, /expectedFieldContextRequired/);
  assert.match(branch, /Restore-ConfirmedTextFocus \$target \$focusGeometry\.expectedFocusTarget \$focusGeometry\.expiresAtMs -ContextRequired:\$fieldContextRequired/);
});

test('a logical rebind is approved against the request proof, never against itself', () => {
  const restore = sliceBetween(source, 'function Restore-ConfirmedTextFocus', 'function Test-LogicalFieldContext');
  assert.doesNotMatch(restore, /\$approved=Get-UiaElementInfo/, 'the approved proof stays the request own proof');
  assert.match(restore, /if \(\$matches\.Count -eq 1\) \{ \$logicalMatched=\$true \}/);
  assert.match(restore, /Get-LogicalFocusDiagnostic \$info \$approved/);
  assert.match(restore, /Get-LogicalFocusDiagnostic \$focused \$approved/);
  assert.match(restore, /Assert-ConfirmedTarget \$focused \$info 'focus'/, 'the focused control is still the element this branch selected');
  const helper = sliceBetween(source, 'function Get-LogicalFocusDiagnostic', '# Host-only exact target');
  assert.match(helper, /reason='logical_matched'/);
  const decision = sliceBetween(helper, 'foreach ($pair in', 'if ($row.reason -ceq');
  assert.doesNotMatch(decision, /runtimeChanged/, 'a changed RuntimeId is what this path exists for');
  const diagnostics = require('./computer-diagnostics.js');
  const text = fs.readFileSync(require.resolve('./computer-diagnostics.js'), 'utf8');
  assert.match(text, /for \(const code of \['logical_matched', 'field_context_unavailable'\]\) REASONS\.add\(code\);/);
  assert.match(text, /'same', 'logical_matched', 'actual_missing'/);
  assert.equal(diagnostics.diagnosticReason('logical_matched'), 'logical_matched');
  assert.equal(diagnostics.diagnosticReason('field_context_unavailable'), 'field_context_unavailable');
});
