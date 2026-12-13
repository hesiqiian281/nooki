'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { sliceAfterAnchor, sliceBetween } = require('../scripts/test-slice.cjs');

// A native double is a whole script; -EncodedCommand puts it on one command line capped at
// 32767 characters, so the production slices ride a temp file instead.
function runNativeScript(script) {
  const file = path.join(os.tmpdir(), 'whale-native-scroll-' + process.pid + '-' + Math.random().toString(16).slice(2) + '.ps1');
  fs.writeFileSync(file, script, 'utf8');
  try {
    return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  } finally { fs.rmSync(file, { force: true }); }
}

// 2026-10 real-machine defect: a scroll whose point sat under the target application own popup was
// refused point_obscured three times, although a wheel changes nothing and lands inside that same
// application either way. These doubles run the production pointer path - Assert-SafePoint, the
// pre-flight pass and the scroll branch - against exactly such a pixel.
function productionSlices() {
  const source = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
  const safePoint = sliceBetween(source, 'function Assert-SafePoint', 'function Get-DisplayInfo');
  const preCheck = sliceBetween(source, "  if ($type -in @('click','double_click','scroll','drag')) {", "\n\n  if ($type -eq 'click') {");
  const scroll = sliceAfterAnchor(source, "  } elseif ($type -eq 'scroll') {", "  } elseif ($type -eq 'drag') {");
  const press = sliceBetween(source, "  if ($type -eq 'click') {", "  } elseif ($type -eq 'scroll') {") + "  }\n";
  assert.ok(safePoint && preCheck && scroll && press, 'the production pointer slices moved');
  assert.ok(scroll.includes('SendWheel'), 'the scroll branch no longer sends the wheel');
  return { safePoint, preCheck, scroll, press };
}

const DOUBLES = [
  "Add-Type -TypeDefinition @'",
  'public static class WhaleWin32 {',
  ' public static int Mouse, Wheel; public static bool Belongs = true, Foreground = true, Client = true;',
  ' public static bool ForegroundIs(object h) { return Foreground; }',
  ' public static bool PointInClient(object h,int x,int y) { return Client; }',
  ' public static bool PointBelongsTo(object h,int x,int y) { return Belongs; }',
  ' public static void MovePointer(int x,int y) {}',
  ' public static void SendMouse(int flag,int n) { Mouse++; }',
  ' public static void SendWheel(int n) { Wheel++; }',
  ' public static void Sleep(int n) {}',
  '}',
  "'@",
].join('\n');

test('a scroll over the application own popup is admitted only when the host proved that pixel', () => {
  const { safePoint, preCheck, scroll } = productionSlices();
  const script = `$ErrorActionPreference='Stop'
${DOUBLES}
${safePoint}
function Test-OwnPopupClickTarget($window,$x,$y) { return [bool]$script:ownPopup }
$rows=@()
foreach ($case in @('proved','unproven','foreign','outside_client','not_foreground','notches')) {
 [WhaleWin32]::Wheel=0
 [WhaleWin32]::Belongs=$false; [WhaleWin32]::Foreground=$true; [WhaleWin32]::Client=$true
 $script:ownPopup=$true
 $payload=@{type='scroll';point=@{x=10;y=20};direction='down';notches=3;ownPopupScroll=($case -ne 'unproven')}
 if ($case -eq 'foreign') { $script:ownPopup=$false }
 if ($case -eq 'outside_client') { [WhaleWin32]::Client=$false }
 if ($case -eq 'not_foreground') { [WhaleWin32]::Foreground=$false }
 if ($case -eq 'notches') { $payload.notches=9 }
 $action=($payload | ConvertTo-Json -Depth 5 -Compress | ConvertFrom-Json); $type=[string]$action.type
 $target=@{pid=42;handle='fixture'}; $inputStarted=$false; $errorName=''
 try {
${preCheck}
${scroll}
 } catch { $errorName=$_.Exception.Message }
 $rows+=@{case=$case;error=$errorName;wheel=[WhaleWin32]::Wheel}
}
ConvertTo-Json -Depth 5 -Compress -InputObject $rows
`;
  const result = runNativeScript(script);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const rows = JSON.parse(result.stdout.trim());
  const row = name => rows.find(item => item.case === name);
  const proved = row('proved');
  assert.equal(proved.error, '', JSON.stringify(proved));
  assert.equal(proved.wheel, 1, 'the proven scroll really sends the wheel: ' + JSON.stringify(proved));
  // An uncovered point still refuses. The field defaults to absent, so a caller that never says
  // ownPopupScroll can never widen by accident.
  const unproven = row('unproven');
  assert.equal(unproven.error, 'point_obscured', JSON.stringify(unproven));
  assert.equal(unproven.wheel, 0, JSON.stringify(unproven));
  // The relaxation is the popup gate alone: another application keeps its own refusal.
  const foreign = row('foreign');
  assert.equal(foreign.error, 'point_obscured', JSON.stringify(foreign));
  assert.equal(foreign.wheel, 0, JSON.stringify(foreign));
  assert.equal(row('outside_client').error, 'point_outside_client', JSON.stringify(row('outside_client')));
  assert.equal(row('outside_client').wheel, 0);
  assert.equal(row('not_foreground').error, 'target_not_foreground', JSON.stringify(row('not_foreground')));
  assert.equal(row('not_foreground').wheel, 0);
  assert.equal(row('notches').error, 'scroll_amount_invalid', JSON.stringify(row('notches')));
  assert.equal(row('notches').wheel, 0);
});

test('the scroll proof never widens a click on the very same popup pixel', () => {
  const { safePoint, press } = productionSlices();
  const script = `$ErrorActionPreference='Stop'
${DOUBLES}
${safePoint}
function Test-OwnPopupClickTarget($window,$x,$y) { return [bool]$script:ownPopup }
$rows=@()
foreach ($case in @('scroll_flag_only','click_flag')) {
 [WhaleWin32]::Mouse=0
 [WhaleWin32]::Belongs=$false; [WhaleWin32]::Foreground=$true; [WhaleWin32]::Client=$true
 $script:ownPopup=$true
 $payload=@{type='click';point=@{x=10;y=20}}
 if ($case -eq 'scroll_flag_only') { $payload.ownPopupScroll=$true } else { $payload.ownPopupClick=$true }
 $action=($payload | ConvertTo-Json -Depth 5 -Compress | ConvertFrom-Json); $type=[string]$action.type
 $target=@{pid=42;handle='fixture'}; $inputStarted=$false; $errorName=''
 try {
${press}
 } catch { $errorName=$_.Exception.Message }
 $rows+=@{case=$case;error=$errorName;mouse=[WhaleWin32]::Mouse}
}
ConvertTo-Json -Depth 5 -Compress -InputObject $rows
`;
  const result = runNativeScript(script);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const rows = JSON.parse(result.stdout.trim());
  const flagOnly = rows.find(item => item.case === 'scroll_flag_only');
  assert.equal(flagOnly.error, 'point_obscured', JSON.stringify(flagOnly));
  assert.equal(flagOnly.mouse, 0, 'a click that only carries the scroll proof sends nothing: ' + JSON.stringify(flagOnly));
  const clickFlag = rows.find(item => item.case === 'click_flag');
  assert.equal(clickFlag.error, '', JSON.stringify(clickFlag));
  assert.equal(clickFlag.mouse, 2, 'a proved single click inside the popup still works: ' + JSON.stringify(clickFlag));
});

test('persistent or newly arriving foreign occlusion blocks native button and wheel dispatch after preflight', () => {
  const { safePoint, preCheck, scroll, press } = productionSlices();
  const doubles = DOUBLES
    .replace('public static int Mouse, Wheel;', 'public static int Mouse, Wheel, Moves; public static string Scenario;')
    .replace('public static void MovePointer(int x,int y) {}', `public static void MovePointer(int x,int y) {
      Moves++;
      if (Scenario == "arriving") Belongs = false;
      if (Scenario == "foreground_lost") Foreground = false;
    }`);
  const script = `$ErrorActionPreference='Stop'
${doubles}
${safePoint}
function Test-OwnPopupClickTarget($window,$x,$y) { return $false }
$rows=@()
foreach ($scenario in @('persistent','arriving','foreground_lost','clear')) {
 foreach ($gesture in @('click','double_click','scroll')) {
  [WhaleWin32]::Mouse=0; [WhaleWin32]::Wheel=0; [WhaleWin32]::Moves=0
  [WhaleWin32]::Scenario=$scenario
  [WhaleWin32]::Belongs=($scenario -ne 'persistent'); [WhaleWin32]::Foreground=$true; [WhaleWin32]::Client=$true
  $action=@{type=$gesture;point=@{x=10;y=20};direction='down';notches=3;ownPopupClick=$true;ownPopupScroll=$true}
  $type=$gesture; $target=@{pid=42;handle='fixture'}; $inputStarted=$false; $errorName=''
  try {
${preCheck}
   if ($type -eq 'scroll') {
${scroll}
   } else {
${press}
   }
  } catch { $errorName=$_.Exception.Message }
  $rows+=@{scenario=$scenario;gesture=$gesture;error=$errorName;mouse=[WhaleWin32]::Mouse;wheel=[WhaleWin32]::Wheel;moves=[WhaleWin32]::Moves;started=$inputStarted}
 }
}
ConvertTo-Json -Depth 5 -Compress -InputObject $rows
`;
  const result = runNativeScript(script);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const rows = JSON.parse(result.stdout.trim());
  assert.equal(rows.length, 12);
  for (const row of rows) {
    if (row.scenario === 'clear') {
      assert.equal(row.error, '', JSON.stringify(row));
      assert.equal(row.started, true);
      assert.equal(row.mouse, row.gesture === 'scroll' ? 0 : row.gesture === 'click' ? 2 : 4);
      assert.equal(row.wheel, row.gesture === 'scroll' ? 1 : 0);
    } else {
      assert.equal(row.error, row.scenario === 'foreground_lost' ? 'target_not_foreground' : 'point_obscured', JSON.stringify(row));
      assert.equal(row.mouse, 0);
      assert.equal(row.wheel, 0);
      assert.equal(row.started, false);
      // A late occlusion is caught after MovePointer. Do not call that zero pointer movement.
      assert.equal(row.moves, row.scenario === 'persistent' ? 0 : 1);
    }
  }
});
