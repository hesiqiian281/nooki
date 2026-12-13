'use strict';

// 这些函数只是入参到出参的换算，搬出 main.js 后第一次有了直接单测入口：以前只能把 main.js
// 整段源码切进 vm 沙箱才碰得到。断言值全部抄自搬出前的原实现，用来钉住「逐字等价」——
// 三个目标字段的投影、矩形的字符串格式、失败码到中文提示的每一条分支。
const test = require('node:test');
const assert = require('node:assert');

const {
  COMPUTER_POINT_FAILURES,
  computerCaptureFailureText,
  computerElementPointFailure,
  computerNativeTarget,
  computerRectText,
} = require('./computer-format');

test('computerNativeTarget 只投影 handle/processId/title 三个字段', () => {
  const binding = { handle: '0x1f', processId: 4242, title: '微信', dpi: 144, windowRect: { x: 0, y: 0 } };
  assert.deepStrictEqual(computerNativeTarget(binding), { handle: '0x1f', processId: 4242, title: '微信' });
  assert.deepStrictEqual(Object.keys(computerNativeTarget(binding)), ['handle', 'processId', 'title']);
});

test('computerNativeTarget 不补默认值：缺字段就原样带出 undefined', () => {
  assert.deepStrictEqual(computerNativeTarget({ title: '记事本' }), {
    handle: undefined,
    processId: undefined,
    title: '记事本',
  });
});

test('computerRectText 拼成 x,y WxH 且不做取整', () => {
  assert.strictEqual(computerRectText({ x: 100, y: 200, width: 300, height: 400 }), '100,200 300x400');
});

test('computerRectText 保留负坐标与小数，分隔符固定为一个空格和小写 x', () => {
  assert.strictEqual(computerRectText({ x: -8, y: 0.5, width: 0, height: 1600.75 }), '-8,0.5 0x1600.75');
});

test('computerCaptureFailureText 把每种失败码翻译成各自的可操作提示', () => {
  assert.strictEqual(
    computerCaptureFailureText('outside_display'),
    '目标窗口整个在屏幕外，取景只能覆盖屏幕里的画布；请把它拖回屏幕后重新开始。',
  );
  assert.strictEqual(
    computerCaptureFailureText('crop_failed'),
    '屏幕取景这次没有返回画面（可能正在切换显示器）；请重新开始取景。',
  );
  assert.strictEqual(
    computerCaptureFailureText('encode_failed'),
    '目标窗口的画面压不进 512 KB 安全上限；请把窗口调小一点后重新开始。',
  );
  // 同组不同码必须落到同一句：分成两句会让用户以为有两种不同故障。
  // 这里逐字抄文案而不是互相比两次调用：自指的 strictEqual 在把 || 改成 && 之后两边
  // 同时落到兜底句，仍然相等，变异体就能一直活下去。
  assert.strictEqual(
    computerCaptureFailureText('window_too_small'),
    '目标窗口太小，取景取不到可用画面；请把窗口放大后重新开始。',
  );
  assert.strictEqual(
    computerCaptureFailureText('crop_too_small'),
    '目标窗口太小，取景取不到可用画面；请把窗口放大后重新开始。',
  );
  assert.strictEqual(
    computerCaptureFailureText('capture_stale'),
    '显示器状态刚发生变化，这次取景已作废；请重新开始。',
  );
  assert.strictEqual(
    computerCaptureFailureText('display_missing'),
    '显示器状态刚发生变化，这次取景已作废；请重新开始。',
  );
});

test('computerCaptureFailureText 对未知码与空值仍返回通用兜底', () => {
  const fallback = '所选窗口截图为空或无法压缩到 512 KB 安全上限。';
  for (const reason of [undefined, null, '', 'not_a_reason']) {
    assert.strictEqual(computerCaptureFailureText(reason), fallback);
  }
});

// 一个码盖两种原因是真机 run 54843844ae8e 的根因：拒绝只写了 element_ref_offscreen，
// 「控件被禁用」和「矩形量不出点」在日志里长得一样，模型也只能继续拿同一个 ref 重试。
// 这些用例把每个子条件各钉一例，谁把它们并回一个码，这里就先红。
const CLIENT = { x: 0, y: 0, width: 1001, height: 1001 };
const IMAGE = { x: 0, y: 0, width: 1001, height: 1001 };
const pointFailure = (rect, clientRect = CLIENT, imageRect = IMAGE) =>
  computerElementPointFailure(rect === undefined ? {} : { rect }, clientRect, imageRect);

test('computerElementPointFailure 能算出点时返回 null', () => {
  assert.strictEqual(pointFailure({ x: 100, y: 200, width: 200, height: 100 }), null);
  // 中心正好落在客户区右下边界之内一像素也算得出点，与旧实现同一边界。
  assert.strictEqual(pointFailure({ x: 0, y: 0, width: 1000, height: 1000 }), null);
});

test('computerElementPointFailure 逐个子条件各有一个码', () => {
  assert.strictEqual(pointFailure(undefined), 'rect_missing');
  assert.strictEqual(pointFailure('100,200 0x0'), 'rect_missing');
  assert.strictEqual(pointFailure({ x: 100, y: 200, width: 200, height: 100 }, null), 'client_invalid');
  assert.strictEqual(pointFailure({ x: 100, y: 200, width: 200, height: 100 }, { x: 0, y: 0, width: 0, height: 600 }), 'client_invalid');
  assert.strictEqual(pointFailure({ x: 100, y: 200, width: 200, height: 100 }, CLIENT, { x: 0, y: 0, width: 1, height: 1 }), 'image_invalid');
  assert.strictEqual(pointFailure({ x: 100, y: 200, width: NaN, height: 100 }), 'rect_not_finite');
  assert.strictEqual(pointFailure({ x: 100, y: 200, width: 200, height: Infinity }), 'rect_not_finite');
  assert.strictEqual(pointFailure({ x: 100, y: 200, width: '200', height: 100 }), 'rect_not_finite');
  // 真机怀疑的那一种：Edit 的 UIA 矩形退化成 0×0。
  assert.strictEqual(pointFailure({ x: 100, y: 200, width: 0, height: 0 }), 'rect_not_positive');
  assert.strictEqual(pointFailure({ x: 100, y: 200, width: 200, height: -1 }), 'rect_not_positive');
  assert.strictEqual(pointFailure({ x: 2000, y: 200, width: 200, height: 100 }), 'outside_client');
  assert.strictEqual(pointFailure({ x: 400, y: 100, width: 200, height: 100 }, CLIENT, { x: 0, y: 0, width: 500, height: 1001 }), 'outside_image');
});

// imageRect 的判据是四个子条件的合取：x/y/width/height 全是整数，宽、高都 > 1。只测
// width: 1 一个点，把 && 改成 || 之后该点两边同样返回 image_invalid；所以按维度各取
// 0 / 1 / 1.5 / 2 建表：0 与 1 各碰一次「> 1」的边界，1.5 碰「是整数」，2 是唯一全绿的一档。
// 元素矩形取 0,0 1x1（中心 0.5,0.5），这样只要 imageRect 真的通过，后续 inside 判定也成立。
const IMAGE_CASE_ELEMENT = { rect: { x: 0, y: 0, width: 1, height: 1 } };
test('computerElementPointFailure 的 imageRect 要求宽高都 > 1 且都是整数', () => {
  const cases = [
    ['宽 2 高 2：四个子条件全满足', { x: 0, y: 0, width: 2, height: 2 }, null],
    ['宽 0：宽 > 1 不成立', { x: 0, y: 0, width: 0, height: 2 }, 'image_invalid'],
    ['宽 1：宽 > 1 差一像素', { x: 0, y: 0, width: 1, height: 2 }, 'image_invalid'],
    ['宽 1.5：宽不是整数', { x: 0, y: 0, width: 1.5, height: 2 }, 'image_invalid'],
    ['高 0：高 > 1 不成立', { x: 0, y: 0, width: 2, height: 0 }, 'image_invalid'],
    ['高 1：高 > 1 差一像素', { x: 0, y: 0, width: 2, height: 1 }, 'image_invalid'],
    ['高 1.5：高不是整数', { x: 0, y: 0, width: 2, height: 1.5 }, 'image_invalid'],
    ['x 是小数：x 不是整数', { x: 0.5, y: 0, width: 2, height: 2 }, 'image_invalid'],
    ['y 是小数：y 不是整数', { x: 0, y: 0.5, width: 2, height: 2 }, 'image_invalid'],
  ];
  for (const [label, imageRect, expected] of cases) {
    assert.strictEqual(computerElementPointFailure(IMAGE_CASE_ELEMENT, CLIENT, imageRect), expected, label);
  }
});

test('computerElementPointFailure 的子条件都取自闭集，不产出自由文本', () => {
  const samples = [pointFailure(undefined), pointFailure(undefined, null),
    pointFailure({ x: 0, y: 0, width: NaN, height: 1 }), pointFailure({ x: 0, y: 0, width: 0, height: 1 }),
    pointFailure({ x: 5000, y: 0, width: 1, height: 1 })];
  for (const code of samples) assert.ok(COMPUTER_POINT_FAILURES.includes(code), code);
  assert.deepStrictEqual([...COMPUTER_POINT_FAILURES], ['rect_missing', 'client_invalid', 'image_invalid',
    'rect_not_finite', 'rect_not_positive', 'outside_client', 'outside_image']);
});
