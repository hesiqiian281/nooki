'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');

// ---------------------------------------------------------------------------
// A2b-04: the sibling reader answered a 65+ child container with complete=$false and no rows
// at all. Every caller skips an incomplete result, so every Edit inside such a Pane (a
// message list, a search result stream) was permanently invisible - and the field context it
// feeds is what decides whether a field may be typed into at all.
//
// Two properties are pinned here: the wall is high enough for real containers, and what comes
// back is honest - a partial sibling list is never handed out as evidence, because "no send
// button among these" must not be concluded from a slice.
// ---------------------------------------------------------------------------
const peers = sliceBetween(source, 'function Get-UiaContextPeers', 'function Field-ContextHash');
// The walker is a native static; the loop logic under test is not, so it is swapped for a
// double that walks the same first-child/next-sibling protocol as ControlViewWalker.
const driven = peers.replace('$walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker', '$walker=$script:FakeWalker');
assert.notEqual(driven, peers, 'the walker seam is still the one this test swaps');

let cached;
function fixture() {
  if (cached) return cached;
  const script = `$ErrorActionPreference='Stop'
${driven}
function MakeParent([int]$n) {
  $parent=[pscustomobject]@{Children=@();Wide=$false}
  $list=@()
  for($i=0;$i -lt $n;$i++) { $list+=@([pscustomobject]@{Id=$i;Next=$null}) }
  for($i=0;$i -lt $n-1;$i++) { $list[$i].Next=$list[$i+1] }
  $parent.Children=$list
  return $parent
}
$script:FakeWalker=[pscustomobject]@{}
$script:FakeWalker | Add-Member -MemberType ScriptMethod -Name GetFirstChild -Value { param($parent) if($parent.Children.Count -eq 0) { return $null }; return $parent.Children[0] }
$script:FakeWalker | Add-Member -MemberType ScriptMethod -Name GetNextSibling -Value { param($child) return $child.Next }
$rows=@()
foreach($n in @(1,64,65,256,257,300)) {
  $r=Get-UiaContextPeers (MakeParent $n)
  $rows+=@{n=$n;complete=$r.complete;count=@($r.elements).Count;truncated=$r.truncated;reason=$r.reason;maxRows=$r.maxRows}
}
$rows | ConvertTo-Json -Depth 6 -Compress`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 131072 });
  assert.ifError(r.error); assert.equal(r.status, 0, r.stderr); cached = JSON.parse(r.stdout.trim()); return cached;
}

test('a container with 65 siblings is read, not silently emptied', () => {
  const row = fixture().find(value => value.n === 65);
  assert.equal(row.complete, true, '65 siblings used to be refused outright');
  assert.equal(row.count, 65, 'and every sibling is handed to the caller');
  assert.equal(row.truncated, false);
  assert.equal(fixture().find(value => value.n === 64).complete, true);
  assert.equal(fixture().find(value => value.n === 256).complete, true, 'the cap covers an ordinary message list');
});

test('past the cap the answer is an honest hole, never a slice of peers', () => {
  const row = fixture().find(value => value.n === 257);
  assert.equal(row.complete, false);
  assert.equal(row.count, 0, 'a partial sibling list would read as "no send button here"');
  assert.equal(row.truncated, true);
  assert.equal(row.reason, 'siblings_over_cap', 'the reason is reported instead of an unexplained empty answer');
  assert.equal(row.maxRows, 256);
  const huge = fixture().find(value => value.n === 300);
  assert.equal(huge.complete, false);
  assert.equal(huge.count, 0);
});

test('the sibling cap is bounded and written down once', () => {
  assert.match(peers, /function Get-UiaContextPeers\(\$parent, \[int\]\$maxRows = 256\)/);
  assert.match(peers, /if \(\$rows\.Count -ge \$maxRows\) \{ return @\{ complete=\$false; elements=@\(\); truncated=\$true; reason='siblings_over_cap'; maxRows=\$maxRows \} \}/);
  assert.doesNotMatch(peers, /-ge 64/, 'the old wall is gone');
  assert.doesNotMatch(peers, /DllImport|SendInput|Current\.Value/);
});
