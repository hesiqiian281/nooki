'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const UIA_SOURCE = fs.readFileSync(require.resolve('./desktop-tool-uia'), 'utf8');
// UIA 族整段搬进 desktop-tool-uia.js 之后，这里不再切 main.js 的源码，而是把模块装进同一个
// vm 沙箱、用一份「直接读写沙箱」的 deps 调工厂：段内自由标识符全走 deps，往沙箱里塞桩的写法
// 继续有效。段内互调（inspectDesktopToolUi → inspectWindowWithUia）现在走模块闭包，
// 打桩点因此下移到 runUiaScript / normalizeUiaSnapshot 这一层。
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
function fixture() {
  let verified = 0, scans = 0;
  const target = { id: 'window:1:0', name: 'Test', displayId: 'physical-1' };
  const sandbox = {
    screenCaptureEpoch: 0, systemScreenLocked: false, uiaActionInProgress: false, uiaScanInProgress: false,
    desktopToolTargets: { consume: () => target },
    getInspectableWindowSources: async () => [{ ...target, displayId: '' }],
    inspectComputerTargetBinding: async () => { verified++; return { ok: true }; },
    parseWindowSourceHandle: () => '1',
    normalizeUiaSnapshot: value => value,
    runUiaScript: async () => { scans++; return { ok: true, output: JSON.stringify({ window: { title: 'Test', processId: 2 }, elements: [] }) }; },
    desktopToolSnapshots: { issue: () => 'a'.repeat(48), clear() {} },
    canOfferUiaInvoke: () => false, canOfferUiaValue: () => false,
    publicReadOnlySnapshot: () => ({ ok: true }),
    resolveCaptureMapping: require('./computer-geometry').resolveCaptureMapping,
    resolveOwnedPopupCaptureMapping: require('./computer-popup-capture').resolveOwnedPopupCaptureMapping,
  };
  loadUia(sandbox);
  return { sandbox, counts: () => ({ verified, scans }) };
}
test('continuous UIA accepts empty Electron display id only after native binding checks before and after scan', async () => {
  const { sandbox, counts } = fixture();
  assert.equal((await sandbox.inspectDesktopToolUi({ target_token: 'x' }, { computerBinding: { processId: 2 } })).ok, true);
  assert.deepEqual(counts(), { verified: 2, scans: 1 });
});
test('production inspect returns whole-image coordinates when client crop was unavailable', async () => {
  const { sandbox } = fixture();
  sandbox.publicReadOnlySnapshot = require('./tool-dispatcher').publicReadOnlySnapshot;
  sandbox.runUiaScript = async () => ({ ok: true, output: JSON.stringify({
    window: { title: 'Test', processId: 2 }, elements: [{ ref: 1, controlType: 'ControlType.Button',
      rect: { x: 480, y: 380, width: 40, height: 40 } }] }) });
  const binding = { processId: 2, imageWidth: 800, imageHeight: 600,
    windowRect: { x: 100, y: 100, width: 800, height: 600 }, clientRect: { x: 108, y: 132, width: 784, height: 560 } };
  const result = await sandbox.inspectDesktopToolUi({ target_token: 'x' }, { computerBinding: binding });
  assert.equal(result.ok, true); assert.equal(result.elements[0].norm_y, 501);
});

test('legacy UIA retains exact display scoping and native mismatch prevents scanning', async () => {
  const { sandbox, counts } = fixture();
  assert.equal((await sandbox.inspectDesktopToolUi({ target_token: 'x' })).status, 'target_changed');
  sandbox.inspectComputerTargetBinding = async () => ({ ok: false, status: 'target_changed' });
  assert.equal((await sandbox.inspectDesktopToolUi({ target_token: 'x' }, { computerBinding: { processId: 2 } })).status, 'target_changed');
  assert.equal(counts().scans, 0);
});

test('production UIA summary uses current zoom mapping, not the original whole-window geometry', async () => {
  const { sandbox } = fixture(); sandbox.publicReadOnlySnapshot = require('./tool-dispatcher').publicReadOnlySnapshot;
  sandbox.runUiaScript = async () => ({ ok: true, output: JSON.stringify({ window: { title: 'Test', processId: 2 },
    elements: [{ ref: 1, controlType: 'ControlType.Button', rect: { x: 480, y: 380, width: 40, height: 40 } }] }) });
  const binding = { processId: 2, imageWidth: 800, imageHeight: 600,
    windowRect: { x: 100, y: 100, width: 800, height: 600 }, clientRect: { x: 100, y: 100, width: 800, height: 600 } };
  const computerMapping = { imageWidth: 1100, imageHeight: 825, screenRect: { x: 400, y: 300, width: 200, height: 150 } };
  const result = await sandbox.inspectDesktopToolUi({ target_token: 'x' }, { computerBinding: binding, computerMapping });
  assert.equal(result.elements[0].norm_x, 503); assert.equal(result.elements[0].norm_y, 671);
  // 观察族（含 computer_inspect_ui）已搬到 computer-observation-tools.js：这句调用必须跟着搬，
  // 而不是被删掉 —— 否则「用当前缩放映射而不是整窗几何」这条契约就没人钉了。
  const source = fs.readFileSync(require.resolve('./computer-observation-tools'), 'utf8');
  assert.match(source, /computerBinding: context\.binding, computerMapping: context\.mapping, mayPublish: stillCurrent/);
});

test('B6d late production UIA scan cannot publish or scan further after request loses ownership', async () => {
  for (const stage of ['metadata', 'binding', 'native']) {
    const h = fixture(); let live = true, resolve, started;
    const entered = new Promise(done => { started = done; });
    const pending = new Promise(done => { resolve = done; }); let issued = 0;
    h.sandbox.desktopToolSnapshots.issue = () => { issued++; return 'a'.repeat(48); };
    if (stage === 'metadata') h.sandbox.getInspectableWindowSources = () => { started(); return pending; };
    else if (stage === 'binding') h.sandbox.inspectComputerTargetBinding = () => { started(); return pending; };
    else h.sandbox.runUiaScript = () => { started(); return pending; };
    const scanning = h.sandbox.inspectDesktopToolUi({ target_token: 'x' }, {
      computerBinding: { processId: 2 }, mayPublish: () => live,
    });
    await entered; live = false;
    resolve(stage === 'metadata' ? [{ id: 'window:1:0', name: 'Test', displayId: '' }]
      : { ok: true, output: JSON.stringify({ window: { title: 'Test', processId: 2 }, elements: [] }) });
    assert.equal((await scanning).status, 'cancelled'); assert.equal(issued, 0);
    assert.equal(h.sandbox.uiaScanInProgress, false);
    if (stage === 'binding') assert.equal(h.counts().scans, 0);
  }
});
