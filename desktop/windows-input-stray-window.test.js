'use strict';
// A WeChat search panel can open the standalone 搜索聊天记录 window. That window holds the
// foreground forever, so every later capture fails on a window nobody bound: the run looks
// stuck and the window never closes itself. desktop/windows-input.ps1 gained a 'stray' mode
// that closes exactly that window, and desktop/main.js retries the binding check once after.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { sliceFrom } = require('../scripts/test-slice.cjs');

const script = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
// 复拍（含关掉挡路窗口后重查绑定的那一次重试）已搬进 desktop/computer-observation-recovery.js，
// 所以这几条调用点断言改在这个模块里找，main.js 只留 clearComputerStrayWindow 本体。
const observation = fs.readFileSync(path.join(__dirname, 'computer-observation-recovery.js'), 'utf8');

test('the native helper exposes a stray mode next to the input modes', () => {
  const set = script.match(/\[ValidateSet\(([^)]*)\)\]/);
  assert.ok(set, 'the mode ValidateSet must exist');
  const modes = set[1].split(',').map(part => part.trim().replace(/'/g, ''));
  assert.ok(modes.includes('stray'), 'stray must be a legal mode: ' + modes.join(','));
  assert.ok(modes.includes('hitTest') && modes.includes('execute'), 'the input modes stay');
});

test('a stray window is closed only when it is transient, same process and not the target', () => {
  const body = sliceFrom(script, 'function Close-TransientStrayWindow');
  assert.ok(body.length > 0, 'the helper must exist');
  assert.match(script, /\$script:StrayTransientTitle='\(\?i\)\^\([^)]*搜索聊天记录[^)]*搜一搜/,
    'only the known transient search titles are covered');
  assert.match(body, /if \(\$foreground -eq \$bound\.handle\)/, 'the bound window is never closed');
  assert.match(body, /if \(\[int\]\$owner -ne \[int\]\$bound\.pid\)/, 'another process is never touched');
  assert.match(body, /\[WhaleWin32\]::PostMessage\(\$foreground,0x0010,/, 'the window is asked to close, not killed');
  assert.match(body, /SetForegroundWindow\(\$bound\.handle\)/, 'the bound window gets the foreground back');
  assert.match(script, /public static extern bool PostMessage\(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam\);/,
    'WM_CLOSE needs a PostMessage import');
});

test('the stray mode answers with a status the caller can log', () => {
  assert.match(script, /if \(\$Mode -eq 'stray'\) \{\n\s+Write-Result \(Close-TransientStrayWindow \$target\)/);
  assert.match(script, /status='stray_none'/);
  assert.match(script, /status='stray_closed'/);
});

test('the main process clears a stray window and re-checks the binding exactly once', () => {
  const helperAt = main.indexOf('async function clearComputerStrayWindow(context) {');
  const sliceAt = main.indexOf('function publishComputerTaskPreview(context) {');
  const endAt = main.indexOf('function registerIpc() {');
  assert.ok(helperAt > 0, 'the helper must exist');
  assert.ok(helperAt > sliceAt && helperAt < endAt,
    'the helper must live inside the region the flow tests evaluate, or nothing can call it');
  assert.match(main, /await runWindowsInputScript\('stray', \{ handle: context\.binding\.handle, processId: context\.binding\.processId, title: context\.binding\.title \}, \{\}\)/);
  assert.match(main, /if \(!context \|\| !context\.binding \|\| context\.cancelled \|\| context\.terminalStatus\) return false;/,
    'a finished or cancelled run must not touch another window');
  const call = observation.indexOf('if (!current.ok && !context.manualPause && !context.cancelled && !context.terminalStatus) {');
  assert.ok(call > 0, 'the retry is bound to a live, unpaused run');
  const retried = observation.indexOf('const retried = await wait(() => deps.inspectComputerTargetBinding(context.binding, { requireForeground: true }));', call);
  assert.ok(retried > call, 'the binding must be re-inspected after the window is closed');
  assert.ok(observation.indexOf('if (retried?.ok) current = retried;', retried) > 0);
  // Nothing may be closed after input was issued unless the foreground check already failed.
  assert.ok(observation.indexOf('deps.logComputerDiagnostic(context, \'capture_check\'', call - 9000) < call);
});
