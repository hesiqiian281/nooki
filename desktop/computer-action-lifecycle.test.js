'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), { spawnSync } = require('node:child_process');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const UIA_SOURCE = fs.readFileSync(require.resolve('./desktop-tool-uia'), 'utf8');
// performUiaActionRequest 随 UIA 族搬进 desktop-tool-uia.js，装配方式同 computer-uia-binding.test.js：
// 模块装进沙箱、deps 直接读写沙箱。段内互调（perform → setWindowTextWithUia / invokeWindowButtonWithUia）
// 走模块闭包，所以「有没有真的送出去输入」的打桩点下移到 runUiaScript。
function loadUia(sandbox) {
  sandbox.module = { exports: {} };
  vm.createContext(sandbox);
  vm.runInContext(UIA_SOURCE, sandbox, { filename: 'desktop-tool-uia.js' });
  const deps = new Proxy(sandbox, {
    get: (target, key) => target[key],
    set: (target, key, value) => { target[key] = value; return true; },
  });
  return Object.assign(sandbox, sandbox.module.exports.createDesktopToolUia(deps));
}

test('B6d actual UIA action fences both metadata reads before native pattern input', async () => {
  for (const stage of [1, 2]) {
    let resolve, entered, reads = 0, inputs = 0;
    const pending = new Promise(done => { resolve = done; }), started = new Promise(done => { entered = done; });
    const controller = new AbortController();
    const scope = createComputerResourceLifecycle({ signal: controller.signal, expiresAtMs: Date.now() + 5000, current: () => true });
    const snapshot = { sourceId: 'window:1:0', electronTitle: 'Test', handle: '1', elements: new Map([[1, { name: 'Test' }]]) };
    const sandbox = { systemScreenLocked: false, uiaActionInProgress: false, uiaScanInProgress: false,
      normalizeUiaTextInput: text => text, canOfferUiaValue: () => true, canOfferUiaInvoke: () => true,
      parseWindowSourceHandle: () => '1',
      getInspectableWindowSources: () => { if (++reads === stage) { entered(); return pending; }
        return [{ id: 'window:1:0', name: 'Test' }]; },
      formatUiaRuntimeId: value => value,
      runUiaScript: () => { inputs++; return { ok: true, output: JSON.stringify({ ok: true, set: true, invoked: true }) }; },
    };
    loadUia(sandbox);
    const action = sandbox.performUiaActionRequest({ consume: () => snapshot }, { snapshotId: 'a'.repeat(48), ref: 1, text: 'safe' },
      'setValue', { requireConfirmation: false, wait: scope.wait, requestIsCurrent: () => !controller.signal.aborted });
    await started; controller.abort();
    const result = await action; assert.equal(result.ok, false); assert.equal(inputs, 0);
    resolve([{ id: 'window:1:0', name: 'Test' }]); await new Promise(done => setImmediate(done));
    assert.equal(inputs, 0); assert.equal(sandbox.uiaActionInProgress, false); scope.dispose();
  }
});

test('B6d production PowerShell confirmation guard rejects changed runtime/process/label/type/password before input', () => {
  const script = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  const guard = sliceBetween(script, 'function Assert-ConfirmedTarget', '# Host-only exact target proof');
  // Execute ONLY the pure assertion function with synthetic hashtables. No
  // Win32/UIA/capture/input helper entry point is loaded or called by this test.
  const program = `${guard}
    $expected = @{ runtimeId=@(42,7); processId=1; controlTypeBase64='Button'; labelBase64='Save'; isPassword=$false }
    Assert-ConfirmedTarget $expected $expected
    foreach ($field in @('runtimeId','processId','controlTypeBase64','labelBase64','isPassword')) {
      $actual = $expected.Clone()
      if ($field -eq 'runtimeId') { $actual[$field]=@(42,8) }
      elseif ($field -eq 'processId') { $actual[$field]=2 }
      elseif ($field -eq 'isPassword') { $actual[$field]=$true }
      else { $actual[$field]='changed' }
      $rejected = $false
      try { Assert-ConfirmedTarget $actual $expected } catch { $rejected=$true }
      if (-not $rejected) { throw 'fixture mutation accepted' }
    }
    $rejected=$false
    try { Assert-ConfirmedTarget @{runtimeId=@()} $expected } catch { $rejected=$true }
    if (-not $rejected) { throw 'empty identity accepted' }
    Write-Output 'guard-matrix-ok'
  `;
  const result = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')],
    { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /guard-matrix-ok/);
  assert.match(script, /Assert-ConfirmedTarget \(Get-UiaFocusInfo\)/);
  assert.match(script, /\$confirmedInfo=Get-UiaPointInfo[^\n]*\n\s+Assert-ConfirmedTarget \$confirmedInfo \$expectedTargets\[\$targetIndex\]/);
  assert.ok(script.indexOf('Assert-ConfirmedTarget (Get-UiaFocusInfo)') < script.indexOf("if ($type -eq 'click')"));
});
