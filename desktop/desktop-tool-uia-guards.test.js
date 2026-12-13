'use strict';
// desktop-tool-uia.js 三条早退守卫的最小断言。三处都逐条做过「把守卫改成恒假」验证：
// 改坏时本文件必然变红、其余两条仍绿（互相独立）。只钉行为，不重算实现判据 —— 状态字写死，
// 「有没有真的动手」用 runUiaScript / 确认框的调用计数钉死（0 次 = 没动手）。
//   ① :68  inspectDesktopToolUi    扫描忙碌早退
//   ② :251 performUiaActionRequest  执行前复查忙碌（两个操作数各钉一次）
//   ③ :290 performUiaActionRequest  原生确认框被用户取消 → 不动目标应用
//
// 2026 追加的早退分支（行号按当前源码 grep -n 过，不是旧号）：
//   ④ :37-38 listDesktopToolWindows  display_id 不可用 → invalid_display
//   ⑤ :67    inspectDesktopToolUi    uiaActionInProgress 为真 → busy（与 :68 的扫描互斥是两条）
//   ⑥ :70    inspectDesktopToolUi    target_token 过期 → target_expired
//   ⑦ :88    inspectDesktopToolUi    窗口句柄解析不出来 → target_invalid
//   ⑧ :75/85/90/98/112 inspectDesktopToolUi  mayPublish 为假 → cancelled（逐站点钉）
//   ⑨ :94-95 inspectDesktopToolUi    扫描期间锁屏或 epoch 变化 → cancelled
//   ⑩ :314-317 performUiaActionRequest 动手之前就抛异常 → action_failed（不是 uncertain）
// 每个新用例都先跑一遍「守卫不触发」的正例，把扫描/取窗/确认框/输入的计数打出来，
// 再断言被挡住时这些计数归零 —— 否则一条本来就走不到的路径也能写成绿的。
//
// 装模块 + Proxy deps 的写法照 computer-uia-binding.test.js / computer-action-lifecycle.test.js：
// UIA 族整段搬进 desktop-tool-uia.js 之后，段内互调（inspectDesktopToolUi → inspectWindowWithUia、
// performUiaActionRequest → setWindowTextWithUia）走模块闭包，所以打桩点下移到 runUiaScript 这一层。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const UIA_SOURCE = fs.readFileSync(require.resolve('./desktop-tool-uia'), 'utf8');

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

const TARGET = { id: 'window:1:0', name: 'Test', displayId: 'physical-1' };
const SNAPSHOT_ID = 'a'.repeat(48);
const scannedOutput = () => ({ ok: true, output: JSON.stringify({ window: { title: 'Test', processId: 2 }, elements: [] }) });

// 扫描侧：窗口来源给的 displayId 与目标完全一致 —— 守卫一旦失效就会真的扫下去，
// 所以 scans / issued 是不是 0 才是在钉「扫描没开始」，而不是空转出来的 0。
function scanFixture() {
  const counts = { scans: 0, issued: 0 };
  const sandbox = {
    Buffer,
    screenCaptureEpoch: 0, systemScreenLocked: false, uiaActionInProgress: false, uiaScanInProgress: false,
    desktopToolTargets: { consume: () => ({ ...TARGET }) },
    getInspectableWindowSources: async () => [{ ...TARGET }],
    parseWindowSourceHandle: () => '1',
    normalizeUiaSnapshot: value => value,
    runUiaScript: async () => { counts.scans += 1; return scannedOutput(); },
    desktopToolSnapshots: { issue: () => { counts.issued += 1; return SNAPSHOT_ID; }, clear() {} },
    canOfferUiaInvoke: () => false, canOfferUiaValue: () => false,
    publicReadOnlySnapshot: () => ({ ok: true }),
  };
  loadUia(sandbox);
  return { sandbox, counts };
}

// 动作侧：确认框与输入都从计数上看得见，「有没有动手」= inputs 必须为 0。
// response 由用例自己定（默认 1 = 允许这一次）。
function actionFixture(response = 1) {
  const counts = { inputs: 0, dialogs: 0 };
  const element = { ref: 1, name: 'Field', runtimeId: [42, 7], controlType: 'ControlType.Edit' };
  const snapshot = { sourceId: 'window:1:0', electronTitle: 'Test', handle: '1', uiaTitle: 'Test', processId: 2,
    elements: new Map([[1, element]]) };
  const sandbox = {
    Buffer,
    screenCaptureEpoch: 0, systemScreenLocked: false, uiaActionInProgress: false, uiaScanInProgress: false,
    normalizeUiaTextInput: text => text, canOfferUiaValue: () => true, canOfferUiaInvoke: () => true,
    parseWindowSourceHandle: () => '1',
    getInspectableWindowSources: async () => [{ id: 'window:1:0', name: 'Test' }],
    formatUiaRuntimeId: value => value,
    runUiaScript: async () => { counts.inputs += 1; return { ok: true, output: JSON.stringify({ ok: true, set: true, invoked: true }) }; },
    dialog: { showMessageBox: async () => { counts.dialogs += 1; return { response }; } },
  };
  loadUia(sandbox);
  return { sandbox, counts, store: { consume: () => snapshot } };
}
const PAYLOAD = Object.freeze({ snapshotId: SNAPSHOT_ID, ref: 1, text: 'safe' });

test('desktop-tool-uia.js:68 — a scan already in progress returns busy and starts no scan', async () => {
  const h = scanFixture();
  h.sandbox.uiaScanInProgress = true;
  const result = await h.sandbox.inspectDesktopToolUi({ target_token: 'x' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'busy');
  assert.deepEqual(h.counts, { scans: 0, issued: 0 });
});

test('desktop-tool-uia.js:251 — a busy re-check denies the action before any input is issued', async () => {
  for (const busyFlag of ['uiaActionInProgress', 'uiaScanInProgress']) {
    const h = actionFixture();
    h.sandbox[busyFlag] = true;
    const result = await h.sandbox.performUiaActionRequest(h.store, PAYLOAD, 'setValue', { requireConfirmation: false });
    assert.equal(result.ok, false, busyFlag + '=true 时动作必须被拒绝');
    assert.equal(result.status, 'denied', busyFlag + '=true 时动作必须被拒绝');
    assert.equal(h.counts.inputs, 0, busyFlag + '=true 时不许送出任何输入');
  }
});

test('desktop-tool-uia.js:290 — a cancelled confirmation reports denied + canceled and performs no input', async () => {
  const h = actionFixture(0);
  const result = await h.sandbox.performUiaActionRequest(h.store, PAYLOAD, 'setValue', {});
  // 先证明真的走到了确认框 —— 否则这条用例可能被更早的守卫挡住而「假绿」。
  assert.equal(h.counts.dialogs, 1, '必须真的弹出过一次确认框');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'denied');
  assert.equal(result.canceled, true);
  assert.equal(h.counts.inputs, 0, '取消时不许送出任何输入');
  assert.equal(h.sandbox.uiaActionInProgress, false, '取消后不许把互斥标志留在忙碌态');
});

// ─────────────────────────────────────────────────────────────────────────────
// 以下为 2026 追加的分支覆盖（夹具与上面三条用例完全独立，不改动既有断言）。
// ─────────────────────────────────────────────────────────────────────────────

// 列表侧：invalid_display 是「读窗口来源之前」的早退，只有 sources / issues 两个计数
// 能区分「没读」和「读了但结果为空」。
function listFixture() {
  const counts = { sources: 0, issues: 0 };
  const sandbox = {
    screenCaptureEpoch: 0, systemScreenLocked: false,
    filterSourcesToDisplay: sources => sources,
    getInspectableWindowSources: async () => { counts.sources += 1; return [{ ...TARGET }]; },
    desktopToolTargets: {
      issue: candidateWindows => {
        counts.issues += 1;
        return candidateWindows.map(item => ({ id: item.id, name: item.name }));
      },
      clear() {},
    },
  };
  loadUia(sandbox);
  return { sandbox, counts };
}

// 检查侧：sources（取窗次数）/ scans（UIA 扫描次数）/ issues（发放快照 token 次数）/
// bindings（授权绑定核验次数）四个计数足以把每一个 cancelled 站点区分开：
// :75 → sources=1; :85 → +bindings=1; :90 → +scans=1; :98 → +sources=2; :112 → +bindings=2。
function inspectFixture() {
  const counts = { sources: 0, scans: 0, issues: 0, bindings: 0 };
  const sandbox = {
    screenCaptureEpoch: 0, systemScreenLocked: false, uiaActionInProgress: false, uiaScanInProgress: false,
    desktopToolTargets: { consume: () => ({ ...TARGET }), clear() {} },
    getInspectableWindowSources: async () => { counts.sources += 1; return [{ ...TARGET }]; },
    inspectComputerTargetBinding: async () => { counts.bindings += 1; return { ok: true }; },
    parseWindowSourceHandle: id => (id === TARGET.id ? '1' : ''),
    normalizeUiaSnapshot: value => value,
    runUiaScript: async () => { counts.scans += 1; return scannedOutput(); },
    desktopToolSnapshots: { issue: () => { counts.issues += 1; return SNAPSHOT_ID; }, clear() {} },
    resolveCaptureMapping: () => null, resolveOwnedPopupCaptureMapping: () => null,
    publicReadOnlySnapshot: () => ({ ok: true }),
  };
  loadUia(sandbox);
  return { sandbox, counts };
}

const BINDING = { processId: 2, imageWidth: 800, imageHeight: 600,
  windowRect: { x: 0, y: 0, width: 800, height: 600 }, clientRect: { x: 0, y: 0, width: 800, height: 600 } };

test('desktop-tool-uia.js:38 — an unusable display_id returns invalid_display without reading window sources', async () => {
  // 正例：同一夹具给合法 display_id 时确实读了一次窗口来源、发放了一次 token。
  const ok = listFixture();
  const okResult = await ok.sandbox.listDesktopToolWindows({ display_id: 'physical-1' });
  assert.equal(okResult.ok, true);
  assert.deepEqual(okResult.windows, [{ id: TARGET.id, name: TARGET.name }]);
  assert.deepEqual(ok.counts, { sources: 1, issues: 1 });

  const badDisplays = ['', 'x'.repeat(81), '有汉字', 'has space'];
  for (const displayId of badDisplays) {
    const h = listFixture();
    const result = await h.sandbox.listDesktopToolWindows({ display_id: displayId });
    const label = 'display_id=' + JSON.stringify(displayId);
    assert.equal(result.ok, false, label);
    assert.equal(result.status, 'invalid_display', label);
    assert.deepEqual(h.counts, { sources: 0, issues: 0 }, label);
  }

  // 非字符串（缺省 / 数字 / 整个参数缺失）走同一条早退。
  for (const args of [{}, undefined, { display_id: 42 }]) {
    const h = listFixture();
    const result = await h.sandbox.listDesktopToolWindows(args);
    const label = 'args=' + JSON.stringify(args);
    assert.equal(result.ok, false, label);
    assert.equal(result.status, 'invalid_display', label);
    assert.deepEqual(h.counts, { sources: 0, issues: 0 }, label);
  }
});

test('desktop-tool-uia.js:67 — an action already in progress returns busy and starts no scan', async () => {
  // 正例：标志全假时同一夹具走完全程（取窗两次、扫描一次、发 token 一次）。
  const ok = inspectFixture();
  assert.deepEqual(await ok.sandbox.inspectDesktopToolUi({ target_token: 'x' }, {}), { ok: true });
  assert.deepEqual(ok.counts, { sources: 2, scans: 1, issues: 1, bindings: 0 });

  const h = inspectFixture();
  h.sandbox.uiaActionInProgress = true;
  const result = await h.sandbox.inspectDesktopToolUi({ target_token: 'x' }, {});
  assert.equal(result.ok, false);
  assert.equal(result.status, 'busy');
  // 命中的必须是动作互斥那条，不是 :68 的扫描互斥（两条文案不同）。
  assert.match(result.error, /已有控件操作/);
  assert.deepEqual(h.counts, { sources: 0, scans: 0, issues: 0, bindings: 0 });
  assert.equal(h.sandbox.uiaScanInProgress, false, '早退不许把扫描标志留在忙碌态');
});

test('desktop-tool-uia.js:70 — an expired target token returns target_expired before any window read', async () => {
  const ok = inspectFixture();
  assert.equal((await ok.sandbox.inspectDesktopToolUi({ target_token: 'live' }, {})).ok, true);
  assert.deepEqual(ok.counts, { sources: 2, scans: 1, issues: 1, bindings: 0 });

  const h = inspectFixture();
  h.sandbox.desktopToolTargets.consume = () => null;
  const result = await h.sandbox.inspectDesktopToolUi({ target_token: 'gone' }, {});
  assert.equal(result.ok, false);
  assert.equal(result.status, 'target_expired');
  assert.deepEqual(h.counts, { sources: 0, scans: 0, issues: 0, bindings: 0 });
  assert.equal(h.sandbox.uiaScanInProgress, false, '早退不许把扫描标志留在忙碌态');
});

test('desktop-tool-uia.js:88 — an unusable window handle returns target_invalid before the UIA scan', async () => {
  const ok = inspectFixture();
  assert.equal((await ok.sandbox.inspectDesktopToolUi({ target_token: 'x' }, {})).ok, true);
  assert.deepEqual(ok.counts, { sources: 2, scans: 1, issues: 1, bindings: 0 });

  const h = inspectFixture();
  h.sandbox.parseWindowSourceHandle = () => '';
  const result = await h.sandbox.inspectDesktopToolUi({ target_token: 'x' }, {});
  assert.equal(result.ok, false);
  assert.equal(result.status, 'target_invalid');
  // sources=1 证明它已经过了取窗与窗口比对，停的是「解析句柄」这一步；scans=0 才是关键。
  assert.deepEqual(h.counts, { sources: 1, scans: 0, issues: 0, bindings: 0 });
  assert.equal(h.sandbox.uiaScanInProgress, false, '早退不许把扫描标志留在忙碌态');
});

test('desktop-tool-uia.js:75/85/90/98/112 — mayPublish 为假时每一站都丢弃结果且不再往下读', async () => {
  // 正例：mayPublish 恒真 + 授权绑定，一路走到发快照 token。
  const ok = inspectFixture();
  const okResult = await ok.sandbox.inspectDesktopToolUi({ target_token: 'x' },
    { computerBinding: BINDING, mayPublish: () => true });
  assert.deepEqual(okResult, { ok: true });
  assert.deepEqual(ok.counts, { sources: 2, scans: 1, issues: 1, bindings: 2 });

  const sites = [
    [1, { sources: 1, scans: 0, issues: 0, bindings: 0 }],
    [2, { sources: 1, scans: 0, issues: 0, bindings: 1 }],
    [3, { sources: 1, scans: 1, issues: 0, bindings: 1 }],
    [4, { sources: 2, scans: 1, issues: 0, bindings: 1 }],
    [5, { sources: 2, scans: 1, issues: 0, bindings: 2 }],
  ];
  for (const [blockAt, expected] of sites) {
    const h = inspectFixture();
    let calls = 0;
    const result = await h.sandbox.inspectDesktopToolUi({ target_token: 'x' }, {
      computerBinding: BINDING,
      mayPublish: () => { calls += 1; return calls < blockAt; },
    });
    const label = 'mayPublish 第 ' + blockAt + ' 次调用为假';
    assert.equal(result.ok, false, label);
    assert.equal(result.status, 'cancelled', label);
    assert.equal(calls, blockAt, label);
    assert.deepEqual(h.counts, expected, label);
    assert.equal(h.sandbox.uiaScanInProgress, false, label + '：cancelled 后必须复位扫描标志');
  }
});

test('desktop-tool-uia.js:94 — a lock or epoch change during the scan discards the result', async () => {
  const ok = inspectFixture();
  assert.equal((await ok.sandbox.inspectDesktopToolUi({ target_token: 'x' }, {})).ok, true);
  assert.deepEqual(ok.counts, { sources: 2, scans: 1, issues: 1, bindings: 0 });

  const flips = [
    ['屏幕 epoch 变化', sandbox => { sandbox.screenCaptureEpoch = 1; }],
    ['检查期间锁屏', sandbox => { sandbox.systemScreenLocked = true; }],
  ];
  for (const [label, flip] of flips) {
    const h = inspectFixture();
    h.sandbox.runUiaScript = async () => { h.counts.scans += 1; flip(h.sandbox); return scannedOutput(); };
    const result = await h.sandbox.inspectDesktopToolUi({ target_token: 'x' }, {});
    assert.equal(result.ok, false, label);
    assert.equal(result.status, 'cancelled', label);
    assert.match(result.error, /屏幕状态已改变/, label);
    // scans=1 证明扫描真做了（结果是「做了但丢弃」）；sources=1 证明没有继续读第二次窗口。
    assert.deepEqual(h.counts, { sources: 1, scans: 1, issues: 0, bindings: 0 }, label);
    assert.equal(h.sandbox.uiaScanInProgress, false, label + '：cancelled 后必须复位扫描标志');
  }
});

test('desktop-tool-uia.js:317 — a failure before any input is issued reports action_failed and clears the mutex', async () => {
  // 正例：同一夹具不抛异常时确实弹一次确认框、送出一批输入。
  const ok = actionFixture(1);
  const okResult = await ok.sandbox.performUiaActionRequest(ok.store, PAYLOAD, 'setValue', {});
  assert.equal(okResult.ok, true);
  assert.equal(okResult.status, 'executed_unverified');
  assert.deepEqual(ok.counts, { inputs: 1, dialogs: 1 });

  const h = actionFixture(1);
  h.sandbox.getInspectableWindowSources = async () => { throw new Error('window enumeration failed'); };
  const result = await h.sandbox.performUiaActionRequest(h.store, PAYLOAD, 'setValue', {});
  assert.equal(result.ok, false);
  assert.equal(result.status, 'action_failed');
  assert.equal(result.uncertain, undefined, '动手之前就失败，不能报成 uncertain');
  assert.match(result.error, /window enumeration failed/);
  assert.deepEqual(h.counts, { inputs: 0, dialogs: 0 });
  assert.equal(h.sandbox.uiaActionInProgress, false, '失败后不许把互斥标志留在忙碌态');
});
