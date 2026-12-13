'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createComputerTargetBinding, sameComputerTargetBinding, resolveNativeDisplayId,
  describeComputerTargetDrift, sameClientDipSize } = require('./computer-window-target');
const { sameDisplayFingerprint } = require('./computer-observation');

function fixture(overrides = {}) {
  return {
    source: { id: 'window:12345:0', name: 'Editor', displayId: 'display-1' },
    inspection: {
      processId: 1200,
      windowRect: { x: -1600, y: 0, width: 1200, height: 900 },
      clientRect: { x: -1590, y: 30, width: 1180, height: 850 },
      dpi: 144,
      display: { device: '\\\\.\\DISPLAY2', rect: { x: -1600, y: 0, width: 1600, height: 900 } },
    },
    imageWidth: 1200,
    imageHeight: 900,
    displays: [{ id: 'display-1', bounds: { x: -1067, y: 0, width: 1067, height: 600 }, scaleFactor: 1.5, rotation: 0 }],
    ...overrides,
  };
}

test('target binding requires HWND, process, title, monitor, image geometry, and valid DPI', () => {
  const binding = createComputerTargetBinding(fixture());
  assert.equal(binding.handle, '12345');
  assert.equal(binding.processId, 1200);
  assert.equal(binding.displayId, 'display-1');
  assert.equal(binding.dpi, 144);
  assert.equal(sameComputerTargetBinding(binding, createComputerTargetBinding(fixture())), true);
});

// 标题和设备名都是自由文本，落库前会被截断。截断点少一个字符或多一个字符，回放时的身份比对
// 就会在无提示的情况下失配，所以这里钉的是确切字符串，不是长度上限。
test('a window title is trimmed and cut to exactly 240 characters', () => {
  const titleOf = (name) => createComputerTargetBinding(fixture({ source: { ...fixture().source, name } })).title;
  assert.equal(titleOf('  Editor  '), 'Editor');
  assert.equal(titleOf('x'.repeat(240)), 'x'.repeat(240));
  assert.equal(titleOf('a'.repeat(239) + 'bc'), 'a'.repeat(239) + 'b');
});

test('a monitor device name is cut to exactly 80 characters', () => {
  const deviceOf = (device) => createComputerTargetBinding(fixture({
    inspection: { ...fixture().inspection, display: { ...fixture().inspection.display, device } },
  })).monitorDevice;
  assert.equal(deviceOf('\\\\.\\DISPLAY2'), '\\\\.\\DISPLAY2');
  assert.equal(deviceOf('d'.repeat(80)), 'd'.repeat(80));
  assert.equal(deviceOf('d'.repeat(79) + 'XY'), 'd'.repeat(79) + 'X');
});

// 守卫链是一串 ||：任何一个必填字段缺失都要立刻返回 null。链上任意一个 || 换成 && 都会让
// 一个半残的绑定漏过去，所以每个必填字段单独坏一次，边界值本身再单独证明一次没被误伤。
test('every required target field rejects the binding on its own', () => {
  const base = fixture();
  const inspection = base.inspection;
  const display = inspection.display;
  const cases = {
    'unparseable window handle': { source: { ...base.source, id: 'editor-main' } },
    'zero window handle': { source: { ...base.source, id: 'window:0:0' } },
    'blank title': { source: { ...base.source, name: '   ' } },
    'fractional process id': { inspection: { ...inspection, processId: 12.5 } },
    'zero process id': { inspection: { ...inspection, processId: 0 } },
    'missing display id': { source: { ...base.source, displayId: '' } },
    '81 character display id': { source: { ...base.source, displayId: 'd'.repeat(81) } },
    'zero width window rect': { inspection: { ...inspection, windowRect: { ...inspection.windowRect, width: 0 } } },
    'missing client rect': { inspection: { ...inspection, clientRect: null } },
    'fractional dpi': { inspection: { ...inspection, dpi: 144.5 } },
    'dpi below the floor': { inspection: { ...inspection, dpi: 47 } },
    'dpi above the ceiling': { inspection: { ...inspection, dpi: 769 } },
    'missing monitor device': { inspection: { ...inspection, display: { ...display, device: '' } } },
    'inverted monitor rect': { inspection: { ...inspection, display: { ...display, rect: { ...display.rect, width: -1600 } } } },
    'zero image width': { imageWidth: 0 },
    'empty display snapshot': { displays: [] },
  };
  for (const [label, overrides] of Object.entries(cases)) {
    assert.equal(createComputerTargetBinding(fixture(overrides)), null, label);
  }
  assert.notEqual(createComputerTargetBinding(fixture({ inspection: { ...inspection, dpi: 48 } })), null, 'dpi 48');
  assert.notEqual(createComputerTargetBinding(fixture({ inspection: { ...inspection, dpi: 768 } })), null, 'dpi 768');
  assert.notEqual(createComputerTargetBinding(fixture({ inspection: { ...inspection, processId: 1 } })), null, 'process id 1');
  assert.notEqual(createComputerTargetBinding(fixture({ source: { ...base.source, displayId: 'd'.repeat(80) } })), null, 'display id 80');
});

test('capture and later target inspections compare a stored fingerprint with live display snapshots', () => {
  const data = fixture();
  const binding = createComputerTargetBinding(data);
  assert.equal(sameDisplayFingerprint(binding.displayFingerprint, data.displays), true);
  assert.equal(sameDisplayFingerprint(binding.displayFingerprint, [{ ...data.displays[0], scaleFactor: 2 }]), false);
});

test('target identity, geometry, DPI, and monitor changes invalidate the binding', () => {
  const original = createComputerTargetBinding(fixture());
  for (const changed of [
    fixture({ source: { ...fixture().source, name: 'Other' } }),
    fixture({ inspection: { ...fixture().inspection, processId: 1201 } }),
    fixture({ inspection: { ...fixture().inspection, dpi: 192 } }),
    fixture({ inspection: { ...fixture().inspection, windowRect: { ...fixture().inspection.windowRect, x: -1500 } } }),
    fixture({ source: { ...fixture().source, displayId: 'display-2' } }),
  ]) assert.equal(sameComputerTargetBinding(original, createComputerTargetBinding(changed)), false);
});

test('fixed binding compares rectangle values rather than native JSON field order', () => {
  const original = createComputerTargetBinding(fixture());
  const reordered = rect => ({ height: rect.height, width: rect.width, y: rect.y, x: rect.x });
  assert.equal(sameComputerTargetBinding(original, { ...original, windowRect: reordered(original.windowRect),
    clientRect: reordered(original.clientRect), monitorRect: reordered(original.monitorRect) }), true);
  assert.equal(sameComputerTargetBinding(original, { ...original, windowRect: { ...reordered(original.windowRect), x: 99 } }), false);
});

test('missing Electron display id resolves only through a unique native physical monitor match', () => {
  const data = fixture();
  const physical = { x: -1600, y: 0, width: 1600, height: 900 };
  assert.equal(resolveNativeDisplayId(physical, data.displays, () => physical, ''), 'display-1');
  assert.equal(resolveNativeDisplayId(physical, data.displays, () => ({ ...physical, x: -1599 })), 'display-1');
  assert.equal(resolveNativeDisplayId(physical, data.displays, () => physical, 'other'), null);
  assert.equal(resolveNativeDisplayId(physical, data.displays, () => ({ ...physical, width: 1500 })), null);
  assert.equal(resolveNativeDisplayId(physical, [...data.displays, { ...data.displays[0], id: 'duplicate' }], () => physical), null);
  assert.equal(resolveNativeDisplayId(physical, data.displays, () => { throw new Error('conversion failed'); }), null);
});

// DIP 往返最多把显示器边缘抹掉 2 个物理像素；3 个就不是取整而是另一块屏了。
test('a native monitor match allows exactly 2 physical pixels of DIP rounding', () => {
  const data = fixture();
  const physical = { x: -1600, y: 0, width: 1600, height: 900 };
  const shifted = (key, delta) => resolveNativeDisplayId(physical, data.displays, () => ({ ...physical, [key]: physical[key] + delta }));
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.equal(shifted(key, 2), 'display-1', key + ' +2');
    assert.equal(shifted(key, -2), 'display-1', key + ' -2');
    assert.equal(shifted(key, 3), null, key + ' +3');
    assert.equal(shifted(key, -3), null, key + ' -3');
  }
});

// 显示器快照的 id 不合法的快照不是「匹配上了」，非整数像素的显示器矩形也不是「没有显示器」：
// 两个前提都必须自己拦住，否则 filter 会照样跑完并返回一个空 id。
test('an unusable display snapshot or a non-pixel monitor rect never resolves a native display id', () => {
  const data = fixture();
  const physical = { x: -1600, y: 0, width: 1600, height: 900 };
  assert.equal(resolveNativeDisplayId(physical, [{ ...data.displays[0], id: '' }], () => physical, ''), null);
  assert.equal(resolveNativeDisplayId({ ...physical, x: -1600.5 }, data.displays, () => physical, ''), null);
});

function bound(overrides = {}) { return createComputerTargetBinding(fixture(overrides)); }
function movedInspection(dx, dy) {
  const inspection = fixture().inspection;
  const shift = rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy });
  return { ...inspection, windowRect: shift(inspection.windowRect), clientRect: shift(inspection.clientRect) };
}
function assertReason(result, drift) {
  assert.equal(result.ok, false);
  assert.equal(result.drift, drift);
  assert.equal(typeof result.error, 'string');
  assert.match(result.error, /重新选择/);
}

test('an unchanged target reports no drift', () => {
  assert.deepEqual(describeComputerTargetDrift(bound(), bound()), { ok: true, drift: 'none' });
});

test('a translated window reports geometry drift so the same round can re-anchor', () => {
  assert.deepEqual(describeComputerTargetDrift(bound(), bound({ inspection: movedInspection(120, -40) })), { ok: true, drift: 'geometry' });
  const expected = bound();
  const windowOnly = { ...expected, windowRect: { ...expected.windowRect, x: expected.windowRect.x + 8, y: expected.windowRect.y + 8 } };
  assert.deepEqual(describeComputerTargetDrift(expected, windowOnly), { ok: true, drift: 'geometry' });
});

test('a resized client box is a size drift, never geometry', () => {
  const expected = bound();
  for (const clientRect of [{ ...expected.clientRect, width: expected.clientRect.width - 10 },
    { ...expected.clientRect, height: expected.clientRect.height + 10 }]) {
    assertReason(describeComputerTargetDrift(expected, { ...expected, clientRect }), 'size');
  }
});

test('a DPI change is a dpi drift', () => {
  assertReason(describeComputerTargetDrift(bound(), bound({ inspection: { ...fixture().inspection, dpi: 192 } })), 'dpi');
});

test('a window that ended up on another display is a display drift', () => {
  assertReason(describeComputerTargetDrift(bound(), bound({ source: { ...fixture().source, displayId: 'display-2' } })), 'display');
});

// 标题是显示文本不是窗口面：身份字段（sourceId/handle/processId/className/runtimeId）全等时改名
// 不是换窗。编辑器未保存会加 "*"（记事本、Word 每写一次字变一次），原样比较等于每写一次字
// 都要重选窗口重截图 —— 真机 run 4372c2218c7c 卡在 target_changed 就是这个原因。
test('a renamed window is display text, not a drift', () => {
  assert.deepEqual(describeComputerTargetDrift(bound(), bound({ source: { ...fixture().source, name: 'Other' } })),
    { ok: true, drift: 'none' });
  assert.deepEqual(describeComputerTargetDrift(bound({ source: { ...fixture().source, name: '微信(3)' } }),
    bound({ source: { ...fixture().source, name: '微信' } })), { ok: true, drift: 'none' });
});

test('changed window identity is an identity drift', () => {
  for (const changed of [
    bound({ source: { ...fixture().source, id: 'window:54321:0' } }),
    bound({ inspection: { ...fixture().inspection, processId: 1201 } }),
  ]) assertReason(describeComputerTargetDrift(bound(), changed), 'identity');
});

test('identity fields outside the binding core are compared as well', () => {
  const expected = { ...bound(), className: 'WeChatMainWndForPC', runtimeId: '42.1.7' };
  assert.deepEqual(describeComputerTargetDrift(expected, { ...expected }), { ok: true, drift: 'none' });
  assertReason(describeComputerTargetDrift(expected, { ...expected, runtimeId: '42.1.8' }), 'identity');
});

test('a malformed binding side is reported as invalid', () => {
  const expected = bound();
  for (const side of [null, undefined, 'binding', [], {}, { ...expected, title: 7 }, { ...expected, dpi: 144.5 },
    { ...expected, clientRect: undefined }, { ...expected, clientRect: { x: 0, y: 0, width: 0, height: 10 } }]) {
    assertReason(describeComputerTargetDrift(side, expected), 'invalid');
    assertReason(describeComputerTargetDrift(expected, side), 'invalid');
  }
  // 缺失的一侧要在比较前就被挡住：两侧都缺时 false，只缺一侧时也必须是 false，
  // 不能解引用缺失的那一侧、把「不同」变成抛错。
  assert.equal(sameComputerTargetBinding(null, null), false);
  assert.equal(sameComputerTargetBinding(null, expected), false);
  assert.equal(sameComputerTargetBinding(expected, null), false);
});
// 用户的真机故障：把窗口从 144dpi 屏拖到 96dpi 屏。Windows 按新 DPI 重新栅格化窗口——像素尺寸
// 整体缩到 2/3，逻辑尺寸（1180x850 DIP）没动，身份、标题也没变。这不是换窗，但旧帧的坐标只对
// 旧显示器成立，所以只有调用方马上就要重抓一帧时（allowDisplayMove）才允许重锚。
function movedAcrossDisplays() {
  const inspection = fixture().inspection;
  return bound({
    source: { ...fixture().source, displayId: 'display-2' },
    inspection: { ...inspection, dpi: 96,
      windowRect: { x: 0, y: 0, width: 800, height: 600 },
      clientRect: { x: 7, y: 20, width: 787, height: 567 },
      display: { device: '\\\\.\\DISPLAY1', rect: { x: 0, y: 0, width: 1600, height: 900 } } },
    imageWidth: 800,
    imageHeight: 600,
  });
}

test('moving to another display re-anchors only when the caller allows it, and names both sides', () => {
  const expected = bound();
  const moved = movedAcrossDisplays();
  // 像素尺寸变了（1180 → 787），逻辑尺寸没变（786.67 → 787）：按像素比就会把每次跨屏误判成改大小。
  assert.notEqual(moved.clientRect.width, expected.clientRect.width);
  assert.equal(sameClientDipSize(expected.clientRect, expected.dpi, moved.clientRect, moved.dpi), true);
  assertReason(describeComputerTargetDrift(expected, moved), 'display');
  assert.deepEqual(describeComputerTargetDrift(expected, moved, { allowDisplayMove: true }), {
    ok: true, drift: 'display', displayChanged: true,
    fromDisplayId: 'display-1', toDisplayId: 'display-2', fromDpi: 144, toDpi: 96,
  });
});

test('a DPI change on the same display re-anchors when allowed, but a real resize does not', () => {
  const expected = bound();
  const inspection = fixture().inspection;
  const rescaled = bound({ inspection: { ...inspection, dpi: 96,
    windowRect: { x: -1067, y: 0, width: 800, height: 600 },
    clientRect: { x: -1060, y: 20, width: 787, height: 567 } }, imageWidth: 800, imageHeight: 600 });
  assertReason(describeComputerTargetDrift(expected, rescaled), 'dpi');
  const allowed = describeComputerTargetDrift(expected, rescaled, { allowDisplayMove: true });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.drift, 'display');
  assert.equal(allowed.displayChanged, true);
  assert.equal(allowed.fromDpi, 144);
  assert.equal(allowed.toDpi, 96);
  // 像素尺寸一点没动、DPI 变了 = 逻辑尺寸变了 = 用户真把窗口拉大了：跨屏放行不许顺手放过它。
  assertReason(describeComputerTargetDrift(expected, bound({ inspection: { ...inspection, dpi: 96 } }),
    { allowDisplayMove: true }), 'size');
  // allowDisplayMove 只解决换屏/换缩放：DPI 没变时尺寸仍按像素严格相等，
  // 不许偷偷切到带 4 DIP 容差的比较，否则真被拉大 3px 的窗口会被当成换屏放过。
  assertReason(describeComputerTargetDrift(expected,
    bound({ inspection: { ...inspection, clientRect: { ...inspection.clientRect, width: inspection.clientRect.width - 3 } } }),
    { allowDisplayMove: true }), 'size');
});

test('a display move never excuses a resized client box', () => {
  const expected = bound();
  const moved = movedAcrossDisplays();
  for (const clientRect of [{ ...moved.clientRect, width: moved.clientRect.width - 10 },
    { ...moved.clientRect, height: moved.clientRect.height + 10 }]) {
    assertReason(describeComputerTargetDrift(expected, { ...moved, clientRect }, { allowDisplayMove: true }), 'size');
  }
});

test('a display move never excuses identity changes', () => {
  const expected = bound();
  const moved = movedAcrossDisplays();
  for (const changed of [
    { ...moved, sourceId: 'window:54321:0' },
    { ...moved, handle: '54321' },
    { ...moved, processId: 1201 },
    { ...moved, className: 'Other' },
    { ...moved, runtimeId: '42.1.8' },
  ]) assertReason(describeComputerTargetDrift(expected, changed, { allowDisplayMove: true }), 'identity');
  // 标题不额外产生 drift：跨屏放行后只剩 display 一项（标题不属于身份，见上一条用例）。
  assert.equal(describeComputerTargetDrift(expected, { ...moved, title: 'Other' }, { allowDisplayMove: true }).drift, 'display');
});

test('the default call signature keeps refusing a display move', () => {
  const expected = bound();
  const moved = movedAcrossDisplays();
  assertReason(describeComputerTargetDrift(expected, moved, {}), 'display');
  assertReason(describeComputerTargetDrift(expected, moved, undefined), 'display');
  assertReason(describeComputerTargetDrift(expected, moved, { allowDisplayMove: 'yes' }), 'display');
});

test('client size is compared in DIP, so a cross-DPI move is not mistaken for a resize', () => {
  const rect = (width, height) => ({ x: 0, y: 0, width, height });
  // 真机那一对：1516x1011@144dpi 与 1009x673@96dpi 是同一块窗口（差 1.67 DIP）。
  assert.equal(sameClientDipSize(rect(1516, 1011), 144, rect(1009, 673), 96), true);
  assert.equal(sameClientDipSize(rect(1180, 850), 144, rect(787, 567), 96), true);
  assert.equal(sameClientDipSize(rect(1180, 850), 144, rect(1180, 850), 144), true);
  // 逻辑尺寸真变了、或者 DPI 对不上，一律不算「同一块窗口」。
  assert.equal(sameClientDipSize(rect(1180, 850), 144, rect(500, 850), 96), false);
  assert.equal(sameClientDipSize(rect(1180, 850), 144, rect(787, 567), 120), false);
  assert.equal(sameClientDipSize(null, 144, rect(787, 567), 96), false);
  assert.equal(sameClientDipSize(rect(1180, 850), 0, rect(787, 567), 96), false);
  assert.equal(sameClientDipSize(rect(1180, 850), 144, rect(787, NaN), 96), false);
  // 容差 4 DIP 吸收取整；真拉大 40 DIP 还是要拒。
  assert.equal(sameClientDipSize(rect(1004, 850), 96, rect(1000, 850), 96), true);
  assert.equal(sameClientDipSize(rect(1044, 850), 96, rect(1000, 850), 96), false);
  // 容差正好是 4 DIP：差 4 算同一块窗口，差 5 就算用户动了窗口。
  const side = (width, height = 850) => ({ x: 0, y: 0, width, height });
  assert.equal(sameClientDipSize(side(1004), 96, side(1000), 96), true);
  assert.equal(sameClientDipSize(side(850, 854), 96, side(850, 850), 96), true);
  assert.equal(sameClientDipSize(side(1005), 96, side(1000), 96), false);
  assert.equal(sameClientDipSize(side(850, 855), 96, side(850, 850), 96), false);
  // 两边都没有可用 DPI 时，缩放相同也说明不了「同一块窗口」。
  assert.equal(sameClientDipSize(side(1180, 850), 0, side(1180, 850), 0), false);
});
