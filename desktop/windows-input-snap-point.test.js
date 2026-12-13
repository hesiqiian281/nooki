'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
let cached;
function fixture() {
  if (cached) return cached;
  const snap = sliceBetween(source, 'function Get-UiaSnapEditPoint', 'function Get-UiaFocusInfo');
  assert.match(snap, /function Get-UiaSnapEditPoint/);
  assert.doesNotMatch(snap, /DllImport|SendInput|SendMouse|SendUnicode|Clipboard|Current\.Value/);
  const script = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName UIAutomationClient
${snap}
function Get-UiaContextParent($element) { $element.Parent }
function Get-UiaContextPeers($parent) { @{complete=($parent.Children.Count -le 64);elements=@($parent.Children)} }
function Node($kind,$password,$rect) {
 $node=[pscustomobject]@{
  Current=[pscustomobject]@{ProcessId=42;ControlType=[pscustomobject]@{ProgrammaticName=$kind};IsOffscreen=$false;IsEnabled=$true;BoundingRectangle=$rect}
  Password=$password;Parent=$null;Children=@()}
 $node | Add-Member -MemberType ScriptMethod -Name GetCurrentPropertyValue -Value { param($property) return $this.Password }
 return $node
}
# The real WeChat search box: x=741..942, y=315..345. The three missed clicks aimed at y=306,
# nine pixels above the box, which is what makes this regression worth pinning.
$bar=[System.Windows.Rect]::new(741,315,201,30)
$rows=@()
foreach($scenario in @('container','deep_edit','near_wide','too_far','ambiguous','far','self_edit','button','password','offscreen','parent_edit','no_edits','truncated')) {
 $group=Node 'ControlType.Group' $false ([System.Windows.Rect]::new(583,246,915,739))
 $pane=Node 'ControlType.Pane' $false ([System.Windows.Rect]::new(583,246,915,739)); $group.Parent=$pane
 $edit=Node 'ControlType.Edit' $false $bar; $edit.Parent=$group
 $group.Children=@($edit)
 $target=$group; $x=793; $y=306
 if($scenario -eq 'ambiguous') { $group.Children+=@(Node 'ControlType.Edit' $false ([System.Windows.Rect]::new(760,300,120,24))) }
 # The real search bar sits inside its own wrapper: the field is a grandchild, not a child.
 if($scenario -eq 'deep_edit') { $inner=Node 'ControlType.Pane' $false ([System.Windows.Rect]::new(741,290,201,60)); $inner.Parent=$group; $edit.Parent=$inner; $inner.Children=@($edit); $group.Children=@($inner); $y=296 }
 # 19px high was the second real miss; 35px is the outer edge this tolerance buys.
 if($scenario -eq 'near_wide') { $y=280 }
 if($scenario -eq 'too_far') { $y=240 }
 if($scenario -eq 'far') { $y=200 }
 if($scenario -eq 'self_edit') { $target=$edit }
 if($scenario -eq 'button') { $button=Node 'ControlType.Button' $false $bar; $button.Children=@($edit); $target=$button }
 if($scenario -eq 'password') { $edit.Password=$true }
 if($scenario -eq 'offscreen') { $edit.Current.IsOffscreen=$true }
 if($scenario -eq 'parent_edit') { $group.Children=@(); $edit.Parent=$pane; $pane.Children=@($edit) }
 if($scenario -eq 'no_edits') { $group.Children=@() }
 # 40 holders of 40 children each is far more than the 300-node walk can read, so the walk
 # stops with nodes still queued: that is exactly the shape of a truncated scan.
 if($scenario -eq 'truncated') {
  for($i=0;$i -lt 40;$i++) {
   $holder=Node 'ControlType.Pane' $false ([System.Windows.Rect]::new(0,0,20,20)); $holder.Parent=$group
   for($j=0;$j -lt 40;$j++) { $holder.Children+=@(Node 'ControlType.Edit' $false ([System.Windows.Rect]::new(0,0,10,10))) }
   $group.Children+=@($holder)
  }
 }
 $snap=Get-UiaSnapEditPoint $target $x $y
 $rows+=@{scenario=$scenario;snap=$snap;truncated=$script:SnapScanTruncated}
}
$rows | ConvertTo-Json -Depth 6 -Compress`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 131072 });
  assert.ifError(r.error); assert.equal(r.status, 0, r.stderr); cached = JSON.parse(r.stdout.trim()); return cached;
}

test('a click nine pixels above the search box snaps onto the only edit under it', () => {
  const row = fixture().find(r => r.scenario === 'container');
  assert.equal(row.snap.x, 842); assert.equal(row.snap.y, 330);
  // Centre of a 201px-wide bar is far to the right of the point the model aimed at, so the
  // usable distance is bounded by the caller's cap, not by the containment slop.
  assert.ok(row.snap.distance >= 20 && row.snap.distance <= 120, String(row.snap.distance));
  const deep = fixture().find(r => r.scenario === 'deep_edit');
  assert.equal(deep.snap.x, 842, 'a field two levels under the bar still counts');
  assert.equal(deep.snap.y, 330);
  assert.equal(fixture().find(r => r.scenario === 'near_wide').snap.y, 330, '35px high is still a miss of the field, not of the bar');
  assert.equal(fixture().find(r => r.scenario === 'parent_edit').snap.x, 842, 'an edit held by the container parent also counts');
});

test('the suggestion stays silent whenever the point is ambiguous or already a field', () => {
  for (const scenario of ['ambiguous', 'too_far', 'far', 'self_edit', 'button', 'password', 'offscreen', 'no_edits'])
    assert.equal(fixture().find(r => r.scenario === scenario).snap, null, scenario);
});

// ---------------------------------------------------------------------------
// When the application's own popup covers the point, the host walks the authorized
// window instead: the same 64px rule decides whether exactly one field was meant.
// ---------------------------------------------------------------------------
let windowCached;
function windowFixture() {
  if (windowCached) return windowCached;
  const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  const body = sliceBetween(source, 'function Get-UiaSnapEditInWindow', 'function Get-UiaFocusInfo');
  assert.match(body, /function Get-UiaSnapEditInWindow/);
  assert.doesNotMatch(body, /SendInput|SendMouse|Clipboard|Current\.Value/);
  const script = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName UIAutomationClient
${body}
function Get-UiaContextPeers($parent) { @{complete=($parent.Children.Count -le 64);elements=@($parent.Children)} }
function Node($kind,$password,$rect) {
 $node=[pscustomobject]@{Current=[pscustomobject]@{ControlType=[pscustomobject]@{ProgrammaticName=$kind};IsOffscreen=$false;IsEnabled=$true;BoundingRectangle=$rect};Password=$password;Children=@()}
 $node | Add-Member -MemberType ScriptMethod -Name GetCurrentPropertyValue -Value { param($property) return $this.Password }
 return $node
}
$rows=@()
foreach($scenario in @('single','ambiguous','far','password','budget_limited')) {
 $root=Node 'ControlType.Window' $false ([System.Windows.Rect]::new(0,0,2560,1600))
 $pane=Node 'ControlType.Pane' $false ([System.Windows.Rect]::new(0,0,2560,1600)); $root.Children=@($pane)
 $edit=Node 'ControlType.Edit' $false ([System.Windows.Rect]::new(741,315,201,30)); $pane.Children=@($edit)
 if($scenario -eq 'ambiguous') { $pane.Children+=@(Node 'ControlType.Edit' $false ([System.Windows.Rect]::new(760,340,120,24))) }
 if($scenario -eq 'password') { $edit.Password=$true }
 $x=824; $y=351; if($scenario -eq 'far') { $x=1200; $y=900 }
 if($scenario -eq 'budget_limited') { $snap=Get-UiaSnapEditInWindow $root $x $y -budget 1 } else { $snap=Get-UiaSnapEditInWindow $root $x $y }
 $rows+=@{scenario=$scenario;snap=$snap;truncated=$script:SnapScanTruncated}
}
$rows | ConvertTo-Json -Depth 6 -Compress`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 131072 });
  assert.ifError(r.error); assert.equal(r.status, 0, r.stderr); windowCached = JSON.parse(r.stdout.trim()); return windowCached;
}

test('a point covered by the application own popup resolves to the one field behind it', () => {
  const row = windowFixture().find(r => r.scenario === 'single');
  assert.equal(row.snap.x, 842); assert.equal(row.snap.y, 330);
  for (const scenario of ['ambiguous', 'far', 'password'])
    assert.equal(windowFixture().find(r => r.scenario === scenario).snap, null, scenario);
});

// ---------------------------------------------------------------------------
// A2b-02: a snap walk that ran out of nodes must say so. The selection rule stays exactly as
// strict as before (only a single candidate may snap), but a truncated walk is now recorded
// instead of being indistinguishable from a fully read tree.
// ---------------------------------------------------------------------------
test('a snap walk that ran out of nodes is recorded as truncated, never as a full read', () => {
  const row = fixture().find(value => value.scenario === 'truncated');
  assert.equal(row.snap.x, 842, 'the selection rule is untouched: the one candidate it read is still used');
  assert.equal(row.truncated, true, 'and the walk now reports that it did not read the whole tree');
  for (const scenario of ['container', 'deep_edit', 'near_wide', 'parent_edit', 'ambiguous', 'no_edits', 'far'])
    assert.equal(fixture().find(value => value.scenario === scenario).truncated, false, scenario);
  assert.match(source, /function Get-UiaSnapEditPoint\(\$element,\[int\]\$x,\[int\]\$y,\[int\]\$tolerance = 64\)/);
  const body = sliceBetween(source, 'function Get-UiaSnapEditPoint', 'function Get-UiaSnapEditInWindow');
  assert.match(body, /\$script:SnapScanTruncated = \$false/);
  assert.match(body, /\$script:SnapScanTruncated = \[bool\]\(\$script:SnapScanTruncated -or \(\$queue\.Count -gt 0 -and \$budget -le 0\)\)/);
  assert.match(body, /if \(\$all\.Count -ne 1\) \{ return \$null \}/, 'the selection rule is untouched');
});

test('a truncated walk is why a field was refused, never a guess between the nodes it did read', () => {
  const single = windowFixture().find(value => value.scenario === 'single');
  assert.equal(single.snap.x, 842); assert.equal(single.truncated, false);
  const limited = windowFixture().find(value => value.scenario === 'budget_limited');
  assert.equal(limited.truncated, true);
  assert.equal(limited.snap, null, 'the field behind the popup is never guessed from a partial walk');
  const body = sliceBetween(source, 'function Get-UiaSnapEditInWindow', 'function Get-UiaFocusInfo');
  assert.match(body, /\$script:SnapScanTruncated = \[bool\]\(\$script:SnapScanTruncated -or \(\$queue\.Count -gt 0 -and \$budget -le 0\)\)/);
  assert.match(body, /if \(\$all\.Count -ne 1\) \{ return \$null \}/, 'the selection rule is untouched');
  assert.match(source, /\$script:SnapScanTruncated = \$false/, 'the request resets the mark before any walk');
});
// ---------------------------------------------------------------------------
// A2b-04/A2b-03: a container whose sibling list could not be read in full is a hole in the
// walk, not an empty container. Before this, Get-UiaContextPeers answered a 65+ child Pane
// with complete=$false and no rows at all, so the snap walk skipped it without a word and
// reported itself as a complete scan - a partial read indistinguishable from a full one.
// ---------------------------------------------------------------------------
let wideCached;
function wideFixture() {
  if (wideCached) return wideCached;
  const body = sliceBetween(source, 'function Get-UiaSnapEditPoint', 'function Get-UiaFocusInfo');
  assert.match(body, /function Get-UiaSnapScanState/);
  const script = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName UIAutomationClient
${body}
function Get-UiaContextParent($element) { $element.Parent }
function Get-UiaContextPeers($parent) { @{complete=(-not $parent.Wide);elements=@($parent.Children)} }
function Node($kind,$password,$rect) {
 $node=[pscustomobject]@{Current=[pscustomobject]@{ControlType=[pscustomobject]@{ProgrammaticName=$kind};IsOffscreen=$false;IsEnabled=$true;BoundingRectangle=$rect};Password=$password;Parent=$null;Children=@();Wide=$false}
 $node | Add-Member -MemberType ScriptMethod -Name GetCurrentPropertyValue -Value { param($property) return $this.Password }
 return $node
}
$rows=@()
foreach($scenario in @('wide_sibling','fully_read')) {
 $group=Node 'ControlType.Group' $false ([System.Windows.Rect]::new(583,246,915,739))
 $pane=Node 'ControlType.Pane' $false ([System.Windows.Rect]::new(583,246,915,739)); $group.Parent=$pane
 $edit=Node 'ControlType.Edit' $false ([System.Windows.Rect]::new(741,315,201,30)); $edit.Parent=$group
 $group.Children=@($edit)
 if($scenario -eq 'wide_sibling') { $wide=Node 'ControlType.Group' $false ([System.Windows.Rect]::new(0,0,10,10)); $wide.Parent=$group; $wide.Wide=$true; $group.Children=@($edit,$wide) }
 $snap=Get-UiaSnapEditPoint $group 793 306
 $rows+=@{scenario=$scenario;snap=$snap;truncated=$script:SnapScanTruncated;state=(Get-UiaSnapScanState)}
}
$rows | ConvertTo-Json -Depth 6 -Compress`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 131072 });
  assert.ifError(r.error); assert.equal(r.status, 0, r.stderr); wideCached = JSON.parse(r.stdout.trim()); return wideCached;
}

test('an unreadable container truncates the walk instead of reading as an empty one', () => {
  const wide = wideFixture().find(row => row.scenario === 'wide_sibling');
  assert.equal(wide.snap.x, 842, 'the suggestion itself is unchanged');
  assert.equal(wide.truncated, true, 'a container that could not be read in full truncates the scan');
  assert.equal(wide.state, 'truncated', 'and the walk says so instead of reporting a complete read');
  const full = wideFixture().find(row => row.scenario === 'fully_read');
  assert.equal(full.truncated, false);
  assert.equal(full.state, 'complete');
  // The state is a real consumer, not a variable nobody reads: the hit test reports it beside
  // the suggestion, so a point grown out of a partial read is never handed out as a full one.
  assert.match(source, /if \(\$snap\) \{ \$result\.snapPoint = \$snap; \$result\.snapScan = \(Get-UiaSnapScanState\) \}/);
  assert.match(source, /snapPoint=\$ownPopupSnap; snapScan=\(Get-UiaSnapScanState\)/);
  assert.match(source, /function Get-UiaSnapScanState \{ if \(\$script:SnapScanTruncated -eq \$true\) \{ return 'truncated' \} return 'complete' \}/);
});
