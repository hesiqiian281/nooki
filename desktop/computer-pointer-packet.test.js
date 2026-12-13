'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs');
const { runWindowsInputFixture, nativeFreeWindowsInputFixture } = require('./windows-input-fixture');
const { mapNormalizedPoint, resolveCaptureMapping } = require('./computer-geometry');
const { computerTaskDiagnostics } = require('./computer-task-protocol');
const { sliceBetween } = require('../scripts/test-slice.cjs');

// Synthetic physical rectangles only, not queried from the user's desktop.
const desktops = [
  { x: 0, y: 0, width: 1920, height: 1080 },
  { x: -1920, y: 0, width: 3840, height: 1440 },
  { x: -1600, y: -1200, width: 4160, height: 2640 },
  { x: -32768, y: -32768, width: 65536, height: 65536 },
  { x: 32767, y: 32767, width: 1, height: 1 },
  { x: -1, y: -1, width: 2, height: 2 },
];
const points = [];
for (const rect of desktops) for (const fx of [0, 0.25, 0.5, 0.75, 1]) for (const fy of [0, 0.5, 1])
  points.push({ rect, x: rect.x + Math.round(fx * (rect.width - 1)), y: rect.y + Math.round(fy * (rect.height - 1)) });
const client = { x: -1500, y: -500, width: 800, height: 600 };
for (const scale of [0.5, 1, 2]) {
  const mapping = resolveCaptureMapping({ imageWidth: 800 * scale, imageHeight: 600 * scale,
    windowRect: client, clientRect: client });
  for (const xy of [[0, 0], [500, 500], [1000, 1000]]) {
    const mapped = mapNormalizedPoint(mapping, ...xy, client);
    assert.ok(mapped);
    points.push({ rect: desktops[2], x: mapped.screenX, y: mapped.screenY, scale });
  }
}
const invalid = [
  { rect: desktops[0], x: -1, y: 0 }, { rect: desktops[0], x: 1920, y: 0 },
  { rect: desktops[0], x: 0, y: -1 }, { rect: desktops[0], x: 0, y: 1080 },
  { rect: { x: 0, y: 0, width: 0, height: 1 }, x: 0, y: 0 },
  { rect: { x: 0, y: 0, width: -1, height: 1 }, x: 0, y: 0 },
  { rect: { x: -32768, y: 0, width: 65537, height: 1 }, x: 0, y: 0 },
  { rect: { x: -32769, y: 0, width: 1, height: 1 }, x: -32769, y: 0 },
  { rect: { x: 32767, y: 0, width: 2, height: 1 }, x: 32767, y: 0 },
  { rect: { x: 0, y: 0, width: 1, height: 0 }, x: 0, y: 0 },
  { rect: { x: 0, y: -32769, width: 1, height: 1 }, x: 0, y: -32769 },
  { rect: { x: 0, y: 32767, width: 1, height: 2 }, x: 0, y: 32767 },
  ...[0, -1, 2147483648].map(marker => ({ rect: desktops[0], x: 0, y: 0, marker })),
  { rect: { x: -20000, y: 0, width: 40000, height: 1 }, x: -19992, y: 0, precision: true },
  { rect: { x: -30000, y: 0, width: 60000, height: 1 }, x: -29999, y: 0, precision: true },
];
let cached;
function fixture() {
  if (cached) return cached;
  const payload = Buffer.from(JSON.stringify({ points, invalid }), 'utf8').toString('base64');
  cached = runWindowsInputFixture(`
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json
function Build-Packet($row) {
  $rect = New-Object WhaleWin32+RECT
  $rect.Left=$row.rect.x; $rect.Top=$row.rect.y
  $rect.Right=$row.rect.x+$row.rect.width; $rect.Bottom=$row.rect.y+$row.rect.height
  $marker=123456
  if ($null -ne $row.marker) { $marker=$row.marker }
  return [WhaleWin32]::BuildMarkedPointerInput($row.x,$row.y,$rect,[IntPtr]$marker)
}
$rows=@($data.points | ForEach-Object {
  $value=Build-Packet $_
  @{dx=$value.U.mi.dx;dy=$value.U.mi.dy;flags=$value.U.mi.dwFlags;type=$value.type;
    extra=$value.U.mi.dwExtraInfo.ToInt64();time=$value.U.mi.time;data=$value.U.mi.mouseData}
})
$errors=@($data.invalid | ForEach-Object {
  try { $null=Build-Packet $_; 'accepted' } catch { $_.Exception.GetBaseException().Message }
})
$checks=0
foreach ($width in @(1920,3840,6000,65536)) {
  $origin=0; if ($width -gt 32768) { $origin=-32768 }
  for ($offset=0; $offset -lt $width; $offset++) {
    $n=[WhaleWin32]::NormalizePointerAxis($origin+$offset,$origin,$width)
    $bin=[Math]::Floor([double]$n*$width/65536)
    $endpoint=[Math]::Round([double]$n*($width-1)/65535,[MidpointRounding]::AwayFromZero)
    if ($bin -ne $offset -or $endpoint -ne $offset) { throw 'reference mismatch' }
    $checks++
  }
}
$blocked=$false
try { [WhaleWin32]::MovePointer(0,0) } catch { $blocked=$_.Exception.GetBaseException().Message -eq 'fixture_native_forbidden' }
@{rows=$rows;errors=$errors;checks=$checks;nativeBlocked=$blocked;sendCalls=[WhaleWin32]::SendCalls} | ConvertTo-Json -Depth 6 -Compress
`);
  return cached;
}
// These are two reference rounding hypotheses, NOT evidence of OS placement.
function assertReference(value, origin, extent, point) {
  assert.ok(Number.isInteger(value) && value >= 0 && value <= 65535);
  assert.equal(origin + Math.floor(value * extent / 65536), point);
  assert.equal(origin + Math.round(value * (extent - 1) / 65535), point);
}
test('B6m actual C# absolute pointer candidates preserve synthetic negative/multi-monitor physical points', () => {
  const { rows } = fixture(); assert.equal(rows.length, points.length);
  rows.forEach((row, i) => {
    const { rect, x, y } = points[i];
    assertReference(row.dx, rect.x, rect.width, x); assertReference(row.dy, rect.y, rect.height, y);
  });
});
test('B6m candidate includes MOVE ABSOLUTE VIRTUALDESK only, with private metadata and no buttons/wheel', () => {
  for (const row of fixture().rows) {
    assert.equal(row.flags, 0xc001); assert.equal(row.type, 0);
    assert.equal(row.extra, 123456); assert.equal(row.time, 0); assert.equal(row.data, 0);
  }
});
test('B6m one-pixel/two-pixel/full 16-bit span and exhaustive ordinary axes agree with reference quantizers', () => {
  assert.equal(fixture().checks, 1920 + 3840 + 6000 + 65536);
  for (const [i, point] of points.entries()) if (point.rect.width === 1) {
    assert.equal(fixture().rows[i].dx, 0); assert.equal(fixture().rows[i].dy, 0);
  }
});
test('B6m image scaling maps once to physical coordinates without a second DPI factor', () => {
  let count = 0;
  points.forEach((point, i) => {
    if (!point.scale) return; count++;
    const row = fixture().rows[i];
    assertReference(row.dx, point.rect.x, point.rect.width, point.x);
    assertReference(row.dy, point.rect.y, point.rect.height, point.y);
    assert.ok(point.x >= client.x && point.x < client.x + client.width);
  });
  assert.equal(count, 9);
});
test('B6m candidate refuses out-of-desktop/reversed/oversized rectangles and invalid markers without clamping', () => {
  fixture().errors.forEach((error, i) => {
    if (invalid[i].precision) return;
    assert.match(error, /^pointer_(coordinate|scope)_invalid$/);
  });
});
test('B6m ambiguous precision rejects rather than silently shifting to a different physical pixel', () => {
  fixture().errors.forEach((error, i) => {
    if (invalid[i].precision) assert.equal(error, 'pointer_precision_unsupported');
  });
});
test('B6m constructor calls zero SendInput and fixture blocks every native import including SetCursorPos', () => {
  assert.equal(fixture().sendCalls, 0); assert.equal(fixture().nativeBlocked, true);
  const source = nativeFreeWindowsInputFixture();
  assert.doesNotMatch(source, /DllImport|\bextern\b/);
  assert.match(source, /SetCursorPos\(int \w+, int \w+\) \{ throw new InvalidOperationException\("fixture_native_forbidden"\)/);
});
test('B6m candidate has no production call site and current guarded MovePointer stays SetCursorPos', () => {
  const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  assert.equal((source.match(/BuildMarkedPointerInput\(/g) || []).length, 1);
  assert.match(source, /MovePointer\(int x, int y\).*SetCursorPos\(x, y\)/);
  const candidate = sliceBetween(source, 'public static int NormalizePointerAxis', 'public static void SendMouse');
  assert.doesNotMatch(candidate, /SendInput\(|SetCursorPos\(|GetSystemMetrics\(|GetCursorPos\(|WindowFromPoint\(/);
  assert.doesNotMatch(fs.readFileSync(require.resolve('./preload'), 'utf8'), /BuildMarkedPointerInput|NormalizePointerAxis/);
});
test('B6m stage is diagnostic-only: inherits limits/capabilities and does not grant new inputs/listeners', () => {
  const previous = computerTaskDiagnostics({ implementationStage: 'B6l-input-source' });
  const current = computerTaskDiagnostics({ implementationStage: 'B6m-pointer-foundation' });
  assert.deepEqual(current.capabilities, previous.capabilities); assert.deepEqual(current.limits, previous.limits);
  assert.equal(current.canStart, false); assert.equal(current.capabilities.resourceOpening, false);
  assert.match(fs.readFileSync(require.resolve('./ipc-computer'), 'utf8'), /implementationStage: 'B6m-pointer-foundation'/);
});
