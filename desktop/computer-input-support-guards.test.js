'use strict';

// 零覆盖守卫补测（只新增本文件，实现一行不改）。两处目标守卫，判据钉的是「调用次数 + 实参逐字 +
// 被拦住的后续分支 0 次」；每条守卫都配一个「正路真的发生」的对照组 —— 先证明函数确实走进了守卫
// 之后的代码，再断言被挡住的那条路一次都没走，否则「函数根本没跑」也能绿。
//   desktop/computer-input-support.js:109
//     if (!(distance > 0) || distance > 120) return null;
//     吸附点与指针相距超过 120 时必须放弃吸附：async 的 snapComputerPoint 返回 null，而且一个原生
//     hitTest 脚本都不许发。把它改成 distance > 5000 后全量 3438 条一条不红 —— 后果是隔着半个屏幕
//     的控件被当成吸附目标，指针被搬到用户没点的地方。
//   desktop/computer-input-support.js:33
//     deps.getWindowHandleString(deps.petWindow),
//     宠物窗自己那一层必须进 ownHandles，否则它会被当成「可选择的应用窗口」列给模型，于是模型
//     能对着宠物窗点、也能把它的控件读给用户。删掉这一行后全量 3438 条仍全绿（mutant sha 30fe691a…）。
// 两组用例都只断言对外可观察的东西：返回值逐字、每个依赖的调用次数与实参、被拦住的后续分支为零。

const test = require('node:test');
const assert = require('node:assert/strict');

const { createComputerInputSupport } = require('./computer-input-support');
const { readComputerHitMetadata } = require('./computer-window-rules');

// 记录型桩：每次调用把实参数组 push 进日志，断言一律 deepEqual 整份日志 ——
// 一次就能同时钉住「调用几次」和「每次的实参逐字是什么」。
function spy(logs, key, impl) {
  return function recorded(...args) {
    if (!logs[key]) logs[key] = [];
    logs[key].push(args);
    return impl ? impl(...args) : undefined;
  };
}

function calls(logs, key) {
  return logs[key] || [];
}

function count(logs, key) {
  return calls(logs, key).length;
}

// 命中元数据用真解码器：controlType 在原生结果里是 base64 字段，第 106 / 119 行读的就是解码后的值。
const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');

const BINDING = {
  handle: '5012',
  title: '记笔记 - 记事本',
  dpi: 96,
  windowRect: { x: 120, y: 80, width: 900, height: 640 },
  clientRect: { x: 120, y: 110, width: 900, height: 610 },
};

function assembleSnap(options = {}) {
  // wait 的日志只记「收到的是不是函数」：真实现是 context.actionWait || (operation => operation())，
  // 它唯一的作用就是把要做的那一步包起来跑，实参本身没有可比的内容。
  const logs = { wait: [] };
  // 命中的控件默认不是 Edit：第 106 行那道「Edit 不吸附」的门必须放行，否则用例根本走不到第 109 行。
  const hit = {
    controlTypeBase64: base64('ControlType.Button'),
    processId: 4321,
    obscuredByOwnPopup: false,
    snapPoint: options.snap || { x: 120, y: 0 },
    ...(options.hit || {}),
  };
  // 指针默认在 0,0：默认吸附点 120,0 与它相距恰好 120，正好压在第 109 行那条上限上。
  const point = { screenX: 0, screenY: 0, ...(options.point || {}) };
  // hitTest 回来的那个命中必须是 Edit，且与 hit 同进程，否则第 119 / 120 行会先一步返回 null。
  // options.hit / options.confirmed 就是用来单独拆掉其中任意一道门的（第 105 / 106 / 119 / 120 行各有用例）。
  const confirmed = options.confirmed === undefined
    ? { ok: true, controlTypeBase64: base64('ControlType.Edit'), processId: 4321 }
    : options.confirmed;
  const context = { binding: BINDING };
  const deps = {
    readComputerHitMetadata: spy(logs, 'readComputerHitMetadata', readComputerHitMetadata),
    runWindowsInputScript: spy(logs, 'runWindowsInputScript', () => Promise.resolve(confirmed)),
    computerNativeTarget: spy(logs, 'computerNativeTarget', (binding) => ({ handle: binding.handle, scriptPath: 'windows-input.ps1' })),
    log: spy(logs, 'log'),
  };
  function wait(operation) {
    logs.wait.push([typeof operation]);
    return operation();
  }
  return { deps, logs, context, hit, point, confirmed, wait };
}

function snapOnce(options = {}) {
  const bundle = assembleSnap(options);
  const api = createComputerInputSupport(bundle.deps);
  bundle.result = api.snapComputerPoint(bundle.wait, bundle.context, bundle.hit, bundle.point,
    options.toolName === undefined ? 'computer_click' : options.toolName);
  return bundle;
}

test('第 109 行守卫：吸附点相距 121 时返回 null，原生 hitTest 与 wait 一次都不许调', async () => {
  const { result, logs, hit, point } = await snapOnce({ snap: { x: 121, y: 0 } });
  assert.equal(await result, null, '超过 120 的距离上限，必须放弃吸附');
  // 正路真的发生：第 106 行那道 Edit 门确实被求值过，函数不是「根本没跑」才返回 null 的。
  assert.deepEqual(calls(logs, 'readComputerHitMetadata'), [[hit]], '只读了 hit 的元数据一次，实参就是传进来的 hit');
  assert.equal(count(logs, 'runWindowsInputScript'), 0, '距离超限时一个原生 hitTest 都不许发（它会把指针搬过去）');
  assert.equal(count(logs, 'computerNativeTarget'), 0, 'hitTest 的原生目标根本没被构造');
  assert.equal(count(logs, 'wait'), 0, '连等待都没开始');
  assert.equal(count(logs, 'log'), 0, '不许留下「已吸附」的诊断');
  assert.deepEqual(point, { screenX: 0, screenY: 0 }, '指针坐标一个字段都不许被改写');
});

test('第 109 行对照组：相距恰好 120 时照常 hitTest，三个实参逐字、指针被搬到吸附点', async () => {
  const bundle = await snapOnce({ snap: { x: 120, y: 0 } });
  assert.equal(await bundle.result, bundle.confirmed, '返回的必须是 hitTest 回来那一个 confirmed（同一引用）');
  assert.deepEqual(calls(bundle.logs, 'runWindowsInputScript'), [[
    'hitTest',
    { handle: '5012', scriptPath: 'windows-input.ps1' },
    {
      x: 120,
      y: 0,
      action: {
        expectedWindowRect: BINDING.windowRect,
        expectedClientRect: BINDING.clientRect,
        expectedDpi: 96,
      },
    },
  ]], 'hitTest 恰好一次，脚本名 / 原生目标 / 吸附坐标与三个期望值逐字');
  assert.deepEqual(calls(bundle.logs, 'wait'), [['function']], 'wait 恰好一次，收到的是一个函数');
  assert.equal(calls(bundle.logs, 'computerNativeTarget')[0][0], BINDING, '原生目标按 context.binding 构造');
  assert.deepEqual(bundle.point, { screenX: 120, screenY: 0 }, '指针坐标被搬到吸附点');
  assert.deepEqual(calls(bundle.logs, 'log'), [[
    'Computer pointer snapped',
    'tool=computer_click; from=0,0; to=120,0; distance=120; reason=container_over_single_edit',
  ]], '吸附诊断逐字，距离算出来是 120');
});

test('第 109 行同一条表达式的下半支：吸附点与指针重合（距离 0）时同样返回 null', async () => {
  const bundle = await snapOnce({ snap: { x: 40, y: 40 }, point: { screenX: 40, screenY: 40 } });
  assert.equal(await bundle.result, null, '距离 0 没有可吸附的方向，必须放弃');
  assert.equal(count(bundle.logs, 'readComputerHitMetadata'), 1, '同样先过了 Edit 那道门');
  assert.equal(count(bundle.logs, 'runWindowsInputScript'), 0, '距离 0 时也不许发 hitTest');
  assert.equal(count(bundle.logs, 'wait'), 0);
  assert.equal(count(bundle.logs, 'log'), 0);
  assert.deepEqual(bundle.point, { screenX: 40, screenY: 40 }, '指针没有被搬动');
});

test('第 106 行：命中本身就落在 Edit 里时不做吸附，连 hitTest 都不发', async () => {
  const bundle = await snapOnce({ hit: { controlTypeBase64: base64('ControlType.Edit') } });
  assert.equal(await bundle.result, null, '指针已经在可编辑框里了，吸附只会把它挪走');
  assert.equal(count(bundle.logs, 'runWindowsInputScript'), 0, '一个原生 hitTest 都不许发（它会把指针搬过去）');
  assert.equal(count(bundle.logs, 'wait'), 0, '连等待都没开始');
  assert.deepEqual(bundle.point, { screenX: 0, screenY: 0 }, '指针坐标一个字段都不许被改写');
  assert.equal(count(bundle.logs, 'log'), 0, '不许留下「已吸附」的诊断');
});

test('第 105 行：吸附点坐标必须是整数，小数 x 或小数 y 都不算吸附点', async () => {
  // 两个小数吸附点都落在 120 的吸附距离之内 —— 距离那道门拦不住它们，只有整数检查能拦。
  for (const [axis, snap] of [['x', { x: 0.5, y: 0 }], ['y', { x: 0, y: 0.5 }]]) {
    const bundle = await snapOnce({ snap });
    assert.equal(await bundle.result, null, axis + ' 是小数时必须放弃吸附');
    assert.equal(count(bundle.logs, 'runWindowsInputScript'), 0, axis + ' 是小数时一个原生 hitTest 都不许发');
    assert.deepEqual(bundle.point, { screenX: 0, screenY: 0 }, axis + ' 是小数时指针坐标不许被改写');
  }
});

test('第 119 行：hitTest 回来的命中不是 Edit 时放弃吸附，指针留在原处', async () => {
  const bundle = await snapOnce({ confirmed: { ok: true, controlTypeBase64: base64('ControlType.ListItem'), processId: 4321 } });
  assert.equal(await bundle.result, null, '吸附点上不是可编辑框就没有可吸附的目标');
  assert.equal(count(bundle.logs, 'runWindowsInputScript'), 1, '原生 hitTest 确实问过一次 —— 不是没问才返回 null');
  assert.deepEqual(bundle.point, { screenX: 0, screenY: 0 }, '指针坐标一个字段都不许被改写');
  assert.equal(count(bundle.logs, 'log'), 0, '不许留下「已吸附」的诊断');
});

test('第 119 行上半支：原生确认没回 ok（confirmed 为空或 ok:false）时同样不吸附', async () => {
  for (const confirmed of [null, { ok: false, controlTypeBase64: base64('ControlType.Edit'), processId: 4321 }]) {
    const bundle = await snapOnce({ confirmed });
    assert.equal(await bundle.result, null, 'confirmed 不可用就必须放弃吸附');
    assert.equal(count(bundle.logs, 'runWindowsInputScript'), 1, '那一问已经发出去了，只是回执不可用');
    assert.deepEqual(bundle.point, { screenX: 0, screenY: 0 }, '指针坐标一个字段都不许被改写');
    assert.equal(count(bundle.logs, 'log'), 0);
  }
});

test('第 120 行：吸附点落进别的进程时放弃吸附', async () => {
  const bundle = await snapOnce({ confirmed: { ok: true, controlTypeBase64: base64('ControlType.Edit'), processId: 9999 } });
  assert.equal(await bundle.result, null, '另一个进程里的可编辑框不是这一步要被点的那一个');
  assert.equal(count(bundle.logs, 'runWindowsInputScript'), 1);
  assert.deepEqual(bundle.point, { screenX: 0, screenY: 0 }, '指针坐标一个字段都不许被改写');
  assert.equal(count(bundle.logs, 'log'), 0, '不许留下「已吸附」的诊断');
});

test('第 120 行对照组：hit 没带 processId（原生没报）时不做进程比较，照常吸附', async () => {
  const bundle = await snapOnce({ hit: { processId: undefined },
    confirmed: { ok: true, controlTypeBase64: base64('ControlType.Edit'), processId: 9999 } });
  assert.equal(await bundle.result, bundle.confirmed, '没有可比对的进程号就没有理由拒绝，返回 hitTest 那一个 confirmed');
  assert.deepEqual(bundle.point, { screenX: 120, screenY: 0 }, '指针被搬到吸附点');
  assert.deepEqual(calls(bundle.logs, 'log'), [['Computer pointer snapped',
    'tool=computer_click; from=0,0; to=120,0; distance=120; reason=container_over_single_edit']], '吸附诊断逐字');
});

const BLOCKED_KEYWORDS = ['银行', '密码'];
// 与 desktop/windows-uia.js:3 同一形状：window:<十进制句柄>:<序号>。
const WINDOW_SOURCE_PATTERN = /^window:(\d{1,20}):\d+$/;

function windowWithHandle(handle) {
  return { getNativeWindowHandle: () => handle };
}

function assembleSources(options = {}) {
  // getWindowHandleString 的真实日志：它被 .map(deps.getWindowHandleString) 用三个实参调用，
  // 这里只记第一个（窗口本身），断言才对得上「哪几个窗口的句柄被读了一次」。
  const logs = { getWindowHandleString: [] };
  const mainWindow = windowWithHandle('7007');
  const petWindow = options.petWindow === undefined ? windowWithHandle('5005') : options.petWindow;
  const overlayWindow = windowWithHandle('6006');
  const sources = [
    { id: 'window:5005:0', name: '桌面宠物', display_id: '1' },
    { id: 'window:6006:0', name: '电脑操作遮罩', display_id: '1' },
    { id: 'window:7007:0', name: 'DSH 主窗', display_id: '0' },
    { id: 'window:9009:0', name: '记事本', display_id: '1' },
  ];
  // 真实现（desktop/main.js:1224）对空 / 已销毁 / 取不到句柄的窗口返回空串，那个空串会被第 35 行的
  // filter(Boolean) 丢掉 —— 「这台机器上没有宠物窗」的对照组正是这么表达的，不是把读取本身去掉。
  function getWindowHandleString(window) {
    logs.getWindowHandleString.push([window]);
    if (!window) return '';
    if (typeof window.isDestroyed === 'function' && window.isDestroyed()) return '';
    return window.getNativeWindowHandle();
  }
  const deps = {
    findBlockedWindowSource: spy(logs, 'findBlockedWindowSource', () => false),
    preferences: { screenBlockedWindowKeywords: BLOCKED_KEYWORDS },
    mainWindow,
    petWindow,
    computerOverlay: { windows: spy(logs, 'computerOverlay.windows', () => [overlayWindow]) },
    getWindowHandleString,
    parseWindowSourceHandle: spy(logs, 'parseWindowSourceHandle', (id) => {
      if (typeof id !== 'string') return null;
      const match = WINDOW_SOURCE_PATTERN.exec(id);
      return match ? match[1] : null;
    }),
  };
  return { deps, logs, mainWindow, petWindow, overlayWindow, sources };
}

function selectOnce(options = {}) {
  const bundle = assembleSources(options);
  bundle.result = createComputerInputSupport(bundle.deps).selectInspectableWindowSources(bundle.sources);
  return bundle;
}

test('第 33 行守卫：宠物窗自己那一层不许进可检查窗口列表，其余窗口层逐字原样保留', () => {
  const { result, logs, mainWindow, petWindow, overlayWindow, sources } = selectOnce();
  assert.deepEqual(result, [{ id: 'window:9009:0', name: '记事本', displayId: '1' }],
    '只剩真正可检查的应用窗口：宠物窗 / 遮罩 / 主窗自己那三层都要丢掉');
  // 正路真的发生：不是「一个句柄都没读」才丢的 —— 三层自己的句柄各读一次，排除集合就是它们；
  // 宠物窗那一次读取就是第 33 行本身。
  assert.deepEqual(calls(logs, 'getWindowHandleString').map((args) => args[0]), [mainWindow, petWindow, overlayWindow],
    '主窗、宠物窗、遮罩各读一次句柄（宠物窗这一次就是第 33 行）');
  assert.deepEqual(calls(logs, 'parseWindowSourceHandle').map((args) => args[0]), sources.map((source) => source.id),
    '四个来源的句柄都解析过，逐字');
  assert.deepEqual(calls(logs, 'findBlockedWindowSource'), [[sources, BLOCKED_KEYWORDS]],
    '隐私关键字门在排除之前跑过一次，实参逐字');
});

test('第 33 行对照组：没有宠物窗时，同一层 5005 就是普通应用窗口，原样出现在结果里', () => {
  const { result, logs, petWindow, mainWindow, overlayWindow, sources } = selectOnce({ petWindow: { isDestroyed: () => true } });
  assert.deepEqual(result, [
    { id: 'window:5005:0', name: '桌面宠物', displayId: '1' },
    { id: 'window:9009:0', name: '记事本', displayId: '1' },
  ], '同一份来源只少了「宠物窗那一层被排除」这一件事：id / name / displayId 一个字段都没动');
  // 对照组差的不是「有没有读」：宠物窗照样读了一次，只是读回来是空串（由 filter(Boolean) 丢掉）。
  assert.deepEqual(calls(logs, 'getWindowHandleString').map((args) => args[0]), [mainWindow, petWindow, overlayWindow],
    '三次句柄读取一次都没少');
  assert.deepEqual(calls(logs, 'parseWindowSourceHandle').map((args) => args[0]), sources.map((source) => source.id),
    '四个来源的句柄照旧都解析');
});
