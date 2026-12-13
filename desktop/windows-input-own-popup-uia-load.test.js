'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { sliceBetween } = require('../scripts/test-slice.cjs');

// 2026-10 真机缺陷：one-shot 模式（WHALE_INPUT_WORKER=0）每次调用都是一个新 powershell 进程。
// 按坐标点目标、且该点落在目标应用自家浮层里时，hitTest 的遮挡分支直接读
// [System.Windows.Automation.AutomationElement]；而这个进程此前从未加载过 UIA 程序集，
// 于是抛 "Unable to find type [System.Windows.Automation.AutomationElement]"。
// 常驻 worker 里更早的请求已经把程序集加载过，所以只有 one-shot 撞得上。
// 切片只取 hitTest 分支本身：文件别处的 Add-Type 不能替这一段加载过关。
const CLIENT_LOAD = 'Add-Type -AssemblyName UIAutomationClient';
const WPF_LOAD = 'Add-Type -AssemblyName WindowsBase';
const UIA_READ = '[System.Windows.Automation.AutomationElement]';
// [System.Windows.Point] 在 WindowsBase 里；实测只加载 UIAutomationClient 之后它仍然
// 报 "Unable to find type [System.Windows.Point]"，所以点读取也要一条自己的加载。
const WPF_READ = '[System.Windows.Point]';
// 这条分支第一次碰 UIA 就是为了判断这个点是不是落在自家浮层上。
const OBSCURED_JUDGEMENT = '[WhaleWin32]::PointInOwnPopup';

function hitTestBranch() {
  const source = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
  return sliceBetween(source, "  if ($Mode -eq 'hitTest') {", "  if ($Mode -eq 'focusTest') {");
}

test('hitTest 遮挡分支在第一次读 AutomationElement 之前就加载了 UIA 程序集', () => {
  const branch = hitTestBranch();
  const readAt = branch.indexOf(UIA_READ);
  assert.ok(readAt >= 0, '切片里应当有一次 AutomationElement 读取');
  const loadAt = branch.indexOf(CLIENT_LOAD);
  assert.ok(
    loadAt >= 0,
    '读 AutomationElement 之前必须先 Add-Type -AssemblyName UIAutomationClient：one-shot 进程到这里还没有加载过 UIA',
  );
  assert.ok(
    loadAt < readAt,
    '加载下标 ' + loadAt + ' 必须小于第一次 AutomationElement 读取的下标 ' + readAt,
  );
  // 遮挡判断是这条分支第一次碰 UIA 的时刻，加载必须已经在它之前。
  const judgedAt = branch.indexOf(OBSCURED_JUDGEMENT);
  assert.ok(judgedAt > loadAt, '加载下标 ' + loadAt + ' 必须在遮挡判断下标 ' + judgedAt + ' 之前');
  // 分支入口加载一次就够；散在循环里反复 Add-Type 是另一种写法，不该出现。
  assert.equal(
    branch.split(CLIENT_LOAD).length - 1,
    1,
    '这次加载在 hitTest 分支里只该出现一次，不要放进循环',
  );
});

test('hitTest 遮挡分支的 [System.Windows.Point] 读取也自带 WindowsBase 加载', () => {
  const branch = hitTestBranch();
  const pointReadAt = branch.indexOf(WPF_READ);
  assert.ok(pointReadAt >= 0, '切片里应当有一次 System.Windows.Point 读取');
  const wpfLoadAt = branch.indexOf(WPF_LOAD);
  assert.ok(
    wpfLoadAt >= 0 && wpfLoadAt < pointReadAt,
    '[System.Windows.Point] 属于 WindowsBase：加载下标 ' + wpfLoadAt + ' 必须小于点读取下标 ' + pointReadAt,
  );
});
