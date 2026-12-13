'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { runWindowsInputFixture } = require('./windows-input-fixture');
const { validInputMarker, classifyComputerInputSource: classify, createComputerInputSourceGate: gate } = require('./computer-input-source');
const { computerTaskDiagnostics, normalizeComputerTaskRequest } = require('./computer-task-protocol');
const { createComputerInputRunner } = require('./computer-input-runner');
const marker = 0x7fffffff;
const packet = (kind, flags, extraInfo = marker) => ({ kind, flags, extraInfo });

test('B6l marker is a nonzero signed-32-bit-compatible metadata value, never an input grant', () => {
  for (const value of [1, 123456, marker]) assert.equal(validInputMarker(value), true);
  for (const value of [0, -1, 1.5, marker + 1, NaN, Infinity, '1', null]) {
    assert.equal(validInputMarker(value), false); assert.equal(classify(packet('mouse', 1), value), 'unknown');
    assert.throws(() => gate({ marker: value, generation: 0 }), /invalid input source scope/);
  }
});
test('B6l mouse injection uses bit 0 and does not equate all injected events to self', () => {
  assert.equal(classify(packet('mouse', 1), marker), 'self_tagged');
  assert.equal(classify(packet('mouse', 3), marker), 'self_tagged');
  assert.equal(classify(packet('mouse', 1, 0), marker), 'foreign_injected');
  assert.equal(classify(packet('mouse', 3, 42), marker), 'foreign_injected');
  assert.equal(classify(packet('mouse', 0, 0), marker), 'physical_candidate');
});
test('B6l keyboard bit 4 is injection; extended, alt and key-up never imply self', () => {
  for (const flags of [0x10, 0x12, 0xb3]) assert.equal(classify(packet('keyboard', flags), marker), 'self_tagged');
  for (const flags of [0, 1, 0x20, 0x80, 0xa1]) assert.equal(classify(packet('keyboard', flags, 0), marker), 'physical_candidate');
  assert.equal(classify(packet('keyboard', 0x10, 0), marker), 'foreign_injected');
});
test('B6l matching metadata without injected flag, reserved bits or inconsistent lower-integrity flag stay unknown', () => {
  for (const value of [packet('mouse', 0), packet('mouse', 2), packet('mouse', 0x10),
    packet('keyboard', 2), packet('keyboard', 0), packet('keyboard', 4), packet('keyboard', 0x40), packet('keyboard', 0xffffffff)])
    assert.equal(classify(value, marker), 'unknown');
});
test('B6l content-bearing/invalid native adapter packets are not retained or silently accepted', () => {
  for (const value of [null, [], 'private', { ...packet('mouse', 1), vkCode: 65 },
    { ...packet('mouse', 1), x: 20 }, { ...packet('mouse', 1), text: 'private' }, packet('other', 1),
    packet('mouse', -1), packet('mouse', 1.5), packet('mouse', 0x100000000), packet('mouse', 1, -1),
    packet('mouse', 1, Number.MAX_SAFE_INTEGER + 1), packet('mouse', 1, '2147483647')])
    assert.equal(classify(value, marker), 'unknown');
});
test('B6l source gate latches one interference only, ignores disposed/old generations and never resumes', () => {
  const scope = gate({ marker, generation: 7 });
  assert.deepEqual(scope.observe(packet('mouse', 0, 0), { currentGeneration: 6 }), { pause: false, source: 'stale' });
  assert.deepEqual(scope.observe(packet('mouse', 1), { currentGeneration: 7, inputInFlight: true }), { pause: false, source: 'self_tagged' });
  assert.equal(scope.observe(packet('mouse', 0, 0), { currentGeneration: 7 }).pause, true);
  assert.equal(scope.observe(null, { currentGeneration: 7 }).source, 'latched');
  scope.dispose(); scope.dispose(); assert.equal(scope.observe(null, { currentGeneration: 7 }).source, 'stale');
  assert.equal(scope.resume, undefined); assert.equal(scope.marker, undefined); assert.ok(Object.isFrozen(scope));
});
test('B6l out-of-flight self tag and foreign/unknown sources cannot be ignored as agent activity', () => {
  for (const value of [packet('mouse', 1), packet('keyboard', 0x10, 0), packet('mouse', 0, 0), null]) {
    const scope = gate({ marker, generation: 0 });
    assert.equal(scope.observe(value, { currentGeneration: 0, inputInFlight: false }).pause, true);
  }
});
test('B6l source foundation cannot install hooks/read input or expose its reserved callback to a renderer/model', () => {
  const main = fs.readFileSync(require.resolve('./main'), 'utf8');
  // 启动编排已搬进 desktop/computer-start.js：inputMarker 那一行跟着搬走了，锚点改读新模块。
  const startComputer = fs.readFileSync(require.resolve('./computer-start'), 'utf8');
  const foundation = fs.readFileSync(require.resolve('./computer-input-source'), 'utf8');
  const preload = fs.readFileSync(require.resolve('./preload'), 'utf8');
  assert.doesNotMatch(foundation, /child_process|SetWindowsHookEx|GetAsyncKeyState|GetLastInputInfo|setInterval|writeFile/);
  assert.doesNotMatch(preload, /observeComputerInputSource|inputMarker|inputSourceGate/);
  assert.equal((main.match(/observeComputerInputSource\(/g) || []).length, 1, 'reserved definition only, no live listener');
  assert.match(startComputer, /inputMarker: deps\.crypto\.randomInt\(1, 0x80000000\)/);
});
test('B6l production diagnostics inherit prior limits and source metadata is not a renderer task field', () => {
  const before = computerTaskDiagnostics({ implementationStage: 'B6k-progress-lifecycle' });
  const after = computerTaskDiagnostics({ implementationStage: 'B6l-input-source' });
  assert.equal(after.implementationStage, 'B6l-input-source'); assert.deepEqual(after.capabilities, before.capabilities);
  assert.deepEqual(after.limits, before.limits); assert.equal(after.canStart, false);
  for (const key of ['inputMarker', 'inputSourceGate', 'inputSourceGeneration', 'inputInFlight', 'injected'])
    assert.equal(normalizeComputerTaskRequest({ protocolVersion: 2, mode: 'operate', task: 'fixture', [key]: 123 }).ok, false);
  const production = fs.readFileSync(require.resolve('./ipc-computer'), 'utf8').match(/implementationStage: '(B6[^']+)'/)[1];
  const current = computerTaskDiagnostics({ implementationStage: production });
  assert.deepEqual(current.capabilities, after.capabilities); assert.deepEqual(current.limits, after.limits);
});

// 这段实现已经搬进 desktop/computer-input-runner.js：直接按同样的依赖装一个实例，
// activeWindowsInputChild 在真实进程里也是「main.js 拥有状态、runner 只读写」，这里用 holder 复刻。
function rawHost(inputMarker = marker) {
  const calls = [], childState = { value: null };
  const runner = createComputerInputRunner({
    app: { isPackaged: false }, path, validInputMarker, COMPUTER_INPUT_WORKER_ENABLED: false,
    activeComputerAssist: { inputMarker },
    get activeWindowsInputChild() { return childState.value; },
    set activeWindowsInputChild(value) { childState.value = value; },
    spawn(_exe, args) {
      calls.push(args); const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {}; child.kill = () => {};
      queueMicrotask(() => { child.stdout.emit('data', '{"ok":true}'); child.emit('close', 0); }); return child;
    } });
  const sandbox = { ...runner, get activeWindowsInputChild() { return childState.value; } };
  return { sandbox, calls, target: { handle: '1', title: 'Fixture', processId: 1 } };
}
test('B6l actual native launch takes marker only from private task context, not action fields/options', async () => {
  const h = rawHost(); assert.equal((await h.sandbox.runWindowsInputScriptRaw('execute', h.target,
    { action: { type: 'click', inputMarker: 999 }, inputMarker: 999 })).ok, true);
  const args = h.calls[0]; assert.equal(args[args.indexOf('-InputMarker') + 1], String(marker));
  assert.equal(h.sandbox.activeWindowsInputChild, null);
});
test('B6l missing/invalid context marker refuses helper launch while read-only inspect needs no marker', async () => {
  for (const value of [0, null, '1', marker + 1]) {
    const h = rawHost(value); assert.equal((await h.sandbox.runWindowsInputScriptRaw('execute', h.target)).ok, false);
    assert.equal(h.calls.length, 0);
    assert.equal((await h.sandbox.runWindowsInputScriptRaw('inspect', h.target)).ok, true);
    assert.equal(h.calls[0].includes('-InputMarker'), false);
  }
});

test('B6l actual C# packet constructors tag mouse/wheel/key/unicode events without calling native SendInput', () => {
  const script = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
  const ps = `
[WhaleWin32]::InputMarker = [IntPtr]2147483647
[WhaleWin32]::SendMouse(2, 0)
$mouseMarker = [WhaleWin32]::Last[0].U.mi.dwExtraInfo.ToInt64()
[WhaleWin32]::SendWheel(-120)
$wheelMarker = [WhaleWin32]::Last[0].U.mi.dwExtraInfo.ToInt64()
[WhaleWin32]::SendVirtualKey(65, $false)
$downMarker = [WhaleWin32]::Last[0].U.ki.dwExtraInfo.ToInt64()
[WhaleWin32]::SendVirtualKey(65, $true)
$upMarker = [WhaleWin32]::Last[0].U.ki.dwExtraInfo.ToInt64()
$unicodeMarkers = @([WhaleWin32]::UnicodePackets('fixture') | ForEach-Object {
 foreach($packetEvent in $_) { $packetEvent.U.ki.dwExtraInfo.ToInt64() }
})
@{mouse=$mouseMarker;wheel=$wheelMarker;down=$downMarker;up=$upMarker;unicode=$unicodeMarkers} | ConvertTo-Json -Compress
`;
  // Only extracted constructors and a managed SendInput replacement execute.
  // MovePointer/Get-TargetWindow/the script's execute entry are never called.
  const row = runWindowsInputFixture(ps);
  for (const key of ['mouse', 'wheel', 'down', 'up']) assert.equal(row[key], marker);
  assert.equal(row.unicode.length, 14); for (const value of row.unicode) assert.equal(value, marker);
  assert.equal((script.match(/dwExtraInfo=InputMarker/g) || []).length, 4);
  assert.match(script, /\[WhaleWin32\]::InputMarker = \[IntPtr\]\$InputMarker/);
  assert.match(script, /MovePointer\(int x, int y\).*SetCursorPos\(x, y\)/, 'pointer movement has not been replaced or claimed tagged');
});
