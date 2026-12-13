'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');

// WeChat writes a session row's Name as "title\npreview\ntime". Matching the whole label
// made the real row invisible (it never equals the bare name) while a *message preview*
// that merely quoted the name matched - so the model got named_target_ambiguous and no
// click ever happened. The title line is the seam that decides that, so it is pinned.
const helper = sliceBetween(source, 'function Get-UiaLabelTitle', 'function Find-UiaNamedTarget');

test('a row label title is its first line, trimmed, never the whole folded label', () => {
  assert.match(helper, /function Get-UiaLabelTitle/);
  assert.doesNotMatch(helper, /DllImport|SendInput|Current\.Value/);
  const script = [
    "$ErrorActionPreference='Stop'",
    helper,
    "$nl=[char]10; $cr=[char]13",
    "$cases=@(",
    " @{ n=('文件传输助手'+$nl+'https://support.microsoft.com/'+$nl+'07/04'); e='文件传输助手' },",
    " @{ n=('  搜索  '); e='搜索' },",
    " @{ n=('鹤肆迁'+$nl+'已置顶'+$nl+'在微信「文件传输助手」的输入框里输入：测试A123'); e='鹤肆迁' },",
    " @{ n=('行一'+$cr+$nl+'行二'); e='行一' },",
    " @{ n=''; e='' },",
    " @{ n=$null; e='' }",
    ")",
    "foreach($c in $cases) { $got=Get-UiaLabelTitle $c.n; if($got -ne $c.e) { throw (\"title=[\"+$got+\"] expected=[\"+$c.e+\"]\") } }",
    "'ok'",
  ].join('\n');
  const run = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ok/);
});

test('the real row wins on its title while a preview that only mentions the name does not', () => {
  const body = sliceBetween(source, 'function Find-UiaNamedTarget', 'function Get-UiaFocusInfo');
  assert.match(body, /\$title=Get-UiaLabelTitle \$name/);
  assert.match(body, /\$titleMatch=\$title\.Equals\(\$needle/);
  // Title hits must be returned before the looser "contains" hits, or a quoting preview wins.
  const titleReturn = 'if ($titleHits.Count -gt 0) { return (Remove-UiaNestedNamedHits $titleHits) }';
  assert.ok(body.indexOf(titleReturn) > 0);
  assert.ok(body.indexOf(titleReturn) < body.indexOf('Remove-UiaNestedNamedHits $looseHits'));
  assert.match(body, /\$titleHits\+=\$hit/);
});

test('an ambiguous name reports the candidates it saw, with screen points, instead of a bare refusal', () => {
  assert.match(source, /\$script:NamedCandidates = @\(\$named \| Select-Object -First 5/);
  assert.match(source, /namedCandidates=\$script:NamedCandidates/);
});

// ---------------------------------------------------------------------------
// A2b-01: one walk budget per top-level window. WeChat keeps its main window, a detached
// chat window and its search panel on separate HWNDs, so a budget shared by all of them let
// the first window consume every node and the second one was never entered: the target
// existed and was still reported as missing.
// ---------------------------------------------------------------------------
const walker = sliceBetween(source, '$walker=[System.Windows.Automation.TreeWalker]::RawViewWalker', '  if ($titleHits.Count -gt 0) { return (Remove-UiaNestedNamedHits $titleHits) }');

test('the traversal budget is armed once per top-level window, not once for all of them', () => {
  assert.match(walker, /\$perWindowBudget=3000/);
  const loop = walker.indexOf('foreach ($window in $windows)');
  assert.ok(loop > 0, 'the window list stays the outer bound');
  assert.ok(walker.indexOf('$budget=$perWindowBudget') > loop, 'each window re-arms its own budget');
  assert.ok(walker.indexOf('$queue=New-Object System.Collections.Queue') > loop);
  assert.equal((walker.match(/\$budget\s*=\s*3000/g) || []).length, 0, 'no budget is shared across windows');
  // Pure-JS mirror of the two rules: same two windows, same 3000 nodes per walk.
  const windows = [{ nodes: 3200, holdsTarget: false }, { nodes: 20, holdsTarget: true }];
  const findsTarget = perWindow => {
    let shared = 3000;
    for (const window of windows) {
      let budget = perWindow ? 3000 : shared;
      let left = window.nodes;
      while (left > 0 && budget > 0) { left--; budget--; }
      if (!perWindow) shared = budget;
      if (window.holdsTarget && left < window.nodes) return true;
    }
    return false;
  };
  assert.equal(findsTarget(false), false, 'the old shared budget never entered the second window');
  assert.equal(findsTarget(true), true, 'a budget per window reaches the row that does exist');
});

test('a walk that stopped on its budget is recorded as truncated instead of as a full scan', () => {
  const findBody = sliceBetween(source, 'function Find-UiaNamedTarget', 'function Get-UiaFocusInfo');
  assert.match(findBody, /\$script:NamedScanTruncated=\$false/, 'the flag is cleared before any window is walked');
  assert.match(walker, /if \(\$queue\.Count -gt 0 -and \$budget -le 0\) \{ \$script:NamedScanTruncated=\$true \}/);
  // Mirror of the predicate: a window emptied on its last node was read in full.
  const truncated = (queueLeft, budgetLeft) => queueLeft > 0 && budgetLeft <= 0;
  assert.equal(truncated(0, 0), false);
  assert.equal(truncated(4, 0), true);
  assert.equal(truncated(4, 250), false);
  assert.match(source, /\$namedTruncatedLoose = \(\$script:NamedScanTruncated -eq \$true -and @\(\$named \| Where-Object \{ \$_.exact -ne \$true \}\)\.Count -gt 0\)/);
});

test('a truncated scan never presents a lone loose hit as the only match', () => {
  const verdict = (hits, scanTruncated) => {
    if (hits.length === 0) return 'missing';
    if (hits.length > 1) return 'ambiguous';
    if (scanTruncated && hits.some(hit => hit.exact !== true)) return 'ambiguous';
    return 'ok';
  };
  assert.equal(verdict([{ exact: true }], false), 'ok');
  assert.equal(verdict([{ exact: true }], true), 'ok', 'an exact title line is its own evidence');
  assert.equal(verdict([{ exact: false }], false), 'ok');
  assert.equal(verdict([{ exact: false }], true), 'ambiguous', 'truncation can hide the second hit');
  assert.equal(verdict([{ exact: true }, { exact: false }], false), 'ambiguous');
  assert.match(source, /if \(\$named\.Count -gt 1 -or \$namedTruncatedLoose\) \{/);
  const branch = sliceBetween(source, '$namedTruncatedLoose = ', '$X = [int]($named[0].rect.Left');
  assert.match(branch, /throw 'named_target_ambiguous'/, 'the existing code is reused, not a new one');
  assert.match(branch, /\$script:NamedCandidates = @\(\$named \| Select-Object -First 5/);
});
// ---------------------------------------------------------------------------
// A2b-05: the walk swallowed every COM fault. `catch { }` around the child enumeration, and
// `catch { return $null }` around the row check, made "this subtree could not be read" and
// "this row is not the target" the same fact - a whole subtree could vanish and the caller
// still answered "the name is not on screen", which is a claim about the screen.
// ---------------------------------------------------------------------------
test('a subtree that could not be read is a hole in the walk, not an absent row', () => {
  assert.match(walker, /\} catch \{ \$script:NamedScanErrors\+\+ \}\n      # One COM fault/, 'the enumeration fault is counted, not swallowed');
  assert.match(walker, /\$name=\[string\]\$current\.Current\.Name[\s\S]*?\} catch \{ \$script:NamedScanErrors\+\+ \}/, 'a control that could not be read counts too');
  assert.match(walker, /if \(\$script:NamedScanErrors -gt 0\) \{ \$script:NamedScanTruncated=\$true \}/, 'and the count is read: it truncates the scan');
  const findBody = sliceBetween(source, 'function Find-UiaNamedTarget', 'function Get-UiaFocusInfo');
  assert.match(findBody, /\$script:NamedScanErrors=0/, 'cleared before the walk, beside the truncation mark');
  assert.match(findBody, /\} catch \{ \$script:NamedScanErrors\+\+ ; return \$null \}|\} catch \{ \$script:NamedScanErrors\+\+; return \$null \}/, 'the row check reports a fault instead of answering "not this row"');
  assert.doesNotMatch(walker, /catch \{ \}/, 'no fault is swallowed any more');
  // Mirror of the verdict the walk feeds: a lone loose hit plus holes is not a unique match.
  const verdict = (loose, scanTruncated) => (scanTruncated && loose ? 'ambiguous' : 'ok');
  assert.equal(verdict(true, false), 'ok');
  assert.equal(verdict(true, true), 'ambiguous', 'an unreadable subtree can hide the better candidate');
});

test('an unreadable walk is reported as unreadable, never as an absent name', () => {
  // A subtree whose children could not be enumerated is a hole in the walk. Reporting zero
  // hits there said 'no such row' about a row the host never got to see, and the scroll
  // sweep was skipped because that status was not part of the retry set.
  const body = sliceBetween(source, 'function Find-UiaNamedTarget', 'function Get-UiaFocusInfo');
  assert.match(source, /function Get-UiaNamedScanState\(\)/);
  assert.match(body, /catch \{ \$script:NamedScanErrors\+\+; \$script:NamedScanHoles\+\+ \}/);
  assert.match(body, /\$script:NamedScanState=Get-UiaNamedScanState/);
  assert.match(body, /throw 'named_target_unreadable'/);
  assert.match(source, /namedScan=\$script:NamedScanState/);
  const classifier = sliceBetween(source, 'function Get-UiaNamedScanState', 'function Find-UiaNamedTarget');
  const script = [
    "$ErrorActionPreference='Stop'",
    classifier,
    'function Check($holes,$truncated){ $script:NamedScanHoles=$holes; $script:NamedScanTruncated=$truncated; return (Get-UiaNamedScanState) }',
    "if ((Check 1 $false) -ne 'unreadable') { throw 'unreadable' }",
    "if ((Check 0 $true) -ne 'incomplete') { throw 'incomplete' }",
    "if ((Check 0 $false) -ne 'complete') { throw 'complete' }",
    "'ok'",
  ].join('\n');
  const run = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ok/);
});

// ---------------------------------------------------------------------------
// 2026-10-21 real machine: the model sent computer_click{target_text} alone. The helper
// already aimed at the named row's centre, but it only reported the caller's own point
// back, so the host executed the model's guess and the name aim was invisible.
// ---------------------------------------------------------------------------

test('a named hit reports the centre it measured, so a caller with no coordinate can be aimed', () => {
  const start = source.indexOf('$namedAimed = $false');
  assert.ok(start > 0, 'the flag is declared before the named branch');
  const named = source.slice(start, source.indexOf('if (-not [WhaleWin32]::ForegroundIs($target.handle))', start));
  assert.match(named, /\$namedAimed = \$false/);
  assert.ok(named.indexOf('$namedAimed = $false') < named.indexOf('$named = @(Find-UiaNamedTarget'),
    'the flag exists before anything can be resolved');
  assert.ok(named.indexOf('$namedAimed = $true') > named.indexOf('$X = [int]($named[0].rect.Left'),
    'it is only set once the measured centre replaced the caller point');
  // The field rides on the existing success envelope: same shape, one extra key.
  assert.match(source, /\$result = @\{ ok=\$true \} \+ \$info\r?\n\s*if \(\$namedAimed\) \{ \$result\.namedPoint = @\{ x = \$X; y = \$Y \} \}/);
  const publish = sliceBetween(source, '$result = @{ ok=$true } + $info', 'Write-Result $result');
  assert.ok(publish.indexOf('$result.namedPoint') > 0, 'the measured point reaches the caller');
  assert.ok(publish.indexOf('$result.namedPoint') < publish.indexOf('$result.snapPoint'),
    'it is reported even when the snap probe fails or moves nothing');
});

// ---------------------------------------------------------------------------
// A2b-11: one visible row, two controls. WeChat exposes a search-result row as the row
// (ListItem) *and* the label text drawn inside it, both carrying the same Name, so the exact
// pass returned two hits and the host refused with named_target_ambiguous about a row the user
// was looking at. Two copies of one rectangle are one target: the inner one is dropped in
// favour of the outer control, while genuinely different rows still count as ambiguous.
// ---------------------------------------------------------------------------
const collapse = sliceBetween(source, 'function Remove-UiaNestedNamedHits', 'function Find-UiaNamedTarget');

test('a row that is exposed twice is one target, not an ambiguous pair', () => {
  assert.match(collapse, /function Remove-UiaNestedNamedHits/);
  assert.doesNotMatch(collapse, /DllImport|SendInput|SetValue|Current\.Value/);
  assert.ok(source.indexOf('function Remove-UiaNestedNamedHits') < source.indexOf('function Find-UiaNamedTarget'),
    'the filter is defined before the lookup that uses it');
  const script = [
    "$ErrorActionPreference='Stop'",
    collapse,
    'function Hit($type, $left, $top, $width, $height) {',
    '  return @{ element = [pscustomobject]@{ Current = [pscustomobject]@{ ControlType = [pscustomobject]@{ ProgrammaticName = $type } } };',
    '    rect = [pscustomobject]@{ Left = $left; Top = $top; Width = $width; Height = $height } }',
    '}',
    '# Call the filter the way the lookup does: results flow back out of a function and the',
    '# caller counts them with @(...), so the array shape is part of the contract.',
    'function Call($hits) { return (Remove-UiaNestedNamedHits $hits) }',
    '$row = Hit \'ControlType.ListItem\' 100 100 300 60',
    '$label = Hit \'ControlType.Text\' 120 110 120 20',
    '$nested = @(Call @($row, $label))',
    'if ($nested.Count -ne 1) { throw ("nested label kept, count=" + $nested.Count) }',
    'if ($nested[0].element.Current.ControlType.ProgrammaticName -ne \'ControlType.ListItem\') { throw "the outer row was dropped instead of the label" }',
    '$sameRow = Hit \'ControlType.ListItem\' 100 100 300 60',
    '$sameText = Hit \'ControlType.Text\' 100 100 300 60',
    '$same = @(Call @($sameText, $sameRow))',
    'if ($same.Count -ne 1) { throw ("same rectangle kept, count=" + $same.Count) }',
    'if ($same[0].element.Current.ControlType.ProgrammaticName -ne \'ControlType.ListItem\') { throw "same rectangle kept the label over the row" }',
    '$first = Hit \'ControlType.ListItem\' 200 100 300 60',
    '$second = Hit \'ControlType.ListItem\' 200 300 300 60',
    '$pair = @(Call @($first, $second))',
    'if ($pair.Count -ne 2) { throw ("two real rows collapsed into " + $pair.Count) }',
    '$one = @(Call @($row))',
    'if ($one.Count -ne 1) { throw "a single hit must pass through" }',
    '$none = @(Call @())',
    'if ($none.Count -ne 0) { throw "no hits must stay no hits" }',
    "'ok'",
  ].join('\n');
  const run = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' });
  assert.equal(run.status, 0, 'powershell rejected the filter: ' + (run.stderr || '').trim());
  assert.match(String(run.stdout), /ok/);
});

test('every way the lookup answers goes through that filter', () => {
  const walker = sliceBetween(source, 'function Find-UiaNamedTarget', 'function ConvertTo-UiaRefRuntimeId');
  assert.match(walker, /if \(\$exactHits\.Count -gt 0\) \{ return \(Remove-UiaNestedNamedHits \$exactHits\) \}/,
    'the exact pass is filtered before the caller counts it');
  assert.match(walker, /if \(\$titleHits\.Count -gt 0\) \{ return \(Remove-UiaNestedNamedHits \$titleHits\) \}/,
    'the title-line pass is filtered too');
  assert.match(walker, /return \(Remove-UiaNestedNamedHits \$looseHits\)/, 'and so is the loose pass');
  assert.doesNotMatch(walker, /return \$exactHits\b|return \$titleHits\b|return \$looseHits\b/,
    'no path hands the raw list to the caller');
});

// ---------------------------------------------------------------------------
// 2026-10-22: one run was refused with named_target_ambiguous five times, and every refusal
// arrived with no candidates at all - the panel was still repainting while it was read, so the
// answer ("several controls") and its evidence (none) contradicted each other. Reading twice is
// free - neither read sends input - while a false "ambiguous" costs the caller a whole step.
// ---------------------------------------------------------------------------
test('a name that looks ambiguous is read once more before the caller is told so', () => {
  const start = source.indexOf('$namedAttempts = 2');
  assert.ok(start > 0, 'the retry budget is explicit');
  const loop = source.slice(start, source.indexOf('$X = [int]($named[0].rect.Left'));
  assert.match(loop, /\$namedAttempt = 0/);
  assert.match(loop, /while \(\$namedAttempt -lt \$namedAttempts\)/, 'bounded by that budget');
  assert.equal((loop.match(/\$namedAttempt\+\+/g) || []).length, 1, 'one increment: two reads, never three');
  assert.match(loop, /\$named = @\(Find-UiaNamedTarget \$target\.pid \$namedText \$target\.handle\)/,
    'the same lookup, not a second implementation of it');
  assert.match(loop, /elseif \(\$namedAttempt -lt \$namedAttempts\) \{ Start-Sleep -Milliseconds 350 \}/,
    'it waits for the repaint instead of scanning again immediately');
  assert.match(loop, /if \(-not \(\$named\.Count -gt 1 -or \$namedTruncatedLoose\)\) \{ \$namedAttempt = \$namedAttempts \}/,
    'a clear answer stops the loop, so the common case pays nothing');
  assert.match(loop, /throw 'named_target_ambiguous'/, 'the last read still refuses');
  assert.ok(loop.indexOf("throw 'named_target_ambiguous'") > loop.indexOf('Start-Sleep -Milliseconds 350'),
    'the refusal comes after the second read, never before it');
});

test('the refusal carries how the scan went, so the log can explain it without the window', () => {
  assert.match(source, /namedScanTruncated=\$script:NamedScanTruncated/);
  assert.match(source, /namedScanErrors=\$script:NamedScanErrors/);
});
