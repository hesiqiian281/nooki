'use strict';

// 这三个函数只是入参到出参的判断，搬出 main.js 后第一次有了直接单测入口：以前只能把 main.js
// 整段源码切进 vm 沙箱才碰得到。断言值全部抄自搬出前的原实现（main.js@HEAD 3022-3052 /
// 3213-3216 / 4228-4239），用来钉住「逐字等价」——原因码到中文自查提示、只挪位置的重钉判定、
// UIA 命中元数据的 base64 解码与上限。
const test = require('node:test');
const assert = require('node:assert');

const { computerLeaseFailureMessage, isPureWindowMove, readComputerHitMetadata } = require('./computer-window-rules');

test('computerLeaseFailureMessage 把原因码翻成各自的可操作提示', () => {
  assert.strictEqual(computerLeaseFailureMessage('window_lease_not_foreground'),
    '目标窗口不在前台：请把它切到前台后重新发送任务。');
  assert.strictEqual(computerLeaseFailureMessage('apps_member_window_mismatch'),
    '第二个应用的窗口与选择时不是同一个：请重新选择。');
});

test('computerLeaseFailureMessage 对空值与未知码返回同一条通用兜底', () => {
  const fallback = '原窗口生命周期租约无法建立，没有请求模型或执行输入。';
  for (const reason of [undefined, null, '', 'window_lease_not_a_reason']) {
    assert.strictEqual(computerLeaseFailureMessage(reason), fallback);
  }
});

test('isPureWindowMove 接受只是被拖走的窗口：宽高不变、x/y 全变', () => {
  assert.strictEqual(
    isPureWindowMove({ x: 0, y: 0, width: 400, height: 400 }, { x: 7, y: 11, width: 400, height: 400 }),
    true,
  );
  assert.strictEqual(isPureWindowMove({}, {}), true, '只比宽高，所以两边都缺字段时算相等');
});

test('isPureWindowMove 拒绝任何宽或高的变化，以及缺一边的输入', () => {
  assert.strictEqual(isPureWindowMove({ width: 400, height: 400 }, { width: 401, height: 400 }), false);
  assert.strictEqual(isPureWindowMove({ width: 400, height: 400 }, { width: 400, height: 381 }), false);
  assert.strictEqual(isPureWindowMove(null, { width: 400, height: 400 }), false);
  assert.strictEqual(isPureWindowMove({ width: 400, height: 400 }, undefined), false);
});

test('readComputerHitMetadata 解开 base64 的控件种类与标签，并只认布尔 true 的密码标记', () => {
  const encode = value => Buffer.from(value, 'utf8').toString('base64');
  assert.deepStrictEqual(readComputerHitMetadata({
    controlTypeBase64: encode('ControlType.Edit'),
    labelBase64: encode('测试输入框'),
    isPassword: true,
  }), { controlType: 'ControlType.Edit', label: '测试输入框', isPassword: true });
  assert.strictEqual(readComputerHitMetadata({ isPassword: 'true' }).isPassword, false);
});

test('readComputerHitMetadata 用空串兜住缺失、非字符串、超长与解不开的输入', () => {
  const empty = { controlType: '', label: '', isPassword: false };
  assert.deepStrictEqual(readComputerHitMetadata(undefined), empty);
  assert.deepStrictEqual(readComputerHitMetadata({ labelBase64: 42 }), empty);
  // 512 个字符是压给模型的单字段上限，超过就整段丢弃而不是截断。
  assert.deepStrictEqual(readComputerHitMetadata({ labelBase64: 'b'.repeat(600) }), empty);
  assert.deepStrictEqual(readComputerHitMetadata({ controlTypeBase64: '***' }), empty);
  const long = readComputerHitMetadata({ labelBase64: Buffer.from('a'.repeat(200), 'utf8').toString('base64') });
  assert.strictEqual(long.label.length, 180, '解出来之后按 180 个字符截断');
});
