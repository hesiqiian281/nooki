'use strict';
// 电脑协助目标核验（inspectComputerTargetBinding）的「标题 vs 身份」边界。
// 真机 run 4372c2218c7c 卡点：记事本一输入就把标题改成 "*文件名 - Notepad"，
// 核验却拿枚举名（= 标题）跟绑定标题比，判成 target_changed，任务永久暂停。
// 这里钉住的四条：标题不算身份、handle 仍算、应用实例仍算、标题变敏感词仍拒绝。
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { createComputerTargetBinding, describeComputerTargetDrift, resolveNativeDisplayId } = require('./computer-window-target');
const { sameDisplayFingerprint } = require('./computer-observation');
const { sameAppIdentity } = require('./windows-app-identity');
const { parseWindowSourceHandle } = require('./windows-uia');
const { createComputerWindowLease } = require('./computer-window-lease');
const { createComputerTargetBinding: createInspector } = require('./computer-target-binding');

const displays = [{ id: 'display-1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, rotation: 0 }];
const CLEAN = 'notepad-second-control.txt - Notepad';
const DIRTY = '*' + CLEAN;
const IMAGE = { processId: 1200, processStarted: '123456789012345', imagePath: 'C:\\Notepad.exe', imageSha256: 'a'.repeat(64) };

function fixture(name = CLEAN) {
  return {
    source: { id: 'window:12345:0', name, displayId: 'display-1' },
    inspection: {
      processId: 1200,
      foreground: true,
      windowRect: { x: 100, y: 100, width: 1200, height: 900 },
      clientRect: { x: 110, y: 130, width: 1180, height: 850 },
      dpi: 96,
      display: { device: '\\\\.\\DISPLAY1', rect: { x: 0, y: 0, width: 1920, height: 1080 } },
    },
    imageWidth: 1180,
    imageHeight: 850,
    displays,
  };
}
// 租约快照的行形状与 computer-window-lease.test.js 一致：标题变了、其余一个字不动。
function leaseRow(title) {
  return { handle: '12345', processId: 1200, title, className: 'Notepad', runtimeId: [42, 1], foreground: true,
    visible: true, enabled: true, dpi: 96, windowRect: { x: 100, y: 100, width: 1200, height: 900 },
    clientRect: { x: 110, y: 130, width: 1180, height: 850 } };
}
// expectedName 是绑定里记下的旧标题；name 是这次枚举读到的当前标题 —— 两者不同才是本组用例的前提。
function harness({ name = CLEAN, expectedName = CLEAN, identity = IMAGE, liveIdentity = null, sources, leaseSnapshot } = {}) {
  const logs = [], calls = [];
  const deps = {
    systemScreenLocked: false,
    quitting: false,
    screenCaptureEpoch: 7,
    app: { isPackaged: false },
    process: { resourcesPath: 'C:\\res' },
    __dirname,
    path,
    log: (...args) => logs.push(args),
    sameDisplayFingerprint,
    getComputerDisplaySnapshot: () => displays,
    selectInspectableWindowSources: (list) => list,
    getInspectableWindowSources: async () => sources || [fixture(name).source],
    parseWindowSourceHandle,
    runWindowsInputScript: async () => { calls.push('inspect'); return { ok: true, ...fixture(name).inspection }; },
    computerNativeTarget: () => ({}),
    resolveNativeDisplayId,
    // 生产里的签名是 (null, bounds)：第一个参数是 window 引用，测试里给 null。
    screen: { dipToScreenRect: (window, bounds) => bounds },
    createComputerTargetBinding,
    describeComputerTargetDrift,
    sameAppIdentity,
    readWindowAppIdentity: async () => { calls.push('identity'); return liveIdentity || identity; },
    readWindowLease: async () => { calls.push('lease'); return leaseSnapshot; },
    computerV2Entry: { verifyGrant: async () => true },
  };
  return { deps, logs, calls, expected: createComputerTargetBinding(fixture(expectedName)) };
}
function titleLogs(logs) { return logs.filter((row) => row[0] === 'Computer target title refreshed'); }

test('a title-only rename keeps the bound window and refreshes binding.title', async () => {
  const { deps, logs, expected } = harness({ name: DIRTY });
  const result = await createInspector(deps).inspectComputerTargetBinding(expected);
  assert.equal(result.ok, true);
  assert.equal(result.binding.handle, expected.handle);
  assert.equal(result.binding.title, DIRTY);
  assert.deepEqual(titleLogs(logs), [['Computer target title refreshed', 'from=' + CLEAN + '; to=' + DIRTY + '; handle=12345']]);
  // 不是几何漂移：没有重锚日志，也没走 reanchor 分支。
  assert.equal(logs.filter((row) => row[0] === 'Computer target reanchored').length, 0);
});

test('a handle change under the same source id is still target_changed and refreshes nothing', async () => {
  const { deps, logs, calls } = harness({ name: DIRTY });
  const tampered = { ...createComputerTargetBinding(fixture(CLEAN)), handle: '99999' };
  const result = await createInspector(deps).inspectComputerTargetBinding(tampered);
  assert.equal(result.status, 'target_changed');
  assert.equal(result.error, '所选窗口身份已变化；电脑协助已停止。');
  assert.equal(result.binding, undefined);
  assert.deepEqual(calls, []);
  assert.deepEqual(titleLogs(logs), []);
});

test('the same handle with a different app instance is still refused', async () => {
  const lease = createComputerWindowLease({ root: leaseRow(CLEAN), identity: IMAGE, now: () => 100, expiresAtMs: 1000 });
  const expected = { ...createComputerTargetBinding(fixture(CLEAN)), v2Grant: { signal: null }, v2Identity: IMAGE, v2Lease: lease };
  const { deps, calls } = harness({ name: DIRTY, expected, liveIdentity: { ...IMAGE, processStarted: '999999999999999' } });
  const result = await createInspector(deps).inspectComputerTargetBinding(expected);
  assert.equal(result.status, 'target_changed');
  assert.equal(result.error, '应用进程实例或文件指纹已变化。');
  // 身份没过就直接拒：租约都没读，更不可能因为"标题变了"而放行。
  assert.deepEqual(calls, ['identity']);
});

test('a title that turns into a sensitive target is still refused', async () => {
  const root = leaseRow(CLEAN);
  const lease = createComputerWindowLease({ root, identity: IMAGE, now: () => 100, expiresAtMs: 1000 });
  const expected = { ...createComputerTargetBinding(fixture(CLEAN)), v2Grant: { signal: null }, v2Identity: IMAGE, v2Lease: lease };
  const snapshot = { ok: true, root, target: leaseRow('密码登录 - Notepad'), ownerChain: [], labels: [], password: false, truncated: false };
  // 同一 handle、同一几何、同一进程实例，帧键一样（标题不进键）：拒绝只能来自敏感判定本身。
  assert.equal(lease.evaluate(snapshot, IMAGE).status, 'sensitive_popup');
  const { deps } = harness({ name: '密码登录 - Notepad', expected, leaseSnapshot: snapshot });
  const result = await createInspector(deps).inspectComputerTargetBinding(expected);
  assert.equal(result.status, 'target_changed');
  assert.match(result.error, /敏感目标规则/);
  assert.equal(result.binding, undefined);
});

// 后补的三道闸门（第八十八次改坏法量出来时它们全不红）：截图代次变化、过程中被锁屏、目标已不在前台。
test('a screen capture epoch that changes mid-inspection is still locked', async () => {
  const { deps } = harness({ name: CLEAN });
  let reads = 0;
  // :53 先读一次当本次核验的代次，:115 再读一次比对；两次给不同值就模拟「这中间有人截了屏」。
  Object.defineProperty(deps, 'screenCaptureEpoch', { get() { reads += 1; return reads === 1 ? 7 : 8; }, configurable: true });
  const result = await createInspector(deps).inspectComputerTargetBinding(createComputerTargetBinding(fixture(CLEAN)));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'locked');
  assert.equal(result.error, '屏幕状态已变化；电脑协助已停止。');
  assert.equal(result.binding, undefined);
});

test('a lock screen that appears while inspecting stops with locked', async () => {
  const { deps } = harness({ name: CLEAN });
  const inspect = deps.runWindowsInputScript;
  deps.runWindowsInputScript = async (...args) => { const row = await inspect(...args); deps.systemScreenLocked = true; return row; };
  const result = await createInspector(deps).inspectComputerTargetBinding(createComputerTargetBinding(fixture(CLEAN)));
  assert.equal(result.status, 'locked');
  assert.equal(result.binding, undefined);
});

test('a target that is no longer foreground is refused before any timing line', async () => {
  const { deps, logs } = harness({ name: CLEAN });
  deps.runWindowsInputScript = async () => ({ ok: true, ...fixture().inspection, foreground: false });
  const result = await createInspector(deps).inspectComputerTargetBinding(createComputerTargetBinding(fixture(CLEAN)));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'target_not_foreground');
  assert.equal(result.error, '所选应用已不在前台；电脑协助已停止。');
  assert.equal(result.binding, undefined);
  // 闸门在 :131，计时的那条日志在 :134 —— 被拒时不该留下「这次核验花了多久」。
  assert.equal(logs.filter((row) => row[0] === 'Computer binding timing').length, 0);
});
